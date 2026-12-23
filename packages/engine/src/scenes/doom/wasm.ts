// Runs the Doom engine (data/doom.wasm, built by scripts/doom/build.ts) one tic at a time.

export interface DoomFiles { wasm: Uint8Array; wad: Uint8Array }

export const DOOM_W = 320, DOOM_H = 200;
/** Doom's clock: tics (and pictures) per second. */
export const DOOM_HZ = 35;

interface Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  doom_wad(length: number): number;
  doom_start(): void;
  doom_tick(): void;
  doom_map(): number;
  doom_kills(): number;
  doom_health(): number;
}

export class Doom {
  private x: Exports;
  private log = "";

  /** onFrame gets every picture as 320 × 200 BGRx bytes, valid only during the call. One tick may draw many: the melt between screens. */
  constructor(files: DoomFiles, onFrame: (bgrx: Uint8Array) => void) {
    const module = new WebAssembly.Module(files.wasm as BufferSource);
    // Doom only ever writes text; everything else it might ask of an operating system fails politely
    const known: Record<string, (...a: number[]) => number | void> = {
      frame: (p) => onFrame(new Uint8Array(this.x.memory.buffer, p, DOOM_W * DOOM_H * 4)),
      emscripten_notify_memory_growth: () => {},
      proc_exit: () => { throw new Error(`Doom quit: ${this.log.trim().split("\n").pop()}`); },
      fd_write: (_fd, iov, n, written) => this.write(iov!, n!, written!),
    };
    const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {};
    for (const { module: m, name } of WebAssembly.Module.imports(module)) (imports[m] ??= {})[name] = known[name] ?? (() => -1);
    this.x = new WebAssembly.Instance(module, imports).exports as unknown as Exports;
    this.x._initialize();
    const at = this.x.doom_wad(files.wad.length);
    new Uint8Array(this.x.memory.buffer).set(files.wad, at);
    this.x.doom_start();
  }

  tick(): void { this.x.doom_tick(); }
  /** Episode × 10 + map being played, 0 on the title screen. */
  get map(): number { return this.x.doom_map(); }
  get kills(): number { return this.x.doom_kills(); }
  get health(): number { return this.x.doom_health(); }

  /** Keeps the tail of Doom's console output, for the error message if it quits. */
  private write(iov: number, n: number, written: number): number {
    const dv = new DataView(this.x.memory.buffer);
    let total = 0;
    for (let k = 0; k < n; k++) {
      const p = dv.getUint32(iov + 8 * k, true), len = dv.getUint32(iov + 8 * k + 4, true);
      this.log += new TextDecoder().decode(new Uint8Array(this.x.memory.buffer, p, len));
      total += len;
    }
    this.log = this.log.slice(-2000);
    dv.setUint32(written, total, true);
    return 0;
  }
}

// ---------- host-provided files ----------

let loader: (() => DoomFiles | null) | null = null;

/** The host (server) registers where the files are; the scene asks once per create(). */
export function setDoomLoader(load: (() => DoomFiles | null) | null): void {
  loader = load;
}

export function loadDoom(): DoomFiles | null {
  return loader?.() ?? null;
}

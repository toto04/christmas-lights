// OWNER: T01
import { coordsBounds, coordsToPositions } from "./coords.ts";
import { OutputStage } from "./output.ts";
import type { Coords, Inputs, OutputSettings, ParamSpec, ParamValues, Scene, SceneDef, SceneMedia, ScenePicture, Vec3 } from "./types.ts";
import { DEFAULT_OUTPUT } from "./types.ts";

export interface EngineState { sceneId: string; params: ParamValues; output: OutputSettings }

const SMOOTH_TAU = 0.3;
const MAX_CATCHUP = 5;

function defaults(specs: ParamSpec[]): ParamValues {
  const p: ParamValues = {};
  for (const s of specs) p[s.key] = s.default;
  return p;
}

/**
 * Host-agnostic runner (used by the server; usable in the browser too).
 * - Fixed timestep: steps the scene at 1/simHz, accumulating real dt, max 5 catch-up steps per tick.
 * - Numeric params are smoothed toward their targets (time constant ~0.3 s); others switch instantly.
 * - setScene() disposes the old scene and creates the new one with its default params merged with the given ones.
 */
export class Engine {
  readonly scenes: SceneDef[];
  private coords: Coords;
  private output: OutputSettings;
  private stage: OutputStage;
  private simDt: number;
  private def!: SceneDef;
  private scene?: Scene; // undefined if create() threw
  private target: ParamValues = {};
  private current: ParamValues = {};
  private inputs: Inputs = { gravity: [0, 0, -1], mic: 0, taps: [] };
  private acc = 0;
  private failed = false;
  private linear = new Float32Array(0);
  private bytes = new Uint8Array(0);

  constructor(opts: { coords: Coords; scenes: SceneDef[]; output?: Partial<OutputSettings>; simHz?: number; initialScene?: string }) {
    if (!opts.scenes.length) throw new Error("Engine needs at least one scene");
    this.scenes = opts.scenes;
    this.coords = opts.coords;
    this.output = { ...DEFAULT_OUTPUT, ...opts.output };
    this.simDt = 1 / (opts.simHz ?? 60);
    this.stage = new OutputStage(0, this.output);
    this.allocBuffers();
    const first = opts.scenes.find((s) => s.id === opts.initialScene) ?? opts.scenes[0]!;
    this.setScene(first.id);
  }

  private allocBuffers() {
    const n = this.coords.leds.length;
    this.linear = new Float32Array(n * 3);
    this.bytes = new Uint8Array(n * 3);
    this.stage = new OutputStage(n, this.output);
  }

  get state(): EngineState {
    return { sceneId: this.def.id, params: { ...this.target }, output: { ...this.output } };
  }

  private build() {
    const c = this.coords;
    this.scene = undefined;
    this.failed = false;
    this.acc = 0;
    try {
      this.scene = this.def.create({
        positions: coordsToPositions(c),
        count: c.leds.length,
        bounds: coordsBounds(c),
        strands: c.strands,
      });
    } catch (e) {
      this.fail(e);
    }
  }

  setScene(id: string, params?: ParamValues): void {
    const def = this.scenes.find((s) => s.id === id);
    if (!def) return;
    this.scene?.dispose?.();
    this.def = def;
    this.target = { ...defaults(def.params), ...params };
    this.current = { ...this.target };
    this.inputs.taps = [];
    this.build();
  }

  setParams(params: ParamValues): void {
    Object.assign(this.target, params);
    // non-numeric values switch instantly
    for (const [k, v] of Object.entries(params)) if (typeof v !== "number") this.current[k] = v;
  }

  setOutput(o: Partial<OutputSettings>): void {
    this.output = { ...this.output, ...o };
    this.stage.setSettings(o);
  }

  setCoords(c: Coords): void {
    this.coords = c;
    this.allocBuffers();
    this.scene?.dispose?.();
    this.build();
  }

  /** gravity/mic replace; a tap is queued until the next step. */
  input(i: { gravity?: Vec3; mic?: number; tap?: Vec3 }): void {
    if (i.gravity) this.inputs.gravity = i.gravity;
    if (i.mic !== undefined) this.inputs.mic = i.mic;
    if (i.tap) this.inputs.taps.push(i.tap);
  }

  private fail(e: unknown) {
    if (!this.failed) console.error(`Scene "${this.def.id}" threw; outputting black:`, e);
    this.failed = true;
  }

  private smooth(dt: number) {
    const a = 1 - Math.exp(-dt / SMOOTH_TAU);
    for (const [k, t] of Object.entries(this.target)) {
      const c = this.current[k];
      if (typeof t === "number" && typeof c === "number") {
        this.current[k] = Math.abs(t - c) < 1e-9 ? t : c + (t - c) * a;
      } else this.current[k] = t;
    }
  }

  /** Advance by real elapsed seconds and return the frame bytes (3N). The returned buffer is reused. */
  tick(realDt: number): Uint8Array {
    this.acc += Math.max(0, realDt);
    let steps = 0;
    while (this.acc >= this.simDt - 1e-9 && steps < MAX_CATCHUP) {
      this.acc -= this.simDt;
      steps++;
      this.smooth(this.simDt);
      if (!this.failed) {
        try {
          this.scene!.step(this.simDt, this.current, this.inputs);
        } catch (e) {
          this.fail(e);
        }
      }
      this.inputs.taps = [];
    }
    if (steps === MAX_CATCHUP) this.acc = 0; // drop backlog instead of spiralling
    if (this.failed) this.linear.fill(0);
    else {
      try {
        this.scene!.sample(this.linear);
      } catch (e) {
        this.fail(e);
        this.linear.fill(0);
      }
    }
    this.stage.process(this.linear, this.bytes);
    return this.bytes;
  }

  /** The active scene's soundtrack and playhead, if it has one. */
  media(): SceneMedia | null {
    if (this.failed || !this.scene?.media) return null;
    try {
      return this.scene.media();
    } catch {
      return null;
    }
  }

  /** The flat picture the active scene is projecting, if it has one. */
  picture(): ScenePicture | null {
    if (this.failed || !this.scene?.picture) return null;
    try {
      return this.scene.picture();
    } catch {
      return null;
    }
  }

  /** Calibration: bypass scene + output stage. LEDs with mask[i]=1 get (level,level,level), others 0. */
  renderMask(mask: Uint8Array, level: number): Uint8Array {
    const v = Math.max(0, Math.min(255, Math.round(level)));
    const n = this.bytes.length / 3;
    for (let i = 0; i < n; i++) {
      const b = mask[i] ? v : 0;
      this.bytes[3 * i] = b;
      this.bytes[3 * i + 1] = b;
      this.bytes[3 * i + 2] = b;
    }
    return this.bytes;
  }
}

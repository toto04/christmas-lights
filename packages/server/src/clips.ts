// The clip library: videos uploaded from the portal, converted by ffmpeg into what the Clips scene plays.
//
//   data/clips/<id>/upload      the original, while it is being uploaded and converted
//   data/clips/<id>/video.ppm   the picture: raw PPM images one after the other, all the same size
//   data/clips/<id>/audio.m4a   the sound, if there is any
//   data/clips/<id>/meta.json   written last: a folder without it is a leftover and is removed at startup
//
// Nothing big passes through memory: uploads arrive in pieces that go straight to disk, ffmpeg runs on its own (one at
// a time, at the lowest priority, first in line for the OOM killer), and playback reads one small frame at a time.

import type { ClipInfo, ClipVideo } from "@xmas/engine";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from "node:fs";
import { mkdir, open, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Rows of the converted picture. A tree of 800 LEDs shows about 40. */
const HEIGHT = 48;
const MIN_W = 16, MAX_W = 128, MAX_FPS = 30;
/** Largest piece of an upload accepted in one request. */
export const MAX_CHUNK = 8 << 20;
/** Disk space that uploads and conversions never touch. */
const RESERVE = 200e6;
/** An upload that hears nothing for this long was abandoned. */
const STALE_MS = 10 * 60_000;
/** Progress is announced at most this often. */
const PROGRESS_MS = 300;

interface Meta { name: string; created: string; width: number; height: number; fps: number; frames: number; header: number; audio: boolean; bytes: number }
interface Item { info: ClipInfo; created: string; meta?: Meta; size: number; received: number; touched: number; writing: boolean; proc?: Bun.Subprocess }

export class ClipError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const run = async (cmd: string[]) => {
  const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
};
/** The most telling line of ffmpeg's complaints, without its "[mov @ 0x…]" prefixes. */
const reason = (err: string) => err.trim().split("\n").pop()!.replace(/^(\[[^\]]*\] ?)+/, "").slice(0, 200);

export class ClipLibrary {
  /** Called when list() changed. */
  onChange: () => void = () => {};
  private items = new Map<string, Item>();
  private working = false;
  private lastProgress = 0;
  private canTonemap?: boolean;

  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
    for (const id of readdirSync(dir)) {
      if (!/^[0-9a-f]{8}$/.test(id)) continue;
      try {
        const meta = JSON.parse(readFileSync(join(dir, id, "meta.json"), "utf8")) as Meta;
        this.items.set(id, { info: ready(id, meta), created: meta.created, meta, size: 0, received: 0, touched: 0, writing: false });
      } catch {
        rmSync(join(dir, id), { recursive: true, force: true }); // interrupted by a restart
      }
    }
  }

  /** Newest first. */
  list(): ClipInfo[] {
    return [...this.items.values()].sort((a, b) => (a.created < b.created ? 1 : -1)).map((x) => x.info);
  }

  isReady(id: unknown): boolean {
    return typeof id === "string" && this.items.get(id)?.info.status === "ready";
  }

  audioPath(id: string): string | null {
    return this.items.get(id)?.meta?.audio ? join(this.dir, id, "audio.m4a") : null;
  }

  open(id: string): ClipVideo | null {
    const m = this.items.get(id)?.meta;
    if (!m) return null;
    const fd = openSync(join(this.dir, id, "video.ppm"), "r");
    const size = 3 * m.width * m.height;
    let isOpen = true;
    return {
      width: m.width, height: m.height, fps: m.fps, frames: m.frames,
      audio: m.audio ? `clip-${id}` : undefined,
      read: (k, out) => { readSync(fd, out, 0, size, k * (m.header + size) + m.header); },
      close: () => { if (isOpen) closeSync(fd); isOpen = false; },
    };
  }

  // ---------- upload ----------

  async create(name: unknown, size: unknown): Promise<ClipInfo> {
    if (typeof name !== "string" || !name.trim()) throw new ClipError("the clip needs a name");
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new ClipError("the file is empty");
    for (const [id, x] of this.items) {
      if (x.info.status === "uploading" && Date.now() - x.touched > STALE_MS) await this.remove(id);
    }
    // what the uploads under way still have to write counts as taken
    let pending = 0;
    for (const x of this.items.values()) if (x.info.status === "uploading") pending += x.size - x.received;
    if ((await this.free()) - pending < size + RESERVE) throw new ClipError("not enough disk space on the server: delete some clips", 507);
    const id = crypto.randomUUID().slice(0, 8);
    await mkdir(join(this.dir, id), { recursive: true });
    await writeFile(join(this.dir, id, "upload"), "");
    const info: ClipInfo = { id, name: name.trim().slice(0, 100), status: "uploading", progress: 0 };
    this.items.set(id, { info, created: new Date().toISOString(), size, received: 0, touched: Date.now(), writing: false });
    this.onChange();
    return info;
  }

  /** Pieces come in order; repeating the last one (a retry after a lost reply) is fine. */
  async append(id: string, offset: number, bytes: Uint8Array): Promise<void> {
    const x = this.items.get(id);
    if (!x) throw new ClipError("no such clip", 404);
    const end = offset + bytes.length;
    if (!Number.isSafeInteger(offset) || offset < 0 || end > x.size) throw new ClipError("piece outside the file");
    if (end <= x.received) return;
    if (x.info.status !== "uploading" || x.writing || offset !== x.received) throw new ClipError("piece out of order", 409);
    x.writing = true;
    try {
      const f = await open(join(this.dir, id, "upload"), "r+");
      try {
        for (let at = 0; at < bytes.length;) at += (await f.write(bytes, at, bytes.length - at, offset + at)).bytesWritten;
      } finally { await f.close(); }
    } finally { x.writing = false; }
    if (this.items.get(id) !== x) return; // removed meanwhile
    x.received = end;
    x.touched = Date.now();
    if (end < x.size) return this.progress(x, end / x.size);
    x.info = { ...x.info, status: "queued", progress: 0 };
    this.onChange();
    void this.work();
  }

  async remove(id: string): Promise<void> {
    const x = this.items.get(id);
    if (!x) throw new ClipError("no such clip", 404);
    this.items.delete(id);
    if (x.proc) { x.proc.kill("SIGKILL"); await x.proc.exited; }
    await rm(join(this.dir, id), { recursive: true, force: true });
    this.onChange();
  }

  /** Stop converting (the server is shutting down). */
  stop(): void {
    for (const x of this.items.values()) x.proc?.kill("SIGKILL");
  }

  private async free() {
    const s = await statfs(this.dir);
    return s.bavail * s.bsize;
  }

  private progress(x: Item, p: number) {
    x.info = { ...x.info, progress: Math.min(1, Math.max(0, p)) };
    if (Date.now() - this.lastProgress < PROGRESS_MS) return;
    this.lastProgress = Date.now();
    this.onChange();
  }

  // ---------- conversion ----------

  private async work() {
    if (this.working) return;
    this.working = true;
    try {
      for (;;) {
        const next = [...this.items].filter(([, x]) => x.info.status === "queued").sort(([, a], [, b]) => (a.created < b.created ? -1 : 1))[0];
        if (!next) break;
        const [id, x] = next, dir = join(this.dir, id);
        x.info = { ...x.info, status: "converting", progress: 0 };
        this.onChange();
        try {
          const meta = await this.convert(x, dir);
          if (this.items.get(id) !== x) continue;
          await writeFile(join(dir, "meta.tmp"), JSON.stringify(meta));
          await rename(join(dir, "meta.tmp"), join(dir, "meta.json"));
          x.meta = meta;
          x.info = ready(id, meta);
        } catch (e) {
          if (this.items.get(id) !== x) continue; // removed: that's why it failed
          const error = e instanceof Error ? e.message : String(e);
          console.error(`clip "${x.info.name}": ${error}`);
          x.info = { ...x.info, status: "failed", error };
          await rm(join(dir, "video.ppm"), { force: true });
          await rm(join(dir, "audio.m4a"), { force: true });
        }
        await rm(join(dir, "upload"), { force: true });
        this.onChange();
      }
    } finally { this.working = false; }
  }

  private async convert(x: Item, dir: string): Promise<Meta> {
    if (!Bun.which("ffmpeg") || !Bun.which("ffprobe")) throw new Error("ffmpeg isn't installed on the server");
    const input = join(dir, "upload"), video = join(dir, "video.ppm"), audioFile = join(dir, "audio.m4a");
    // uploads may be anything: only real containers, no playlists that point at other files or the network
    const only = ["-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm,avi,mpegts,mpeg,mpegvideo,flv,asf,ogg,gif"];
    const probe = await run(["ffprobe", "-v", "error", ...only, "-of", "json",
      "-show_entries", "format=duration:stream=codec_type,avg_frame_rate,color_transfer:stream_disposition=attached_pic", input]);
    if (probe.code !== 0) throw new Error(`not a video: ${reason(probe.err).replace(`${input}: `, "")}`);
    const info = JSON.parse(probe.out) as {
      format?: { duration?: string };
      streams?: { codec_type: string; avg_frame_rate?: string; color_transfer?: string; disposition?: { attached_pic?: number } }[];
    };
    const v = info.streams?.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
    if (!v) throw new Error("there is no picture in this file");
    const hasAudio = !!info.streams!.some((s) => s.codec_type === "audio");
    const duration = Number(info.format?.duration) || 0;
    const [num, den] = (v.avg_frame_rate ?? "").split("/").map(Number);
    const rate = num! / (den || 1);
    // keep the video's own rate if it is a sane one; phones record slightly irregular ones, which this evens out
    const fps = rate >= 5 && rate <= MAX_FPS ? rate : MAX_FPS;
    if ((await this.free()) - duration * fps * 3 * MAX_W * HEIGHT < RESERVE) throw new Error("not enough disk space on the server: delete some clips");

    // HDR (what iPhones record by default) looks flat if its numbers are taken for ordinary ones
    const hdr = v.color_transfer === "arib-std-b67" || v.color_transfer === "smpte2084";
    const tonemap = hdr && (this.canTonemap ??= / zscale /.test((await run(["ffmpeg", "-hide_banner", "-filters"])).out))
      ? `,setparams=color_primaries=bt2020:color_trc=${v.color_transfer}:colorspace=bt2020nc:range=tv,zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p` : "";
    const filter = `fps=${fps}:start_time=0,scale=w='clip(2*round(${HEIGHT / 2}*dar),${MIN_W},${MAX_W})':h=${HEIGHT}:flags=area,setsar=1${tonemap}`;
    const polite = [...(Bun.which("choom") ? ["choom", "-n", "1000", "--"] : []), "nice", "-n", "19"];
    const p = x.proc = Bun.spawn([...polite, "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-progress", "pipe:1",
      // at this size nobody misses the deblocking filter, and it is a good part of the decoding time
      ...only, "-skip_loop_filter", "all", "-threads", "2", "-i", input,
      "-map", "0:V:0", "-vf", filter, "-pix_fmt", "rgb24", "-c:v", "ppm", "-f", "image2pipe", video,
      ...(hasAudio ? ["-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "2", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", audioFile] : []),
    ], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const stderr = new Response(p.stderr).text();
    let tail = "";
    const out = p.stdout.getReader();
    for (let r = await out.read(); !r.done; r = await out.read()) {
      tail = (tail + new TextDecoder().decode(r.value)).slice(-2000);
      const at = /.*out_time_us=(\d+)/s.exec(tail);
      if (at && duration) this.progress(x, Number(at[1]) / 1e6 / duration);
    }
    const code = await p.exited;
    x.proc = undefined;
    if (code !== 0) throw new Error(p.signalCode ? "the conversion was killed (out of memory?)" : `conversion failed: ${reason(await stderr)}`);

    const head = new Uint8Array(32), fd = openSync(video, "r");
    readSync(fd, head, 0, 32, 0);
    closeSync(fd);
    const h = /^P6\n(\d+) (\d+)\n255\n/.exec(String.fromCharCode(...head));
    if (!h) throw new Error(`no frames came out: ${reason(await stderr) || "the video is empty"}`);
    const width = Number(h[1]), height = Number(h[2]), header = h[0].length, size = statSync(video).size;
    const audio = hasAudio && existsSync(audioFile);
    return {
      name: x.info.name, created: x.created, width, height, fps, header, audio,
      frames: Math.floor(size / (header + 3 * width * height)),
      bytes: size + (audio ? statSync(audioFile).size : 0),
    };
  }
}

function ready(id: string, m: Meta): ClipInfo {
  return { id, name: m.name, status: "ready", progress: 1, duration: m.frames / m.fps, bytes: m.bytes, audio: m.audio };
}

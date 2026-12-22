// A pretend phone filming the colour code while someone walks around the tree: for the tests and the page's `?synth`.
import type { Coords } from "../types.ts";
import type { RgbaImage } from "./live-blobs.ts";
import { STEP_MS, liveWords, CODE_LENGTH } from "./live-code.ts";
import type { Pose } from "./solve-ba.ts";
import { mulVec, seededRandom } from "./solve-math.ts";

export interface WalkOpts {
  seed?: number;
  /** Degrees around the tree, and how long that takes. */
  arc?: number;
  seconds?: number;
  /** Distance from the trunk, in tree radii (the lowest branches are at 1). */
  distance?: number;
  /** Longer side of the (portrait) picture. */
  size?: number;
  /** Field of view across the longer side, degrees. */
  fov?: number;
  exposureMs?: number;
  /** Rolling shutter: how much later the bottom row is taken than the top one. */
  readoutMs?: number;
  /** Delay of the light on the tree, and how much it varies from step to step. */
  delayMs?: number;
  jitterMs?: number;
  /** Hand shake, 1 = ordinary. */
  shake?: number;
  /** Brightness of the room, 0..255. */
  room?: number;
  /** Peak brightness of an LED; far above 255 = blown out. */
  gain?: number;
}

export class SynthWalk {
  readonly width: number;
  readonly height: number;
  private o: Required<WalkOpts>;
  private f: number;
  private top: number;
  private words: Uint8Array[];
  private noise = new Int8Array(1 << 16);
  private rand: () => number;

  constructor(private tree: Coords, opts: WalkOpts = {}) {
    this.o = { seed: 1, arc: 360, seconds: 60, distance: 1.6, size: 960, fov: 65, exposureMs: 12, readoutMs: 16, delayMs: 70, jitterMs: 15, shake: 1, room: 25, gain: 300, ...opts };
    this.height = this.o.size;
    this.width = Math.round((this.o.size * 9) / 16);
    this.f = this.height / 2 / Math.tan((this.o.fov * Math.PI) / 360);
    this.top = Math.max(...tree.leds.map((l) => l.z));
    this.words = liveWords(tree.led_count);
    this.rand = seededRandom(this.o.seed);
    for (let k = 0; k < this.noise.length; k++) this.noise[k] = Math.round(2.5 * Math.sqrt(-2 * Math.log(this.rand() || 1e-12)) * Math.cos(2 * Math.PI * this.rand()));
  }

  /** Camera at time t (ms). Walks the arc once, sweeping up and down, then back. */
  pose(t: number): Pose & { centre: number[] } {
    const { arc, seconds, distance, shake, seed } = this.o, s = t / 1000, lap = (s / seconds) % 2, a = lap > 1 ? 2 - lap : lap;
    const wave = (f: number, p: number) => Math.sin(2 * Math.PI * (f * s + p + 0.37 * seed));
    const az = ((a - 0.5) * arc * Math.PI) / 180, d = distance * (1 + 0.08 * wave(0.07, 0.2));
    const centre = [d * Math.cos(az), d * Math.sin(az), this.top * (0.5 + 0.3 * wave(0.09, 0)) + 0.01 * shake * wave(1.7, 0.4)];
    const yaw = az + Math.PI + 0.08 * wave(0.11, 0.5) + 0.006 * shake * (wave(1.3, 0.1) + wave(2.9, 0.7));
    const pitch = 0.1 * wave(0.13, 0.3) + 0.006 * shake * (wave(1.6, 0.9) + wave(3.3, 0.2)), roll = 0.07 * wave(0.17, 0.6);
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const right = [sy, -cy, 0], down = [cy * sp, sy * sp, -cp];
    const R = [...right.map((v, c) => v * cr + down[c] * sr), ...right.map((v, c) => -v * sr + down[c] * cr), cy * cp, sy * cp, sp];
    return { R, t: mulVec(R, centre).map((v) => -v), centre };
  }

  /** Which way is up, in the camera's frame, as the phone's sensors would say it (about a degree off). */
  up(t: number): number[] {
    const { R } = this.pose(t);
    return [R[2] + 0.015 * Math.sin(t / 700), R[5], R[8] + 0.015 * Math.cos(t / 900)];
  }

  /** The LEDs in the picture at time t: needles hide some, for about as long as the view stays the same. */
  visible(t: number): { i: number; u: number; v: number; depth: number }[] {
    const p = this.pose(t), { R, centre: C } = p, out: { i: number; u: number; v: number; depth: number }[] = [];
    const place = Math.atan2(C[1], C[0]) * 4 + 100, height = C[2] * 2;
    for (const l of this.tree.leds) {
      const d = [l.x - C[0], l.y - C[1], l.z - C[2]], far = Math.hypot(...d);
      if (-(d[0] * l.x + d[1] * l.y) / (Math.hypot(l.x, l.y) || 1) / far - 0.35 * (d[2] / far) < 0.05) continue;
      if (hash(l.i, Math.floor(place + hash(l.i, 1, 0)), Math.floor(height + hash(l.i, 2, 0))) < 0.25) continue;
      const [x, y, z] = mulVec(R, d);
      if (z < 0.1) continue;
      const u = this.width / 2 + (this.f * x) / z, v = this.height / 2 + (this.f * y) / z;
      if (u > -20 && v > -20 && u < this.width + 20 && v < this.height + 20) out.push({ i: l.i, u, v, depth: z });
    }
    return out;
  }

  /** The frame whose top row is taken at time t. */
  frame(t: number): RgbaImage {
    const { width: W, height: H, noise } = this, { exposureMs, readoutMs, delayMs, jitterMs, room, gain: peak } = this.o;
    const data = new Uint8ClampedArray(4 * W * H);
    let k = (this.rand() * noise.length) | 0;
    for (let p = 0; p < data.length; p += 4) {
      const v = room + noise[k++ & 0xffff];
      data[p] = v; data[p + 1] = v; data[p + 2] = v * 0.8; data[p + 3] = 255;
    }
    // Smear and skew from the motion between the start and the end of the readout.
    const later = new Map(this.visible(t + readoutMs + exposureMs).map((l) => [l.i, l]));
    const stepStart = (s: number) => s * STEP_MS + delayMs + jitterMs * (2 * hash(s, 3, 5) - 1);
    for (const l of this.visible(t)) {
      const e = later.get(l.i), du = (e?.u ?? l.u) - l.u, dv = (e?.v ?? l.v) - l.v, span = readoutMs + exposureMs;
      const open = t + (l.v / H) * readoutMs;
      const size = 0.9 + 1.3 / l.depth, gain = peak / 4;
      for (let q = 0; q < 4; q++) {
        const now = open + ((q + 0.5) / 4) * exposureMs, a = (now - t) / span;
        let s = Math.floor((now - delayMs) / STEP_MS);
        if (now < stepStart(s)) s--; else if (now >= stepStart(s + 1)) s++;
        const c = this.words[l.i][((s % CODE_LENGTH) + CODE_LENGTH) % CODE_LENGTH];
        // What a phone sees of a pure LED colour: some of the other channels, and blue is dimmer.
        const rgb = [[1, 0.25, 0.15], [0.3, 1, 0.3], [0.12, 0.3, 0.7]][c];
        const u = l.u + a * du, v = l.v + a * dv, r = Math.ceil(3 * size);
        for (let y = Math.max(0, Math.floor(v) - r); y <= Math.min(H - 1, v + r); y++) {
          for (let x = Math.max(0, Math.floor(u) - r); x <= Math.min(W - 1, u + r); x++) {
            const g = gain * Math.exp(-((x + 0.5 - u) ** 2 + (y + 0.5 - v) ** 2) / (2 * size * size)), p = 4 * (y * W + x);
            data[p] += g * rgb[0]; data[p + 1] += g * rgb[1]; data[p + 2] += g * rgb[2];
          }
        }
      }
    }
    return { width: W, height: H, data };
  }
}

/** Fixed pseudo-random number in 0..1 for three integers. */
function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1001, 0x85ebca6b) ^ Math.imul(c + 77, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
}

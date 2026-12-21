// OWNER: T06a. Test helper: render calSequence frames of a tree as seen by a pinhole camera (reused by T06b/T07 tests).
import type { Coords } from "../types.ts";
import { calFrameMask, calSequence } from "./patterns.ts";
import type { GrayImage } from "./decode.ts";

export interface SynthOpts {
  width?: number; height?: number;
  /** Gaussian pixel noise sigma, in 0..255 luminance units. */
  noise?: number;
  /** Blob sigma in pixels. */
  blur?: number;
  /** Fraction of (front-facing) LEDs randomly hidden. */
  occlusion?: number;
  /** Camera distance in tree radii (default 3). */
  distance?: number;
  seed?: number;
}
export interface SynthTruth { i: number; u: number; v: number; visible: boolean }
export interface SynthView { width: number; height: number; frames: GrayImage[]; truth: SynthTruth[] }

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Camera orbits the z axis at `angleDeg`, looks at the tree's mid-height. Back-facing LEDs count as occluded by the tree. */
export function synthView(coords: Coords, angleDeg: number, o: SynthOpts = {}): SynthView {
  const width = o.width ?? 640, height = o.height ?? 480;
  const noise = o.noise ?? 0, blur = o.blur ?? 1.2, occlusion = o.occlusion ?? 0;
  const rand = rng(o.seed ?? 1 + Math.round(angleDeg * 100));
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());

  const leds = coords.leds;
  const n = leds.length;
  let zmax = 0;
  for (const l of leds) zmax = Math.max(zmax, l.z);
  const zc = zmax / 2;
  const a = (angleDeg * Math.PI) / 180;
  const cx = Math.cos(a), cy = Math.sin(a);
  const D = (o.distance ?? 3) * 1;
  // camera basis: forward = towards the axis, right = forward × up, up = z
  const rx = -cy, ry = cx;
  const f = (Math.min(width, height) * 0.5 * D) / (zmax / 2 * 1.1); // tree height fills ~90% of the short side

  const truth: SynthTruth[] = [];
  const proj: { u: number; v: number }[] = [];
  for (const l of leds) {
    const px = l.x - D * cx, py = l.y - D * cy, pz = l.z - zc;
    const depth = -(px * cx + py * cy);
    const u = width / 2 + (f * (px * rx + py * ry)) / depth;
    const v = height / 2 - (f * pz) / depth;
    proj.push({ u, v });
    const facing = l.x * cx + l.y * cy > 0;
    const visible = facing && rand() >= occlusion && u > 2 && u < width - 2 && v > 2 && v < height - 2;
    truth.push({ i: l.i, u, v, visible });
  }

  const seq = calSequence(n);
  const R = Math.ceil(blur * 3);
  const frames: GrayImage[] = seq.map((fr) => {
    const mask = calFrameMask(fr, n);
    const data = new Float32Array(width * height).fill(10);
    for (let i = 0; i < n; i++) {
      if (!mask[i] || !truth[i]!.visible) continue;
      const { u, v } = proj[i]!;
      const x0 = Math.floor(u), y0 = Math.floor(v);
      for (let y = y0 - R; y <= y0 + R; y++) {
        for (let x = x0 - R; x <= x0 + R; x++) {
          const d2 = (x + 0.5 - u) ** 2 + (y + 0.5 - v) ** 2;
          data[y * width + x]! += 200 * Math.exp(-d2 / (2 * blur * blur));
        }
      }
    }
    for (let p = 0; p < data.length; p++) {
      let val = data[p]!;
      if (noise > 0) val += noise * gauss();
      data[p] = Math.min(255, Math.max(0, val));
    }
    return { width, height, data };
  });
  return { width, height, frames, truth };
}

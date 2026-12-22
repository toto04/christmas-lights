// Grayscale clips for the projection scene: a tiny file format, a host-provided loader, and a built-in placeholder.
//
// File format (what scripts/bad-apple.ts writes, gzipped on disk; the host gunzips before parseClip):
//   "XMV1"  u16 width  u16 height  f32 fps  u32 frames   (little-endian, 16 bytes)
//   then frames × height × width bytes, row-major from the top-left, sRGB-encoded gray.

import { srgbToLinear } from "../../color/util.ts";

export interface Clip {
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** Soundtrack that goes with the clip (SceneMedia.audio), set by the host when it has one. */
  audio?: string;
  /** Write frame k (0 ≤ k < frames) into out (width × height, linear 0..1, row 0 at the top). */
  render(k: number, out: Float32Array): void;
}

const MAGIC = "XMV1";
const HEADER = 16;

/** sRGB byte → linear. */
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => srgbToLinear(v / 255));

export function encodeClip(width: number, height: number, fps: number, pixels: Uint8Array): Uint8Array {
  const size = width * height;
  const frames = Math.floor(pixels.length / size);
  const out = new Uint8Array(HEADER + frames * size);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) out[i] = MAGIC.charCodeAt(i);
  dv.setUint16(4, width, true);
  dv.setUint16(6, height, true);
  dv.setFloat32(8, fps, true);
  dv.setUint32(12, frames, true);
  out.set(pixels.subarray(0, frames * size), HEADER);
  return out;
}

export function parseClip(bytes: Uint8Array): Clip {
  if (bytes.length < HEADER || String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) throw new Error("not an XMV1 clip");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint16(4, true), height = dv.getUint16(6, true);
  const fps = dv.getFloat32(8, true), frames = dv.getUint32(12, true);
  const size = width * height;
  if (!width || !height || !(fps > 0) || !frames) throw new Error("empty clip");
  if (bytes.length < HEADER + frames * size) throw new Error("truncated clip");
  const data = bytes.subarray(HEADER, HEADER + frames * size);
  return {
    width, height, fps, frames,
    render(k, out) {
      const base = k * size;
      for (let i = 0; i < size; i++) out[i] = LINEAR[data[base + i]!]!;
    },
  };
}

// ---------- host-provided source ----------

let loader: (() => Clip | null) | null = null;

/**
 * The host (server) registers how to load the clip; the scene calls it once per create(),
 * so the decoded frames only sit in memory while the scene is on.
 */
export function setClipLoader(load: (() => Clip | null) | null): void {
  loader = load;
}

export function loadClip(): Clip {
  try {
    const c = loader?.();
    if (c) return c;
  } catch (e) {
    console.error("bad-apple: clip failed to load, playing the placeholder:", e);
  }
  return placeholderClip();
}

// ---------- placeholder: a black apple bouncing on white, the whole frame flipping every few seconds ----------

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export function placeholderClip(): Clip {
  const width = 64, height = 48, fps = 30, frames = 30 * 24;
  return {
    width, height, fps, frames,
    render(k, out) {
      const t = k / fps;
      // apple centre bounces across the frame; squash on landing
      const cx = width / 2 + (width * 0.12) * Math.sin(t * 0.7);
      const hop = Math.abs(Math.sin(t * 2.2));
      const cy = height * 0.74 - hop * height * 0.36;
      const squash = 1 + 0.25 * (1 - smooth(0, 0.25, hop));
      const r = height * 0.3 * (1 - 0.15 * Math.sin(t * 0.4));
      const rx = r * squash, ry = r / squash;
      const spin = 0.3 * Math.sin(t * 1.3);
      // background flips every 6 s with a wipe that sweeps left to right; white first
      const phase = (t / 6 + 1) % 2;
      const wipeX = (phase % 1) < 0.15 ? ((phase % 1) / 0.15) * (width + 8) - 4 : Infinity;
      const behind = phase >= 1; // inverted on the right of the wipe, still showing the previous half
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
          const cs = Math.cos(spin), sn = Math.sin(spin);
          const ux = cs * dx - sn * dy, uy = sn * dx + cs * dy;
          // body: two overlapping lobes with a dimple at the top
          const lobe = Math.min(Math.hypot(ux - 0.28, uy * 1.05 + 0.02), Math.hypot(ux + 0.28, uy * 1.05 + 0.02)) - 0.78;
          const dimple = 0.18 - Math.hypot(ux, uy + 0.95);
          const body = Math.max(lobe, dimple);
          // stem and leaf
          const stem = Math.max(Math.abs(ux - 0.05 * (uy + 1)) - 0.06, Math.abs(uy + 1.12) - 0.25);
          const lx = ux - 0.38, ly = uy + 1.12;
          const leaf = Math.hypot(lx * 0.8 + ly * 0.6, (ly * 0.8 - lx * 0.6) * 2.2) - 0.3;
          const d = Math.min(body, stem, leaf) * ry; // in pixels, roughly
          const ink = 1 - smooth(-0.7, 0.7, d); // 1 inside the apple
          const inv = x + 0.5 < wipeX ? !behind : behind;
          const bg = inv ? 0 : 1;
          out[y * width + x] = bg + ((1 - bg) - bg) * ink;
        }
      }
    },
  };
}

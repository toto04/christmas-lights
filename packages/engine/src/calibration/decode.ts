// OWNER: T06a. Decode one view (the frames of calSequence, in order) into 2D LED detections.
// Method: per-pixel decoding (diff vs "off", Manchester pairs → bits → id, parity check), then group pixels by id → centroid.
import { calBits, calDataBits } from "./patterns.ts";

export interface GrayImage { width: number; height: number; data: Float32Array | Uint8ClampedArray } // luminance, row-major
export interface Detection { i: number; u: number; v: number; weight: number } // pixel coords (u right, v down), weight ~ confidence
export interface ViewDetections {
  width: number;
  height: number;
  points: Detection[];
  /** Which way is up, from the phone's sensors: a unit vector in the camera's frame (x right, y down, z forward). */
  up?: number[];
}

interface Group { xs: number[]; ys: number[]; ws: number[] }

function median(a: number[]): number {
  const s = [...a].sort((p, q) => p - q);
  return s[s.length >> 1]!;
}

/**
 * frames = calSequence(ledCount) images, in order (off, on, bit0, bit0 inverted, ...). Luminance is assumed in 0..255 units.
 * minContrast (on − off) defaults to 15% of the near-peak contrast of the frame (at least 6).
 */
export function decodeView(frames: GrayImage[], ledCount: number, opts?: { minContrast?: number; minPixels?: number }): ViewDetections {
  const nBits = calBits(ledCount);
  const dataBits = calDataBits(ledCount);
  if (frames.length !== 2 + 2 * nBits) throw new Error(`decodeView: expected ${2 + 2 * nBits} frames, got ${frames.length}`);
  const { width, height } = frames[0]!;
  const n = width * height;
  const off = frames[0]!.data, on = frames[1]!.data;
  const minPixels = opts?.minPixels ?? 3;

  let minContrast = opts?.minContrast;
  if (minContrast === undefined) {
    let max = 0;
    for (let p = 0; p < n; p++) max = Math.max(max, on[p]! - off[p]!);
    const bins = new Uint32Array(256);
    if (max > 0) for (let p = 0; p < n; p++) { const c = on[p]! - off[p]!; if (c > 0) bins[Math.min(255, (c / max * 255) | 0)]!++; }
    // near-peak = 99.9th percentile of positive contrast
    let total = 0;
    for (const b of bins) total += b;
    let acc = 0, peak = max;
    for (let b = 255; b >= 0; b--) { acc += bins[b]!; if (acc >= total * 0.001) { peak = ((b + 1) / 256) * max; break; } }
    minContrast = Math.max(6, 0.15 * peak);
  }
  const MARGIN_FRAC = 0.5; // every bit's pair difference must be at least this fraction of the contrast

  const groups = new Map<number, Group>();
  for (let p = 0; p < n; p++) {
    const contrast = on[p]! - off[p]!;
    if (contrast < minContrast) continue;
    const need = contrast * MARGIN_FRAC;
    let word = 0, minMargin = Infinity, ok = true;
    for (let b = 0; b < nBits; b++) {
      const d = frames[2 + 2 * b]!.data[p]! - frames[3 + 2 * b]!.data[p]!;
      const m = Math.abs(d);
      if (m < need) { ok = false; break; }
      if (m < minMargin) minMargin = m;
      if (d > 0) word |= 1 << b;
    }
    if (!ok) continue;
    let par = 0;
    for (let w = word; w; w &= w - 1) par ^= 1;
    if (par) continue;
    const id = word & ((1 << dataBits) - 1);
    if (id < 1 || id > ledCount) continue;
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { xs: [], ys: [], ws: [] }));
    g.xs.push(p % width); g.ys.push((p / width) | 0); g.ws.push(contrast * Math.min(minMargin, contrast));
  }

  const raw: { i: number; u: number; v: number; w: number }[] = [];
  let maxW = 0;
  for (const [id, g] of groups) {
    if (g.xs.length < minPixels) continue;
    // keep the densest cluster: drop pixels far from the median position
    const mx = median(g.xs), my = median(g.ys);
    const dist = g.xs.map((x, k) => Math.hypot(x - mx, g.ys[k]! - my));
    const R = Math.max(3, 3 * median(dist));
    let sw = 0, su = 0, sv = 0, cnt = 0;
    for (let k = 0; k < dist.length; k++) {
      if (dist[k]! > R) continue;
      const w = g.ws[k]!;
      sw += w; su += w * g.xs[k]!; sv += w * g.ys[k]!; cnt++;
    }
    if (cnt < minPixels || sw <= 0) continue;
    raw.push({ i: id - 1, u: su / sw + 0.5, v: sv / sw + 0.5, w: sw });
    maxW = Math.max(maxW, sw);
  }
  // u,v are pixel-centre coordinates where pixel (x,y) has its centre at (x+0.5, y+0.5)
  return { width, height, points: raw.map((r) => ({ i: r.i, u: r.u, v: r.v, weight: r.w / maxW })) };
}

/** Helper for the browser: RGBA ImageData-like → GrayImage (optionally downscaled by an integer factor, box filter). */
export function toGray(img: { width: number; height: number; data: Uint8ClampedArray }, downscale = 1): GrayImage {
  const f = Math.max(1, Math.floor(downscale));
  const w = Math.floor(img.width / f), h = Math.floor(img.height / f);
  const out = new Float32Array(w * h);
  const norm = 1 / (f * f);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = 0; dy < f; dy++) {
        let o = ((y * f + dy) * img.width + x * f) * 4;
        for (let dx = 0; dx < f; dx++, o += 4) s += 0.2126 * img.data[o]! + 0.7152 * img.data[o + 1]! + 0.0722 * img.data[o + 2]!;
      }
      out[y * w + x] = s * norm;
    }
  }
  return { width: w, height: h, data: out };
}

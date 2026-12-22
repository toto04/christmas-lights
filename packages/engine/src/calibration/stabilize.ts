// OWNER: S2. Undo hand shake: warp every calibration frame onto the "on" frame before decodeView.
//
// Patterns must not be correlated with each other (each lights a different half of the LEDs). But whatever is lit in any
// pattern is also lit in "on", so the blobs of each frame are a subset of the blobs of "on". We find them, vote for the
// shift (and small rotation) that puts most of a frame's blobs on "on" blobs, and refine by matching nearest blobs.
import type { GrayImage } from "./decode.ts";

/** Maps a frame onto the reference: p_ref = scale · R(angle) · (p − centre) + centre + (dx, dy). */
export interface FrameMotion {
  dx: number;
  dy: number;
  /** Radians. */
  angle: number;
  scale: number;
  /** False if the frame could not be matched with "on". */
  ok: boolean;
}

export interface Stabilized {
  /** Warped onto frame 1; pixels that came from outside the source are 0. */
  frames: GrayImage[];
  motion: FrameMotion[];
  /** Largest shift of the image centre, in pixels. */
  maxShift: number;
  /** False if the movement was too large to trust: some frame is unmatched or the shift is huge. */
  ok: boolean;
  problem?: "moved" | "few-leds";
}

export interface Blobs { x: number[]; y: number[] }
/** Buckets of reference blobs, for neighbour queries. */
export interface Grid { cell: number; cols: number; rows: number; items: number[][]; blobs: Blobs }

const MIN_BLOBS = 10;
const MAX_BLOBS = 2000;
/** Search radius around the previous frame's shift, and largest believable shift, as fractions of the longer side. */
const SEARCH = 0.05;
const MAX_SHIFT = 0.1;
const DEG = Math.PI / 180;
const still = (ok = true): FrameMotion => ({ dx: 0, dy: 0, angle: 0, scale: 1, ok });

/** frames = calSequence order; frames[1] ("on") is the reference. */
export function stabilize(frames: GrayImage[]): Stabilized {
  const ref = frames[1];
  const { width, height } = ref;
  if (frames.some((f) => f.width !== width || f.height !== height)) throw new Error("The picture size changed during the capture (was the phone rotated?).");
  const long = Math.max(width, height);
  const threshold = blobThreshold(ref);
  const onBlobs = findBlobs(ref, threshold);
  if (onBlobs.x.length < MIN_BLOBS) return { frames, motion: frames.map(() => still(false)), maxShift: 0, ok: false, problem: "few-leds" };
  const radius = Math.max(12, SEARCH * long);
  const grid = makeGrid(onBlobs, width, height, 16);

  const motion: FrameMotion[] = frames.map(() => still());
  let previous = still();
  // In capture order, each search starting where the last frame was. Frame 0 ("off") is right next to the reference.
  for (let f = 2; f < frames.length; f++) {
    const blobs = findBlobs(frames[f], threshold);
    let m = register(blobs, grid, width, height, previous, radius);
    if (!m.ok) m = register(blobs, grid, width, height, still(), 2.5 * radius);
    motion[f] = m;
    if (m.ok) previous = m;
  }
  // "off" only shows room lights, if any; they can be matched when there are enough of them.
  const off = register(findBlobs(frames[0], threshold), grid, width, height, still(), radius);
  if (off.ok) motion[0] = off;

  const maxShift = Math.max(...motion.map((m) => Math.hypot(m.dx, m.dy)));
  const ok = motion.every((m) => m.ok) && maxShift <= MAX_SHIFT * long;
  return {
    frames: frames.map((fr, f) => (f === 1 || !motion[f].ok ? fr : warp(fr, motion[f]))),
    motion, maxShift, ok, problem: ok ? undefined : "moved",
  };
}

/** Median of a sparse sample: the room, not the LEDs. */
function background(g: GrayImage): number {
  const s: number[] = [];
  for (let p = 0; p < g.data.length; p += 97) s.push(g.data[p]);
  return s.sort((a, b) => a - b)[s.length >> 1];
}

function blobThreshold(on: GrayImage): number {
  const bg = background(on), bins = new Uint32Array(256);
  for (let p = 0; p < on.data.length; p++) bins[Math.max(0, Math.min(255, (on.data[p] - bg) | 0))]++;
  let peak = 255;
  for (let acc = 0; peak > 0; peak--) if ((acc += bins[peak]) >= on.data.length * 0.0003) break;
  return Math.max(12, 0.25 * peak);
}

/** Local maxima of the 3x3-smoothed image above the background, with sub-pixel centroids. */
function findBlobs(g: GrayImage, threshold: number): Blobs {
  const { width: w, height: h, data } = g;
  const floor = background(g) + threshold;
  const smooth = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let p = y * w + 1; p < y * w + w - 1; p++) {
      smooth[p] = (data[p - w - 1] + data[p - w] + data[p - w + 1] + data[p - 1] + data[p] + data[p + 1] + data[p + w - 1] + data[p + w] + data[p + w + 1]) / 9;
    }
  }
  const found: { x: number; y: number; v: number }[] = [];
  const R = 3;
  for (let y = R; y < h - R; y++) {
    for (let x = R; x < w - R; x++) {
      const p = y * w + x, v = smooth[p];
      if (v < floor - 0.3 * threshold) continue; // smoothing lowers the peaks
      // strictly greater than the neighbours before it, at least equal to those after: one maximum per plateau
      let top = true;
      for (let dy = -2; dy <= 2 && top; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const q = smooth[p + dy * w + dx];
          if (dy < 0 || (dy === 0 && dx < 0) ? q >= v : q > v) { top = false; break; }
        }
      }
      if (!top) continue;
      let sw = 0, sx = 0, sy = 0;
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          const c = data[p + dy * w + dx] - (floor - threshold / 2);
          if (c <= 0) continue;
          sw += c; sx += c * dx; sy += c * dy;
        }
      }
      if (sw > 0) found.push({ x: x + sx / sw, y: y + sy / sw, v });
    }
  }
  if (found.length > MAX_BLOBS) found.sort((a, b) => b.v - a.v).length = MAX_BLOBS;
  return { x: found.map((b) => b.x), y: found.map((b) => b.y) };
}

export function makeGrid(blobs: Blobs, width: number, height: number, cell: number): Grid {
  const cols = Math.ceil(width / cell), rows = Math.ceil(height / cell);
  const items: number[][] = Array.from({ length: cols * rows }, () => []);
  blobs.x.forEach((x, i) => items[Math.min(rows - 1, (blobs.y[i] / cell) | 0) * cols + Math.min(cols - 1, (x / cell) | 0)].push(i));
  return { cell, cols, rows, items, blobs };
}

export function near(g: Grid, x: number, y: number, r: number, each: (i: number) => void): void {
  const x0 = Math.max(0, Math.floor((x - r) / g.cell)), x1 = Math.min(g.cols - 1, Math.floor((x + r) / g.cell));
  const y0 = Math.max(0, Math.floor((y - r) / g.cell)), y1 = Math.min(g.rows - 1, Math.floor((y + r) / g.cell));
  for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) for (const i of g.items[cy * g.cols + cx]) each(i);
}

export function register(blobs: Blobs, grid: Grid, width: number, height: number, from: FrameMotion, radius: number): FrameMotion {
  const n = blobs.x.length;
  if (n < MIN_BLOBS) return still(false);
  const cx = width / 2, cy = height / 2;

  // 1. Vote for a translation, for a few rotations around the starting one.
  const BIN = 4, half = Math.ceil(radius / BIN), side = 2 * half + 1;
  const votes = new Uint16Array(side * side);
  const step = Math.max(1, Math.floor(n / 250));
  let best = 0, m: FrameMotion = { ...from };
  for (let a = -3; a <= 3; a++) {
    const angle = from.angle + a * 0.75 * DEG;
    const c = Math.cos(angle) * from.scale, s = Math.sin(angle) * from.scale;
    votes.fill(0);
    for (let i = 0; i < n; i += step) {
      const x = blobs.x[i] - cx, y = blobs.y[i] - cy;
      const px = c * x - s * y + cx, py = s * x + c * y + cy;
      near(grid, px + from.dx, py + from.dy, radius, (j) => {
        const u = Math.round((grid.blobs.x[j] - px - from.dx) / BIN) + half, v = Math.round((grid.blobs.y[j] - py - from.dy) / BIN) + half;
        if (u >= 0 && v >= 0 && u < side && v < side) votes[v * side + u]++;
      });
    }
    for (let v = 1; v < side - 1; v++) {
      for (let u = 1; u < side - 1; u++) {
        const p = v * side + u;
        const sum = votes[p - side - 1] + votes[p - side] + votes[p - side + 1] + votes[p - 1] + votes[p] + votes[p + 1] + votes[p + side - 1] + votes[p + side] + votes[p + side + 1];
        if (sum > best) {
          best = sum;
          m = { dx: from.dx + (u - half) * BIN, dy: from.dy + (v - half) * BIN, angle, scale: from.scale, ok: false };
        }
      }
    }
  }

  // 2. Match each blob to the nearest reference blob and refit the similarity transform, with a shrinking gate.
  let matched = 0;
  for (const gate of [9, 6, 4, 2.5, 2, 2]) {
    const c = Math.cos(m.angle) * m.scale, s = Math.sin(m.angle) * m.scale;
    const pairs: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = blobs.x[i] - cx, y = blobs.y[i] - cy;
      const px = c * x - s * y + cx + m.dx, py = s * x + c * y + cy + m.dy;
      let d = gate * gate, hit = -1;
      near(grid, px, py, gate, (j) => {
        const e = (grid.blobs.x[j] - px) ** 2 + (grid.blobs.y[j] - py) ** 2;
        if (e < d) { d = e; hit = j; }
      });
      if (hit >= 0) pairs.push(x, y, grid.blobs.x[hit] - cx, grid.blobs.y[hit] - cy);
    }
    matched = pairs.length / 4;
    if (matched < 4) return still(false);
    let ax = 0, ay = 0, bx = 0, by = 0;
    for (let k = 0; k < pairs.length; k += 4) { ax += pairs[k]; ay += pairs[k + 1]; bx += pairs[k + 2]; by += pairs[k + 3]; }
    ax /= matched; ay /= matched; bx /= matched; by /= matched;
    let dot = 0, cross = 0, norm = 0;
    for (let k = 0; k < pairs.length; k += 4) {
      const x = pairs[k] - ax, y = pairs[k + 1] - ay, u = pairs[k + 2] - bx, v = pairs[k + 3] - by;
      dot += x * u + y * v; cross += x * v - y * u; norm += x * x + y * y;
    }
    if (norm <= 0) return still(false);
    // Stepping closer or further changes the size a little; more than that is a bad fit.
    const angle = Math.atan2(cross, dot), scale = Math.max(0.95, Math.min(1.05, Math.hypot(dot, cross) / norm));
    const co = Math.cos(angle) * scale, si = Math.sin(angle) * scale;
    m = { dx: bx - (co * ax - si * ay), dy: by - (si * ax + co * ay), angle, scale, ok: false };
  }
  m.ok = matched >= Math.max(8, 0.4 * n);
  return m;
}

/** Bilinear resampling of a frame into the reference's coordinates. */
function warp(g: GrayImage, m: FrameMotion): GrayImage {
  const { width: w, height: h, data } = g;
  const out = new Uint8ClampedArray(w * h); // bytes: a phone holds 24 of these at once
  const c = Math.cos(m.angle) / m.scale, s = Math.sin(m.angle) / m.scale;
  const cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) {
    // pixel indices and blob coordinates share one origin here, so the centre needs no half-pixel offset
    let sx = c * (-cx - m.dx) + s * (y - cy - m.dy) + cx;
    let sy = -s * (-cx - m.dx) + c * (y - cy - m.dy) + cy;
    for (let x = 0; x < w; x++, sx += c, sy -= s) {
      if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) continue;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, p = y0 * w + x0;
      const top = data[p] + (data[p + 1] - data[p]) * fx, bottom = data[p + w] + (data[p + w + 1] - data[p + w]) * fx;
      out[y * w + x] = top + (bottom - top) * fy;
    }
  }
  return { width: w, height: h, data: out };
}

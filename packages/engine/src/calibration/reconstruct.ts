// OWNER: T06b. 2D detections from views around the tree → 3D Coords.
import type { Coords, Led } from "../types.ts";
import type { ViewDetections } from "./decode.ts";

/** angleDeg: where the camera stood, 0/90/180/270 walking counter-clockwise around the tree (seen from above). Camera roughly level, same distance. */
export interface ViewInput { angleDeg: number; det: ViewDetections }

/**
 * Orthographic-ish reconstruction (Matt Parker style), with per-view scale/offset alignment via shared z,
 * opposite-view averaging, interpolation of missing LEDs along the index within each strand, outlier fixing,
 * and GIFT normalisation (base centre at origin, x/y in [-1,1], z proportional).
 *
 * Convention (matches synth.ts): the camera of a view at angle θ sits at world direction (cos θ, sin θ) looking at
 * the trunk; image u (right) is the world direction (-sin θ, cos θ). So views 0/180 see ±y and 90/270 see ∓x.
 * Image v points down, so height = -v.
 */
export function reconstruct(views: ViewInput[], strands: number[]): Coords {
  const n = strands.reduce((a, b) => a + b, 0);

  // Per view: LED index -> (u, h)
  const vs = views.map((v) => {
    const deg = ((Math.round(v.angleDeg / 90) % 4) + 4) % 4 * 90;
    const pts = new Map<number, { u: number; h: number }>();
    for (const p of v.det.points) if (p.i >= 0 && p.i < n) pts.set(p.i, { u: p.u, h: -p.v });
    return { axis: deg % 180 === 0 ? "y" : "x", sign: deg === 0 || deg === 270 ? 1 : -1, pts } as const;
  });

  // 1. Align scale/offset of h (and scale of u) to a common frame, starting from the best-populated view.
  const order = vs.map((_, k) => k).sort((a, b) => vs[b].pts.size - vs[a].pts.size);
  const refH = new Map<number, number>(); // mean aligned h of already aligned views
  const refCount = new Map<number, number>();
  const addRef = (k: number) => {
    for (const [i, p] of vs[k].pts) {
      const c = refCount.get(i) ?? 0;
      refH.set(i, ((refH.get(i) ?? 0) * c + p.h) / (c + 1));
      refCount.set(i, c + 1);
    }
  };
  for (const k of order) {
    if (refCount.size > 0) {
      const xs: number[] = [], ys: number[] = [];
      for (const [i, p] of vs[k].pts) {
        const r = refH.get(i);
        if (r !== undefined) { xs.push(p.h); ys.push(r); }
      }
      const [a, b] = xs.length >= 2 ? linFit(xs, ys) : [1, 0];
      for (const p of vs[k].pts.values()) { p.h = a * p.h + b; p.u *= a; }
    }
    addRef(k);
  }

  // 2. Horizontal offsets: centre each view on its median u, then refine opposite pairs on shared LEDs.
  const off = vs.map((v) => median([...v.pts.values()].map((p) => p.u)));
  for (let a = 0; a < vs.length; a++) {
    for (let b = a + 1; b < vs.length; b++) {
      if (vs[a].axis !== vs[b].axis || vs[a].sign === vs[b].sign) continue;
      let sum = 0, cnt = 0;
      for (const [i, p] of vs[a].pts) {
        const q = vs[b].pts.get(i);
        if (q) { sum += p.u + q.u; cnt++; }
      }
      if (cnt < 3) continue;
      const d = (sum / cnt - (off[a] + off[b])) / 2; // u_a + u_b should equal o_a + o_b
      off[a] += d;
      off[b] += d;
    }
  }

  // 3. Combine into x, y, z (NaN = unknown).
  const X = new Float64Array(n).fill(NaN), Y = new Float64Array(n).fill(NaN), Z = new Float64Array(n).fill(NaN);
  const conf = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sx = 0, nx = 0, sy = 0, ny = 0, sz = 0, nz = 0;
    vs.forEach((v, k) => {
      const p = v.pts.get(i);
      if (!p) return;
      const c = v.sign * (p.u - off[k]);
      if (v.axis === "x") { sx += c; nx++; } else { sy += c; ny++; }
      sz += p.h; nz++;
    });
    if (nx) X[i] = sx / nx;
    if (ny) Y[i] = sy / ny;
    if (nz) Z[i] = sz / nz;
  }

  // 4. Outliers: far from every index neighbour (within the strand) → drop.
  const starts: number[] = [];
  { let s = 0; for (const len of strands) { starts.push(s); s += len; } }
  const full = (i: number) => !Number.isNaN(X[i]) && !Number.isNaN(Y[i]) && !Number.isNaN(Z[i]);
  const dist = (i: number, j: number) => Math.hypot(X[i] - X[j], Y[i] - Y[j], Z[i] - Z[j]);
  const nd: number[] = [];
  strands.forEach((len, s) => {
    for (let i = starts[s]; i < starts[s] + len - 1; i++) if (full(i) && full(i + 1)) nd.push(dist(i, i + 1));
  });
  const med = median(nd);
  if (med > 0) {
    const drop: number[] = [];
    strands.forEach((len, s) => {
      const lo = starts[s], hi = lo + len - 1;
      for (let i = lo; i <= hi; i++) {
        if (!full(i)) continue;
        const ds: number[] = [];
        if (i > lo && full(i - 1)) ds.push(dist(i, i - 1));
        if (i < hi && full(i + 1)) ds.push(dist(i, i + 1));
        if (ds.length && ds.every((d) => d > 4 * med)) drop.push(i);
      }
    });
    for (const i of drop) { X[i] = Y[i] = Z[i] = NaN; }
  }

  // 5. Interpolate missing coordinates along the index within each strand.
  const wasObserved = new Uint8Array(n);
  for (let i = 0; i < n; i++) wasObserved[i] = full(i) ? 1 : 0;
  for (const arr of [X, Y, Z]) strands.forEach((len, s) => fillStrand(arr, starts[s], len));
  for (let i = 0; i < n; i++) conf[i] = wasObserved[i] ? 1 : 0.2;

  // 6. GIFT normalisation.
  const pts = Array.from({ length: n }, (_, i) => ({ x: X[i], y: Y[i], z: Z[i] }));
  normalizeGift(pts);
  const leds: Led[] = pts.map((p, i) => ({ i, x: p.x, y: p.y, z: p.z, confidence: conf[i], interpolated: !wasObserved[i] }));
  return { version: 1, created: new Date().toISOString(), led_count: n, convention: "gift-normalized", strands: [...strands], leds };
}

/** In place: base centre (median x/y of the lowest 10%) to origin, z ≥ 0, scale so max(|x|,|y|) = 1. */
export function normalizeGift(pts: { x: number; y: number; z: number }[]): void {
  if (!pts.length) return;
  const sorted = [...pts].sort((a, b) => a.z - b.z);
  const base = sorted.slice(0, Math.max(1, Math.ceil(pts.length * 0.1)));
  const cx = median(base.map((p) => p.x)), cy = median(base.map((p) => p.y));
  const z0 = sorted[0].z;
  let m = 0;
  for (const p of pts) { p.x -= cx; p.y -= cy; p.z -= z0; m = Math.max(m, Math.abs(p.x), Math.abs(p.y)); }
  const k = m > 0 ? 1 / m : 1;
  for (const p of pts) { p.x *= k; p.y *= k; p.z *= k; }
}

function fillStrand(a: Float64Array, start: number, len: number) {
  const known: number[] = [];
  for (let i = start; i < start + len; i++) if (!Number.isNaN(a[i])) known.push(i);
  if (known.length === len) return;
  if (known.length === 0) { a.fill(0, start, start + len); return; }
  if (known.length === 1) { a.fill(a[known[0]], start, start + len); return; }
  for (let i = start; i < start + len; i++) {
    if (!Number.isNaN(a[i])) continue;
    // nearest known on each side; extrapolate from the nearest two at the ends
    let k = known.findIndex((j) => j > i);
    let p: number, q: number;
    if (k === -1) { p = known[known.length - 2]; q = known[known.length - 1]; }
    else if (k === 0) { p = known[0]; q = known[1]; }
    else { p = known[k - 1]; q = known[k]; }
    a[i] = a[p] + ((a[q] - a[p]) * (i - p)) / (q - p);
  }
}

/** y ≈ a·x + b */
function linFit(xs: number[], ys: number[]): [number, number] {
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const a = sxx > 1e-12 ? sxy / sxx : 1;
  return [a, my - a * mx];
}

function median(v: number[]): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

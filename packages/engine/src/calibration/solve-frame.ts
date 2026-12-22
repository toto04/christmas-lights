// OWNER: S1. From an arbitrary SfM frame to the GIFT frame: find the vertical and the trunk, then scale. Plus strand clean-up.
import { type Model, cameraCentre, registeredViews } from "./solve-ba.ts";
import { cameraForward, cameraRight, cameraUp } from "./solve-pose.ts";
import { cross, dot, median, mulTVec, mulVec, normalize, smallestEigenvector, solveSPD } from "./solve-math.ts";

const DEG = Math.PI / 180;
// How far each cue is typically from the truth.
const ROLL_SIGMA = 6 * DEG; // image "right" vs horizontal
const PITCH_SIGMA = 12 * DEG; // viewing direction vs horizontal: people look up and down at the tree
const SENSOR_SIGMA = 1 * DEG; // the phones' idea of up, averaged over the views
const HEIGHT_SIGMA = 0.15; // camera height spread, relative to the distance between cameras and tree
/** The LEDs of a whole tree are worth about this many independent measurements of its axis (bumps are correlated). */
const SURFACE_SAMPLES = 60;
/** Trees taper: change of radius per unit of height, and how much that varies. Only matters when little of the tree is seen. */
const TAPER = -0.35;
const TAPER_SIGMA = 0.15;

export interface Upright {
  /** Rows = the x, y, z axes of the upright frame in SfM coordinates. */
  A: number[];
  /** Point on the trunk axis, in upright coordinates (x, y only). */
  cx: number;
  cy: number;
  /** LEDs placed by only two views that lie away from the rest of the tree: wrong ids, most likely. */
  stray: number[];
}

/**
 * Vertical = the direction that best agrees with: camera "right" vectors are horizontal, viewing directions roughly so,
 * camera positions span a horizontal plane, and the LEDs form a surface of revolution (radius a quadratic in height)
 * around the trunk. The camera cues alone leave ~2° of error with sloppy handheld shots; a regular tree brings that down
 * to ~0.1°. A very lopsided one stays a few degrees off, unless the phone's sensors say which way is up (`ups`, per view
 * in the camera's frame), which then outweighs the rest.
 */
export function findUpright(m: Model, ups?: (number[] | undefined)[]): Upright | null {
  const views = registeredViews(m), P: number[][] = [], ids: number[] = [];
  for (let i = 0; i < m.has.length; i++) {
    if (!m.has[i]) continue;
    ids.push(i);
    P.push([m.X[3 * i], m.X[3 * i + 1], m.X[3 * i + 2]]);
  }
  if (P.length < 10 || !views.length) return null;
  const mid = [0, 1, 2].map((c) => median(P.map((p) => p[c])));

  // 1. Camera cues → information matrix over directions; the vertical is its smallest eigenvector.
  const poses = views.map((k) => m.poses[k]!);
  const centres = poses.map(cameraCentre);
  const mc = [0, 1, 2].map((c) => median(centres.map((p) => p[c])));
  const dist = median(centres.map((p) => Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]))) || 1;
  const cues = poses.flatMap((p, k) => [
    { v: cameraRight(p), s: ROLL_SIGMA },
    { v: cameraForward(p), s: PITCH_SIGMA },
    { v: [0, 1, 2].map((c) => (centres[k][c] - mc[c]) / dist), s: HEIGHT_SIGMA },
  ]);
  let up = normalize([0, 1, 2].map((c) => median(poses.map((p) => cameraUp(p)[c]))));
  let M: number[] = [];
  for (let it = 0; it < 6; it++) {
    M = new Array<number>(9).fill(0);
    for (const { v, s } of cues) {
      const r = dot(v, up) / s;
      const w = 1 / (s * s * (1 + (r * r) / 9)); // Cauchy: a phone held sideways must not count
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[3 * a + b] += w * v[a] * v[b];
    }
    // A single direction of views leaves the tilt towards the tree to the median camera "up".
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[3 * a + b] += ((a === b ? 1 : 0) - up[a] * up[b]) / (15 * DEG) ** 2;
    const e = smallestEigenvector(M, 3);
    if (!e) return null;
    up = dot(e, up) < 0 ? e.map((v) => -v) : e;
  }

  const sensed = sensorUp(m, ups);
  if (sensed) {
    up = sensed;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[3 * a + b] += ((a === b ? 1 : 0) - up[a] * up[b]) / SENSOR_SIGMA ** 2;
  }

  // 2. Refine with the tree. The fit measures radii horizontally, so repeat it in the improved frame.
  // Where the cameras are, on average, as seen from the LEDs: ~0 if they surround the tree, ~1 if they all stand on one side.
  const towards = [0, 1, 2].map((c) => centres.reduce((s, q) => s + normalize([q[0] - mid[0], q[1] - mid[1], q[2] - mid[2]])[c], 0) / centres.length);
  let axis = up, onAxis = mid, off: number[] = [];
  for (let it = 0; it < 3; it++) {
    const fit = fitTrunk(P, axis, up, M, towards);
    if (!fit) { axis = up; onAxis = mid; off = []; break; } // too little of the tree seen: cameras and medians only
    ({ axis, onAxis, off } = fit);
  }
  const A = basis(axis), c = mulVec(A, onAxis);
  // Off the surface, or on its own well above or below everything else.
  const h = P.map((p) => dot(axis, p)), sorted = Float64Array.from(h).sort(), last = sorted.length - 1;
  const margin = 0.06 * (sorted[last - 3] - sorted[3]);
  const stray = ids.filter((i, q) => viewsOf(m, i) === 2 && (off[q] > 6 || h[q] < sorted[3] - margin || h[q] > sorted[last - 3] + margin));
  return { A, cx: c[0], cy: c[1], stray };
}

/** The vertical according to the phone's sensors, if at least three views have it and they agree. */
function sensorUp(m: Model, ups?: (number[] | undefined)[]): number[] | null {
  const all = registeredViews(m).flatMap((k) => (ups?.[k] ? [normalize(mulTVec(m.poses[k]!.R, ups[k]))] : []));
  if (all.length < 3) return null;
  const mid = normalize([0, 1, 2].map((c) => median(all.map((v) => v[c]))));
  return median(all.map((v) => Math.acos(Math.min(1, dot(v, mid))))) < 6 * DEG ? mid : null;
}

/** Right-handed orthonormal rows x, y, z. */
function basis(z: number[]): number[] {
  const x = normalize(cross(Math.abs(z[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], z));
  return [...x, ...cross(z, x), ...z];
}

/**
 * Robust fit of a surface of revolution to the points P, starting from (and measuring heights along) `z`:
 * axis (cx + sx h, cy + sy h), radius a + b h + c h². The prior says the axis is `up`, with information matrix M.
 * off = distance of each point from the surface, relative to the typical (robust sigma).
 */
function fitTrunk(P: number[][], z: number[], up: number[], M: number[], towards: number[]): { axis: number[]; onAxis: number[]; off: number[] } | null {
  const A = basis(z), ax = A.slice(0, 3), ay = A.slice(3, 6);
  const I = [dot(ax, mulVec(M, ax)), dot(ax, mulVec(M, ay)), dot(ay, mulVec(M, ay))];
  const px = dot(ax, up) / dot(z, up), py = dot(ay, up) / dot(z, up); // slope of the prior in this frame

  const Q = P.map((p) => mulVec(A, p));
  const h0 = median(Q.map((q) => q[2]));
  let x0 = median(Q.map((q) => q[0])), y0 = median(Q.map((q) => q[1]));
  const span = median(Q.map((q) => Math.abs(q[2] - h0))) * 2 || 1;
  const radius = median(Q.map((q) => Math.hypot(q[0] - x0, q[1] - y0)));
  // Seen from one side only, the LEDs are a shell facing the cameras; without this the fit can turn it inside out.
  const side = Math.hypot(dot(ax, towards), dot(ay, towards));
  x0 -= radius * side * dot(ax, towards);
  y0 -= radius * side * dot(ay, towards);
  const th = [x0, y0, 0, 0, radius, TAPER * span, 0];
  let off: number[] = [];
  for (let it = 0; it < 20; it++) {
    const [cx, cy, sx, sy, a, b, c] = th;
    const rows = Q.map((q) => {
      const h = q[2] - h0, dx = q[0] - cx - sx * h, dy = q[1] - cy - sy * h, r = Math.hypot(dx, dy) || 1e-9, hn = h / span;
      return { h, hn, r: r - (a + b * hn + c * hn * hn), nx: dx / r, ny: dy / r };
    });
    const s = Math.max(1e-6, 1.48 * median(rows.map((q) => Math.abs(q.r))));
    off = rows.map((q) => Math.abs(q.r) / s);
    const info = Math.min(1, SURFACE_SAMPLES / rows.length) / (s * s);
    const N = new Float64Array(49), g = new Float64Array(7);
    for (const q of rows) {
      const w = info / (1 + (q.r / (2 * s)) ** 2);
      const J = [-q.nx, -q.ny, -q.nx * q.h, -q.ny * q.h, -1, -q.hn, -q.hn * q.hn];
      for (let i = 0; i < 7; i++) {
        g[i] -= w * J[i] * q.r;
        for (let j = 0; j <= i; j++) N[7 * i + j] += w * J[i] * J[j];
      }
    }
    g[2] -= I[0] * (sx - px) + I[1] * (sy - py);
    g[3] -= I[1] * (sx - px) + I[2] * (sy - py);
    N[7 * 2 + 2] += I[0]; N[7 * 3 + 2] += I[1]; N[7 * 3 + 3] += I[2];
    const wt = 1 / (span * TAPER_SIGMA) ** 2;
    g[5] -= wt * (b - TAPER * span);
    N[7 * 5 + 5] += wt;
    for (let i = 0; i < 7; i++) N[8 * i] *= 1 + 1e-6;
    if (!solveSPD(N, g, 7)) return null;
    for (let i = 0; i < 7; i++) th[i] += g[i];
    if (Math.hypot(g[0], g[1]) < 1e-5 * span && Math.hypot(g[2], g[3]) < 1e-5) break;
  }
  if (!th.every(Number.isFinite) || Math.hypot(th[0] - x0, th[1] - y0) > 2 * radius || Math.hypot(th[2], th[3]) > 0.6) return null;
  const toWorld = (v: number[]) => [0, 1, 2].map((c) => v[0] * A[c] + v[1] * A[3 + c] + v[2] * A[6 + c]);
  return { axis: normalize(toWorld([th[2], th[3], 1])), onAxis: toWorld([th[0], th[1], h0]), off };
}

/** How many views agree on LED i. */
export function viewsOf(m: Model, i: number): number {
  let c = 0;
  for (let k = 0; k < m.poses.length; k++) c += m.inlier[k * m.has.length + i];
  return c;
}

/** Drop triangulated LEDs that are further from most strand neighbours than the strip can reach (wrong ids that slipped through). */
export function dropStrandOutliers(m: Model, strands: number[]): void {
  const d = (i: number, j: number) => Math.hypot(m.X[3 * i] - m.X[3 * j], m.X[3 * i + 1] - m.X[3 * j + 1], m.X[3 * i + 2] - m.X[3 * j + 2]);
  const gaps: number[] = [];
  forStrands(strands, (lo, hi) => { for (let i = lo; i + 1 < hi; i++) if (m.has[i] && m.has[i + 1]) gaps.push(d(i, i + 1)); });
  if (gaps.length < 5) return;
  gaps.sort((a, b) => a - b);
  const pitch = gaps[Math.floor(gaps.length * 0.75)];
  for (let pass = 0; pass < 2; pass++) {
    const drop: number[] = [];
    forStrands(strands, (lo, hi) => {
      const known: number[] = [];
      for (let i = lo; i < hi; i++) if (m.has[i]) known.push(i);
      known.forEach((i, a) => {
        let near = 0, far = 0;
        for (let b = Math.max(0, a - 3); b <= Math.min(known.length - 1, a + 3); b++) {
          if (b === a) continue;
          if (d(i, known[b]) > pitch * (1 + 1.3 * Math.abs(i - known[b]))) far++; else near++;
        }
        if (far > near) drop.push(i);
      });
    });
    for (const i of drop) m.has[i] = 0;
    if (!drop.length) break;
  }

  // An LED placed by only two views can slide along the line of sight unnoticed: it must also sit where its neighbours say.
  const offs = new Float64Array(m.has.length).fill(NaN);
  forStrands(strands, (lo, hi) => {
    let a = -1, i = -1; // the two previous measured LEDs
    for (let b = lo; b < hi; b++) {
      if (!m.has[b]) continue;
      if (a >= 0 && b - a <= 6) {
        const s = (i - a) / (b - a);
        offs[i] = Math.hypot(...[0, 1, 2].map((c) => m.X[3 * a + c] * (1 - s) + m.X[3 * b + c] * s - m.X[3 * i + c]));
      }
      a = i;
      i = b;
    }
  });
  const typical = median([...offs].filter((v) => !Number.isNaN(v)));
  for (let i = 0; i < offs.length; i++) {
    if (viewsOf(m, i) === 2 && offs[i] > Math.max(4 * typical, 0.4 * pitch)) m.has[i] = 0;
  }
}

/** Calls fn(first, end) for every strand (end exclusive). */
export function forStrands(strands: number[], fn: (lo: number, hi: number) => void): void {
  let lo = 0;
  for (const len of strands) { fn(lo, lo + len); lo += len; }
}

/** How many LEDs beyond the last measured one a strand's winding is continued before it is held in place. */
const MAX_EXTRAPOLATION = 40;

/**
 * Fill the LEDs with has = 0, in the upright frame (trunk = z axis; P is interleaved xyz). Strands are wound around the
 * tree, so gaps are bridged in cylindrical coordinates: radius and height linear, angle along the strand's local
 * winding. Strand ends continue the winding for a while. Strands are independent. An LED seen by a single camera is moved onto
 * its viewing ray (rayOf) if that passes within one LED pitch.
 * Returns the distance (in LEDs) to the nearest measured neighbour, 0 for measured ones, Infinity if the strand has none.
 */
export function fillGaps(P: Float64Array, has: Uint8Array, strands: number[], rayOf: (i: number) => { C: number[]; d: number[] } | null): Float64Array {
  const n = has.length, gap = new Float64Array(n);
  let zMin = Infinity, zMax = -Infinity, rMax = 0, zMid = 0;
  const steps: number[] = [], zs: number[] = [];
  const R = new Float64Array(n), T = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    if (!has[i]) continue;
    R[i] = Math.hypot(P[3 * i], P[3 * i + 1]);
    T[i] = Math.atan2(P[3 * i + 1], P[3 * i]);
    zMin = Math.min(zMin, P[3 * i + 2]);
    zMax = Math.max(zMax, P[3 * i + 2]);
    rMax = Math.max(rMax, R[i]);
    zs.push(P[3 * i + 2]);
    if (i > 0 && has[i - 1]) steps.push(Math.hypot(P[3 * i] - P[3 * i - 3], P[3 * i + 1] - P[3 * i - 2], P[3 * i + 2] - P[3 * i - 1]));
  }
  zMid = median(zs);
  const pitch = median(steps), slack = 0.1 * (zMax - zMin);
  const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

  forStrands(strands, (lo, hi) => {
    const known: number[] = [];
    for (let i = lo; i < hi; i++) if (has[i]) known.push(i);
    if (!known.length) {
      for (let i = lo; i < hi; i++) { P[3 * i] = P[3 * i + 1] = 0; P[3 * i + 2] = zMid; gap[i] = Infinity; }
      return;
    }
    const line = (rows: number[][]) => {
      const mean = [0, 1, 2, 3].map((c) => rows.reduce((s, r) => s + r[c], 0) / rows.length);
      const sxx = rows.reduce((s, r) => s + (r[0] - mean[0]) ** 2, 0) || 1;
      const slope = [1, 2, 3].map((c) => rows.reduce((s, r) => s + (r[0] - mean[0]) * (r[c] - mean[c]), 0) / sxx);
      return { slope, start: slope.map((v, c) => mean[c + 1] - v * mean[0]) };
    };
    // The strand as a whole, for where too little is known locally.
    const whole = line(known.map((i) => [i, 0, R[i], P[3 * i + 2]])).slope;
    whole[0] = median(known.flatMap((i, a) => (a > 0 && i - known[a - 1] <= 8 ? [wrap(T[i] - T[known[a - 1]]) / (i - known[a - 1])] : [])));
    // Straight-line trend of (angle, radius, height) over up to 20 closely spaced measured LEDs, from known[at] in direction dir.
    const trend = (at: number, dir: number) => {
      const rows: number[][] = [];
      let th = T[known[at]];
      for (let a = at; a >= 0 && a < known.length && rows.length < 20; a += dir) {
        if (a !== at && Math.abs(known[a] - known[a - dir]) > 8) break;
        th += wrap(T[known[a]] - th);
        rows.push([known[a] - known[at], th, R[known[a]], P[3 * known[a] + 2]]);
      }
      if (rows.length < 6) return { slope: whole, start: rows[0].slice(1), count: 1 };
      return { ...line(rows), count: rows.length };
    };
    const put = (i: number, dist: number, th: number, r: number, z: number) => {
      gap[i] = dist;
      const p = [r * Math.cos(th), r * Math.sin(th), Math.min(zMax + slack, Math.max(zMin - slack, z))];
      const ray = rayOf(i);
      if (ray) {
        const l = dot(ray.d, [p[0] - ray.C[0], p[1] - ray.C[1], p[2] - ray.C[2]]);
        const on = ray.d.map((v, c) => ray.C[c] + l * v);
        if (Math.hypot(on[0] - p[0], on[1] - p[1], on[2] - p[2]) < pitch) { p[0] = on[0]; p[1] = on[1]; p[2] = on[2]; }
      }
      P[3 * i] = p[0]; P[3 * i + 1] = p[1]; P[3 * i + 2] = p[2];
    };
    for (let a = 0; a + 1 < known.length; a++) {
      const i = known[a], j = known[a + 1], len = j - i;
      if (len === 1) continue;
      const short = wrap(T[j] - T[i]);
      const before = trend(a, -1), after = trend(a + 1, 1);
      const winding = (before.slope[0] * before.count + after.slope[0] * after.count) / (before.count + after.count);
      const turn = short + 2 * Math.PI * Math.round((winding * len - short) / (2 * Math.PI));
      for (let q = i + 1; q < j; q++) {
        const s = (q - i) / len;
        put(q, Math.min(q - i, j - q), T[i] + turn * s, R[i] + (R[j] - R[i]) * s, P[3 * i + 2] + (P[3 * j + 2] - P[3 * i + 2]) * s);
      }
    }
    const extend = (from: number, at: number, dir: number) => {
      const { slope: [w, r, z], start: [w0, r0, h0] } = trend(at, -dir);
      for (let q = from + dir; q >= lo && q < hi; q += dir) {
        const s = dir * Math.min(MAX_EXTRAPOLATION, Math.abs(q - from));
        put(q, Math.abs(q - from), w0 + w * s, Math.min(1.08 * rMax, Math.max(0, r0 + r * s)), h0 + z * s);
      }
    };
    extend(known[0], 0, -1);
    extend(known[known.length - 1], known.length - 1, 1);
  });
  return gap;
}

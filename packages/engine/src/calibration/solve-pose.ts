// OWNER: S1. RANSAC pose estimation: relative pose of two views (essential matrix) and absolute pose of one (P3P).
import { type Pose, reprojError } from "./solve-ba.ts";
import { cross, dot, expSO3, median, mulMat, mulTVec, mulVec, normalize, quarticRoots, sampleDistinct, smallestEigenvector, solveSPD, transpose } from "./solve-math.ts";

/** Smallest / largest eigenvectors of a symmetric 3x3 matrix, as the columns v1 (largest), v2, v3 (smallest), right-handed. */
function eigenBasis(M: number[]): { v: number[][]; l: number[] } | null {
  const v3 = smallestEigenvector(M, 3);
  if (!v3) return null;
  // Remaining 2x2 problem in the plane orthogonal to v3.
  const a = normalize(cross(v3, Math.abs(v3[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])), b = cross(v3, a);
  const Ma = mulVec(M, a), Mb = mulVec(M, b);
  const aa = dot(a, Ma), ab = dot(a, Mb), bb = dot(b, Mb);
  const th = 0.5 * Math.atan2(2 * ab, aa - bb), c = Math.cos(th), s = Math.sin(th);
  const v1 = [0, 1, 2].map((k) => c * a[k] + s * b[k]);
  const v2 = cross(v3, v1);
  return { v: [v1, v2, v3], l: [dot(v1, mulVec(M, v1)), dot(v2, mulVec(M, v2)), dot(v3, mulVec(M, v3))] };
}

/** Closest essential matrix through the 8-point algorithm. p, q: interleaved ray coordinates (x/z, y/z) in the two views. */
function eightPoint(p: Float64Array, q: Float64Array, idx: ArrayLike<number>, count: number): number[] | null {
  // Hartley normalisation
  const stats = (a: Float64Array) => {
    let mx = 0, my = 0, s = 0;
    for (let k = 0; k < count; k++) { mx += a[2 * idx[k]]; my += a[2 * idx[k] + 1]; }
    mx /= count; my /= count;
    for (let k = 0; k < count; k++) s += Math.hypot(a[2 * idx[k]] - mx, a[2 * idx[k] + 1] - my);
    return [mx, my, (Math.SQRT2 * count) / (s || 1)];
  };
  const [px, py, ps] = stats(p), [qx, qy, qs] = stats(q);
  const M = new Float64Array(81), row = new Float64Array(9);
  for (let k = 0; k < count; k++) {
    const x1 = (p[2 * idx[k]] - px) * ps, y1 = (p[2 * idx[k] + 1] - py) * ps;
    const x2 = (q[2 * idx[k]] - qx) * qs, y2 = (q[2 * idx[k] + 1] - qy) * qs;
    row[0] = x2 * x1; row[1] = x2 * y1; row[2] = x2; row[3] = y2 * x1; row[4] = y2 * y1; row[5] = y2; row[6] = x1; row[7] = y1; row[8] = 1;
    for (let r = 0; r < 9; r++) for (let c = 0; c <= r; c++) M[9 * r + c] += row[r] * row[c];
  }
  const e = smallestEigenvector(M, 9);
  if (!e) return null;
  // Undo the normalisation: E = T2ᵀ Ê T1
  const T1 = [ps, 0, -ps * px, 0, ps, -ps * py, 0, 0, 1], T2 = [qs, 0, -qs * qx, 0, qs, -qs * qy, 0, 0, 1];
  return mulMat(transpose(T2), mulMat(e, T1));
}

/** The two rotations and the translation direction (up to sign) of an essential matrix, after projecting it to rank 2 with equal singular values. */
function decompose(E: number[]): { E: number[]; Ra: number[]; Rb: number[]; t: number[] } | null {
  const basis = eigenBasis(mulMat(transpose(E), E));
  if (!basis || !(basis.l[1] > 1e-12 * basis.l[0])) return null;
  const [v1, v2, v3] = basis.v;
  const u1 = normalize(mulVec(E, v1));
  let u2 = mulVec(E, v2);
  const d = dot(u1, u2);
  u2 = normalize([0, 1, 2].map((k) => u2[k] - d * u1[k]));
  const u3 = cross(u1, u2);
  // R = U W Vᵀ with W = [0 -1 0; 1 0 0; 0 0 1] (or its transpose): columns (u2, -u1, u3) and (-u2, u1, u3) times Vᵀ
  const R = (s: number) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => s * u2[r] * v1[c] - s * u1[r] * v2[c] + u3[r] * v3[c]));
  const E2 = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => u1[r] * v1[c] + u2[r] * v2[c]));
  return { E: E2, Ra: R(1), Rb: R(-1), t: u3 };
}

/** Signed first-order distance of a match to the epipolar geometry. */
function sampson(E: number[], x1: number, y1: number, x2: number, y2: number): number {
  const a = E[0] * x1 + E[1] * y1 + E[2], b = E[3] * x1 + E[4] * y1 + E[5], c = E[6] * x1 + E[7] * y1 + E[8];
  const d = E[0] * x2 + E[3] * y2 + E[6], e = E[1] * x2 + E[4] * y2 + E[7];
  const r = x2 * a + y2 * b + c;
  return r / Math.sqrt(a * a + b * b + d * d + e * e || 1e-300);
}

/** Essential matrix by 8-point RANSAC. thr is in ray units (pixels / focal). */
function ransacEssential(p: Float64Array, q: Float64Array, thr: number, rand: () => number, trials: number): ReturnType<typeof decompose> {
  const n = p.length / 2, size = 10; // samples of 10 rather than 8: outliers are rare, and the extra ones tame the noise
  if (n < size) return null;
  const collect = (E: number[]) => {
    const out: number[] = [];
    for (let k = 0; k < n; k++) if (Math.abs(sampson(E, p[2 * k], p[2 * k + 1], q[2 * k], q[2 * k + 1])) < thr) out.push(k);
    return out;
  };
  const sample = new Array<number>(size);
  let most = 0, best: ReturnType<typeof decompose> = null;
  for (let it = 0; it < trials; it++) {
    sampleDistinct(rand, n, size, sample);
    const E = eightPoint(p, q, sample, size), D = E && decompose(E);
    if (!D) continue;
    const inl = collect(D.E);
    if (inl.length <= most) continue;
    most = inl.length;
    best = D;
  }
  return best;
}

/** The variant (R, ±t) of an essential matrix that puts the most matched rays in front of both cameras. */
function cheirality(D: NonNullable<ReturnType<typeof decompose>>, p: Float64Array, q: Float64Array, ids: number[]): Pose | null {
  let pose: Pose | null = null, most = 0;
  for (const R of [D.Ra, D.Rb]) {
    for (const s of [1, -1]) {
      const t = D.t.map((v) => s * v);
      let front = 0;
      for (const k of ids) {
        // z1 R x1 + t = z2 x2, least squares in z1, z2
        const a = mulVec(R, [p[2 * k], p[2 * k + 1], 1]), b = [q[2 * k], q[2 * k + 1], 1];
        const aa = dot(a, a), ab = dot(a, b), bb = dot(b, b), at = dot(a, t), bt = dot(b, t);
        if (ab * bt - bb * at > 0 && aa * bt - ab * at > 0) front++;
      }
      if (front > most) { most = front; pose = { R, t }; }
    }
  }
  return pose;
}

interface RelativeState { R: number[]; t: number[]; f: number }
export interface RelativePose { pose: Pose; f: number; inliers: number[] }

/** Fundamental matrix in normalised px of a relative pose: F = K⁻ᵀ [t]x R K⁻¹. */
function fundamental(s: RelativeState): number[] {
  const [x, y, z] = s.t, E = mulMat([0, -z, y, z, 0, -x, -y, x, 0], s.R), g = 1 / s.f;
  return [E[0] * g * g, E[1] * g * g, E[2] * g, E[3] * g * g, E[4] * g * g, E[5] * g, E[6] * g, E[7] * g, E[8]];
}

/** Levenberg-Marquardt on the epipolar distances of all matches, with Cauchy kernels of the given widths in turn. */
function refineRelative(a: Float64Array, b: Float64Array, start: RelativeState, f0: number, focalSigma: number, kernels: number[]): { state: RelativeState; cost: number } {
  const n = a.length / 2, eps = 1e-6;
  let state = start, cost = Infinity;
  const move = (s: RelativeState, d: ArrayLike<number>): RelativeState => {
    const e1 = normalize(cross(s.t, Math.abs(s.t[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(s.t, e1);
    return {
      R: mulMat(expSO3(d[0], d[1], d[2]), s.R),
      t: normalize([0, 1, 2].map((c) => s.t[c] + d[3] * e1[c] + d[4] * e2[c])),
      f: s.f * Math.exp(Math.max(-0.2, Math.min(0.2, d[5]))),
    };
  };
  for (const c of kernels) {
    const energy = (s: RelativeState) => {
      const F = fundamental(s);
      let e = (Math.log(s.f / f0) / focalSigma) ** 2;
      for (let k = 0; k < n; k++) e += Math.log(1 + (sampson(F, a[2 * k], a[2 * k + 1], b[2 * k], b[2 * k + 1]) / c) ** 2);
      return e;
    };
    let lambda = 1e-3;
    cost = energy(state);
    for (let it = 0; it < 10; it++) {
      const F0 = fundamental(state);
      const Fs = [0, 1, 2, 3, 4, 5].map((j) => fundamental(move(state, [0, 1, 2, 3, 4, 5].map((m) => (m === j ? eps : 0)))));
      const H = new Float64Array(36), g = new Float64Array(6), J = new Float64Array(6);
      for (let k = 0; k < n; k++) {
        const x1 = a[2 * k], y1 = a[2 * k + 1], x2 = b[2 * k], y2 = b[2 * k + 1];
        const r = sampson(F0, x1, y1, x2, y2), w = 1 / (c * c + r * r);
        for (let j = 0; j < 6; j++) J[j] = (sampson(Fs[j], x1, y1, x2, y2) - r) / eps;
        for (let j = 0; j < 6; j++) {
          g[j] -= w * J[j] * r;
          for (let m = 0; m <= j; m++) H[6 * j + m] += w * J[j] * J[m];
        }
      }
      H[35] += 1 / focalSigma ** 2;
      g[5] -= Math.log(state.f / f0) / focalSigma ** 2;
      for (let j = 0; j < 6; j++) H[7 * j] = H[7 * j] * (1 + lambda) + 1e-9;
      if (!solveSPD(H, g, 6)) break;
      const next = move(state, g), e = energy(next);
      if (e < cost) {
        const done = cost - e < 1e-4 * cost;
        state = next;
        cost = e;
        lambda = Math.max(1e-6, lambda / 6);
        if (done) break;
      } else {
        lambda *= 10;
        if (lambda > 1e5) break;
      }
    }
  }
  return { state, cost };
}

/** Yaw differences to try between two views, degrees. */
const RING_STARTS = [15, 35, 60, 90, 120];

/**
 * Relative pose (first camera at the origin, unit baseline) from matched normalised px a and b.
 * The 8-point algorithm alone is too fragile on wide, noisy pairs, so its RANSAC result is just one starting point;
 * the others are guesses that both cameras stand around the tree and look at it. All are refined, the best wins.
 */
export function relativePose(a: Float64Array, b: Float64Array, f0: number, focalSigma: number, sigma: number, gate: number, rand: () => number): RelativePose | null {
  const n = a.length / 2;
  const starts: RelativeState[] = [];
  for (const deg of RING_STARTS) {
    for (const sign of [1, -1]) {
      const R = expSO3(0, (sign * deg * Math.PI) / 180, 0);
      starts.push({ R, t: normalize([-R[2], -R[5], 1 - R[8]]), f: f0 }); // t = c - R c for a tree centre c straight ahead
    }
  }
  const rays = (v: Float64Array, f: number) => v.map((x) => x / f);
  const D = ransacEssential(rays(a, f0), rays(b, f0), gate / f0, rand, 60);
  if (D) starts.push({ R: D.Ra, t: D.t, f: f0 }, { R: D.Rb, t: D.t, f: f0 });

  const rough = starts.map((s) => refineRelative(a, b, s, f0, focalSigma, [8 * sigma])).sort((x, y) => x.cost - y.cost);
  let best: RelativeState | null = null, bestCost = Infinity;
  for (const { state } of rough.slice(0, 4)) {
    const r = refineRelative(a, b, state, f0, focalSigma, [3 * sigma, 1.5 * sigma]);
    if (r.cost < bestCost) { bestCost = r.cost; best = r.state; }
  }
  if (!best) return null;
  const F = fundamental(best), inliers: number[] = [];
  for (let k = 0; k < n; k++) if (Math.abs(sampson(F, a[2 * k], a[2 * k + 1], b[2 * k], b[2 * k + 1])) < gate) inliers.push(k);
  const [x, y, z] = best.t, split = decompose(mulMat([0, -z, y, z, 0, -x, -y, x, 0], best.R));
  const pose = split && cheirality(split, rays(a, best.f), rays(b, best.f), inliers);
  return pose && { pose, f: best.f, inliers };
}

/** P3P (Grunert's quartic, as in Haralick et al.): poses that put the world points P on the unit rays d. */
export function p3p(P: number[][], d: number[][]): Pose[] {
  const dist2 = (a: number[], b: number[]) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const a2 = dist2(P[1], P[2]), b2 = dist2(P[0], P[2]), c2 = dist2(P[0], P[1]);
  if (Math.min(a2, b2, c2) < 1e-12) return [];
  const ca = dot(d[1], d[2]), cb = dot(d[0], d[2]), cg = dot(d[0], d[1]);
  const m = (a2 - c2) / b2, s = (a2 + c2) / b2, cq = c2 / b2, aq = a2 / b2;
  const roots = quarticRoots(
    (m - 1) ** 2 - 4 * cq * ca * ca,
    4 * (m * (1 - m) * cb - (1 - s) * ca * cg + 2 * cq * ca * ca * cb),
    2 * (m * m - 1 + 2 * m * m * cb * cb + 2 * (1 - cq) * ca * ca - 4 * s * ca * cb * cg + 2 * (1 - aq) * cg * cg),
    4 * (-m * (1 + m) * cb + 2 * aq * cg * cg * cb - (1 - s) * ca * cg),
    (1 + m) ** 2 - 4 * aq * cg * cg,
  );
  const frame = (A: number[], B: number[], C: number[]): number[] => {
    const e1 = normalize([B[0] - A[0], B[1] - A[1], B[2] - A[2]]);
    const e3 = normalize(cross(e1, [C[0] - A[0], C[1] - A[1], C[2] - A[2]]));
    const e2 = cross(e3, e1);
    return [...e1, ...e2, ...e3]; // rows
  };
  const world = frame(P[0], P[1], P[2]);
  const out: Pose[] = [];
  for (const v of roots) {
    const den = 2 * (cg - v * ca);
    if (!(v > 0) || Math.abs(den) < 1e-9) continue;
    const u = ((m - 1) * v * v - 2 * m * cb * v + 1 + m) / den;
    if (!(u > 0)) continue;
    const s1 = Math.sqrt(b2 / (1 + v * v - 2 * v * cb));
    const Q = [s1, u * s1, v * s1].map((l, k) => d[k].map((c) => c * l));
    const R = mulMat(transpose(frame(Q[0], Q[1], Q[2])), world);
    const RP = mulVec(R, P[0]);
    out.push({ R, t: [Q[0][0] - RP[0], Q[0][1] - RP[1], Q[0][2] - RP[2]] });
  }
  return out;
}

/** Gauss-Newton refinement of one pose against fixed points (Huber-weighted). uv is normalised px. Also returns the information matrix. */
export function refinePose(f: number, start: Pose, X: Float64Array, uv: Float64Array, idx: number[], huber: number): { pose: Pose; info: Float64Array } {
  let pose = start, info: Float64Array = new Float64Array(36);
  for (let it = 0; it < 8; it++) {
    const A = new Float64Array(36), g = new Float64Array(6);
    const { R, t } = pose;
    for (const k of idx) {
      const [rx, ry, rz] = mulVec(R, [X[3 * k], X[3 * k + 1], X[3 * k + 2]]);
      const zi = 1 / Math.max(1e-6, rz + t[2]), u = f * (rx + t[0]) * zi, v = f * (ry + t[1]) * zi;
      const du = uv[2 * k] - u, dv = uv[2 * k + 1] - v, r = Math.hypot(du, dv), w = r < huber ? 1 : huber / r;
      const fz = f * zi, uz = -u * zi, vz = -v * zi;
      const Ju = [uz * ry, fz * rz - uz * rx, -fz * ry, fz, 0, uz], Jv = [-fz * rz + vz * ry, -vz * rx, fz * rx, 0, fz, vz];
      for (let a = 0; a < 6; a++) {
        g[a] += w * (Ju[a] * du + Jv[a] * dv);
        for (let b = 0; b <= a; b++) A[6 * a + b] += w * (Ju[a] * Ju[b] + Jv[a] * Jv[b]);
      }
    }
    for (let a = 0; a < 6; a++) A[7 * a] *= 1 + 1e-6;
    info = A.slice();
    if (!solveSPD(A, g, 6)) break;
    pose = { R: mulMat(expSO3(g[0], g[1], g[2]), R), t: [t[0] + g[3], t[1] + g[4], t[2] + g[5]] };
    if (Math.hypot(...g) < 1e-7) break;
  }
  return { pose, info };
}

/** Standard deviation of the camera centre for unit pixel noise, from the information matrix of refinePose. */
function centreSpread({ t }: Pose, info: Float64Array): number {
  // dC = -Rᵀ (dt + t x ω): sum the variances over the three axes.
  const J = [[0, -t[2], t[1], 1, 0, 0], [t[2], 0, -t[0], 0, 1, 0], [-t[1], t[0], 0, 0, 0, 1]];
  let variance = 0;
  for (const row of J) {
    const v = [...row];
    if (!solveSPD(info.slice(), v, 6)) return Infinity;
    variance += row.reduce((s, r, k) => s + r * v[k], 0);
  }
  return Math.sqrt(variance);
}

/**
 * Absolute pose from 3D points X (interleaved) and their normalised px uv. thr in normalised px.
 * spread: how far off the camera could be per unit of pixel noise, relative to its distance from the points.
 */
export function absolutePose(f: number, X: Float64Array, uv: Float64Array, thr: number, rand: () => number, trials = 150): { pose: Pose; inliers: number[]; spread: number } | null {
  const n = uv.length / 2;
  if (n < 4) return null;
  const inliersOf = (p: Pose, limit: number) => {
    const out: number[] = [];
    for (let k = 0; k < n; k++) if (reprojError(f, p, X[3 * k], X[3 * k + 1], X[3 * k + 2], uv[2 * k], uv[2 * k + 1]) < limit) out.push(k);
    return out;
  };
  const rays = Array.from({ length: n }, (_, k) => normalize([uv[2 * k] / f, uv[2 * k + 1] / f, 1]));
  const s = [0, 0, 0];
  let best: number[] = [], pose: Pose | null = null;
  for (let it = 0; it < trials; it++) {
    sampleDistinct(rand, n, 3, s);
    for (const cand of p3p(s.map((k) => [X[3 * k], X[3 * k + 1], X[3 * k + 2]]), s.map((k) => rays[k]))) {
      const inl = inliersOf(cand, thr * 2); // a minimal sample is noisy: collect generously, then refine
      if (inl.length > best.length) { best = inl; pose = cand; }
    }
    if (it >= 40 && best.length > 0.8 * n) break;
  }
  if (!pose || best.length < 6) return null;
  let info: Float64Array = new Float64Array(36);
  for (let it = 0; it < 3; it++) {
    const r = refinePose(f, pose, X, uv, best, thr / 2);
    pose = r.pose;
    info = r.info;
    best = inliersOf(pose, thr);
    if (best.length < 6) return null;
  }
  const last = pose, depth = median(best.map((k) => toCamera(last, [X[3 * k], X[3 * k + 1], X[3 * k + 2]])[2]));
  return { pose, inliers: best, spread: centreSpread(pose, info) / depth };
}

/** World-frame direction of the image "up" (−v) and "right" (+u) and the viewing direction of a camera. */
export const cameraUp = (p: Pose): number[] => [-p.R[3], -p.R[4], -p.R[5]];
export const cameraRight = (p: Pose): number[] => [p.R[0], p.R[1], p.R[2]];
export const cameraForward = (p: Pose): number[] => [p.R[6], p.R[7], p.R[8]];
/** Compose: the pose of camera b in the world, from the pose of a and the relative pose a → b with the baseline scaled by s. */
export function composePose(a: Pose, rel: Pose, s: number): Pose {
  const t = mulVec(rel.R, a.t);
  return { R: mulMat(rel.R, a.R), t: [t[0] + s * rel.t[0], t[1] + s * rel.t[1], t[2] + s * rel.t[2]] };
}
/** World point → camera frame, and back. */
export const toCamera = (p: Pose, X: number[]): number[] => mulVec(p.R, X).map((v, c) => v + p.t[c]);
export const fromCamera = (p: Pose, Xc: number[]): number[] => mulTVec(p.R, [Xc[0] - p.t[0], Xc[1] - p.t[1], Xc[2] - p.t[2]]);

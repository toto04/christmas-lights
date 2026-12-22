// OWNER: S1. The multi-view model (shared focal, poses, points), robust triangulation and bundle adjustment.
//
// Camera frame: x right, y down, z forward; Xc = R X + t. Image coordinates are centred on the principal point and
// divided by the longer image side ("normalised px"), so one focal length serves portrait and landscape views.
import { dot, expSO3, mulMat, mulTVec, mulVec, normalize, solveSPD } from "./solve-math.ts";

/** What the cameras saw: x[k * n + i], y[k * n + i] for LED i in view k, NaN if not detected. */
export interface Observations {
  n: number;
  views: number;
  x: Float64Array;
  y: Float64Array;
}

export interface Pose { R: number[]; t: number[] }

export interface Model {
  /** Focal length / longer image side. */
  f: number;
  /** null = not registered. */
  poses: (Pose | null)[];
  X: Float64Array;
  has: Uint8Array;
  /** Same layout as Observations: 1 = consistent observation of a triangulated LED. */
  inlier: Uint8Array;
}

/** ~65° across the longer image side: iPhone main camera in video mode. */
export const FOCAL_GUESS = 0.785;
export const FOCAL_LOG_SIGMA = 0.15;

export const cameraCentre = (p: Pose): number[] => mulTVec(p.R, p.t).map((v) => -v);

export function emptyModel(o: Observations): Model {
  return { f: FOCAL_GUESS, poses: new Array(o.views).fill(null), X: new Float64Array(3 * o.n), has: new Uint8Array(o.n), inlier: new Uint8Array(o.views * o.n) };
}

export function cloneModel(m: Model): Model {
  return { f: m.f, poses: m.poses.map((p) => p && { R: [...p.R], t: [...p.t] }), X: m.X.slice(), has: m.has.slice(), inlier: m.inlier.slice() };
}

export const registeredViews = (m: Model): number[] => m.poses.flatMap((p, k) => (p ? [k] : []));

/** Reprojection error of point (x, y, z) seen at (u, v); Infinity behind the camera. */
export function reprojError(f: number, p: Pose, x: number, y: number, z: number, u: number, v: number): number {
  const { R, t } = p;
  const zc = R[6] * x + R[7] * y + R[8] * z + t[2];
  if (zc < 1e-6) return Infinity;
  const du = (f * (R[0] * x + R[1] * y + R[2] * z + t[0])) / zc - u;
  const dv = (f * (R[3] * x + R[4] * y + R[5] * z + t[1])) / zc - v;
  return Math.sqrt(du * du + dv * dv);
}

const MIN_PARALLAX_COS = Math.cos((4 * Math.PI) / 180);

/**
 * Re-triangulate every LED from the registered views, keeping the largest consistent set of observations
 * (error < thr). LEDs without two consistent rays at a useful angle get has = 0.
 */
export function triangulateAll(o: Observations, m: Model, thr: number): void {
  const views = registeredViews(m);
  const C = m.poses.map((p) => (p ? cameraCentre(p) : [0, 0, 0]));
  const seen: number[] = [], rays: number[][] = [];
  const A = new Float64Array(9), b = [0, 0, 0];
  m.has.fill(0);
  m.inlier.fill(0);

  // Point closest to the rays of `sel` (indices into seen).
  const intersect = (sel: number[]): number[] | null => {
    A.fill(0);
    b[0] = b[1] = b[2] = 0;
    for (const s of sel) {
      const d = rays[s], c = C[seen[s]], dc = dot(d, c);
      for (let r = 0; r < 3; r++) {
        for (let q = 0; q < 3; q++) A[3 * r + q] += (r === q ? 1 : 0) - d[r] * d[q];
        b[r] += c[r] - d[r] * dc;
      }
    }
    return solveSPD(A, b, 3) ? b : null;
  };

  for (let i = 0; i < o.n; i++) {
    seen.length = rays.length = 0;
    for (const k of views) {
      const u = o.x[k * o.n + i];
      if (Number.isNaN(u)) continue;
      seen.push(k);
      rays.push(normalize(mulTVec(m.poses[k]!.R, [u / m.f, o.y[k * o.n + i] / m.f, 1])));
    }
    if (seen.length < 2) continue;
    const consistent = (p: number[] | null): number[] =>
      p === null ? [] : seen.flatMap((k, s) => (reprojError(m.f, m.poses[k]!, p[0], p[1], p[2], o.x[k * o.n + i], o.y[k * o.n + i]) < thr ? [s] : []));

    let best = consistent(intersect(seen.map((_, s) => s)));
    if (best.length < seen.length) {
      // Every pair, or an even sample of them when many views saw this LED.
      const stride = Math.max(1, Math.floor((seen.length * (seen.length - 1)) / 2 / 60));
      let turn = i; // a different sample per LED
      for (let a = 0; a < seen.length; a++) {
        for (let c = a + 1; c < seen.length; c++) {
          if (turn++ % stride) continue;
          if (dot(rays[a], rays[c]) > MIN_PARALLAX_COS) continue;
          const got = consistent(intersect([a, c]));
          if (got.length > best.length) best = got;
        }
      }
    }
    if (best.length < 2 || best.length * 2 < seen.length) continue;
    let minCos = 1;
    for (const a of best) for (const c of best) minCos = Math.min(minCos, dot(rays[a], rays[c]));
    if (minCos > MIN_PARALLAX_COS) continue;
    const p = intersect(best);
    if (!p || !p.every(Number.isFinite)) continue;
    m.X.set(p, 3 * i);
    m.has[i] = 1;
    for (const s of best) m.inlier[seen[s] * o.n + i] = 1;
  }
}

/**
 * Robust (Huber) bundle adjustment of poses, points and focal length, Levenberg-Marquardt with the points eliminated
 * by the Schur complement. sigma = expected pixel noise in normalised units. Returns the final cost (in units of sigma²).
 */
export function bundleAdjust(o: Observations, m: Model, sigma: number, iterations: number): number {
  const views = registeredViews(m);
  const slot = new Int32Array(o.views).fill(-1);
  views.forEach((k, s) => { slot[k] = s; });
  const dim = 6 * views.length + 1, F = dim - 1;
  const S = new Float64Array(dim * dim), g = new Float64Array(dim), Swork = new Float64Array(dim * dim);
  const huber = 1.5 * sigma;

  // Flat list of the inlier observations, grouped by point.
  const pts: number[] = [], start: number[] = [], obsView: number[] = [];
  for (let i = 0; i < o.n; i++) {
    if (!m.has[i]) continue;
    pts.push(i);
    start.push(obsView.length);
    for (const k of views) if (m.inlier[k * o.n + i]) obsView.push(k);
  }
  start.push(obsView.length);

  const cost = (mm: Model): number => {
    let c = (Math.log(mm.f / FOCAL_GUESS) / FOCAL_LOG_SIGMA) ** 2;
    for (let q = 0; q < pts.length; q++) {
      const i = pts[q], x = mm.X[3 * i], y = mm.X[3 * i + 1], z = mm.X[3 * i + 2];
      for (let e = start[q]; e < start[q + 1]; e++) {
        const k = obsView[e];
        const r = reprojError(mm.f, mm.poses[k]!, x, y, z, o.x[k * o.n + i], o.y[k * o.n + i]);
        c += (r <= huber ? r * r : huber * (2 * r - huber)) / (sigma * sigma);
      }
    }
    return c;
  };

  const maxObs = Math.max(1, views.length);
  const Ju = new Float64Array(7), Jv = new Float64Array(7); // d(u, v) / d(rotation, translation, log f)
  const W = new Float64Array((6 * maxObs + 1) * 3), Y = new Float64Array(W.length), idx = new Int32Array(6 * maxObs + 1);
  // Per point, for the back substitution: V⁻¹ (9), bp (3) and W.
  const Vinv = new Float64Array(9 * pts.length), bp = new Float64Array(3 * pts.length);
  const Wall = new Float64Array(obsView.length * 18), Wf = new Float64Array(3 * pts.length);

  let lambda = 1e-3;
  let current = cost(m);
  for (let it = 0; it < iterations; it++) {
    // Normal equations at the current estimate. Points are damped here, so a rejected step rebuilds them.
    S.fill(0);
    g.fill(0);
    S[F * dim + F] = 1 / FOCAL_LOG_SIGMA ** 2;
    g[F] = -Math.log(m.f / FOCAL_GUESS) / FOCAL_LOG_SIGMA ** 2;
    let degenerate = false;
    for (let q = 0; q < pts.length; q++) {
      const i = pts[q], x = m.X[3 * i], y = m.X[3 * i + 1], z = m.X[3 * i + 2];
      let v00 = 0, v01 = 0, v02 = 0, v11 = 0, v12 = 0, v22 = 0, b0 = 0, b1 = 0, b2 = 0;
      const nObs = start[q + 1] - start[q], rows = 6 * nObs + 1;
      W.fill(0, 0, rows * 3);
      const fRow = 6 * nObs;
      idx[fRow] = F;
      for (let a = 0; a < nObs; a++) {
        const k = obsView[start[q] + a], { R, t } = m.poses[k]!;
        const rx = R[0] * x + R[1] * y + R[2] * z, ry = R[3] * x + R[4] * y + R[5] * z, rz = R[6] * x + R[7] * y + R[8] * z;
        const zi = 1 / Math.max(1e-6, rz + t[2]);
        const u = m.f * (rx + t[0]) * zi, v = m.f * (ry + t[1]) * zi;
        const du = o.x[k * o.n + i] - u, dv = o.y[k * o.n + i] - v; // observed - predicted
        const r = Math.sqrt(du * du + dv * dv);
        const w = (r <= huber ? 1 : huber / r) / (sigma * sigma);
        const fz = m.f * zi, uz = -u * zi, vz = -v * zi; // d(u,v)/dXc = [fz 0 uz; 0 fz vz]
        // dXc/dω = -[RX]x, dXc/dt = I
        Ju[0] = uz * ry; Ju[1] = fz * rz - uz * rx; Ju[2] = -fz * ry; Ju[3] = fz; Ju[4] = 0; Ju[5] = uz; Ju[6] = u;
        Jv[0] = -fz * rz + vz * ry; Jv[1] = -vz * rx; Jv[2] = fz * rx; Jv[3] = 0; Jv[4] = fz; Jv[5] = vz; Jv[6] = v;
        const pu0 = fz * R[0] + uz * R[6], pu1 = fz * R[1] + uz * R[7], pu2 = fz * R[2] + uz * R[8];
        const pv0 = fz * R[3] + vz * R[6], pv1 = fz * R[4] + vz * R[7], pv2 = fz * R[5] + vz * R[8];
        v00 += w * (pu0 * pu0 + pv0 * pv0); v01 += w * (pu0 * pu1 + pv0 * pv1); v02 += w * (pu0 * pu2 + pv0 * pv2);
        v11 += w * (pu1 * pu1 + pv1 * pv1); v12 += w * (pu1 * pu2 + pv1 * pv2); v22 += w * (pu2 * pu2 + pv2 * pv2);
        b0 += w * (pu0 * du + pv0 * dv); b1 += w * (pu1 * du + pv1 * dv); b2 += w * (pu2 * du + pv2 * dv);
        const base = 6 * slot[k];
        for (let c = 0; c < 7; c++) {
          const row = c < 6 ? base + c : F, wr = c < 6 ? 6 * a + c : fRow;
          if (c < 6) idx[wr] = row;
          const wu = w * Ju[c], wv = w * Jv[c];
          g[row] += wu * du + wv * dv;
          W[3 * wr] += wu * pu0 + wv * pv0;
          W[3 * wr + 1] += wu * pu1 + wv * pv1;
          W[3 * wr + 2] += wu * pu2 + wv * pv2;
          for (let d = 0; d <= c; d++) S[row * dim + (d < 6 ? base + d : F)] += wu * Ju[d] + wv * Jv[d];
        }
      }
      const damp = 1 + lambda;
      v00 *= damp; v11 *= damp; v22 *= damp;
      const c00 = v11 * v22 - v12 * v12, c01 = v02 * v12 - v01 * v22, c02 = v01 * v12 - v02 * v11;
      const det = v00 * c00 + v01 * c01 + v02 * c02;
      if (!(det > 0)) { degenerate = true; break; }
      const di = 1 / det;
      const i00 = c00 * di, i01 = c01 * di, i02 = c02 * di, i11 = (v00 * v22 - v02 * v02) * di, i12 = (v01 * v02 - v00 * v12) * di, i22 = (v00 * v11 - v01 * v01) * di;
      Vinv.set([i00, i01, i02, i01, i11, i12, i02, i12, i22], 9 * q);
      bp[3 * q] = b0; bp[3 * q + 1] = b1; bp[3 * q + 2] = b2;
      for (let e = 0; e < 18 * nObs; e++) Wall[18 * start[q] + e] = W[e];
      for (let e = 0; e < 3; e++) Wf[3 * q + e] = W[3 * fRow + e];
      for (let r = 0; r < rows; r++) {
        const w0 = W[3 * r], w1 = W[3 * r + 1], w2 = W[3 * r + 2];
        Y[3 * r] = w0 * i00 + w1 * i01 + w2 * i02;
        Y[3 * r + 1] = w0 * i01 + w1 * i11 + w2 * i12;
        Y[3 * r + 2] = w0 * i02 + w1 * i12 + w2 * i22;
        const y0 = Y[3 * r], y1 = Y[3 * r + 1], y2 = Y[3 * r + 2], row = idx[r] * dim;
        g[idx[r]] -= y0 * b0 + y1 * b1 + y2 * b2;
        for (let c = 0; c <= r; c++) S[row + idx[c]] -= y0 * W[3 * c] + y1 * W[3 * c + 1] + y2 * W[3 * c + 2];
      }
    }
    if (degenerate) { lambda *= 10; continue; }

    // The damping also pins the free gauge (overall position, rotation and scale).
    Swork.set(S);
    for (let a = 0; a < dim; a++) Swork[a * dim + a] += lambda * Math.abs(S[a * dim + a]) + 1e-6;
    const delta = g.slice();
    if (!solveSPD(Swork, delta, dim)) { lambda *= 10; continue; }

    const next: Model = { ...m, f: m.f * Math.exp(Math.max(-0.3, Math.min(0.3, delta[F]))), poses: [...m.poses], X: m.X.slice() };
    views.forEach((k, s) => {
      const p = m.poses[k]!, d = 6 * s;
      next.poses[k] = {
        R: mulMat(expSO3(delta[d], delta[d + 1], delta[d + 2]), p.R),
        t: [p.t[0] + delta[d + 3], p.t[1] + delta[d + 4], p.t[2] + delta[d + 5]],
      };
    });
    for (let q = 0; q < pts.length; q++) {
      const e = [0, 1, 2].map((c) => bp[3 * q + c] - Wf[3 * q + c] * delta[F]);
      for (let a = start[q]; a < start[q + 1]; a++) {
        const base = 6 * slot[obsView[a]];
        for (let r = 0; r < 6; r++) for (let c = 0; c < 3; c++) e[c] -= Wall[18 * a + 3 * r + c] * delta[base + r];
      }
      const dx = mulVec(Vinv.subarray(9 * q, 9 * q + 9), e);
      for (let c = 0; c < 3; c++) next.X[3 * pts[q] + c] += dx[c];
    }
    const c = cost(next);
    if (c < current) {
      const done = current - c < 1e-4 * current;
      m.f = next.f;
      m.poses = next.poses;
      m.X = next.X;
      current = c;
      lambda = Math.max(1e-7, lambda / 8);
      if (done) break;
    } else {
      lambda *= 10;
      if (lambda > 1e6) break;
    }
  }
  return current;
}

/**
 * The depth-reversed ("Necker") twin of a model: the mirror image that explains the views equally well when
 * perspective is ignored. Bundle-adjusting both and comparing costs decides the handedness.
 */
export function depthReversed(m: Model): Model {
  const out = cloneModel(m);
  const views = registeredViews(m);
  const mean = [0, 0, 0];
  let cnt = 0;
  for (let i = 0; i < m.has.length; i++) {
    if (!m.has[i]) continue;
    cnt++;
    for (let c = 0; c < 3; c++) mean[c] += m.X[3 * i + c];
  }
  for (let c = 0; c < 3; c++) mean[c] /= cnt || 1;
  // Reflect the world through the plane with normal a (the first camera's viewing direction).
  const R0 = m.poses[views[0]]!.R, a = [R0[6], R0[7], R0[8]];
  const M = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => (r === c ? 1 : 0) - 2 * a[r] * a[c]));
  for (let i = 0; i < m.has.length; i++) {
    const p = mulVec(M, [m.X[3 * i] - mean[0], m.X[3 * i + 1] - mean[1], m.X[3 * i + 2] - mean[2]]);
    for (let c = 0; c < 3; c++) out.X[3 * i + c] = mean[c] + p[c];
  }
  for (const k of views) {
    const { R, t } = m.poses[k]!;
    const RM = mulMat(R, M);
    const R2 = [RM[0], RM[1], RM[2], RM[3], RM[4], RM[5], -RM[6], -RM[7], -RM[8]];
    const before = mulVec(R, mean), after = mulVec(R2, mean);
    out.poses[k] = { R: R2, t: [0, 1, 2].map((c) => before[c] + t[c] - after[c]) };
  }
  return out;
}


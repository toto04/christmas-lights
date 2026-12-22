// OWNER: S1. Free-viewpoint reconstruction: 2D detections from arbitrary camera spots → 3D Coords + camera poses.
//
// Incremental structure from motion. Correspondences are free (each detection knows its LED), so the steps are:
//   1. relative pose of the best few pairs of views, each checked against its mirrored twin → starting model
//   2. add views one by one (P3P against the LEDs known so far), with bundle adjustment in between
//   3. final robust bundle adjustment, dropping views that don't fit
//   4. strand clean-up, upright GIFT frame, interpolation, confidence
// See solve-pose.ts, solve-ba.ts and solve-frame.ts for the parts.
import type { Coords, Led, Vec3 } from "../types.ts";
import type { ViewDetections } from "./decode.ts";
import {
  FOCAL_GUESS, FOCAL_LOG_SIGMA, type Model, type Observations, bundleAdjust, cameraCentre, cloneModel, depthReversed, emptyModel,
  registeredViews, reprojError, triangulateAll,
} from "./solve-ba.ts";
import { dropStrandOutliers, fillGaps, findUpright, forStrands, viewsOf } from "./solve-frame.ts";
import { median, mulMat, mulTVec, mulVec, normalize, seededRandom, solveSPD } from "./solve-math.ts";
import { absolutePose, composePose, relativePose, toCamera } from "./solve-pose.ts";

export interface SolvedView {
  /** False if this view could not be placed (too few shared LEDs, inconsistent); it is then ignored. */
  registered: boolean;
  /** RMS reprojection error over inliers, in pixels. */
  rmsPx: number;
  /** Camera position in the same GIFT frame as `coords`. Only when registered. */
  position?: Vec3;
}

export interface SolveResult {
  coords: Coords;
  /** Same order as the input views. */
  views: SolvedView[];
  /** Number of LEDs triangulated from ≥ 2 views (the others are interpolated). */
  measured: number;
  /** Focal length / longer image side. */
  focal: number;
}

// Noise levels are in normalised px (fractions of the longer image side).
const SIGMA_START = 0.0022;
const SIGMA_MIN = 0.0004;
const SIGMA_MAX = 0.004;
/** Inlier gate, in sigmas. */
export const GATE = 3.5;
/** Fewest shared LEDs worth trying to relate two views with. */
const MIN_SHARED = 20;
/** Fewest consistent LEDs for a view to count as placed, and the share of the LEDs it should agree on. */
const MIN_VIEW_INLIERS = 12;
const MIN_INLIER_SHARE = 0.5;
/** The tree hides its far side, so most of what a camera sees should be on the near side. If less, look for a better model. */
const MIN_NEAR_SIDE = 0.75;
/** Largest uncertainty of a new camera's position, relative to its distance: a few LEDs in a corner can fit many places. */
const MAX_POSE_SPREAD = 0.03;

/**
 * Views can be taken from anywhere, in any order, at any distance, handheld, portrait or landscape.
 * Returns null when there is not enough to solve yet (fewer than 2 views, or no usable starting pair).
 */
export function solveViews(views: ViewDetections[], strands: number[]): SolveResult | null {
  const n = strands.reduce((a, b) => a + b, 0);
  if (views.length < 2 || n === 0) return null;
  const obs = toObservations(views, n);
  const rand = seededRandom(0x51e1f);

  // A bad start can strand views or fold the model, so try another if something is off, and keep the best model.
  // One view missing out of six or more is more likely a bad view than a bad start.
  const enough = views.length - Math.floor(views.length / 6);
  let best: Reconstruction | null = null;
  for (const start of startingPairs(obs, rand).slice(0, 3)) {
    const r = grow(obs, start, strands, rand);
    if (r && (!best || r.score > best.score)) best = r;
    if (best && best.nearSide > MIN_NEAR_SIDE && registeredViews(best.model).length >= enough) break;
  }
  if (!best) return null;
  return toResult(views, obs, best, strands);
}

export interface Reconstruction {
  model: Model;
  sigma: number;
  /** See nearSideShare. Low if part of the model is folded or mirrored (or the tree is sparse or very lopsided). */
  nearSide: number;
  score: number;
}

export function toObservations(views: ViewDetections[], n: number): Observations {
  const o: Observations = { n, views: views.length, x: new Float64Array(views.length * n).fill(NaN), y: new Float64Array(views.length * n).fill(NaN) };
  views.forEach((v, k) => {
    const long = Math.max(v.width, v.height);
    for (const p of v.points) {
      if (!(p.i >= 0 && p.i < n) || !Number.isFinite(p.u + p.v)) continue;
      o.x[k * n + p.i] = (p.u - v.width / 2) / long;
      o.y[k * n + p.i] = (p.v - v.height / 2) / long;
    }
  });
  return o;
}

function sharedLeds(o: Observations, a: number, b: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < o.n; i++) if (!Number.isNaN(o.x[a * o.n + i]) && !Number.isNaN(o.x[b * o.n + i])) out.push(i);
  return out;
}

/** RMS of what an affine map from view a to view b can't explain: a geometry-free measure of parallax. */
function affineResidual(o: Observations, a: number, b: number, ids: number[]): number {
  const res: number[] = [];
  for (const target of [o.x, o.y]) {
    const A = new Float64Array(9), g = new Float64Array(3);
    for (const i of ids) {
      const r = [o.x[a * o.n + i], o.y[a * o.n + i], 1], t = target[b * o.n + i];
      for (let p = 0; p < 3; p++) {
        g[p] += r[p] * t;
        for (let q = 0; q < 3; q++) A[3 * p + q] += r[p] * r[q];
      }
    }
    if (!solveSPD(A, g, 3)) return 0;
    res.push(median(ids.map((i) => Math.abs(g[0] * o.x[a * o.n + i] + g[1] * o.y[a * o.n + i] + g[2] - target[b * o.n + i]))));
  }
  return Math.hypot(res[0], res[1]);
}

/** Relative pose of b with respect to a (unit baseline) and focal length, if enough of their shared LEDs agree. */
function relate(o: Observations, a: number, b: number, f: number, focalSigma: number, rand: () => number) {
  const ids = sharedLeds(o, a, b);
  if (ids.length < MIN_SHARED) return null;
  const px = (k: number) => Float64Array.from(ids.flatMap((i) => [o.x[k * o.n + i], o.y[k * o.n + i]]));
  const rel = relativePose(px(a), px(b), f, focalSigma, SIGMA_START, GATE * SIGMA_START, rand);
  if (!rel || rel.inliers.length < Math.max(MIN_VIEW_INLIERS, 0.6 * ids.length)) return null;
  return rel;
}

/** Two-view models, best first, from view `from` on. */
export function startingPairs(o: Observations, rand: () => number, from = 0): Model[] {
  const pairs: { a: number; b: number; score: number }[] = [];
  for (let a = from; a < o.views; a++) {
    for (let b = a + 1; b < o.views; b++) {
      const ids = sharedLeds(o, a, b);
      if (ids.length < MIN_SHARED) continue;
      pairs.push({ a, b, score: ids.length * Math.min(1, affineResidual(o, a, b, ids) / (12 * SIGMA_START)) });
    }
  }
  pairs.sort((p, q) => q.score - p.score);
  const models: { m: Model; score: number }[] = [];
  for (const { a, b } of pairs.slice(0, 8)) {
    const rel = relate(o, a, b, FOCAL_GUESS, FOCAL_LOG_SIGMA, rand);
    if (!rel) continue;
    const m = emptyModel(o);
    m.f = rel.f;
    m.poses[a] = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
    m.poses[b] = rel.pose;
    triangulateAll(o, m, GATE * SIGMA_START * 1.5);
    if (count(m.has) < MIN_VIEW_INLIERS) continue;
    const { model, cost } = resolveHandedness(o, m, SIGMA_START, 12);
    triangulateAll(o, model, GATE * SIGMA_START);
    const pts = count(model.has);
    if (pts < MIN_VIEW_INLIERS) continue;
    models.push({ m: model, score: pts * Math.min(1, medianParallax(model, a, b) / 0.45) / (1 + cost / Math.max(1, 2 * pts)) });
  }
  return models.sort((p, q) => q.score - p.score).map((e) => e.m);
}

/** Bundle-adjust a model and its depth-reversed twin, keep the one that explains the perspective. */
export function resolveHandedness(o: Observations, m: Model, sigma: number, iterations: number): { model: Model; cost: number } {
  const twin = depthReversed(m);
  const cost = bundleAdjust(o, m, sigma, iterations), twinCost = bundleAdjust(o, twin, sigma, iterations);
  return twinCost < cost ? { model: twin, cost: twinCost } : { model: m, cost };
}

export const count = (a: Uint8Array): number => a.reduce((s, v) => s + v, 0);

function medianParallax(m: Model, a: number, b: number): number {
  const A = cameraCentre(m.poses[a]!), B = cameraCentre(m.poses[b]!), out: number[] = [];
  for (let i = 0; i < m.has.length; i++) {
    if (!m.has[i]) continue;
    const p = [0, 1, 2].map((c) => A[c] - m.X[3 * i + c]), q = [0, 1, 2].map((c) => B[c] - m.X[3 * i + c]);
    out.push(Math.acos(Math.max(-1, Math.min(1, (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / (Math.hypot(...p) * Math.hypot(...q))))));
  }
  return median(out);
}

/** Add every view that fits to a two-view model, then polish. */
export function grow(o: Observations, start: Model, strands: number[], rand: () => number): Reconstruction | null {
  let m = cloneModel(start);
  let sigma = SIGMA_START;
  // gates: one round of triangulation + bundle adjustment each, with the inlier gate widened by that factor.
  const refine = (gates: number[], iterations: number) => {
    for (const g of gates) {
      triangulateAll(o, m, GATE * sigma * g);
      bundleAdjust(o, m, sigma, iterations);
      if (g === 1) sigma = estimateSigma(o, m);
    }
  };
  while (addNextView(o, m, sigma, strands, rand)) refine([1.6, 1], 5); // loose at first: the new pose is approximate
  // Wide first, to pull a loop closed that drifted apart on the way around the tree.
  refine([8, 4, 2, 1, 1, 1], 12);
  for (let bad = worstView(o, m); bad >= 0; bad = worstView(o, m)) {
    m.poses[bad] = null;
    if (registeredViews(m).length < 2) return null;
    refine([2, 1], 8);
  }
  const fixed = resolveHandedness(o, m, sigma, 8);
  if (fixed.model !== m) { m = fixed.model; refine([2, 1], 12); }
  triangulateAll(o, m, GATE * sigma);
  const measured = count(m.has);
  if (measured < MIN_SHARED) return null;
  const nearSide = nearSideShare(o, m);
  return { model: m, sigma, nearSide, score: (registeredViews(m).length * 1000 + measured) * nearSide };
}

/** Of the LEDs a view sees, the share on its own side of the trunk; for the worst view. Close to 1 on a dense tree. */
export function nearSideShare(o: Observations, m: Model): number {
  const frame = findUpright(m);
  if (!frame) return 0;
  const flat = (p: ArrayLike<number>) => { const q = mulVec(frame.A, p); return [q[0] - frame.cx, q[1] - frame.cy]; };
  const X = Array.from({ length: o.n }, (_, i) => flat(m.X.subarray(3 * i, 3 * i + 3)));
  let worst = 1;
  for (const k of registeredViews(m)) {
    const C = flat(cameraCentre(m.poses[k]!));
    let near = 0, all = 0;
    for (let i = 0; i < o.n; i++) {
      if (!m.inlier[k * o.n + i]) continue;
      all++;
      if (X[i][0] * C[0] + X[i][1] * C[1] > 0) near++;
    }
    worst = Math.min(worst, near / Math.max(1, all));
  }
  return worst;
}

export function estimateSigma(o: Observations, m: Model): number {
  const r: number[] = [];
  for (const k of registeredViews(m)) for (let i = 0; i < o.n; i++) if (m.inlier[k * o.n + i]) r.push(residual(o, m, k, i));
  return Math.min(SIGMA_MAX, Math.max(SIGMA_MIN, median(r))); // the fit absorbs part of the noise, so don't divide by 1.18
}

const residual = (o: Observations, m: Model, k: number, i: number): number =>
  reprojError(m.f, m.poses[k]!, m.X[3 * i], m.X[3 * i + 1], m.X[3 * i + 2], o.x[k * o.n + i], o.y[k * o.n + i]);

/** The registered view that agrees least with the others, if on fewer than half of the LEDs it shares with them; else -1. */
export function worstView(o: Observations, m: Model): number {
  const views = registeredViews(m);
  let worst = -1, share = MIN_INLIER_SHARE;
  for (const k of views) {
    let inl = 0, all = 0;
    for (let i = 0; i < o.n; i++) {
      if (Number.isNaN(o.x[k * o.n + i]) || !views.some((j) => j !== k && !Number.isNaN(o.x[j * o.n + i]))) continue;
      all++;
      inl += m.inlier[k * o.n + i];
    }
    const s = inl < MIN_VIEW_INLIERS ? 0 : inl / all;
    if (s < share) { share = s; worst = k; }
  }
  return worst;
}

/** Register the unplaced view that knows the most LEDs. False if none fits. */
export function addNextView(o: Observations, m: Model, sigma: number, strands: number[], rand: () => number): boolean {
  const waiting = m.poses
    .flatMap((p, k) => (p ? [] : [{ k, ids: Array.from({ length: o.n }, (_, i) => i).filter((i) => m.has[i] && !Number.isNaN(o.x[k * o.n + i])) }]))
    .sort((a, b) => b.ids.length - a.ids.length);
  for (const { k, ids } of waiting) {
    if (ids.length < MIN_VIEW_INLIERS) break;
    const X = Float64Array.from(ids.flatMap((i) => [m.X[3 * i], m.X[3 * i + 1], m.X[3 * i + 2]]));
    const uv = Float64Array.from(ids.flatMap((i) => [o.x[k * o.n + i], o.y[k * o.n + i]]));
    const got = absolutePose(m.f, X, uv, GATE * sigma * 2, rand);
    if (!got || got.inliers.length < Math.max(MIN_VIEW_INLIERS, MIN_INLIER_SHARE * ids.length) || got.spread * sigma > MAX_POSE_SPREAD) continue;
    m.poses[k] = got.pose;
    return true;
  }
  for (const { k } of waiting) {
    const pose = linkThroughStrands(o, m, k, strands, rand);
    if (!pose) continue;
    m.poses[k] = pose;
    return true;
  }
  return false;
}

/**
 * Place a view that shares LEDs with one placed view but (almost) none with the triangulated ones, as with spots 90°
 * apart. The relative pose gives everything but the length of the baseline; that follows from the strips being
 * continuous: an LED seen by the new pair is about as deep as the already known LEDs next to it on its strand.
 */
function linkThroughStrands(o: Observations, m: Model, k: number, strands: number[], rand: () => number): Model["poses"][number] {
  const strandOf = new Int32Array(o.n);
  let s = 0;
  forStrands(strands, (lo, hi) => strandOf.fill(s++, lo, hi));
  const partners = registeredViews(m).map((j) => ({ j, shared: sharedLeds(o, j, k).length })).sort((a, b) => b.shared - a.shared);
  for (const { j } of partners.slice(0, 2)) {
    const rel = relate(o, j, k, m.f, 0.01, rand);
    if (!rel) continue;
    const pair = emptyModel(o);
    pair.f = m.f;
    pair.poses[j] = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
    pair.poses[k] = rel.pose;
    triangulateAll(o, pair, GATE * SIGMA_START);
    const own = m.poses[j]!, ratios: number[] = [];
    for (let i = 0; i < o.n; i++) {
      if (!pair.has[i]) continue;
      const depth = pair.X[3 * i + 2];
      for (let q = Math.max(0, i - 4); q <= Math.min(o.n - 1, i + 4); q++) {
        if (!m.has[q] || strandOf[q] !== strandOf[i]) continue;
        ratios.push(toCamera(own, [m.X[3 * q], m.X[3 * q + 1], m.X[3 * q + 2]])[2] / depth);
      }
    }
    if (ratios.length < 8) continue;
    const scale = median(ratios), spread = median(ratios.map((r) => Math.abs(r - scale))) / scale;
    if (!(scale > 0) || spread > 0.04) continue;
    return composePose(own, rel.pose, scale);
  }
  return null;
}

export function toResult(views: ViewDetections[], o: Observations, { model: m, sigma }: Reconstruction, strands: number[]): SolveResult | null {
  dropStrandOutliers(m, strands);
  const frame = findUpright(m, views.map((v) => v.up));
  if (!frame) return null;
  for (const i of frame.stray) m.has[i] = 0;
  const measured = count(m.has);
  if (measured < MIN_SHARED) return null;

  // Upright, trunk on the z axis, first registered camera towards +x.
  const registered = registeredViews(m);
  const first = mulVec(frame.A, cameraCentre(m.poses[registered[0]]!));
  const az = Math.atan2(first[1] - frame.cy, first[0] - frame.cx), cos = Math.cos(az), sin = Math.sin(az);
  const A = mulMat([cos, sin, 0, -sin, cos, 0, 0, 0, 1], frame.A);
  const centre = [cos * frame.cx + sin * frame.cy, cos * frame.cy - sin * frame.cx, 0];
  const place = (p: ArrayLike<number>): number[] => mulVec(A, p).map((v, c) => v - centre[c]);
  const cams = m.poses.map((p) => p && place(cameraCentre(p)));
  const P = new Float64Array(3 * o.n);
  for (let i = 0; i < o.n; i++) if (m.has[i]) P.set(place(m.X.subarray(3 * i, 3 * i + 3)), 3 * i);

  const gap = fillGaps(P, m.has, strands, (i) => {
    const seen = registered.filter((k) => !Number.isNaN(o.x[k * o.n + i]));
    if (seen.length !== 1) return null;
    const k = seen[0], ray = [o.x[k * o.n + i] / m.f, o.y[k * o.n + i] / m.f, 1];
    return { C: cams[k]!, d: normalize(mulVec(A, mulTVec(m.poses[k]!.R, ray))) };
  });

  // Base and size from the second most extreme LED, so that no single LED decides them; the one beyond is clamped.
  const second = (value: (i: number) => number) => Float64Array.from({ length: o.n }, (_, i) => value(i)).sort()[Math.min(1, o.n - 1)];
  const z0 = second((i) => P[3 * i + 2]);
  const reach = Math.max(1e-9, -second((i) => -Math.max(Math.abs(P[3 * i]), Math.abs(P[3 * i + 1]))));
  const toGift = (p: ArrayLike<number>): Vec3 => [p[0] / reach, p[1] / reach, (p[2] - z0) / reach];
  const unit = (v: number) => Math.max(-1, Math.min(1, v));

  // LEDs seen by three or more views are what makes the camera poses rigid. With few of them (such as 4 spots 90° apart)
  // everything can fit perfectly and still be bent, so nothing measured deserves much confidence.
  let shared = 0;
  for (let i = 0; i < o.n; i++) if (m.has[i] && viewsOf(m, i) >= 3) shared++;
  const trust = Math.min(1, 0.4 + (2.4 * shared) / measured);

  const leds: Led[] = Array.from({ length: o.n }, (_, i) => {
    const [x, y, z] = toGift(P.subarray(3 * i, 3 * i + 3));
    let confidence: number;
    if (m.has[i]) {
      let seen = 0, sum = 0;
      for (const v of registered) if (m.inlier[v * o.n + i]) { seen++; sum += residual(o, m, v, i) ** 2; }
      const agreement = Math.exp(-sum / seen / (2 * (2.5 * sigma) ** 2));
      confidence = (seen >= 4 ? 1 : seen === 3 ? 0.9 : 0.7) * agreement * trust;
    } else {
      confidence = 0.3 / (1 + gap[i] / 3);
    }
    return { i, x: unit(x), y: unit(y), z: Math.max(0, z), confidence, interpolated: !m.has[i] };
  });

  return {
    coords: { version: 1, created: new Date().toISOString(), led_count: o.n, convention: "gift-normalized", strands: [...strands], leds },
    views: views.map((v, q) => {
      const cam = cams[q];
      if (!cam) return { registered: false, rmsPx: 0 };
      let sum = 0, cnt = 0;
      for (let i = 0; i < o.n; i++) if (m.has[i] && m.inlier[q * o.n + i]) { sum += residual(o, m, q, i) ** 2; cnt++; }
      return { registered: true, rmsPx: Math.sqrt(sum / Math.max(1, cnt)) * Math.max(v.width, v.height), position: toGift(cam) };
    }),
    measured,
    focal: m.f,
  };
}

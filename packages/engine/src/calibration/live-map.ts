// The map while walking: views arrive one after the other, the model grows with each and is polished now and then.
// Same ingredients as solveViews (solve.ts), which starts from nothing every time.
import type { ViewDetections } from "./decode.ts";
import { type Model, type Observations, bundleAdjust, registeredViews, triangulateAll } from "./solve-ba.ts";
import { viewsOf } from "./solve-frame.ts";
import { seededRandom } from "./solve-math.ts";
import {
  GATE, type Reconstruction, type SolveResult, addNextView, count, estimateSigma, grow, nearSideShare, resolveHandedness, startingPairs, toObservations,
  toResult, worstView,
} from "./solve.ts";

/** More views than this slow the phone down; the ones that add least are dropped. */
const MAX_VIEWS = 90;
/** The first model is built from this many views, and only among the latest ones if they never fit. */
const FIRST = 4, FIRST_WINDOW = 10;
const POLISH_EVERY = 10;

export class LiveMap {
  private views: ViewDetections[] = [];
  private rec: Reconstruction | null = null;
  private rand = seededRandom(0x71fe);
  private sincePolish = 0;
  private n: number;

  constructor(private strands: number[]) {
    this.n = strands.reduce((a, b) => a + b, 0);
  }

  get size(): number { return this.views.length; }

  /** Add views and return the map, or null while there is none. */
  add(...views: ViewDetections[]): SolveResult | null {
    this.views.push(...views);
    this.sincePolish += views.length;
    let o = toObservations(this.views, this.n);
    if (!this.rec) {
      if (this.views.length < FIRST) return null;
      for (const start of startingPairs(o, this.rand, Math.max(0, this.views.length - FIRST_WINDOW)).slice(0, 2)) {
        const r = grow(o, start, this.strands, this.rand);
        if (r && registeredViews(r.model).length >= FIRST - 1 && (!this.rec || r.score > this.rec.score)) this.rec = r;
      }
      return this.result(o);
    }
    this.extend(o);
    const m = this.rec.model;
    let placed = 0;
    while (placed < 8 && addNextView(o, m, this.rec.sigma, this.strands, this.rand)) { placed++; this.refine(o, [1.6, 1], 3); }
    if (this.sincePolish >= POLISH_EVERY) this.polish(o, [4, 2, 1], 5);
    if (this.views.length > MAX_VIEWS) { this.thin(o); o = toObservations(this.views, this.n); }
    return this.result(o);
  }

  /** The best map from everything seen: closes the loop, drops what doesn't fit. Takes a little longer. */
  finish(): SolveResult | null {
    const o = toObservations(this.views, this.n);
    if (!this.rec) return null;
    this.polish(o, [8, 4, 2, 1, 1, 1], 10);
    for (let bad = worstView(o, this.rec.model); bad >= 0 && registeredViews(this.rec.model).length > 3; bad = worstView(o, this.rec.model)) {
      this.rec.model.poses[bad] = null;
      this.refine(o, [2, 1], 6);
    }
    return this.result(o);
  }

  private refine(o: Observations, gates: number[], iterations: number): void {
    const r = this.rec!;
    for (const g of gates) {
      triangulateAll(o, r.model, GATE * r.sigma * g);
      bundleAdjust(o, r.model, r.sigma, iterations);
      if (g === 1) r.sigma = estimateSigma(o, r.model);
    }
  }

  private polish(o: Observations, gates: number[], iterations: number): void {
    this.sincePolish = 0;
    this.refine(o, gates, iterations);
    const r = this.rec!;
    // A few views from one side can't tell the tree from its mirror image yet; more can.
    if (registeredViews(r.model).length <= 30 || nearSideShare(o, r.model) < 0.7) {
      const fixed = resolveHandedness(o, r.model, r.sigma, 6);
      if (fixed.model !== r.model) { r.model = fixed.model; this.refine(o, [4, 2, 1], 8); }
    }
    triangulateAll(o, r.model, GATE * r.sigma);
  }

  /** Room for the new views in the model. */
  private extend(o: Observations): void {
    const m = this.rec!.model;
    while (m.poses.length < o.views) m.poses.push(null);
    const inlier = new Uint8Array(o.views * o.n);
    inlier.set(m.inlier);
    m.inlier = inlier;
  }

  /** Drop the view whose LEDs the others know best. Never the first placed one: it sets the frame. */
  private thin(o: Observations): void {
    const m = this.rec!.model, seen = Array.from({ length: o.n }, (_, i) => viewsOf(m, i));
    let drop = -1, most = -1;
    const first = registeredViews(m)[0];
    for (let k = 0; k < o.views - 3; k++) {
      if (k === first) continue;
      let sum = 0, cnt = 0;
      for (let i = 0; i < o.n; i++) if (m.inlier[k * o.n + i]) { sum += 1 / seen[i]; cnt++; }
      const spare = cnt ? cnt / sum : Infinity; // harmonic mean: LEDs seen by few views weigh most
      if (spare > most) { most = spare; drop = k; }
    }
    if (drop < 0) return;
    this.views.splice(drop, 1);
    m.poses.splice(drop, 1);
    const inlier = new Uint8Array(this.views.length * o.n);
    inlier.set(m.inlier.subarray(0, drop * o.n));
    inlier.set(m.inlier.subarray((drop + 1) * o.n), drop * o.n);
    m.inlier = inlier;
  }

  private result(o: Observations): SolveResult | null {
    if (!this.rec) return null;
    const m: Model = this.rec.model;
    if (count(m.has) === 0) return null;
    // toResult discards doubtful LEDs from the model it is given: keep ours.
    return toResult(this.views, o, { ...this.rec, model: { ...m, has: m.has.slice() } }, this.strands);
  }
}

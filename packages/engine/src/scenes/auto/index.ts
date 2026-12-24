// OWNER: S4. Auto show: a scene that plays the other scenes in turn, with crossfades and drifting params.
import type { Inputs, ParamSpec, ParamValues, Scene, SceneContext, SceneDef } from "../../types.ts";

/** Seconds the next scene is stepped in the dark before its fade begins (fire needs a few seconds to grow). */
const WARMUP = 6;
/** When two scenes together cost more than this per step (ms), they step on alternate calls with double dt. */
const COST_BUDGET_MS = 8;
/** Seconds before retrying when no scene could be created. */
const RETRY_S = 5;
/** Parameter drift: at most this share of a param's range around its default, at variation = 1. */
const DRIFT_RANGE = 0.3;
/** ...and at most this share of the way to its min or max, so a small default never drifts to 0 (a black tree). */
const DRIFT_ROOM = 0.6;
/** Colour drift: hue shift in degrees at variation = 1. */
const DRIFT_HUE = 15;

export interface AutoShowOptions {
  /** Seed for the playlist and the drift phases. Default: random. */
  seed?: number;
  /** Clock in ms, to measure step costs (injectable for tests). */
  now?: () => number;
  /** Called when a scene has finished fading in and is the one on show. */
  onSwitch?: (sceneId: string) => void;
}

const autoParams: ParamSpec[] = [
  { key: "scene_time", label: "Time per scene", type: "number", min: 5, max: 600, step: 5, default: 75, unit: "s" },
  { key: "fade_time", label: "Crossfade", type: "number", min: 0.5, max: 20, step: 0.5, default: 4, unit: "s" },
  { key: "variation", label: "Variation", type: "number", min: 0, max: 1, step: 0.05, default: 0.6 },
  { key: "order", label: "Order", type: "select", options: ["shuffled", "in order"], default: "shuffled" },
];
/** A switch per scene, to leave it out. Ids are kebab-case, so these can't clash with the keys above. */
const playKey = (d: SceneDef) => `play-${d.id}`;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smootherstep = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
};

// ---------- colour drift (sRGB hex, hue only) ----------

function hexToHsv(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return null;
  const r = parseInt(m[1]!, 16) / 255, g = parseInt(m[2]!, 16) / 255, b = parseInt(m[3]!, 16) / 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  let h = 0;
  if (d > 0) {
    if (mx === r) h = ((g - b) / d + 6) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return [h * 60, mx === 0 ? 0 : d / mx, mx];
}

function hsvToHex(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    const c = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(c * 255).toString(16).padStart(2, "0");
  };
  return `#${f(5)}${f(3)}${f(1)}`;
}

// ---------- drifting params ----------

interface Drift {
  key: string;
  kind: "number" | "color";
  min: number;
  max: number;
  def: number;
  hsv: [number, number, number];
  w1: number; p1: number; w2: number; p2: number;
}

/** Smooth bounded wander in [-1, 1], flattened near 0 so the defaults are favoured. */
function wander(d: Drift, t: number): number {
  const s = 0.6 * Math.sin(d.w1 * t + d.p1) + 0.4 * Math.sin(d.w2 * t + d.p2);
  return s * Math.abs(s);
}

function makeDrifts(specs: ParamSpec[], rnd: () => number): Drift[] {
  const out: Drift[] = [];
  const base = (key: string, kind: Drift["kind"]): Drift => ({
    key, kind, min: 0, max: 0, def: 0, hsv: [0, 0, 0],
    // periods 35-90 s and 90-220 s
    w1: (2 * Math.PI) / (35 + 55 * rnd()), p1: 2 * Math.PI * rnd(),
    w2: (2 * Math.PI) / (90 + 130 * rnd()), p2: 2 * Math.PI * rnd(),
  });
  for (const s of specs) {
    if (s.advanced) continue;
    if (s.type === "number" && s.max > s.min && !(s.step !== undefined && s.step >= 1)) {
      const d = base(s.key, "number");
      d.min = s.min; d.max = s.max; d.def = s.default;
      out.push(d);
    } else if (s.type === "color") {
      const hsv = hexToHsv(s.default);
      if (!hsv) continue;
      const d = base(s.key, "color");
      d.hsv = hsv;
      out.push(d);
    }
  }
  return out;
}

// ---------- children ----------

interface Child {
  def: SceneDef;
  scene: Scene;
  params: ParamValues; // complete, reused every step
  drifts: Drift[];
  t: number; // child clock, for drift
  age: number; // seconds as the sole scene on show
  owed: number; // dt not yet stepped (alternate-frame stepping)
  dead: boolean;
  buf: Float32Array; // last good frame
}

export function makeAutoShow(pool: SceneDef[], opts: AutoShowOptions = {}): SceneDef[] {
  if (pool.length === 0) return [];
  const defs = pool.slice();
  return [{
    id: "auto-show",
    name: "Auto show",
    description: "Plays every scene in turn with crossfades, drifting each scene's parameters slowly.",
    params: [...autoParams, ...defs.map((d): ParamSpec => ({ key: playKey(d), label: `Play ${d.name}`, type: "boolean", default: true, advanced: true }))],
    create: (ctx) => new AutoShow(ctx, defs, opts),
  }];
}

class AutoShow implements Scene {
  private rnd: () => number;
  private now: () => number;
  private bag: SceneDef[] = [];
  private last?: SceneDef;
  private broken = new Set<SceneDef>();
  private costs = new Map<string, number>(); // ms per step call, by scene id
  private cur?: Child;
  private inc?: Child;
  private fading = false;
  private progress = 0;
  private calls = 0;
  private clock = 0;
  private retryAt = 0;
  private tmp: Float32Array;

  constructor(private ctx: SceneContext, private defs: SceneDef[], private opts: AutoShowOptions) {
    this.rnd = mulberry32(opts.seed ?? Math.floor(Math.random() * 2 ** 32));
    this.now = opts.now ?? (() => performance.now());
    this.tmp = new Float32Array(3 * ctx.count);
  }

  // ----- playlist -----

  private off = new Set<SceneDef>(); // switched off by the viewer
  private inOrder = false;

  private usable(d: SceneDef): boolean {
    return !this.broken.has(d) && !this.off.has(d);
  }

  /** Scenes that could follow the current one. */
  private others(): number {
    let n = 0;
    for (const d of this.defs) if (d !== this.cur?.def && this.usable(d)) n++;
    return n;
  }

  private readPlaylist(params: ParamValues) {
    this.inOrder = params.order === "in order";
    this.off.clear();
    for (const d of this.defs) if (params[playKey(d)] === false) this.off.add(d);
    // with everything switched off there would be no show: play it all
    if (!this.defs.some((d) => this.usable(d))) this.off.clear();
  }

  /** Shuffled bag: everything once before anything repeats, never the same scene twice in a row. */
  private nextDef(): SceneDef | undefined {
    if (this.inOrder) {
      this.bag = [];
      const n = this.defs.length, at = this.last ? this.defs.indexOf(this.last) : -1;
      for (let k = 1; k <= n; k++) {
        const d = this.defs[(at + k) % n]!;
        if (this.usable(d)) return (this.last = d);
      }
      return undefined;
    }
    for (let guard = 0; guard < 2; guard++) {
      this.bag = this.bag.filter((d) => this.usable(d));
      if (this.bag.length === 0) {
        const live = this.defs.filter((d) => this.usable(d));
        for (let i = live.length - 1; i > 0; i--) {
          const j = Math.floor(this.rnd() * (i + 1));
          [live[i], live[j]] = [live[j]!, live[i]!];
        }
        // the bag is popped from the end: don't start with what just played
        if (live.length > 1 && live[live.length - 1] === this.last) {
          const j = Math.floor(this.rnd() * (live.length - 1));
          [live[live.length - 1], live[j]] = [live[j]!, live[live.length - 1]!];
        }
        this.bag = live;
      }
      const d = this.bag.pop();
      if (d) {
        this.last = d;
        return d;
      }
    }
    return undefined;
  }

  /** Create the next scene from the bag, skipping (and logging) any that throw. */
  private spawn(): Child | undefined {
    for (let tries = this.defs.length; tries > 0; tries--) {
      const def = this.nextDef();
      if (!def) break;
      try {
        const c = this.ctx;
        const scene = def.create({ positions: c.positions, count: c.count, bounds: c.bounds, strands: c.strands });
        return {
          def, scene, params: {}, drifts: makeDrifts(def.params, this.rnd),
          t: 0, age: 0, owed: 0, dead: false, buf: new Float32Array(3 * c.count),
        };
      } catch (e) {
        this.kill(def, e);
      }
    }
    this.retryAt = this.clock + RETRY_S;
    return undefined;
  }

  private kill(def: SceneDef, e: unknown) {
    console.error(`Auto show: scene "${def.id}" threw and is skipped:`, e);
    this.broken.add(def);
  }

  private drop(c: Child | undefined) {
    try {
      c?.scene.dispose?.();
    } catch (e) {
      console.error(`Auto show: dispose of "${c?.def.id}" threw:`, e);
    }
  }

  // ----- params -----

  private fillParams(c: Child, variation: number) {
    const p = c.params;
    for (const s of c.def.params) if (p[s.key] === undefined) p[s.key] = s.default;
    for (const d of c.drifts) {
      const w = wander(d, c.t) * variation;
      if (d.kind === "number") {
        const room = w < 0 ? d.def - d.min : d.max - d.def;
        p[d.key] = d.def + w * Math.min(DRIFT_RANGE * (d.max - d.min), DRIFT_ROOM * room);
      } else {
        p[d.key] = hsvToHex((((d.hsv[0] + w * DRIFT_HUE) % 360) + 360) % 360, d.hsv[1], d.hsv[2]);
      }
    }
  }

  // ----- Scene -----

  step(dt: number, params: ParamValues, inputs: Inputs): void {
    const sceneTime = Math.max(0.1, Number(params.scene_time ?? 75));
    const fadeTime = Math.max(0.05, Number(params.fade_time ?? 4));
    const variation = Math.min(1, Math.max(0, Number(params.variation ?? 0.6)));
    this.readPlaylist(params);
    this.calls++;
    this.clock += dt;

    if (!this.cur && this.clock >= this.retryAt) {
      this.cur = this.spawn();
      if (this.cur) this.opts.onSwitch?.(this.cur.def.id);
    }
    const cur = this.cur;
    if (!cur) return;
    cur.t += dt;
    if (this.inc) this.inc.t += dt;

    // an incoming scene that nobody has seen, and that died or was switched off, is simply replaced
    if (this.inc && !this.fading && (this.inc.dead || this.off.has(this.inc.def))) {
      this.drop(this.inc);
      this.inc = undefined;
    }

    if (this.fading) {
      this.progress += dt / fadeTime;
      if (this.progress >= 1) this.finishFade();
    } else {
      cur.age += dt;
      const unwanted = cur.dead || this.off.has(cur.def), due = cur.age >= sceneTime || unwanted;
      if (this.others() > 0 && !this.inc && this.clock >= this.retryAt && (unwanted || cur.age >= sceneTime - WARMUP)) {
        this.inc = this.spawn();
      }
      if (this.inc && due) {
        this.fading = true;
        this.progress = 0;
      }
    }

    const a = this.cur!;
    const b = this.inc;
    const costA = this.costs.get(a.def.id) ?? 0;
    const costB = b ? this.costs.get(b.def.id) ?? 0 : 0;
    const alternate = b !== undefined && !a.dead && !b.dead && costA + costB > COST_BUDGET_MS;
    this.stepChild(a, dt, variation, inputs, !alternate || (this.calls & 1) === 0);
    if (b) this.stepChild(b, dt, variation, inputs, !alternate || (this.calls & 1) === 1);
  }

  private stepChild(c: Child, dt: number, variation: number, inputs: Inputs, go: boolean) {
    c.owed += dt;
    if (c.dead || !go) return;
    this.fillParams(c, variation);
    const t0 = this.now();
    try {
      c.scene.step(c.owed, c.params, inputs);
    } catch (e) {
      c.dead = true;
      this.kill(c.def, e);
    }
    c.owed = 0;
    const ms = this.now() - t0;
    const est = this.costs.get(c.def.id);
    // spikes (JIT, GC) count for little
    this.costs.set(c.def.id, est === undefined ? ms : 0.95 * est + 0.05 * Math.min(ms, 3 * est + 1));
  }

  private finishFade() {
    this.drop(this.cur);
    this.cur = this.inc;
    this.inc = undefined;
    this.fading = false;
    this.progress = 0;
    if (this.cur) {
      this.cur.age = 0;
      this.opts.onSwitch?.(this.cur.def.id);
    }
  }

  /** Sample a child into its buffer. A throwing scene may leave junk in the target, so it samples into a scratch first. */
  private sampleChild(c: Child): Float32Array {
    if (!c.dead) {
      try {
        c.scene.sample(this.tmp);
        const t = this.tmp, b = c.buf;
        for (let i = 0; i < b.length; i++) {
          const v = t[i]!;
          b[i] = Number.isFinite(v) ? v : 0;
        }
      } catch (e) {
        c.dead = true;
        this.kill(c.def, e);
      }
    }
    return c.buf;
  }

  sample(out: Float32Array): void {
    if (!this.cur) {
      out.fill(0);
      return;
    }
    const a = this.sampleChild(this.cur);
    if (!this.fading || !this.inc) {
      out.set(a);
      return;
    }
    const b = this.sampleChild(this.inc);
    // linear-light mix: weights sum to 1, so no dip and no spike
    const w = smootherstep(this.progress), u = 1 - w;
    for (let i = 0; i < out.length; i++) out[i] = u * a[i]! + w * b[i]!;
  }

  dispose(): void {
    this.drop(this.cur);
    this.drop(this.inc);
    this.cur = this.inc = undefined;
  }
}

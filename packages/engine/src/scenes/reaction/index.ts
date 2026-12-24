// OWNER: S9. Reaction-diffusion living patterns.
import { ColorParams } from "../../color/util.ts";
import type { ParamValues, Rgb, Scene, SceneContext, SceneDef } from "../../types.ts";
import { GrayScott, NX, NY, NZ } from "./sim.ts";

/** Grid cell size in tree units at scale 1: spots and worms come out about 0.3–0.4 thick. */
const CELL = 0.07;
/** Iterations per second at speed 1, and the most one step may run. */
const RATE = 420, MAX_ITER = 14;
/** How far the travelling wave pushes the kill rate. */
const WAVE_K = 0.0015;

const REGIMES = {
  spots: { feed: 0.032, kill: 0.0625 },
  worms: { feed: 0.046, kill: 0.063 },
  coral: { feed: 0.047, kill: 0.0598 },
  lace: { feed: 0.039, kill: 0.059 }, // only on the drift path: restless, mostly filled, with moving holes
};
const PATH = [REGIMES.spots, REGIMES.worms, REGIMES.coral, REGIMES.lace];

/** Linear RGB: empty space, pattern, its deep interior, growing edges, dissolving edges. */
interface Palette { bg: Rgb; body: Rgb; core: Rgb; grow: Rgb; fade: Rgb }
export const PALETTES: Record<string, Palette> = {
  reef: { bg: [0, 0.014, 0.05], body: [0.85, 0.11, 0.05], core: [0.4, 0, 0.16], grow: [1.7, 0.9, 0.12], fade: [0, 0.22, 0.45] },
  biolume: { bg: [0.012, 0, 0.045], body: [0, 0.5, 0.32], core: [0, 0.07, 0.55], grow: [0.5, 1.7, 0.45], fade: [0.35, 0, 0.6] },
  magma: { bg: [0.035, 0, 0.022], body: [0.95, 0.17, 0], core: [0.42, 0, 0.015], grow: [1.8, 1.05, 0.08], fade: [0.32, 0, 0.3] },
  orchid: { bg: [0, 0.028, 0.018], body: [0.6, 0.03, 0.6], core: [0.14, 0.02, 0.7], grow: [1.6, 0.45, 0.9], fade: [0, 0.36, 0.22] },
};
/** What "shift" goes through. */
const NAMES = Object.keys(PALETTES);
/** Only when picked. */
const EXTRA: Record<string, Palette> = {
  gold: { bg: [0.03, 0.005, 0], body: [0.9, 0.3, 0.015], core: [0.55, 0.06, 0], grow: [1.8, 1, 0.3], fade: [0.35, 0.04, 0] },
  christmas: { bg: [0, 0.03, 0.006], body: [0.9, 0.02, 0.01], core: [0.35, 0, 0.01], grow: [1.7, 0.85, 0.1], fade: [0, 0.4, 0.04] },
  frost: { bg: [0, 0.008, 0.05], body: [0.12, 0.45, 0.9], core: [0.01, 0.06, 0.7], grow: [1.2, 1.5, 1.7], fade: [0, 0.12, 0.4] },
};
/** "shift": each palette holds, then blends into the next. */
const PALETTE_S = 50, PALETTE_FADE_S = 14;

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

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class LivingPatterns implements Scene {
  readonly sim = new GrayScott();
  /** Current reaction rates (eased toward the regime's). */
  feed: number;
  kill: number;
  private rand: () => number;
  private n: number;
  private cx: number;
  private cy: number;
  private z0: number;
  private v: Float32Array; // pattern at each LED
  private slow: Float32Array; // the same, low-passed: the difference says growing or dissolving
  private colors: Palette = { bg: [0, 0, 0], body: [0, 0, 0], core: [0, 0, 0], grow: [0, 0, 0], fade: [0, 0, 0] };
  private angle: number;
  private rise = 0;
  private twist = 0.5;
  private gain = 1;
  private edges = 1;
  private readonly custom = new ColorParams();
  private scale = 1;
  private wave = 0;
  private iterations = 0;
  private journey: number; // position on the drift path, in legs
  private paletteT: number;
  private nextDrop = 0.5;
  private nextCheck = 1;
  private time = 0;
  private started = false;

  constructor(private ctx: SceneContext, seed: number) {
    this.rand = mulberry32(seed);
    this.n = ctx.count;
    this.cx = (ctx.bounds.min[0] + ctx.bounds.max[0]) / 2;
    this.cy = (ctx.bounds.min[1] + ctx.bounds.max[1]) / 2;
    this.z0 = ctx.bounds.min[2];
    this.v = new Float32Array(this.n);
    this.slow = new Float32Array(this.n);
    this.angle = this.rand() * 2 * Math.PI;
    this.journey = Math.floor(this.rand() * (PATH.length - 1)) + 0.3; // lace blooms too hard from a fresh start
    this.paletteT = Math.floor(this.rand() * NAMES.length) * PALETTE_S;
    const start = PATH[Math.floor(this.journey)]!;
    this.feed = start.feed;
    this.kill = start.kill;
    this.sim.preseed(this.rand);
    for (let i = 0; i < 80; i++) this.sim.iterate(this.feed, this.kill, WAVE_K, 0);
  }

  step(dt: number, params: ParamValues): void {
    const speed = Number(params.speed);
    const drift = Number(params.drift_period);
    this.scale = Math.max(0.3, Number(params.scale));
    this.time += dt;
    this.twist = Number(params.twist);
    this.gain = Number(params.brightness);
    this.edges = Number(params.edges);
    const restless = WAVE_K * Number(params.restless);
    this.angle = (this.angle + Number(params.swirl) * dt) % (2 * Math.PI);
    this.rise += Number(params.rise) * dt;
    this.wave = (this.wave + 0.55 * speed * dt) % (2 * Math.PI);
    this.paletteT += dt;

    const regime = REGIMES[params.regime as keyof typeof REGIMES];
    let target: { feed: number; kill: number };
    if (regime) target = regime;
    else {
      this.journey = (this.journey + (dt * PATH.length) / drift) % PATH.length;
      const leg = Math.floor(this.journey);
      const a = PATH[leg]!, b = PATH[(leg + 1) % PATH.length]!;
      const t = smooth(0.45, 1, this.journey - leg);
      target = { feed: a.feed + (b.feed - a.feed) * t, kill: a.kill + (b.kill - a.kill) * t };
    }
    const ease = 1 - Math.exp(-dt / 1.5);
    this.feed += (target.feed - this.feed) * ease;
    this.kill += (target.kill - this.kill) * ease;

    // Events: a new colony or a wound somewhere on the tree, so there is always something to watch.
    const every = Number(params.drops);
    if (every > 0 && (this.nextDrop -= dt * speed * every) <= 0) {
      this.nextDrop = 0.6 + 0.8 * this.rand();
      const seed = this.rand() < 0.55;
      this.dropAtLed(seed ? 2.6 : 4.5, seed);
    }
    if ((this.nextCheck -= dt) <= 0) {
      this.nextCheck = 0.5;
      const fill = this.sim.fill();
      if (fill < 0.14) for (let k = 0; k < 8; k++) this.dropAtLed(2.6, true);
      else if (fill > 0.62) for (let k = 0; k < 5; k++) this.dropAtLed(5, false);
    }

    this.iterations += RATE * speed * dt;
    const todo = Math.min(MAX_ITER, Math.floor(this.iterations));
    this.iterations = Math.min(1, this.iterations - todo);
    for (let i = 0; i < todo; i++) this.sim.iterate(this.feed, this.kill, restless, this.wave);

    this.look(dt);
    this.blendPalette(String(params.palette), params);
  }

  /** Where LED i currently reads the grid (in cells): the pattern slowly turns and climbs through the tree. */
  private cell(i: number, out: Float32Array): void {
    const p = this.ctx.positions;
    const x = p[3 * i]! - this.cx, y = p[3 * i + 1]! - this.cy, z = p[3 * i + 2]! - this.z0;
    const a = this.angle + this.twist * z;
    const c = Math.cos(a), s = Math.sin(a);
    const k = 1 / (CELL * this.scale);
    out[0] = (c * x - s * y) * k + NX / 2;
    out[1] = (s * x + c * y) * k + NY / 2;
    out[2] = (z - 1.25) * k + NZ / 2 - this.rise / CELL;
  }

  private tmp = new Float32Array(3);

  private dropAtLed(radius: number, seed: boolean): void {
    this.cell(Math.floor(this.rand() * this.n), this.tmp);
    this.sim.drop(this.tmp[0]!, this.tmp[1]!, this.tmp[2]!, radius, seed);
  }

  private look(dt: number): void {
    const a = this.started ? 1 - Math.exp(-dt / 0.7) : 1;
    this.started = true;
    const t = this.tmp;
    for (let i = 0; i < this.n; i++) {
      this.cell(i, t);
      const v = this.sim.at(t[0]!, t[1]!, t[2]!);
      this.v[i] = v;
      this.slow[i] = this.slow[i]! + (v - this.slow[i]!) * a;
    }
  }

  private blendPalette(name: string, params: ParamValues): void {
    const own = (key: string) => this.custom.get(params, key);
    let from = name === "custom"
      ? { bg: own("bg_color"), body: own("body_color"), core: own("core_color"), grow: own("grow_color").map((v) => 1.8 * v) as Rgb, fade: own("fade_color") }
      : PALETTES[name] ?? EXTRA[name];
    let to = from, t = 0;
    if (!from) {
      const k = Math.floor(this.paletteT / PALETTE_S);
      from = PALETTES[NAMES[k % NAMES.length]!]!;
      to = PALETTES[NAMES[(k + 1) % NAMES.length]!]!;
      t = smooth(PALETTE_S - PALETTE_FADE_S, PALETTE_S, this.paletteT - k * PALETTE_S);
    }
    for (const key of ["bg", "body", "core", "grow", "fade"] as const) {
      for (let c = 0; c < 3; c++) this.colors[key][c] = from[key][c]! + (to![key][c]! - from[key][c]!) * t;
    }
  }

  sample(out: Float32Array): void {
    const { bg, body, core, grow, fade } = this.colors;
    for (let i = 0; i < this.n; i++) {
      const v = this.v[i]!;
      const s = smooth(0.07, 0.24, v); // inside the pattern or not
      const deep = smooth(0.24, 0.36, v);
      const d = (v - this.slow[i]!) * 11;
      // edges that are advancing flare up, retreating ones leave a cool afterglow
      const g = Math.min(1, this.edges * smooth(0.2, 1.2, d) * smooth(0.02, 0.14, v));
      const f = smooth(0.12, 1, -d) * (1 - deep);
      for (let c = 0; c < 3; c++) {
        let x = bg[c]! + (body[c]! - bg[c]!) * s;
        x += (core[c]! - x) * deep;
        x += (grow[c]! - x) * g;
        x += (fade[c]! - x) * Math.min(1, f * 0.65 * this.edges);
        out[3 * i + c] = x * this.gain;
      }
    }
  }
}

let created = 0; // a different pattern every time the scene starts

export const reactionScenes: SceneDef[] = [
  {
    id: "living-patterns",
    name: "Living patterns",
    description: "Chemical reaction–diffusion: coral, spots and worms that grow, split and dissolve on the tree.",
    params: [
      { key: "speed", label: "Speed", type: "number", min: 0.2, max: 2, step: 0.05, default: 1 },
      { key: "scale", label: "Pattern size", type: "number", min: 0.7, max: 1.7, step: 0.05, default: 1 },
      { key: "regime", label: "Regime", type: "select", options: ["drift", "spots", "worms", "coral"], default: "drift" },
      { key: "palette", label: "Palette", type: "select", options: ["shift", ...NAMES, ...Object.keys(EXTRA), "custom"], default: "shift" },
      { key: "brightness", label: "Pattern brightness", type: "number", min: 0.1, max: 3, step: 0.05, default: 1 },
      { key: "edges", label: "Glow of moving edges", type: "number", min: 0, max: 2, step: 0.05, default: 1 },
      { key: "body_color", label: "Custom: pattern", type: "color", default: "#f26a18", advanced: true },
      { key: "core_color", label: "Custom: inside", type: "color", default: "#b01040", advanced: true },
      { key: "grow_color", label: "Custom: growing edges", type: "color", default: "#ffe080", advanced: true },
      { key: "fade_color", label: "Custom: dissolving edges", type: "color", default: "#6020a0", advanced: true },
      { key: "bg_color", label: "Custom: background", type: "color", default: "#080c20", advanced: true },
      { key: "drift_period", label: "Drift cycle", type: "number", min: 30, max: 600, step: 5, default: 75, unit: "s", advanced: true },
      { key: "drops", label: "New growth and wounds", type: "number", min: 0, max: 3, step: 0.1, default: 1, advanced: true },
      { key: "swirl", label: "Swirl", type: "number", min: -0.5, max: 0.5, step: 0.01, default: 0.07, unit: "rad/s", advanced: true },
      { key: "rise", label: "Rise", type: "number", min: -0.3, max: 0.3, step: 0.01, default: 0.03, unit: "/s", advanced: true },
      { key: "twist", label: "Twist", type: "number", min: -2, max: 2, step: 0.05, default: 0.5, unit: "rad/m", advanced: true },
      { key: "restless", label: "Restlessness", type: "number", min: 0, max: 2, step: 0.05, default: 1, advanced: true },
    ],
    create: (ctx) => new LivingPatterns(ctx, 11 + 7919 * created++),
  },
];

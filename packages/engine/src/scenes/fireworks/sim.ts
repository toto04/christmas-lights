// OWNER: S7. Particle simulation behind the fireworks scene.
// Sparks are splatted as soft blobs onto nearby LEDs; a per-LED glow that decays over time makes the trails.
// The LEDs sit on the outside of the tree, so anything flying inside or beyond it is invisible: rockets climb
// just under the surface and sparks are gently drawn back onto it as they age ("draping").
import type { Rgb, SceneContext, Vec3 } from "../../types.ts";

export const BURST_TYPES = ["sphere", "ring", "willow", "crackle", "double"] as const;
export type BurstType = (typeof BURST_TYPES)[number];

export interface FireworkParams {
  rate: number; // launches per second outside the finale
  burst_size: number; // radius of a burst, tree units
  gravity: number; // multiplier
  trail: number; // seconds of afterglow
  finale: boolean;
  finale_every: number; // seconds
  brightness: number;
  kind: string; // a BurstType, or "mixed"
  colors: string; // a key of PALETTES, or "custom"
  sparks: number; // sparks per burst, multiplier
  spark_life: number; // multiplier
  rocket_speed: number; // multiplier
  wind: number; // blows sparks around the tree
}

/** Saturated, harmonious pairs (linear RGB). At least one channel of each colour is near zero. */
type Pairs = [Rgb, Rgb][];
const MIXED: Pairs = [
  [[1, 0.02, 0.01], [1, 0.36, 0]],
  [[1, 0, 0.45], [0.3, 0.01, 1]],
  [[0, 0.75, 1], [0.02, 0.08, 1]],
  [[0.02, 1, 0.08], [0.65, 1, 0]],
  [[1, 0.42, 0.01], [1, 0.04, 0]],
  [[1, 0.04, 0.2], [0, 0.7, 1]],
  [[0, 1, 0.35], [0, 0.18, 1]],
  [[0.6, 0, 1], [1, 0.45, 0]],
];
const GOLD: Rgb = [1, 0.4, 0.03];
/** `ember` is the colour of rockets, their tails and willows. */
export const PALETTES: Record<string, { pairs: Pairs; ember: Rgb }> = {
  mixed: { pairs: MIXED, ember: GOLD },
  gold: { ember: GOLD, pairs: [[[1, 0.42, 0.02], [1, 0.12, 0]], [[1, 0.5, 0.08], [1, 0.3, 0]], [[1, 0.2, 0], [1, 0.48, 0.05]]] },
  "red & green": { ember: GOLD, pairs: [[[1, 0.02, 0.01], [0.03, 1, 0.05]], [[0.03, 1, 0.05], [1, 0.36, 0]], [[1, 0.01, 0.03], [1, 0.4, 0.03]]] },
  ice: { ember: [0.35, 0.7, 1], pairs: [[[0, 0.6, 1], [0.02, 0.06, 1]], [[0.1, 0.85, 1], [0, 0.3, 1]], [[0.02, 0.1, 1], [0.3, 0.8, 1]]] },
  pink: { ember: [1, 0.25, 0.2], pairs: [[[1, 0, 0.35], [0.45, 0.01, 1]], [[1, 0.1, 0.3], [1, 0.3, 0.05]], [[0.6, 0, 1], [1, 0.02, 0.5]]] },
};
const GLITTER: Rgb = [1, 0.85, 0.55];

export const MAX_SPARKS = 1600;
const MAX_ROCKETS = 16;

const SPARK = 0, EMBER = 1, CRACKLER = 2, GLINT = 3, FLASH = 4;
const CELL = 0.18;
const Z_BINS = 10, A_BINS = 8;
const G = 0.55; // tree units / s^2 at gravity = 1
const FIRST_FINALE = 47, FINALE_BUILD = 13, FINALE_REST = 4;

export class FireworksSim {
  // look, taken from the parameters every step
  private pairs = MIXED;
  private ember = GOLD;
  private kindWanted = -1; // index into BURST_TYPES, -1 = mixed
  private sparks = 1;
  private sparkLife = 1;

  // sparks (structure of arrays, dense: 0..count-1 alive)
  count = 0;
  private readonly px = new Float32Array(MAX_SPARKS);
  private readonly py = new Float32Array(MAX_SPARKS);
  private readonly pz = new Float32Array(MAX_SPARKS);
  private readonly vx = new Float32Array(MAX_SPARKS);
  private readonly vy = new Float32Array(MAX_SPARKS);
  private readonly vz = new Float32Array(MAX_SPARKS);
  private readonly age = new Float32Array(MAX_SPARKS);
  private readonly life = new Float32Array(MAX_SPARKS);
  private readonly drag = new Float32Array(MAX_SPARKS);
  private readonly heavy = new Float32Array(MAX_SPARKS);
  private readonly radius = new Float32Array(MAX_SPARKS);
  private readonly power = new Float32Array(MAX_SPARKS);
  private readonly linger = new Float32Array(MAX_SPARKS); // trail length multiplier
  private readonly cr = new Float32Array(MAX_SPARKS);
  private readonly cg = new Float32Array(MAX_SPARKS);
  private readonly cb = new Float32Array(MAX_SPARKS);
  private readonly kind = new Uint8Array(MAX_SPARKS);

  readonly rockets = Array.from({ length: MAX_ROCKETS }, () => ({
    on: false, t: 0, dur: 1, angle: 0, spin: 0, z: 0, zEnd: 0, type: "sphere" as BurstType, pair: 0, tail: 0,
  }));
  /** Second bursts waiting to go off. */
  private readonly echoes = Array.from({ length: MAX_ROCKETS }, () => ({ t: -1, x: 0, y: 0, z: 0, pair: 0 }));

  private readonly glow: Float32Array; // afterglow per LED
  private readonly now: Float32Array; // light from sparks in the current step
  private readonly tau: Float32Array; // per LED trail multiplier
  private readonly nowTau: Float32Array;

  // LED lookup grid
  private readonly cellStart: Int32Array;
  private readonly cellLed: Int32Array;
  private readonly dim: [number, number, number];
  private readonly lo: Vec3;

  // tree shape: surface radius by height and azimuth, around the vertical axis (cx, cy)
  private readonly surf = new Float32Array(Z_BINS * A_BINS);
  private readonly cx: number;
  private readonly cy: number;
  private readonly z0: number;
  private readonly height: number;

  private seed: number;
  time = 0;
  private wait = 0;
  private side: number;
  private lastType = -1;
  private lastPair = -1;
  private nextFinale = FIRST_FINALE;
  /** Seconds since the current finale began, or -1. */
  finaleT = -1;
  private finaleWait = 0;
  private salvoDone = false;

  constructor(private readonly ctx: SceneContext, seed = 7) {
    this.seed = seed >>> 0;
    const n = ctx.count, pos = ctx.positions;
    this.glow = new Float32Array(3 * n);
    this.now = new Float32Array(3 * n);
    this.tau = new Float32Array(n).fill(1);
    this.nowTau = new Float32Array(n);
    const { min, max } = ctx.bounds;
    this.lo = [min[0], min[1], min[2]];
    this.dim = [0, 1, 2].map((k) => Math.max(1, Math.floor((max[k]! - min[k]!) / CELL) + 1)) as [number, number, number];
    const cells = this.dim[0] * this.dim[1] * this.dim[2];
    const cellOf = new Int32Array(n);
    this.cellStart = new Int32Array(cells + 1);
    this.cellLed = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const g = [0, 1, 2].map((k) => Math.min(this.dim[k]! - 1, Math.max(0, Math.floor((pos[3 * i + k]! - this.lo[k]!) / CELL))));
      cellOf[i] = g[0]! + this.dim[0] * (g[1]! + this.dim[1] * g[2]!);
      this.cellStart[cellOf[i]! + 1]!++;
    }
    for (let c = 0; c < cells; c++) this.cellStart[c + 1]! += this.cellStart[c]!;
    const fill = this.cellStart.slice(0, cells);
    for (let i = 0; i < n; i++) this.cellLed[fill[cellOf[i]!]!++] = i;

    this.cx = (min[0] + max[0]) / 2;
    this.cy = (min[1] + max[1]) / 2;
    this.z0 = min[2];
    this.height = Math.max(0.1, max[2] - min[2]);
    this.measureSurface();
    this.side = this.rnd() * 2 * Math.PI;
  }

  private measureSurface(): void {
    const pos = this.ctx.positions;
    const sum = new Float32Array(Z_BINS * A_BINS), num = new Float32Array(Z_BINS * A_BINS);
    const zSum = new Float32Array(Z_BINS), zNum = new Float32Array(Z_BINS);
    for (let i = 0; i < this.ctx.count; i++) {
      const x = pos[3 * i]! - this.cx, y = pos[3 * i + 1]! - this.cy;
      const k = Math.min(Z_BINS - 1, Math.floor(((pos[3 * i + 2]! - this.z0) / this.height) * Z_BINS));
      const a = Math.floor((Math.atan2(y, x) / (2 * Math.PI) + 1) * A_BINS) % A_BINS;
      const r = Math.hypot(x, y);
      sum[k * A_BINS + a]! += r; num[k * A_BINS + a]!++;
      zSum[k]! += r; zNum[k]!++;
    }
    let last = 0.5;
    for (let k = 0; k < Z_BINS; k++) {
      if (zNum[k]) last = zSum[k]! / zNum[k]!;
      for (let a = 0; a < A_BINS; a++) {
        const c = k * A_BINS + a;
        this.surf[c] = num[c] ? sum[c]! / num[c]! : last;
      }
    }
  }

  /** Radius of the tree at this height and angle (bilinear). */
  surfaceRadius(z: number, angle: number): number {
    const fz = Math.min(Z_BINS - 1, Math.max(0, ((z - this.z0) / this.height) * Z_BINS - 0.5));
    let fa = (angle / (2 * Math.PI)) * A_BINS - 0.5;
    fa -= Math.floor(fa / A_BINS) * A_BINS;
    const k = Math.floor(fz), k1 = Math.min(Z_BINS - 1, k + 1), tz = fz - k;
    const a = Math.floor(fa) % A_BINS, a1 = (a + 1) % A_BINS, ta = fa - Math.floor(fa);
    const s = this.surf;
    return (s[k * A_BINS + a]! * (1 - ta) + s[k * A_BINS + a1]! * ta) * (1 - tz) +
      (s[k1 * A_BINS + a]! * (1 - ta) + s[k1 * A_BINS + a1]! * ta) * tz;
  }

  private rnd(): number {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private range(a: number, b: number): number {
    return a + (b - a) * this.rnd();
  }

  private add(
    kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number,
    color: Rgb, power: number, life: number, radius: number, drag: number, heavy: number, linger: number,
  ): void {
    if (this.count >= MAX_SPARKS) return;
    const i = this.count++;
    this.kind[i] = kind; this.age[i] = 0;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.cr[i] = color[0]; this.cg[i] = color[1]; this.cb[i] = color[2];
    this.power[i] = power; this.life[i] = kind === EMBER || kind === FLASH ? life : life * this.sparkLife; this.radius[i] = radius;
    this.drag[i] = drag; this.heavy[i] = heavy; this.linger[i] = linger;
  }

  private remove(i: number): void {
    const j = --this.count;
    for (const a of [this.px, this.py, this.pz, this.vx, this.vy, this.vz, this.age, this.life, this.drag, this.heavy,
      this.radius, this.power, this.linger, this.cr, this.cg, this.cb, this.kind]) a[i] = a[j]!;
  }

  private pickPair(): number {
    let p = Math.floor(this.rnd() * this.pairs.length);
    if (p === this.lastPair) p = (p + 1 + Math.floor(this.rnd() * (this.pairs.length - 1))) % this.pairs.length;
    return (this.lastPair = p);
  }

  private pickType(): number {
    const weights = [0.3, 0.18, 0.18, 0.17, 0.17];
    if (this.kindWanted >= 0) return this.kindWanted;
    let t = this.lastType;
    for (let tries = 0; tries < 4 && t === this.lastType; tries++) {
      let r = this.rnd();
      t = 0;
      while (t < weights.length - 1 && r > weights[t]!) r -= weights[t++]!;
    }
    return (this.lastType = t);
  }

  /** Send up a rocket. `height` is the burst height as a fraction of the tree. */
  launch(type?: BurstType, height?: number, angle?: number): void {
    const r = this.rockets.find((q) => !q.on);
    if (!r) return;
    // golden-angle steps (plus jitter) walk the bursts around all sides of the tree
    this.side += 2.39996 + this.range(-0.5, 0.5);
    const h = height ?? this.range(0.22, 0.8);
    r.on = true; r.t = 0; r.tail = 0;
    r.type = type ?? BURST_TYPES[this.pickType()]!;
    r.pair = this.pickPair();
    r.angle = angle ?? this.side;
    r.spin = this.range(-0.5, 0.5);
    r.zEnd = this.z0 + h * this.height;
    r.z = this.z0;
    r.dur = 0.55 + 0.75 * h;
  }

  /** Explode at (x, y, z). `size` is the burst radius. */
  burst(type: BurstType, x: number, y: number, z: number, size: number, pair = 0): void {
    const [a, b] = this.pairs[pair % this.pairs.length]!;
    // outward normal of the tree surface here, and two tangents
    const nl = Math.hypot(x - this.cx, y - this.cy) || 1;
    const nx = (x - this.cx) / nl, ny = (y - this.cy) / nl;
    const spin = this.rnd() * 2 * Math.PI;
    this.add(FLASH, x, y, z, 0, 0, 0, type === "willow" ? this.ember : a, 2.5, 0.22, size * 0.55, 1, 0, 0.6);
    if (type === "ring") {
      // ring lying roughly along the tree surface, tilted a little; an inner ring in the partner colour
      const tilt = this.range(-0.5, 0.5);
      for (let ring = 0; ring < 2; ring++) {
        const n = Math.round((ring ? 18 : 40) * this.sparks), s = size * (ring ? 0.5 : 1.05), drag = 2.4;
        for (let k = 0; k < n; k++) {
          const q = spin + (2 * Math.PI * k) / n;
          const u = Math.cos(q) * s * drag, w = Math.sin(q) * s * drag;
          this.add(SPARK, x, y, z, -ny * u + nx * w * tilt, nx * u + ny * w * tilt, w, ring ? b : a,
            4, this.range(1.5, 1.9), 0.11, drag, 0.6, 0.7);
        }
      }
      return;
    }
    const willow = type === "willow", crackle = type === "crackle";
    const n = Math.round((willow ? 56 : type === "double" ? 80 : crackle ? 110 : 90) * this.sparks);
    for (let k = 0; k < n; k++) {
      // Fibonacci sphere: even coverage without clumps
      const uz = 1 - (2 * (k + 0.5)) / n, ur = Math.sqrt(1 - uz * uz), q = spin + k * 2.39996;
      const dx = Math.cos(q) * ur, dy = Math.sin(q) * ur;
      const drag = willow ? 1.4 : 2.1;
      // double: a shell of one colour around a core of the other
      const core = type === "double" && k % 3 === 0;
      const s = size * (willow ? 0.85 : core ? 0.5 : 1) * this.range(0.75, 1.1) * drag;
      if (willow) {
        this.add(SPARK, x, y, z, dx * s, dy * s, uz * s + 0.12, this.ember, this.range(1.5, 3.5), this.range(2.6, 3.8), 0.1, drag, 1.5, 2.6);
      } else if (crackle) {
        this.add(CRACKLER, x, y, z, dx * s, dy * s, uz * s, a, this.range(2, 6), this.range(0.6, 1.4), 0.1, drag, 0.7, 0.7);
      } else {
        this.add(SPARK, x, y, z, dx * s, dy * s, uz * s, core ? b : a, this.range(1.8, 7), this.range(1.3, 2.3), 0.105, drag, 0.8, 0.8);
      }
    }
    if (type === "double") {
      const e = this.echoes.find((q) => q.t < 0);
      if (e) {
        e.t = 0.75; e.pair = pair;
        e.x = x; e.y = y; e.z = z - 0.05;
      }
    }
  }

  private secondBurst(x: number, y: number, z: number, size: number, pair: number): void {
    const b = this.pairs[pair % this.pairs.length]![1];
    this.add(FLASH, x, y, z, 0, 0, 0, b, 3, 0.2, size * 0.45, 1, 0, 0.6);
    const n = Math.round(48 * this.sparks), spin = this.rnd() * 6.28;
    for (let k = 0; k < n; k++) {
      const uz = 1 - (2 * (k + 0.5)) / n, ur = Math.sqrt(1 - uz * uz), q = spin + k * 2.39996;
      const s = size * 0.8 * this.range(0.8, 1.1) * 2.1;
      this.add(SPARK, x, y, z, Math.cos(q) * ur * s, Math.sin(q) * ur * s, uz * s, b, this.range(2, 7), this.range(1.1, 1.8), 0.105, 2.1, 0.8, 0.8);
    }
  }

  private schedule(dt: number, p: FireworkParams): void {
    if (p.finale && this.finaleT < 0 && this.time >= this.nextFinale) {
      this.finaleT = 0; this.finaleWait = 0; this.salvoDone = false;
    }
    if (!p.finale) {
      this.finaleT = -1;
      this.nextFinale = Math.max(this.nextFinale, this.time + 5);
    }
    if (this.finaleT >= 0) {
      this.finaleT += dt;
      if (this.finaleT < FINALE_BUILD) {
        // build-up: from about one shot a second to six
        const u = this.finaleT / FINALE_BUILD;
        this.finaleWait -= dt * (1 + 5 * u * u);
        if (this.finaleWait <= 0) {
          this.launch();
          this.finaleWait += this.range(0.7, 1.3);
        }
      } else if (!this.salvoDone) {
        // the grand salvo: all around the tree at once, golden willows on top
        this.salvoDone = true;
        for (let k = 0; k < 4; k++) this.launch(k & 1 ? "double" : "sphere", 0.25 + 0.08 * k, this.side + (k * Math.PI) / 2);
        for (let k = 0; k < 4; k++) this.launch("willow", 0.7 + 0.05 * k, this.side + (k * Math.PI) / 2 + 0.8);
      } else if (this.finaleT >= FINALE_BUILD + FINALE_REST) {
        this.nextFinale = this.time - this.finaleT + p.finale_every;
        this.finaleT = -1;
        this.wait = 0;
      }
      return;
    }
    this.wait -= dt * p.rate;
    if (this.wait <= 0) {
      const opening = this.time <= dt;
      this.launch(undefined, opening ? 0.3 : undefined);
      if (opening || this.rnd() < 0.25) this.launch(undefined, opening ? 0.7 : undefined);
      this.wait += this.range(0.7, 1.3);
    }
  }

  /** Colours for palette "custom". */
  setCustom(a: Rgb, b: Rgb): void {
    this.custom = { pairs: [[a, b], [b, a]], ember: a };
  }
  private custom = PALETTES.gold!;

  step(dt: number, p: FireworkParams): void {
    this.time += dt;
    ({ pairs: this.pairs, ember: this.ember } = PALETTES[p.colors] ?? this.custom);
    this.kindWanted = BURST_TYPES.indexOf(p.kind as BurstType);
    this.sparks = p.sparks;
    this.sparkLife = p.spark_life;
    this.schedule(dt, p);

    for (const r of this.rockets) {
      if (!r.on) continue;
      r.t += dt * p.rocket_speed;
      const u = Math.min(1, r.t / r.dur);
      r.z = this.z0 + (r.zEnd - this.z0) * (1 - (1 - u) ** 1.6); // decelerates towards the apex
      const angle = r.angle + r.spin * (1 - u) + 0.05 * Math.sin(r.t * 17);
      const rr = this.surfaceRadius(r.z, angle) * 0.92;
      const x = this.cx + rr * Math.cos(angle), y = this.cy + rr * Math.sin(angle);
      // flickering gold head and a tail of short-lived embers
      this.splat(x, y, r.z, 0.16, this.ember, this.range(2, 4.5), 0.8);
      r.tail -= dt;
      while (r.tail <= 0) {
        r.tail += 1 / 45;
        this.add(EMBER, x, y, r.z, this.range(-0.12, 0.12), this.range(-0.12, 0.12), this.range(-0.25, 0),
          this.ember, this.range(0.6, 2), this.range(0.2, 0.55), 0.11, 2, 0.6, 1);
      }
      if (u >= 1) {
        r.on = false;
        this.burst(r.type, x, y, r.z, p.burst_size * this.range(0.85, 1.15), r.pair);
      }
    }
    for (const e of this.echoes) {
      if (e.t < 0) continue;
      e.t -= dt;
      if (e.t < 0) this.secondBurst(e.x, e.y, e.z, p.burst_size, e.pair);
    }

    const g = G * p.gravity * dt, blow = 0.8 * p.wind * dt;
    for (let i = this.count - 1; i >= 0; i--) {
      const age = (this.age[i]! += dt);
      const kind = this.kind[i]!;
      if (age >= this.life[i]!) {
        if (kind === CRACKLER) {
          // the spark pops into a short burst of white glitter
          this.kind[i] = GLINT; this.age[i] = 0; this.life[i] = this.range(0.25, 0.7);
          this.cr[i] = GLITTER[0]; this.cg[i] = GLITTER[1]; this.cb[i] = GLITTER[2];
          this.power[i] = 6; this.radius[i] = 0.11; this.linger[i] = 0.3;
        } else {
          this.remove(i);
        }
        continue;
      }
      const slow = Math.exp(-this.drag[i]! * dt);
      this.vx[i]! *= slow;
      this.vy[i]! *= slow;
      this.vz[i] = this.vz[i]! * slow - g * this.heavy[i]!;
      if (blow !== 0 && kind !== FLASH) {
        const rx = this.px[i]! - this.cx, ry = this.py[i]! - this.cy, rr = Math.hypot(rx, ry) || 1;
        this.vx[i]! -= (blow * ry) / rr;
        this.vy[i]! += (blow * rx) / rr;
      }
      let x = this.px[i]! + this.vx[i]! * dt, y = this.py[i]! + this.vy[i]! * dt;
      const z = (this.pz[i]! += this.vz[i]! * dt);
      if (kind !== FLASH && z < this.z0 - 0.2) {
        this.remove(i);
        continue;
      }
      if (kind === SPARK || kind === CRACKLER) {
        // drape: ease the spark back onto the tree surface, where the LEDs are
        const rx = x - this.cx, ry = y - this.cy, rr = Math.hypot(rx, ry);
        if (rr > 1e-4) {
          const want = this.surfaceRadius(z, Math.atan2(ry, rx));
          const k = 1 + ((want - rr) / rr) * Math.min(1, 2.5 * age) * 2 * dt;
          x = this.cx + rx * k; y = this.cy + ry * k;
        }
      }
      this.px[i] = x;
      this.py[i] = y;

      const left = 1 - age / this.life[i]!;
      let power = this.power[i]!;
      if (kind === GLINT) power *= this.rnd() < 0.25 ? 1 : 0.04;
      else if (kind === FLASH) power *= left * left;
      else {
        power *= left ** 0.8;
        if (kind === EMBER) power *= this.range(0.3, 1.4);
        else if (left < 0.55) power *= this.rnd() < 0.3 ? 2 : 0.45; // dying sparks twinkle
      }
      this.color[0] = this.cr[i]!; this.color[1] = this.cg[i]!; this.color[2] = this.cb[i]!;
      this.splat(x, y, z, this.radius[i]!, this.color, power, this.linger[i]!);
    }

    this.fade(dt, p.trail);
  }

  private readonly color: Rgb = [0, 0, 0];

  private splat(x: number, y: number, z: number, radius: number, color: Rgb, power: number, linger: number): void {
    const [nx, ny, nz] = this.dim;
    const lo = this.lo, pos = this.ctx.positions, now = this.now;
    const i0 = Math.max(0, Math.floor((x - radius - lo[0]) / CELL)), i1 = Math.min(nx - 1, Math.floor((x + radius - lo[0]) / CELL));
    const j0 = Math.max(0, Math.floor((y - radius - lo[1]) / CELL)), j1 = Math.min(ny - 1, Math.floor((y + radius - lo[1]) / CELL));
    const k0 = Math.max(0, Math.floor((z - radius - lo[2]) / CELL)), k1 = Math.min(nz - 1, Math.floor((z + radius - lo[2]) / CELL));
    const inv = 1 / (radius * radius);
    for (let k = k0; k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const c = i + nx * (j + ny * k);
          for (let m = this.cellStart[c]!; m < this.cellStart[c + 1]!; m++) {
            const l = this.cellLed[m]!;
            const dx = pos[3 * l]! - x, dy = pos[3 * l + 1]! - y, dz = pos[3 * l + 2]! - z;
            const q = 1 - (dx * dx + dy * dy + dz * dz) * inv;
            if (q <= 0) continue;
            const w = power * q * q;
            // strongest spark wins, so that crossing colours don't add up to white
            const peak = w * Math.max(color[0], color[1], color[2]);
            if (peak > Math.max(now[3 * l]!, now[3 * l + 1]!, now[3 * l + 2]!)) {
              now[3 * l] = w * color[0];
              now[3 * l + 1] = w * color[1];
              now[3 * l + 2] = w * color[2];
              this.nowTau[l] = linger;
            }
          }
        }
      }
    }
  }

  /** Decay the afterglow and take over whatever is brighter right now. */
  private fade(dt: number, trail: number): void {
    const { glow, now, tau, nowTau } = this;
    const base = Math.exp(-dt / Math.max(0.02, trail));
    for (let l = 0; l < this.ctx.count; l++) {
      const o = 3 * l;
      const d = tau[l] === 1 ? base : base ** (1 / tau[l]!);
      const r = glow[o]! * d, g = glow[o + 1]! * d, b = glow[o + 2]! * d;
      const nr = now[o]!, ng = now[o + 1]!, nb = now[o + 2]!;
      if (Math.max(nr, ng, nb) >= Math.max(r, g, b)) {
        glow[o] = nr; glow[o + 1] = ng; glow[o + 2] = nb;
        tau[l] = nowTau[l] || 1;
      } else {
        glow[o] = r; glow[o + 1] = g; glow[o + 2] = b;
      }
    }
    now.fill(0);
    nowTau.fill(0);
  }

  sample(out: Float32Array, brightness: number, skyGlow = 1, sky3: Rgb = [0.12, 0.2, 1]): void {
    const glow = this.glow, pos = this.ctx.positions;
    for (let l = 0; l < this.ctx.count; l++) {
      const o = 3 * l;
      // night sky: very dim, slowly breathing, a little lighter towards the top
      const sky = skyGlow * (0.022 + 0.012 * ((pos[o + 2]! - this.z0) / this.height) +
        0.006 * Math.sin(this.time * 0.4 + 4 * pos[o]! + 3 * pos[o + 1]!));
      const r = glow[o]! * brightness + sky * sky3[0];
      const g = glow[o + 1]! * brightness + sky * sky3[1];
      const b = glow[o + 2]! * brightness + sky * sky3[2];
      // The output stage tone-maps each channel (x / (1 + x)), which bleaches bright colours to white.
      // Pre-shape so the result is c / (1 + max): same highlight roll-off, hue kept.
      const m = 1 + Math.max(r, g, b);
      out[o] = r / (m - r);
      out[o + 1] = g / (m - g);
      out[o + 2] = b / (m - b);
    }
  }
}

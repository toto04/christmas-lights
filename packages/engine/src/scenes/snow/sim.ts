// OWNER: S5. Snowfall state: flakes, per-LED snow, avalanches, thaw. Rendering is in index.ts.
import type { SceneContext } from "../../types.ts";

export interface SnowParams {
  snowfall: number;
  wind: number;
  cycle_time: number;
  fall_speed: number;
  gusts?: number; // how much the wind comes and goes, 0..2 (1)
  cover?: number; // share of the tree that ends up under snow (1)
  avalanches?: number; // how often snow slips (1)
  thaw?: boolean; // false: the snow stays, and keeps falling lightly (true)
}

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

const MAX_FLAKES = 800;
const NOMINAL_FLAKES = 450;
const DEPOSIT = 0.22; // snow added by one flake
const POOL = 20; // concurrent avalanches + drips
const ACCUM_END = 0.58; // cycle fraction where snowfall stops being "ramped up"

interface Head { active: boolean; drip: boolean; at: number; mass: number; timer: number; hops: number }
interface Wave { kx: number; ky: number; kz: number; w: number; ph: number }

export class SnowSim {
  readonly n: number;
  readonly pos: Float32Array;
  /** Settled snow depth per LED, 0..1. */
  readonly snow: Float32Array;
  readonly fresh: Float32Array;
  readonly spark: Float32Array; // avalanche glints
  readonly wet: Float32Array; // melt drips
  readonly warm: Float32Array; // thaw glow
  readonly glint: Float32Array; // flake glints (recomputed every step)
  readonly sparklePh: Float32Array;
  readonly sparkleRate: Float32Array;
  /** Cycle position 0..1. */
  cyc = 0;
  cycles = 0;
  lost = 0;
  added = 0;

  private rand: () => number;
  private zmin: number; private zmax: number;
  private cx: number; private cy: number;
  private sp: number; // typical LED spacing
  private rg: number; private rs: number;
  private exposure: Float32Array;
  private patch = new Float32Array(0);
  private lower: Int32Array[] = [];
  private lowerW: Float32Array[] = [];
  private heads: Head[] = [];
  private time = 0;
  private gain = 1.2; // adaptive stick gain, keeps coverage on schedule on any tree
  private cover = 0;
  // flakes
  private fx = new Float32Array(MAX_FLAKES); private fy = new Float32Array(MAX_FLAKES); private fz = new Float32Array(MAX_FLAKES);
  private fvx = new Float32Array(MAX_FLAKES); private fvy = new Float32Array(MAX_FLAKES); private fvz = new Float32Array(MAX_FLAKES);
  private fspd = new Float32Array(MAX_FLAKES); private fph = new Float32Array(MAX_FLAKES);
  private parked = new Uint8Array(MAX_FLAKES).fill(1);
  // spatial hash of LEDs for flake queries
  private cell = 0.1; private gx = 1; private gy = 1; private gz = 1;
  private gmin: [number, number, number] = [0, 0, 0];
  private cellStart = new Int32Array(0); private cellItems = new Int32Array(0);
  // wind
  private wavesA: Wave[][] = [[], [], []];
  private windT = 0; private gustA = 0; private gustB = 0; private dirPh = 0;
  private cycleDir = 0; private holdEnd = 0.74; private tilt: [number, number] = [0, 0];
  private wobble: Float32Array;
  private meltAcc = 0;

  constructor(ctx: SceneContext, seed = 20261225) {
    this.rand = mulberry32(seed);
    const n = (this.n = ctx.count);
    this.pos = ctx.positions;
    this.snow = new Float32Array(n); this.fresh = new Float32Array(n); this.spark = new Float32Array(n);
    this.wet = new Float32Array(n); this.warm = new Float32Array(n); this.glint = new Float32Array(n);
    this.sparklePh = new Float32Array(n); this.sparkleRate = new Float32Array(n);
    this.exposure = new Float32Array(n); this.wobble = new Float32Array(n);
    const { min, max } = ctx.bounds;
    this.zmin = min[2]; this.zmax = max[2];
    this.cx = (min[0] + max[0]) / 2; this.cy = (min[1] + max[1]) / 2;
    for (let i = 0; i < n; i++) {
      this.sparklePh[i] = this.rand() * 6.283; this.sparkleRate[i] = 0.35 + this.rand() * 0.9;
    }
    // typical spacing = median nearest-neighbour distance
    const p = this.pos;
    const nn: number[] = [];
    for (let i = 0; i < n; i++) {
      let best = Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const d = (p[3 * i]! - p[3 * j]!) ** 2 + (p[3 * i + 1]! - p[3 * j + 1]!) ** 2 + (p[3 * i + 2]! - p[3 * j + 2]!) ** 2;
        if (d < best) best = d;
      }
      nn.push(Math.sqrt(best));
    }
    nn.sort((a, b) => a - b);
    this.sp = Math.max(0.02, nn[n >> 1] ?? 0.05);
    this.rg = 2.2 * this.sp; this.rs = 1.2 * this.sp;
    this.buildNeighbours();
    this.buildGrid();
    for (let k = 0; k < POOL; k++) this.heads.push({ active: false, drip: false, at: 0, mass: 0, timer: 0, hops: 0 });
    this.newCycle(true);
    // start in the middle of falling, flakes spread through the volume
    for (let f = 0; f < MAX_FLAKES; f++) this.respawn(f, true);
  }

  // ---- setup ----

  private buildNeighbours() {
    const { n, pos: p, sp } = this;
    const nr = 2.6 * sp;
    // exposure: outwardness at this height, sheltered by LEDs directly above
    const rad = new Float32Array(n);
    for (let i = 0; i < n; i++) rad[i] = Math.hypot(p[3 * i]! - this.cx, p[3 * i + 1]! - this.cy);
    for (let i = 0; i < n; i++) {
      const lo: number[] = [], w: number[] = [];
      let above = 0, near = 0, maxr = rad[i]!;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = p[3 * j]! - p[3 * i]!, dy = p[3 * j + 1]! - p[3 * i + 1]!, dz = p[3 * j + 2]! - p[3 * i + 2]!;
        const dh = Math.hypot(dx, dy), d = Math.hypot(dh, dz);
        if (Math.abs(dz) < 0.3 && rad[j]! > maxr) maxr = rad[j]!;
        if (d > nr) continue;
        near++;
        if (dz > 0.4 * d && dh < dz * 1.2) above++;
        if (dz < -0.2 * d) { lo.push(j); w.push((-dz / d) ** 2); }
      }
      this.lower.push(Int32Array.from(lo));
      this.lowerW.push(Float32Array.from(w));
      const outward = maxr > 1e-6 ? rad[i]! / maxr : 1;
      const shelter = near ? above / near : 0;
      const zn = (p[3 * i + 2]! - this.zmin) / Math.max(1e-6, this.zmax - this.zmin);
      this.exposure[i] = Math.max(0.4, (0.35 + 0.65 * outward ** 2) * (1 - 0.7 * shelter) * (0.75 + 0.25 * zn));
    }
  }

  private buildGrid() {
    const { n, pos: p, rg } = this;
    this.cell = rg;
    const lo: [number, number, number] = [Infinity, Infinity, Infinity], hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[3 * i + a]!); hi[a] = Math.max(hi[a], p[3 * i + a]!); }
    this.gmin = [lo[0] - rg, lo[1] - rg, lo[2] - rg];
    this.gx = Math.max(1, Math.ceil((hi[0] - lo[0] + 2 * rg) / rg) + 1);
    this.gy = Math.max(1, Math.ceil((hi[1] - lo[1] + 2 * rg) / rg) + 1);
    this.gz = Math.max(1, Math.ceil((hi[2] - lo[2] + 2 * rg) / rg) + 1);
    const cells = this.gx * this.gy * this.gz;
    const count = new Int32Array(cells + 1);
    const cellOf = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const c = this.cellIndex(p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!);
      cellOf[i] = c; count[c + 1]!++;
    }
    for (let c = 0; c < cells; c++) count[c + 1]! += count[c]!;
    this.cellStart = count.slice();
    this.cellItems = new Int32Array(n);
    const fill = count.slice(0, cells);
    for (let i = 0; i < n; i++) this.cellItems[fill[cellOf[i]!]!++] = i;
  }

  private cellIndex(x: number, y: number, z: number) {
    const ix = Math.min(this.gx - 1, Math.max(0, Math.floor((x - this.gmin[0]) / this.cell)));
    const iy = Math.min(this.gy - 1, Math.max(0, Math.floor((y - this.gmin[1]) / this.cell)));
    const iz = Math.min(this.gz - 1, Math.max(0, Math.floor((z - this.gmin[2]) / this.cell)));
    return (iz * this.gy + iy) * this.gx + ix;
  }

  private newCycle(first = false) {
    const r = this.rand;
    if (!first) this.cycles++;
    this.cyc = 0;
    this.gain = 1.2;
    this.holdEnd = ACCUM_END + 0.12 + 0.1 * r();
    this.cycleDir = r() * 6.283;
    this.tilt = [(r() - 0.5) * 0.9, (r() - 0.5) * 0.9];
    // snow settles in patches: a few low-frequency waves, different every cycle
    const waves: Wave[] = [];
    for (let k = 0; k < 4; k++) {
      const dir = r() * 6.283, el = (r() - 0.5) * 2, f = 2 + r() * 3;
      waves.push({ kx: Math.cos(dir) * f, ky: Math.sin(dir) * f, kz: el * f, w: 0, ph: r() * 6.283 });
    }
    this.patch = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) {
      let s = 0;
      for (const w of waves) s += Math.sin(w.kx * this.pos[3 * i]! + w.ky * this.pos[3 * i + 1]! + w.kz * this.pos[3 * i + 2]! + w.ph);
      this.patch[i] = Math.min(2.5, Math.max(0.35, Math.exp(0.3 * s)));
      this.wobble[i] = (r() - 0.5) * 0.5;
    }
    // curl-noise vector potential, three components of three waves each
    this.wavesA = [[], [], []];
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) {
        const dir = r() * 6.283, el = (r() - 0.5) * 1.6, f = 3 + r() * 3;
        this.wavesA[c]!.push({ kx: Math.cos(dir) * f, ky: Math.sin(dir) * f, kz: el * f, w: 0.25 + r() * 0.5, ph: r() * 6.283 });
      }
    }
    for (let i = 0; i < this.n; i++) { this.snow[i] = this.snow[i]! < 0.03 ? 0 : this.snow[i]!; }
  }

  private respawn(f: number, anywhere = false) {
    const r = this.rand;
    const i = Math.floor(r() * this.n);
    const a = r() * 6.283, d = r() * this.sp * 3;
    this.fx[f] = this.pos[3 * i]! + Math.cos(a) * d;
    this.fy[f] = this.pos[3 * i + 1]! + Math.sin(a) * d;
    const H = this.zmax - this.zmin;
    this.fz[f] = anywhere ? this.zmin + r() * (H + 0.4) : this.zmax + 0.05 + r() * 0.3;
    this.fvx[f] = 0; this.fvy[f] = 0; this.fvz[f] = -0.3;
    this.fspd[f] = 0.65 + r() * 0.7; this.fph[f] = r() * 6.283;
    this.parked[f] = 0;
  }

  // ---- stepping ----

  /** Fraction of the nominal flake count that is falling at this point of the cycle. */
  private flakeFactor(): number {
    const c = this.cyc;
    const ramp = smooth(0, 0.05, c);
    const hold = c < ACCUM_END ? 1 : 1 - 0.65 * smooth(ACCUM_END, ACCUM_END + 0.05, c);
    const thaw = 1 - smooth(this.holdEnd - 0.02, this.holdEnd + 0.05, c);
    return ramp * hold * thaw;
  }

  step(dt: number, p: SnowParams): void {
    this.time += dt;
    this.cyc += dt / Math.max(5, p.cycle_time);
    // just before the thaw would start; one that is under way finishes
    const stay = this.holdEnd - 0.03;
    if (p.thaw === false && this.cyc > stay && this.cyc < this.holdEnd) this.cyc = stay;
    if (this.cyc >= 1) this.newCycle();
    const c = this.cyc;

    // coverage schedule: the stick gain adapts so the tree is covered on time whatever its shape
    let cov = 0;
    for (let i = 0; i < this.n; i++) cov += Math.min(1, this.snow[i]! / 0.7);
    this.cover = cov / this.n;
    const falling = c < this.holdEnd;
    if (falling && c > 0.06) {
      const cover = p.cover ?? 1, target = 0.96 * cover * smooth(0.04, ACCUM_END, c);
      this.gain = Math.min(8, Math.max(cover < 1 ? 0 : 0.3, this.gain + (target - this.cover) * 2 * dt));
    }

    this.stepWind(dt, p);
    this.stepFlakes(dt, p);
    this.stepThaw(dt);
    this.stepHeads(dt);
    if (falling && c > 0.1) this.maybeAvalanche(dt, p.avalanches ?? 1);

    const ds = Math.exp(-dt / 0.5), df = Math.exp(-dt / 9), dw = Math.exp(-dt / 0.45), dwarm = Math.exp(-dt / 4);
    for (let i = 0; i < this.n; i++) {
      this.spark[i]! *= ds; this.fresh[i]! *= df; this.wet[i]! *= dw; this.warm[i]! *= dwarm;
      this.sparklePh[i]! += dt * this.sparkleRate[i]!;
    }
  }

  // wind state
  private windVel = [0, 0, 0];
  private stepWind(dt: number, p: SnowParams) {
    this.windT += dt;
    this.dirPh += dt * 0.07;
    this.gustA += dt * 0.11; this.gustB += dt * 0.037;
    // gusts build and fade: product of two slow oscillations
    const g = Math.pow(0.5 + 0.5 * Math.sin(this.gustA * 6.283 + 1), 2) * (0.5 + 0.5 * Math.sin(this.gustB * 6.283));
    this.windVel[0] = g * (p.gusts ?? 1); // store gust for flake pass
    this.windVel[1] = this.cycleDir + 0.8 * Math.sin(this.dirPh);
    this.windVel[2] = p.wind;
  }

  private d1 = [0, 0, 0]; private d2 = [0, 0, 0]; private d3 = [0, 0, 0];
  private accWaves(list: Wave[], x: number, y: number, z: number, t: number, o: number[]) {
    o[0] = 0; o[1] = 0; o[2] = 0;
    for (const w of list) {
      const cs = (w.w * Math.cos(w.kx * x + w.ky * y + w.kz * z + t + w.ph)) / Math.hypot(w.kx, w.ky, w.kz);
      o[0]! += cs * w.kx; o[1]! += cs * w.ky; o[2]! += cs * w.kz;
    }
  }

  /** Divergence-free wind: curl of a vector potential A made of travelling sine waves (derivatives are analytic). */
  private curl(x: number, y: number, z: number, out: number[]) {
    const t = this.windT * 0.25;
    this.accWaves(this.wavesA[0]!, x, y, z, t, this.d1);
    this.accWaves(this.wavesA[1]!, x, y, z, t, this.d2);
    this.accWaves(this.wavesA[2]!, x, y, z, t, this.d3);
    out[0] = this.d3[1]! - this.d2[2]!; out[1] = this.d1[2]! - this.d3[0]!; out[2] = this.d2[0]! - this.d1[1]!;
  }

  private stepFlakes(dt: number, p: SnowParams) {
    const { glint } = this;
    glint.fill(0);
    const gust = this.windVel[0]!, dir = this.windVel[1]!, wind = this.windVel[2]!;
    const active = Math.min(MAX_FLAKES, Math.round(NOMINAL_FLAKES * Math.max(0, p.snowfall) * this.flakeFactor()));
    const drift = wind * (0.04 + 0.28 * gust);
    const dvx = Math.cos(dir) * drift, dvy = Math.sin(dir) * drift;
    const amp = wind * (0.35 + 1.1 * gust);
    const relax = 1 - Math.exp(-dt / 0.6);
    const u = [0, 0, 0];
    // a tree that is only to be partly covered stops collecting once it is there
    const full = p.cover !== undefined && p.cover < 1 ? Math.min(1, Math.max(0, 1 + 25 * (0.96 * p.cover - this.cover))) : 1;
    const stickBase = 0.03 * this.gain * full;
    const front = this.frontZ();
    const rg2 = this.rg * this.rg, rs2 = this.rs * this.rs;
    for (let f = 0; f < MAX_FLAKES; f++) {
      if (this.parked[f]) {
        if (f < active) this.respawn(f);
        else continue;
      }
      this.fph[f]! += dt * (3 + 2 * this.fspd[f]!);
      const x = this.fx[f]!, y = this.fy[f]!, z = this.fz[f]!;
      this.curl(x, y, z, u);
      const tvx = dvx + amp * u[0]!, tvy = dvy + amp * u[1]!;
      const tvz = -0.42 * p.fall_speed * this.fspd[f]! + amp * u[2]! * 0.5;
      this.fvx[f]! += (tvx - this.fvx[f]!) * relax;
      this.fvy[f]! += (tvy - this.fvy[f]!) * relax;
      this.fvz[f]! += (tvz - this.fvz[f]!) * relax;
      const nx = x + this.fvx[f]! * dt, ny = y + this.fvy[f]! * dt, nz = z + this.fvz[f]! * dt;
      this.fx[f] = nx; this.fy[f] = ny; this.fz[f] = nz;
      if (nz < this.zmin - 0.1 || Math.hypot(nx - this.cx, ny - this.cy) > 2.2) {
        if (f < active) this.respawn(f); else this.parked[f] = 1;
        continue;
      }
      if (nz > this.zmax + 0.45) continue;
      // LEDs near this flake
      const c0x = Math.floor((nx - this.gmin[0]) / this.cell), c0y = Math.floor((ny - this.gmin[1]) / this.cell), c0z = Math.floor((nz - this.gmin[2]) / this.cell);
      const tw = 0.7 + 0.3 * Math.sin(this.fph[f]!);
      let stuck = false;
      for (let iz = Math.max(0, c0z - 1); iz <= Math.min(this.gz - 1, c0z + 1) && !stuck; iz++) {
        for (let iy = Math.max(0, c0y - 1); iy <= Math.min(this.gy - 1, c0y + 1) && !stuck; iy++) {
          for (let ix = Math.max(0, c0x - 1); ix <= Math.min(this.gx - 1, c0x + 1); ix++) {
            const cell = (iz * this.gy + iy) * this.gx + ix;
            for (let q = this.cellStart[cell]!; q < this.cellStart[cell + 1]!; q++) {
              const i = this.cellItems[q]!;
              const dx = this.pos[3 * i]! - nx, dy = this.pos[3 * i + 1]! - ny, dz = this.pos[3 * i + 2]! - nz;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 > rg2) continue;
              const k = 1 - d2 / rg2;
              glint[i]! += k * k * tw;
              if (!stuck && d2 < rs2 && this.pos[3 * i + 2]! > front + 0.15) {
                const pr = Math.min(1, stickBase * this.exposure[i]! * this.patch[i]! * (1 + 8 * Math.max(0, 0.6 - this.snow[i]!)));
                if (this.rand() < pr) { this.deposit(i, DEPOSIT); stuck = true; }
              }
            }
          }
        }
      }
      if (stuck) { if (f < active) this.respawn(f); else this.parked[f] = 1; }
    }
  }

  /** Add snow at LED i; what does not fit slides to the best lower neighbour (never creates snow). */
  private deposit(i: number, amount: number) {
    const room = 1 - this.snow[i]!;
    const take = Math.min(amount, room);
    this.snow[i]! += take; this.fresh[i] = Math.min(1, this.fresh[i]! + take * 3); this.added += take;
    const rest = amount - take;
    if (rest > 1e-6) {
      const lo = this.lower[i]!;
      if (lo.length) {
        const j = lo[Math.floor(this.rand() * lo.length)]!;
        const t2 = Math.min(rest, 1 - this.snow[j]!);
        this.snow[j]! += t2; this.added += t2;
      }
    }
  }

  // ---- avalanches and drips ----

  private freeHead(drip: boolean): Head | undefined {
    let busy = 0;
    for (const h of this.heads) if (h.active && h.drip === drip) busy++;
    if (busy >= (drip ? 12 : 6)) return undefined;
    return this.heads.find((h) => !h.active);
  }

  /** Start a slide from LED i. Returns false when the pool is full or nothing can slide. Mass comes out of the snow field. */
  startAvalanche(i: number): boolean {
    const h = this.freeHead(false);
    if (!h || !this.lower[i]!.length) return false;
    let mass = 0.55 * this.snow[i]!;
    this.snow[i]! -= mass;
    // drag the sheltered patch around it along
    const px = this.pos[3 * i]!, py = this.pos[3 * i + 1]!, pz = this.pos[3 * i + 2]!;
    let grabbed = 0;
    for (let j = 0; j < this.n && grabbed < 4; j++) {
      if (j === i || this.snow[j]! < 0.6) continue;
      const d = Math.hypot(this.pos[3 * j]! - px, this.pos[3 * j + 1]! - py, this.pos[3 * j + 2]! - pz);
      if (d < 2.2 * this.sp && this.pos[3 * j + 2]! >= pz - 0.5 * this.sp) { const m = 0.4 * this.snow[j]!; this.snow[j]! -= m; mass += m; grabbed++; this.spark[j] = 1; }
    }
    h.active = true; h.drip = false; h.at = i; h.mass = mass; h.timer = 0.05; h.hops = 0;
    this.spark[i] = 1;
    return true;
  }

  private startDrip(i: number) {
    const h = this.freeHead(true);
    if (!h || !this.lower[i]!.length) return;
    h.active = true; h.drip = true; h.at = i; h.mass = 0; h.timer = 0.03; h.hops = 0;
    this.wet[i] = 1;
  }

  private stepHeads(dt: number) {
    for (const h of this.heads) {
      if (!h.active) continue;
      h.timer -= dt;
      while (h.active && h.timer <= 0) { this.hop(h); h.timer += h.drip ? 0.03 + this.rand() * 0.03 : 0.06; }
    }
  }

  private hop(h: Head) {
    const lo = this.lower[h.at]!, w = this.lowerW[h.at]!;
    h.hops++;
    if (!lo.length || h.hops > 80) { this.finish(h); return; }
    let tot = 0;
    for (let k = 0; k < w.length; k++) tot += w[k]!;
    let r = this.rand() * tot, pick = lo.length - 1;
    for (let k = 0; k < w.length; k++) { r -= w[k]!; if (r <= 0) { pick = k; break; } }
    const j = lo[pick]!;
    h.at = j;
    if (h.drip) { this.wet[j] = 1; return; }
    // scour what is there, then drop part of the load
    const scour = 0.3 * this.snow[j]!;
    this.snow[j]! -= scour; h.mass += scour;
    const dep = Math.min(h.mass * 0.28, 1 - this.snow[j]!);
    this.snow[j]! += dep; h.mass -= dep;
    this.spark[j] = 1;
    if (h.mass < 0.03) this.finish(h);
  }

  private finish(h: Head) {
    if (!h.drip) {
      const put = Math.min(h.mass, 1 - this.snow[h.at]!);
      this.snow[h.at]! += put; this.lost += h.mass - put;
    }
    h.active = false; h.mass = 0;
  }

  /** Snow still in flight in avalanches. */
  carried(): number {
    let m = 0;
    for (const h of this.heads) if (h.active && !h.drip) m += h.mass;
    return m;
  }

  totalSnow(): number {
    let s = 0;
    for (let i = 0; i < this.n; i++) s += this.snow[i]!;
    return s;
  }

  private maybeAvalanche(dt: number, often: number) {
    const rate = often * 0.45 * this.cover * this.cover; // per second
    if (this.rand() > rate * dt) return;
    for (let t = 0; t < 24; t++) {
      const i = Math.floor(this.rand() * this.n);
      if (this.snow[i]! > 0.75 && this.lower[i]!.length) { this.startAvalanche(i); return; }
    }
  }

  // ---- thaw ----

  private thawProgress(): number {
    return smooth(this.holdEnd, 0.995, this.cyc);
  }

  private frontZ(): number {
    const p = this.thawProgress();
    if (p <= 0) return -Infinity;
    return this.zmin - 0.3 + (this.zmax - this.zmin + 0.9) * p;
  }

  private stepThaw(dt: number) {
    const prog = this.thawProgress();
    if (prog <= 0) return;
    const f = this.frontZ();
    const [tx, ty] = this.tilt;
    let melting = 0;
    for (let i = 0; i < this.n; i++) {
      const x = this.pos[3 * i]! - this.cx, y = this.pos[3 * i + 1]! - this.cy;
      const d = f + tx * x + ty * y + this.wobble[i]! - this.pos[3 * i + 2]!; // >0: front has passed
      // warm light rides just behind the front and lingers
      const band = smooth(-0.2, 0.05, d) * (1 - smooth(0.1, 0.8, d));
      if (band > this.warm[i]!) this.warm[i] = band;
      if (d > 0 && this.snow[i]! > 0) {
        const rate = 0.22 * (1 + 3 * smooth(0, 0.5, d));
        const m = Math.min(this.snow[i]!, rate * dt);
        this.snow[i]! -= m; this.lost += m; melting += m;
        if (this.snow[i]! < 0.01) { this.lost += this.snow[i]!; this.snow[i] = 0; }
      }
    }
    // melted snow becomes drips running down
    this.meltAcc += melting * 9;
    while (this.meltAcc > 1) {
      this.meltAcc -= 1;
      for (let t = 0; t < 10; t++) {
        const i = Math.floor(this.rand() * this.n);
        if (this.snow[i]! > 0.02 && this.pos[3 * i + 2]! < f) { this.startDrip(i); break; }
      }
    }
  }
}

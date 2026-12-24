// OWNER: S8. Drives the liquid (pour, slosh, drain) and turns it into LED colours.
import { ColorParams } from "../../color/util.ts";
import type { ParamValues, Rgb, Scene, SceneContext } from "../../types.ts";
import { FlipSim, type Probe } from "./flip.ts";
import { Hull } from "./hull.ts";

const NT = 40; // wall columns around the tree
const NR = 2; // rings of columns: well inside, and just inside the glass
const RING = [0.4, 0.92] as const;
const NZ = 48; // samples up each column
const DRIPS = 12;
const FIRST_POUR = 0.72; // share of the fill height reached by the first pour
const TAU = 2 * Math.PI;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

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

type Move = "calm" | "sway" | "whirl";
const MOVES: Move[] = ["calm", "sway", "whirl"];

export class LiquidScene implements Scene {
  readonly hull: Hull;
  readonly sim: FlipSim;
  /** Seconds into the pour-slosh-drain cycle, and the volume the vessel should hold right now. */
  t = 0;
  targetVolume = 0;
  /** Height of the surface per wall column (ring-major). */
  readonly level = new Float32Array(NR * NT);

  private readonly rand: () => number;
  private readonly n: number;
  // per LED
  private readonly probe: Probe; private readonly z: Float32Array;
  private readonly col: Int32Array; private readonly colT: Float32Array; private readonly ringT: Float32Array; // position in the column map
  private readonly th: Float32Array; private readonly rad: Float32Array;
  private readonly liquid: Float32Array; private readonly foam: Float32Array; private readonly wet: Float32Array;
  // column map
  private readonly columns: Probe; private readonly colZ: number; private readonly raw = new Float32Array(NR * NT);
  // forcing
  private move: Move = "calm"; private moveLeft = 0; private lastMove: Move = "calm";
  private ax = 0; private ay = 0; private tiltDir = 0; private tiltPh = 0; private driveDir = 0; private hand = 1;
  private mvx = 0; private mvy = 0; private spin = 0;
  private pourDir = 0; private pourAcc = 0;
  private readonly dTh = new Float32Array(DRIPS); private readonly dZ = new Float32Array(DRIPS).fill(-1);
  private readonly dV = new Float32Array(DRIPS); private readonly dWait = new Float32Array(DRIPS);
  private motion: unknown = "mixed"; private emptying = false;
  // look
  private ph1 = 0; private ph2 = 0; private ph3 = 0;
  private readonly colors = new ColorParams(); private deep: Rgb = [0, 0, 0]; private surf: Rgb = [0, 0, 0]; private white: Rgb = [1, 1, 1]; private glass: Rgb = [0, 0, 0];
  private foamGain = 1; private causticGain = 1; private lineGain = 1; private wetGain = 1; private gain = 1;

  constructor(ctx: SceneContext, seed = 20261225) {
    this.rand = mulberry32(seed);
    const hull = (this.hull = new Hull(ctx));
    const sim = (this.sim = new FlipSim(hull));
    const n = (this.n = ctx.count);
    const f = () => new Float32Array(n);
    this.z = f(); this.colT = f(); this.ringT = f(); this.th = f(); this.rad = f(); this.liquid = f(); this.foam = f(); this.wet = f();
    this.col = new Int32Array(n);
    // LEDs sit on the glass: read the liquid slightly inside it
    const pts = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      const z = clamp(ctx.positions[3 * i + 2]!, hull.z0 + 0.02, hull.z1 - 0.02);
      const dx = ctx.positions[3 * i]! - hull.cx(z), dy = ctx.positions[3 * i + 1]! - hull.cy(z);
      const R = hull.radius(z), r = Math.hypot(dx, dy), k = Math.min(1, (RING[1] * R) / Math.max(r, 1e-6));
      pts[3 * i] = hull.cx(z) + dx * k; pts[3 * i + 1] = hull.cy(z) + dy * k; pts[3 * i + 2] = z;
      const th = (Math.atan2(dy, dx) + TAU) % TAU, c = (th / TAU) * NT;
      this.z[i] = z; this.th[i] = th; this.rad[i] = R;
      this.col[i] = Math.floor(c) % NT; this.colT[i] = c - Math.floor(c);
      this.ringT[i] = clamp((r / R - RING[0]) / (RING[1] - RING[0]), 0, 1);
    }
    this.probe = sim.makeProbe(pts);
    const cp = new Float32Array(3 * NR * NT * NZ);
    this.colZ = (hull.z1 - hull.z0) / NZ;
    for (let r = 0, o = 0; r < NR; r++) for (let a = 0; a < NT; a++) for (let k = 0; k < NZ; k++, o += 3) {
      const z = hull.z0 + (k + 0.5) * this.colZ, R = hull.radius(z) * RING[r]!, th = (a / NT) * TAU;
      cp[o] = hull.cx(z) + R * Math.cos(th); cp[o + 1] = hull.cy(z) + R * Math.sin(th); cp[o + 2] = z;
    }
    this.columns = sim.makeProbe(cp);
    this.level.fill(hull.z0);
    this.tiltDir = this.rand() * TAU; this.pourDir = this.rand() * TAU;
  }

  step(dt: number, p: ParamValues): void {
    if (!(dt > 0)) return;
    const parts = Math.ceil(dt / 0.034);
    for (let k = 0; k < parts; k++) this.advance(dt / parts, p);
  }

  private advance(dt: number, p: ParamValues) {
    const fill = clamp(p.fill as number, 0.05, 0.92), slosh = p.slosh as number, visc = clamp(p.viscosity as number, 0, 1);
    const T = Math.max(20, p.cycle_time as number), g = p.gravity as number;
    this.foamGain = p.foam as number; this.causticGain = p.caustics as number; this.lineGain = p.surface_glow as number;
    this.wetGain = p.wet as number; this.gain = p.brightness as number;
    this.deep = this.colors.get(p, "deep_color"); this.surf = this.colors.get(p, "surface_color");
    this.white = this.colors.get(p, "foam_color"); this.glass = this.colors.get(p, "glass_color");
    if (p.motion !== this.motion) { this.motion = p.motion; this.moveLeft = 0; }

    // ---- cycle ----
    this.t += dt;
    if (this.t >= T) { this.t %= T; this.emptying = false; }
    const { hull, sim } = this, H = hull.z1 - 0.2 - hull.z0;
    // first pour to a level where the surface is still wide and the waves are big, later a top-up
    const pour = clamp(0.19 * T, 8, 24), drain = clamp(0.2 * T, 8, 24), drainAt = T - drain;
    const topUp = clamp(0.07 * T, 3, 8), topUpAt = pour + 0.58 * (drainAt - pour);
    // told to stay full, the clock waits just before the drain; one that is under way finishes
    if (p.drain === false && !this.emptying) this.t = Math.min(this.t, drainAt - 1e-6);
    const t = this.t;
    this.emptying = t >= drainAt;
    const pouring = t < pour, draining = t >= drainAt;
    const volFull = hull.volumeBelow(hull.z0 + fill * H), volFirst = hull.volumeBelow(hull.z0 + FIRST_POUR * fill * H);
    if (pouring) { const x = t / pour; this.targetVolume = volFirst * x * (1.2 - 0.2 * x); }
    else if (t < topUpAt + topUp) this.targetVolume = volFirst + (volFull - volFirst) * clamp((t - topUpAt) / topUp, 0, 1);
    else if (draining) this.targetVolume = hull.volumeBelow(hull.z0 + H * (0.03 + (fill - 0.03) * clamp(1 - (t - drainAt) / drain, 0, 1)));
    else this.targetVolume = volFull;
    this.steerVolume(dt);

    // ---- forces ----
    const lively = draining ? 0.35 : pouring ? 0.5 * smooth(0.3, 1, t / pour) : 1;
    this.steerGravity(dt, slosh * lively, g);
    const swirl = p.swirl as number, pool = p.whirlpool as number;
    const twist = draining ? pool * clamp((3.4 - this.spin) * 2.5, 0, 5) * Math.min(1, slosh + 0.3)
      : Math.abs(swirl) > 1e-3 ? lively * clamp((2.5 * swirl - this.spin) * 2, -5, 5) : 0;
    sim.step(dt, this.ax, this.ay, -g, twist, 7, 0.96 - 0.96 * visc * visc, 0.02 + 1.5 * visc * visc);

    // ---- what the LEDs need ----
    this.readColumns(dt);
    this.readLeds(dt);
    this.moveDrips(dt);
    this.ph1 += dt * 1.1; this.ph2 += dt * 1.63; this.ph3 += dt * 0.71;
  }

  /** Pour in at the top or let out at the bottom until the particle count matches the target volume. */
  private steerVolume(dt: number) {
    const { sim, hull, rand } = this;
    const want = Math.round(this.targetVolume / sim.pVol);
    if (sim.n < want) {
      const z = hull.z1 - 0.06, R = hull.radius(z), rd = 0.8 * R, vz = 3.4;
      this.pourDir += dt * 0.9;
      this.pourAcc += Math.min(want - sim.n - this.pourAcc, (Math.PI * rd * rd * vz * dt * 1.15) / sim.pVol);
      const c = Math.cos(this.pourDir), s = Math.sin(this.pourDir);
      for (; this.pourAcc >= 1; this.pourAcc--) {
        const r = rd * Math.sqrt(rand()), a = rand() * TAU, off = R - rd;
        const zz = z - rand() * vz * dt;
        sim.add(hull.cx(zz) + c * off + r * Math.cos(a), hull.cy(zz) + s * off + r * Math.sin(a), zz, 1.1 * c - 0.5 * s, 1.1 * s + 0.5 * c, -vz, 0.35);
      }
    } else if (sim.n > want) {
      // the drain: whatever is nearest to the hole in the middle of the floor
      let left = Math.min(sim.n - want, Math.ceil(sim.max * dt * 0.25));
      const cx = hull.cx(hull.z0), cy = hull.cy(hull.z0);
      for (let reach = 0.3; left > 0 && reach < 6; reach *= 1.7) {
        const r2 = reach * reach;
        for (let p = sim.n - 1; p >= 0 && left > 0; p--) {
          const dx = sim.px[p]! - cx, dy = sim.py[p]! - cy, dz = (sim.pz[p]! - hull.z0) * 1.5;
          if (dx * dx + dy * dy + dz * dz < r2) { sim.remove(p); left--; }
        }
      }
    }
  }

  /** Sideways pull: a slow tilt that wanders around the tree, plus spells of rocking in time with the liquid. */
  private steerGravity(dt: number, amount: number, g: number) {
    const { sim, hull, rand } = this;
    this.moveLeft -= dt;
    if (this.moveLeft <= 0) {
      let next: Move = this.move !== "calm" ? "calm" : this.lastMove === "sway" ? (rand() < 0.75 ? "whirl" : "sway") : rand() < 0.75 ? "sway" : "whirl";
      next = MOVES.find((m) => m === this.motion) ?? next;
      if (next !== "calm") this.lastMove = next;
      this.move = next;
      this.moveLeft = next === "calm" ? 1.5 + 2 * rand() : 4.5 + 3.5 * rand();
      this.driveDir = rand() * TAU; this.hand = rand() < 0.5 ? 1 : -1;
    }
    this.tiltPh += dt * 0.23;
    this.tiltDir += dt * (0.45 + 0.35 * Math.sin(this.tiltPh));
    const tilt = 0.2 * (1 + 0.5 * Math.sin(2.3 * this.tiltPh + 1));
    let fx = tilt * Math.cos(this.tiltDir), fy = tilt * Math.sin(this.tiltDir);

    const narrow = clamp(0.5 / hull.radius(hull.z0 + this.meanLevel()), 0.8, 1.8); // small surfaces need a harder push
    const speed = Math.hypot(this.mvx, this.mvy), limit = 1.1 * narrow * Math.sqrt(g / 4) * Math.min(1.5, amount) + 1e-3;
    const push = 0.42 * narrow * clamp(2 * (1 - speed / limit), 0, 1);
    if (this.move === "sway") {
      // push along the motion, like a child on a swing: always in tune, whatever the level
      const dx = Math.cos(this.driveDir), dy = Math.sin(this.driveDir), along = this.mvx * dx + this.mvy * dy;
      const s = along >= 0 ? push : -push;
      fx += s * dx; fy += s * dy;
    } else if (this.move === "whirl") {
      const top = hull.z0 + this.meanLevel(), k = 1.84 / hull.radius(top);
      this.driveDir += this.hand * dt * Math.sqrt(g * k * Math.tanh(k * Math.max(0.05, top - hull.z0)));
      fx += push * Math.cos(this.driveDir); fy += push * Math.sin(this.driveDir);
    }
    const a = 1 - Math.exp(-dt / 0.12);
    this.ax += a * (fx * g * amount - this.ax); this.ay += a * (fy * g * amount - this.ay);

    // from a subset of the particles: how fast the liquid turns around the axis, and which way its top layer moves
    const top = hull.z0 + this.meanLevel() - 0.3, lp = 1 - Math.exp(-dt / 0.06);
    let l = 0, m = 1e-6, vx = 0, vy = 0, c = 0;
    for (let p = 0; p < sim.n; p += 7) {
      const rx = sim.px[p]! - hull.cx(sim.pz[p]!), ry = sim.py[p]! - hull.cy(sim.pz[p]!);
      l += rx * sim.vy[p]! - ry * sim.vx[p]!; m += rx * rx + ry * ry;
      if (sim.pz[p]! > top) { vx += sim.vx[p]!; vy += sim.vy[p]!; c++; }
    }
    this.spin = l / m;
    if (c > 5) { this.mvx += lp * (vx / c - this.mvx); this.mvy += lp * (vy / c - this.mvy); }
  }

  /** Mean surface height above the floor, at the glass. */
  meanLevel(): number {
    let s = 0;
    for (let a = 0; a < NT; a++) s += this.level[NT + a]! - this.hull.z0;
    return s / NT;
  }

  /** Surface height per column: the liquid stacked up from the floor, ignoring anything loose above a gap. */
  private readColumns(dt: number) {
    const { sim, columns, raw, level, hull, colZ } = this, k1 = 1 - Math.exp(-dt / 0.045);
    for (let c = 0; c < NR * NT; c++) {
      let h = 0, gap = 0;
      for (let k = 0; k < NZ; k++) {
        const f = clamp(2 * sim.read(sim.rho, columns, c * NZ + k) - 0.5, 0, 1);
        gap += (1 - f) * colZ;
        const go = 1 - (gap - 0.08) / 0.14;
        if (go <= 0) break;
        h += f * colZ * Math.min(1, go);
      }
      raw[c] = hull.z0 + h;
    }
    for (let r = 0; r < NR; r++) for (let a = 0; a < NT; a++) {
      const o = r * NT, v = 0.25 * raw[o + ((a + NT - 1) % NT)]! + 0.5 * raw[o + a]! + 0.25 * raw[o + ((a + 1) % NT)]!;
      level[o + a]! += k1 * (v - level[o + a]!);
    }
  }

  private levelAt(i: number): number {
    const a = this.col[i]!, b = (a + 1) % NT, t = this.colT[i]!, r = this.ringT[i]!, L = this.level;
    return (1 - r) * ((1 - t) * L[a]! + t * L[b]!) + r * ((1 - t) * L[NT + a]! + t * L[NT + b]!);
  }

  private readLeds(dt: number) {
    const { sim, probe, liquid, foam, wet, z } = this, k = 1 - Math.exp(-dt / 0.04), dry = Math.exp(-dt / 2.6);
    for (let i = 0; i < this.n; i++) {
      const f = Math.min(1.2, sim.read(sim.rho, probe, i)), m = f > 0.05 ? sim.read(sim.foamRho, probe, i) / f : 0;
      liquid[i]! += k * (f - liquid[i]!);
      foam[i]! += k * (Math.min(1, m) - foam[i]!);
      const under = smooth(-0.04, 0.05, this.levelAt(i) - z[i]!);
      wet[i] = Math.max(wet[i]! * dry, under, 0.8 * smooth(0.2, 0.6, f));
    }
  }

  /** Drops that run down the wet glass above the surface: they hang, let go, and stop again. */
  private moveDrips(dt: number) {
    const { dTh, dZ, dV, dWait, hull, rand } = this;
    for (let d = 0; d < DRIPS; d++) {
      if (dZ[d]! < 0) {
        if ((dWait[d]! -= dt) > 0) continue;
        const i = Math.floor(rand() * this.n), h = this.levelAt(i);
        if (this.wet[i]! > 0.25 && this.z[i]! > h + 0.3) { dTh[d] = this.th[i]!; dZ[d] = this.z[i]! - hull.z0; dV[d] = 0; }
        else dWait[d] = 0.05;
        continue;
      }
      const want = rand() < 0.5 ? 1.1 : 0.05;
      dV[d]! += (want - dV[d]!) * dt * 2.5;
      dZ[d]! -= dV[d]! * dt;
      const c = Math.floor((dTh[d]! / TAU) * NT) % NT;
      if (dZ[d]! < 0.02 || dZ[d]! + hull.z0 < this.level[NT + c]!) { dZ[d] = -1; dWait[d] = 0.2 + rand() * 1.5; }
    }
  }

  sample(out: Float32Array): void {
    const { deep, surf, z, liquid, foam, wet, th, rad, hull, ph1, ph2, ph3, foamGain, causticGain, lineGain, wetGain, gain } = this;
    const [dr, dg, db] = deep, [sr, sg, sb] = surf, [wr, wg, wb] = this.white, [er, eg, eb] = this.glass;
    for (let i = 0; i < this.n; i++) {
      const zi = z[i]!, d = this.levelAt(i) - zi;
      const under = smooth(-0.04, 0.05, d), f = liquid[i]!, fo = foam[i]!;
      // body: bright near the surface, deep and saturated below
      const near = Math.exp(-Math.max(0, d) / 0.3), x = th[i]! , r = rad[i]!;
      const c1 = Math.sin(5 * r * Math.cos(x) + ph1 + 1.7 * Math.sin(3.1 * zi - ph3)), c2 = Math.sin(5 * r * Math.sin(x) - ph2 + 1.3 * Math.sin(2.3 * zi + ph1)), c3 = Math.sin(4.3 * zi + ph2 + 2 * c1);
      const caustic = Math.pow(1 - Math.abs(c1 + c2 + c3) / 3, 5) * causticGain;
      const body = under * (0.75 + 0.5 * Math.min(1, f)) * (1 + 0.3 * causticGain * c3);
      const a = body * (1 - near) , b = under * (0.6 * near + 0.42 * caustic * (0.55 + 0.45 * near));
      let R = a * dr + b * sr, G = a * dg + b * sg, B = a * db + b * sb;
      // the surface line, foam on it, and loose liquid above it
      const line = Math.exp(-((d / 0.075) ** 2)) * lineGain * smooth(0.02, 0.1, this.levelAt(i) - hull.z0);
      const loose = (1 - under) * smooth(0.12, 0.5, f);
      const white = foamGain * smooth(0.12, 0.6, fo) * Math.max(loose, under * near * near, line);
      const s = 1.1 * line + 0.8 * loose;
      R += s * sr + 1.1 * white * wr; G += s * sg + 1.1 * white * wg; B += s * sb + 1.1 * white * wb;
      // wet glass
      const film = (1 - under) * wet[i]! * wet[i]! * 0.17 * wetGain, dry = (1 - under) * (1 - Math.min(1, loose));
      R += film * (dr + 0.3 * sr) + dry * er; G += film * (dg + 0.3 * sg) + dry * eg; B += film * (db + 0.3 * sb) + dry * eb;
      for (let k = 0; k < DRIPS; k++) {
        const dz = zi - this.dZ[k]! - hull.z0;
        if (this.dZ[k]! < 0 || dz < -0.09 || dz > 0.3) continue;
        let da = Math.abs(x - this.dTh[k]!);
        if (da > Math.PI) da = TAU - da;
        const w = (da * r) / 0.09;
        if (w > 2) continue;
        const v = (1 - under) * 0.55 * wetGain * Math.exp(-w * w) * (dz < 0 ? 1 + dz / 0.09 : 1 - dz / 0.3);
        R += v * sr; G += v * sg; B += v * sb;
      }
      R *= gain; G *= gain; B *= gain;
      // the output stage tone-maps per channel, which bleaches bright colours: pre-shape so the hue survives
      const m = 1 + Math.max(R, G, B);
      out[3 * i] = R / (m - R); out[3 * i + 1] = G / (m - G); out[3 * i + 2] = B / (m - B);
    }
  }
}

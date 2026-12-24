// OWNER: T05c. Flagship fire scene, see docs/fire-simulation.md.
import type { Inputs, ParamValues, Rgb, SceneDef, Vec3 } from "../../types.ts";
import { FluidSolver } from "../../sim/fluid3d.ts";
import { blackbodyRgb, CH_STAR_RGB, C2_SWAN_RGB } from "../../color/emission.ts";
import { ColorParams } from "../../color/util.ts";
import { valueNoise } from "../procedural/noise.ts";
import { reactCells, T_AMBIENT } from "./fire-chem.ts";

const NX = 24, NY = 24, NZ = 48;
const G = 9.81;
const SPLIT_BELOW = 1 / 45; // s: calls shorter than this run half a step each
const BURNER_T = 1100; // K: flame-holder temperature of the burner (the pilot that ignites the mixture)

const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}) =>
  ({ key, label, type: "number" as const, min, max, step, default: def, ...extra });

/** What metal salts do to a flame (linear RGB). "custom" uses the colour parameter. */
const SALTS: Record<string, Rgb> = {
  lithium: [1, 0.02, 0.05], // crimson
  calcium: [1, 0.2, 0.01], // orange-red
  sodium: [1, 0.5, 0.02], // golden yellow
  boron: [0.12, 1, 0.08], // green
  copper: [0, 0.6, 0.75], // blue-green
  potassium: [0.5, 0.12, 1], // lilac
};
/** Seconds per flicker of the ember bed, and how much of the tree's height it reaches. */
const EMBER_S = 1.6, EMBER_HEIGHT = 0.22;

export const fireScene: SceneDef = {
  id: "fire", name: "Fire",
  description: "Combustion simulation: fuel + oxygen burn into hot gas and soot. Lean (low phi) is a short blue flame, rich (high phi) a tall sooty yellow one.",
  params: [
    num("phi", "Fuel/air ratio (φ)", 0.5, 4, 2.5, 0.05),
    num("inflow_speed", "Burner flow", 0, 2, 1.5, 0.05, { unit: "m/s" }),
    num("wind_x", "Wind X", -3, 3, 0, 0.1, { unit: "m/s" }),
    num("wind_y", "Wind Y", -3, 3, 0, 0.1, { unit: "m/s" }),
    num("turbulence", "Turbulence", 0, 1, 0.4, 0.05),
    num("exposure_bias", "Brightness", 0.1, 4, 1.5, 0.05),
    { key: "salt", label: "Salt in the fuel (flame colour)", type: "select", options: ["none", ...Object.keys(SALTS), "custom"], default: "none" },
    { key: "salt_color", label: "Custom flame colour", type: "color", default: "#ff40c0" },
    num("salt_amount", "Amount of salt", 0, 1, 0.8, 0.05),
    num("swirl", "Fire whirl", -3, 3, 0, 0.1),
    num("embers", "Glowing embers", 0, 2, 0, 0.05),
    num("flicker", "Burner flicker", 0, 2, 1, 0.05, { advanced: true }),
    num("buoyancy", "Buoyancy", 0, 2, 0.3, 0.02, { advanced: true }),
    num("cooling", "Cooling", 0, 4, 1, 0.05, { advanced: true }),
    num("burner_radius", "Burner radius", 0.1, 1, 0.8, 0.05, { unit: "m", advanced: true }),
    num("reach", "Flame reach", 0.2, 1, 0.3, 0.05, { advanced: true }),
    num("ignition_temp", "Ignition temperature", 500, 1200, 800, 10, { unit: "K", advanced: true }),
    num("reaction_rate", "Reaction rate", 5, 200, 20, 1, { unit: "1/s", advanced: true }),
    num("heat_release", "Heat release", 600, 2400, 1800, 50, { unit: "K", advanced: true }),
    num("mixing", "Air mixing", 0, 10, 4, 0.1, { unit: "1/s", advanced: true }),
    num("soot_yield", "Soot formation", 0, 10, 1.2, 0.1, { advanced: true }),
    num("soot_burn", "Soot oxidation", 0, 20, 8, 0.5, { advanced: true }),
  ],
  create(ctx) {
    const { min, max } = ctx.bounds;
    const pad = 0.1;
    const ex = (max[0] - min[0]) * (1 + 2 * pad), ey = (max[1] - min[1]) * (1 + 2 * pad), ez = (max[2] - min[2]) * (1 + 2 * pad);
    const cellSize = Math.max(ex / NX, ey / NY, ez / NZ, 1e-3);
    const fluid = new FluidSolver({ nx: NX, ny: NY, nz: NZ, cellSize, pressureIterations: 6 });
    const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
    const dmin: [number, number, number] = [cx - NX * cellSize / 2, cy - NY * cellSize / 2, min[2] - (max[2] - min[2]) * pad];
    fluid.setDomain(dmin, [dmin[0] + NX * cellSize, dmin[1] + NY * cellSize, dmin[2] + NZ * cellSize]);

    const fuel = fluid.scalar("fuel"), oxy = fluid.scalar("oxygen"), temp = fluid.scalar("temp"), soot = fluid.scalar("soot");
    oxy.fill(1); temp.fill(T_AMBIENT);
    const tmp: [number, number, number] = [0, 0, 0];
    const omega = new Float32Array(NX * NY * NZ);
    const N = NX * NY * NZ;
    let bias = 1, reach = 0.3, time = 0, whirl = 0, embers = 0, tint: Rgb | null = null, amount = 0;
    const colors = new ColorParams();
    const kb = Math.max(0, Math.round((min[2] - dmin[2]) / cellSize)); // burner sits at the tree's base
    const turb = new TurbulenceLattice(7);

    const ambientCell = (n: number) => { fuel.data[n] = 0; oxy.data[n] = 1; temp.data[n] = T_AMBIENT; soot.data[n] = 0; };

    // The flame is simulated at 30 Hz: each step is split in two halves run on consecutive 60 Hz calls, so that the
    // cost per frame stays even (Farore's CPU needs ~20 ms for a whole step). Longer calls (the auto show's crossfade) run both.
    let half = 0; // dt of the step whose second half is still to run, 0 = none
    let taps: Vec3[] = [];

    /** First half: sources, chemistry, forces, pressure. */
    const forces = (dt: number, params: ParamValues, inputs: Inputs) => {
      const p = (k: string) => params[k] as number;
      const phi = p("phi"), inflow = p("inflow_speed");
      const F = fuel.data, O = oxy.data, T = temp.data, S = soot.data;
      const u = fluid.u.data, v = fluid.v.data, w = fluid.w.data;
      bias = p("exposure_bias"); reach = p("reach"); embers = p("embers"); amount = p("salt_amount");
      tint = params.salt === "custom" ? colors.get(params, "salt_color") : SALTS[params.salt as string] ?? null;
      time += dt;
      turb.advance(dt);

      // --- sources: burner disc at the base. Premixed fuel:oxygen = phi (in stoichiometric units).
      const R = p("burner_radius"), r2 = R * R;
      const flick = 1 + p("flicker") * (0.2 * Math.sin(time * 7.3) + 0.2 * Math.sin(time * 2.9 + 1) * Math.sin(time * 11.1));
      let n = 0;
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++, n++) {
        if (k < kb || k >= kb + 2) continue;
        const dx = (i + 0.5 - NX / 2) * cellSize, dy = (j + 0.5 - NY / 2) * cellSize;
        if (dx * dx + dy * dy > r2) continue;
        // Soft edge and slow flicker of the supply keep the base from being a perfect circle.
        const edge = Math.min(1, (R - Math.sqrt(dx * dx + dy * dy)) / (2 * cellSize));
        F[n] = phi * edge * flick; O[n] = 1 - 0.5 * (1 - edge); T[n] = Math.max(T[n]!, BURNER_T * edge);
        w[n] = inflow * edge * flick;
      }

      // Taps drop a fuel puff + heat at a point (fire "ignites" there).
      for (const t of taps) {
        const [gx, gy, gz] = fluid.worldToGrid(t[0], t[1], t[2]);
        const ci = Math.floor(gx), cj = Math.floor(gy), ck = Math.floor(gz);
        for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          const i = ci + a, j = cj + b, k = ck + c;
          if (i < 1 || j < 1 || k < 1 || i >= NX - 1 || j >= NY - 1 || k >= NZ - 1) continue;
          const m = fluid.u.idx(i, j, k);
          F[m] = Math.max(F[m]!, 1.5); T[m] = Math.max(T[m]!, 1200);
        }
      }

      taps = [];

      // --- chemistry
      reactCells(F, O, T, S, omega, dt, {
        ignition: p("ignition_temp"), rate: p("reaction_rate"), heat: p("heat_release"),
        cooling: p("cooling"), mixing: p("mixing"), sootYield: p("soot_yield"), sootBurn: p("soot_burn"),
      });

      // --- forces: buoyancy against "down" (phone tilt), wind, mic gust
      const buoy = p("buoyancy") * G;
      const [gx, gy, gz] = inputs.gravity;
      const gust = inputs.mic * 3;
      const wx = p("wind_x") + gust, wy = p("wind_y");
      const kw = 1 - Math.exp(-0.8 * dt);
      n = 0;
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++, n++) {
        const b = buoy * Math.max(0, T[n]! - T_AMBIENT) / T_AMBIENT * dt;
        u[n] = u[n]! - b * gx + (wx - u[n]!) * kw;
        v[n] = v[n]! - b * gy + (wy - v[n]!) * kw;
        w[n] = w[n]! - b * gz;
      }
      // Fire whirl: air turning around an axis that itself snakes around the trunk, a corkscrew the flame is drawn into.
      const swirl = p("swirl");
      if (Math.abs(swirl) > 1e-3) {
        whirl = (whirl + 1.3 * swirl * dt) % (2 * Math.PI);
        const R0 = NX * cellSize / 2, ks = 1 - Math.exp(-4 * dt), pull = 0.8 * Math.abs(swirl), off = 0.22 * R0 * Math.min(1, Math.abs(swirl));
        n = 0;
        for (let k = 0; k < NZ; k++) {
          const a = whirl - Math.sign(swirl) * 2.2 * k * cellSize, ax = off * Math.cos(a), ay = off * Math.sin(a);
          for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++, n++) {
            const x = (i + 0.5 - NX / 2) * cellSize - ax, y = (j + 0.5 - NY / 2) * cellSize - ay, f = 1 - (x * x + y * y) / (R0 * R0);
            if (f <= 0) continue;
            u[n] = u[n]! + (-2 * swirl * y - pull * x - u[n]!) * ks * f;
            v[n] = v[n]! + (2 * swirl * x - pull * y - v[n]!) * ks * f;
          }
        }
      }
      // Turbulent gusts: smooth random forcing on the hot gas, so the flame never settles into a steady column.
      const tk = p("turbulence") * 14 * dt;
      n = 0;
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++, n++) {
        const hot = T[n]! - T_AMBIENT;
        if (hot < 150) continue;
        const a = tk * Math.min(1, hot / 900);
        turb.sample(i / NX, j / NY, k / NZ, tmp);
        u[n] = u[n]! + a * tmp[0]!; v[n] = v[n]! + a * tmp[1]!; w[n] = w[n]! + 0.5 * a * tmp[2]!;
      }
      fluid.addVorticityConfinement(p("turbulence") * 4, dt);
      // Gentle drag keeps the hot plume from accelerating without bound.
      const drag = Math.exp(-1.5 * dt);
      for (let m = 0; m < N; m++) { u[m] = u[m]! * drag; v[m] = v[m]! * drag; w[m] = w[m]! * drag; }

      fluid.project();
    };

    /** Second half: transport. */
    const transport = (dt: number) => {
      fluid.advectVelocity(dt);
      fluid.project();
      fluid.advect(dt, fuel, oxy, temp, soot);

      // Open boundaries: the outer shell is always fresh ambient air.
      let n = 0;
      for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++, n++) {
        if (i === 0 || j === 0 || i === NX - 1 || j === NY - 1 || k === NZ - 1) ambientCell(n);
      }
    };

    return {
      step(dt, params, inputs) {
        if (inputs.taps.length) taps.push(...inputs.taps);
        if (half > 0) {
          transport(half);
          half = 0;
          if (dt < SPLIT_BELOW) return;
        }
        if (dt < SPLIT_BELOW) { half = 2 * dt; forces(half, params, inputs); }
        else { forces(dt, params, inputs); transport(dt); }
      },
      sample(out) {
        const pos = ctx.positions;
        const gain = bias;
        for (let l = 0; l < ctx.count; l++) {
          // LEDs hang on the outside of the tree while the flame burns around its axis: pull the sample points
          // inwards, otherwise nearly every LED reads the dark air around the flame.
          const [gx, gy, gz] = fluid.worldToGrid(cx + (pos[3 * l]! - cx) * reach, cy + (pos[3 * l + 1]! - cy) * reach, pos[3 * l + 2]!);
          const s = Math.min(Math.max(soot.sample(gx, gy, gz), 0), 3);
          const t = temp.sample(gx, gy, gz);
          const om = omega.length ? sampleOmega(omega, gx, gy, gz) : 0;
          const bb: Rgb = blackbodyRgb(t);
          const ch = Math.min(om, 40) * CHEM_GAIN / (1 + SOOT_SHADE * s); // sooty flames hide their blue reaction zone
          // Hot soot-free gas still glows faintly (CO2/H2O/CO bands, modelled as a weak greybody).
          const e = s * SOOT_GAIN + GAS_GAIN * Math.max(0, (t - 1000) / 1000);
          let r = gain * (e * bb[0] + ch * (0.7 * CH_STAR_RGB[0] + 0.3 * C2_SWAN_RGB[0]));
          let g = gain * (e * bb[1] + ch * (0.7 * CH_STAR_RGB[1] + 0.3 * C2_SWAN_RGB[1]));
          let b = gain * (e * bb[2] + ch * (0.7 * CH_STAR_RGB[2] + 0.3 * C2_SWAN_RGB[2]));
          if (tint) { // salted: the same light, in the salt's colour
            const light = Math.max(r, g, b);
            r += (light * tint[0] - r) * amount; g += (light * tint[1] - g) * amount; b += (light * tint[2] - b) * amount;
          }
          if (embers > 0) {
            const x = pos[3 * l]!, y = pos[3 * l + 1]!, z = pos[3 * l + 2]!, low = 1 - (z - min[2]) / (EMBER_HEIGHT * (max[2] - min[2]));
            if (low > 0) {
              const glow = embers * low * (0.15 + 1.5 * valueNoise(5 * x, 5 * y, 5 * z - time / EMBER_S) ** 2);
              r += glow; g += 0.16 * glow; b += 0.005 * glow;
            }
          }
          // The output stage tone-maps each channel (x / (1 + x)), which bleaches bright orange to white.
          // Pre-shape so the result is c / (1 + max): same highlight roll-off, hue kept.
          const m = 1 + Math.max(r, g, b);
          out[3 * l] = r / (m - r); out[3 * l + 1] = g / (m - g); out[3 * l + 2] = b / (m - b);
        }
      },
    };

    function sampleOmega(a: Float32Array, x: number, y: number, z: number): number {
      const i = Math.min(NX - 1, Math.max(0, Math.floor(x))), j = Math.min(NY - 1, Math.max(0, Math.floor(y))), k = Math.min(NZ - 1, Math.max(0, Math.floor(z)));
      return a[i + NX * (j + NY * k)]!;
    }
  },
};

/** Coarse lattice of slowly varying random vectors (Ornstein-Uhlenbeck in time), trilinearly interpolated. */
class TurbulenceLattice {
  private static readonly LX = 4; private static readonly LZ = 8;
  private readonly data = new Float32Array(TurbulenceLattice.LX ** 2 * TurbulenceLattice.LZ * 3);
  private seed: number;
  constructor(seed: number) { this.seed = seed; }
  private rnd(): number { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 2147483648 - 1; }
  advance(dt: number): void {
    const decay = Math.exp(-dt / 0.4), kick = Math.sqrt(1 - decay * decay) * 1.7;
    for (let m = 0; m < this.data.length; m++) this.data[m] = this.data[m]! * decay + kick * this.rnd();
  }
  sample(x: number, y: number, z: number, out: [number, number, number]): void {
    const { LX, LZ } = TurbulenceLattice;
    const fx = x * (LX - 1), fy = y * (LX - 1), fz = z * (LZ - 1);
    const i = Math.min(LX - 2, Math.floor(fx)), j = Math.min(LX - 2, Math.floor(fy)), k = Math.min(LZ - 2, Math.floor(fz));
    const tx = fx - i, ty = fy - j, tz = fz - k;
    out[0] = out[1] = out[2] = 0;
    for (let c = 0; c < 8; c++) {
      const a = c & 1, b = (c >> 1) & 1, d = c >> 2;
      const wgt = (a ? tx : 1 - tx) * (b ? ty : 1 - ty) * (d ? tz : 1 - tz);
      const o = 3 * ((i + a) + LX * ((j + b) + LX * (k + d)));
      out[0] += wgt * this.data[o]!; out[1] += wgt * this.data[o + 1]!; out[2] += wgt * this.data[o + 2]!;
    }
  }
}

const SOOT_GAIN = 0.4, GAS_GAIN = 0, CHEM_GAIN = 0.07, SOOT_SHADE = 30;

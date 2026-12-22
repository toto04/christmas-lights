// OWNER: S6. Thunderstorm with lightning branching through the LED graph; see sim.ts for timing, bolt.ts for shape.
import { hexToLinear } from "../../color/util.ts";
import type { ParamSpec, ParamValues, Rgb, Scene, SceneContext, SceneDef } from "../../types.ts";
import { valueNoise } from "../procedural/noise.ts";
import { MAX_DROPS, MAX_FLICKERS, StormSim, type StormParams } from "./sim.ts";

const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });

const params: ParamSpec[] = [
  num("intensity", "Intensity", 0.3, 2, 1, 0.05),
  num("strike_rate", "Strike rate", 0, 30, 9, 1, { unit: "/min" }),
  num("rain", "Rain", 0, 2, 1, 0.05),
  { key: "cloud_color", label: "Cloud colour", type: "color", default: "#604ac8" },
  { key: "bolt_color", label: "Lightning colour", type: "color", default: "#d4deff" },
  num("cycle_time", "Storm cycle", 30, 300, 70, 5, { unit: "s", advanced: true }),
  num("cloud_speed", "Cloud drift", 0.2, 3, 1, 0.05, { advanced: true }),
  num("branching", "Branching", 0.4, 2, 1, 0.05, { advanced: true }),
  num("leader_time", "Leader duration", 0.3, 0.6, 0.45, 0.01, { unit: "s", advanced: true }),
];

const VIOLET: Rgb = [0.32, 0.07, 0.85];
const RAIN: Rgb = [0.22, 0.42, 0.5];
let instances = 0;

export function createStorm(ctx: SceneContext, seed: number): Scene & { sim: StormSim } {
  const { positions: pos, count: n } = ctx;
  const sim = new StormSim(pos, n, seed);
  const zMin = ctx.bounds.min[2], H = Math.max(1e-6, ctx.bounds.max[2] - zMin);
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) { cx += pos[3 * i]! / n; cy += pos[3 * i + 1]! / n; }
  const h = new Float32Array(n), az = new Float32Array(n), rad = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = pos[3 * i]! - cx, y = pos[3 * i + 1]! - cy;
    h[i] = (pos[3 * i + 2]! - zMin) / H;
    az[i] = Math.atan2(y, x);
    rad[i] = Math.max(0.15, Math.hypot(x, y));
  }

  const state: StormParams = { intensity: 1, strike_rate: 9, rain: 1, cloud_speed: 1, branching: 1, leader_time: 0.45, cycle_time: 70 };
  let cloudHex = "", boltHex = "";
  let cloud: Rgb = [0, 0, 0], bolt: Rgb = [1, 1, 1];
  const readColors = (p: ParamValues) => {
    if (p.cloud_color !== cloudHex) cloud = hexToLinear((cloudHex = p.cloud_color as string));
    if (p.bolt_color !== boltHex) bolt = hexToLinear((boltHex = p.bolt_color as string));
  };
  readColors(Object.fromEntries(params.map((s) => [s.key, s.default])));

  const drawClouds = (out: Float32Array) => {
    const d = sim.drift;
    const gain = 0.45 + 0.55 * state.intensity;
    for (let i = 0; i < n; i++) {
      const x = pos[3 * i]!, y = pos[3 * i + 1]!, z = pos[3 * i + 2]!;
      // a big slow swell and finer curls sliding past each other, so the shapes churn instead of just moving
      const a = valueNoise(x * 1.7 + d * 0.22, y * 1.7 + d * 0.08, z * 2.1 - d * 0.05);
      const b = valueNoise(x * 3.6 - d * 0.19 + 11, y * 3.6 + d * 0.27, z * 4.2 + d * 0.13);
      let v = (a * 0.68 + b * 0.32 - 0.28) / 0.46;
      v = v < 0 ? 0 : v > 1 ? 1 : v;
      v = v * v * (3 - 2 * v);
      const top = h[i]! * h[i]!;
      const level = gain * (0.155 + 0.05 * top + (0.23 + 0.75 * top) * v);
      // bruised violet in the thick parts, steel blue in the thin ones
      out[3 * i] = cloud[0] * level * (0.55 + 0.8 * v);
      out[3 * i + 1] = cloud[1] * level * (1.5 - 0.6 * v) + 0.012 * level;
      out[3 * i + 2] = cloud[2] * level;
    }
  };

  const drawRain = (out: Float32Array) => {
    const drops = Math.min(MAX_DROPS, Math.round(state.rain * (10 + 34 * sim.activity)));
    const tail = 0.34;
    for (let k = 0; k < drops; k++) {
      const head = sim.dropZ[k]!, da = sim.dropAz[k]!, level = sim.dropLevel[k]! * 0.85;
      for (let i = 0; i < n; i++) {
        const above = pos[3 * i + 2]! - head;
        if (above < 0 || above > tail) continue;
        let a = Math.abs(az[i]! - da);
        if (a > Math.PI) a = 2 * Math.PI - a;
        const off = (a * rad[i]!) / 0.11;
        if (off >= 1) continue;
        const f = level * (1 - above / tail) ** 1.5 * (1 - off * off);
        out[3 * i]! += RAIN[0] * f;
        out[3 * i + 1]! += RAIN[1] * f;
        out[3 * i + 2]! += RAIN[2] * f;
      }
    }
  };

  const drawFlickers = (out: Float32Array) => {
    for (let f = 0; f < MAX_FLICKERS; f++) {
      const level = sim.flickerLevel[f]!;
      if (level < 0.01) continue;
      const fx = sim.flickerPos[3 * f]!, fy = sim.flickerPos[3 * f + 1]!, fz = sim.flickerPos[3 * f + 2]!;
      const r2 = sim.flickerRadius[f]! ** 2;
      for (let i = 0; i < n; i++) {
        const d2 = ((pos[3 * i]! - fx) ** 2 + (pos[3 * i + 1]! - fy) ** 2 + (pos[3 * i + 2]! - fz) ** 2) / r2;
        if (d2 >= 1) continue;
        // lit from inside: strongest where the cloud is already thick
        const g = level * (1 - d2) ** 2 * (0.4 + 3 * out[3 * i + 2]!);
        out[3 * i]! += 0.6 * g;
        out[3 * i + 1]! += 0.42 * g;
        out[3 * i + 2]! += 1.1 * g;
      }
    }
  };

  const drawBolt = (out: Float32Array) => {
    const b = sim.bolt;
    if (!b) return;
    const leader = sim.sinceStroke < 0;
    const s = sim.sinceStroke, flash = sim.flash;
    const after = leader ? 0 : Math.exp(-s / 0.8);
    const cool = leader ? 0 : 1 - Math.exp(-s / 0.3); // blue-white → violet
    const ar = bolt[0] + (VIOLET[0] - bolt[0]) * cool, ag = bolt[1] + (VIOLET[1] - bolt[1]) * cool, ab = bolt[2] + (VIOLET[2] - bolt[2]) * cool;
    const boost = 0.7 + 0.3 * state.intensity;
    // the sky holds its breath while the leader comes down, which makes the faint thread readable
    if (leader) {
      const hush = 1 - 0.4 * Math.min(1, sim.boltAge / 0.2);
      for (let k = 0; k < 3 * n; k++) out[k]! *= hush;
    }
    for (let i = 0; i < n; i++) {
      const k = 3 * i, kind = b.kind[i]!;
      // the lit-up cloud around the channel
      const g = b.glow[i]! * boost * (flash * 0.6 + after * 0.12);
      out[k]! += g * (0.45 * bolt[0] + 0.1);
      out[k + 1]! += g * 0.4 * bolt[1];
      out[k + 2]! += g * bolt[2];
      if (!kind) continue;
      if (leader) {
        const lag = sim.front - b.arrive[i]!;
        if (lag < 0) continue;
        const tip = lag < 0.09 ? 1 : 0;
        if (kind === 3) continue;
        const level = (kind === 1 ? 0.55 : 0.32) * b.weight[i]! + tip * 1.6;
        out[k] = bolt[0] * level + 0.02;
        out[k + 1] = bolt[1] * level * 0.6;
        out[k + 2] = bolt[2] * level * 1.2;
      } else {
        const main = kind === 1, halo = kind === 3;
        // side branches only really take part in the first stroke, and die sooner
        const hit = flash * (main ? 22 : halo ? 1.6 * b.weight[i]! : (s < 0.12 ? 1.8 : 0.7) * b.weight[i]!);
        const glow = main ? after * 2.2 : halo ? after * after * 0.25 : after * after * 0.8 * b.weight[i]!;
        const fade = Math.min(1, flash * 3);
        const cr = ar + (bolt[0] - ar) * fade, cg = ag + (bolt[1] - ag) * fade, cb = ab + (bolt[2] - ab) * fade;
        const level = hit + glow;
        const under = 1 - Math.min(1, level); // the channel replaces what was there, then hands it back
        out[k] = out[k]! * under + cr * level;
        out[k + 1] = out[k + 1]! * under + cg * level;
        out[k + 2] = out[k + 2]! * under + cb * level;
      }
    }
  };

  return {
    sim,
    step(dt, p) {
      for (const key of Object.keys(state) as (keyof StormParams)[]) state[key] = p[key] as number;
      readColors(p);
      sim.step(dt, state);
    },
    sample(out) {
      drawClouds(out);
      drawRain(out);
      drawFlickers(out);
      drawBolt(out);
    },
  };
}

export const thunderstormScene: SceneDef = {
  id: "thunderstorm",
  name: "Thunderstorm",
  description: "A dark, churning storm with rain. Lightning creeps down the branches, strikes, flickers and fades to violet; the storm builds and calms.",
  params,
  // a different storm every time the scene is started
  create: (ctx) => createStorm(ctx, 1225 + 7919 * instances++),
};

export const stormScenes: SceneDef[] = [thunderstormScene];

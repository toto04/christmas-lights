// OWNER: S6. Thunderstorm with lightning branching through the LED graph; see sim.ts for timing, bolt.ts for shape.
// Two scenes share it: the cold thunderstorm and the golden one. They differ in their Tint and in their defaults.
import { ColorParams } from "../../color/util.ts";
import type { ParamSpec, ParamValue, ParamValues, Rgb, Scene, SceneContext, SceneDef } from "../../types.ts";
import { valueNoise } from "../procedural/noise.ts";
import { MAX_DROPS, MAX_FLICKERS, StormSim, type StormParams } from "./sim.ts";

const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });
const color = (key: string, label: string, def: string, advanced = false): ParamSpec => ({ key, label, type: "color", default: def, ...(advanced && { advanced }) });

/** The parameters, with another storm's defaults on top. The brightness limits keep a strike from lighting the whole tree (storm.test.ts). */
const stormParams = (own: Record<string, ParamValue> = {}): ParamSpec[] => [
  num("intensity", "Intensity", 0.3, 2, 1, 0.05),
  num("strike_rate", "Strike rate", 0, 30, 9, 1, { unit: "/min" }),
  num("rain", "Rain", 0, 2, 1, 0.05),
  num("cloud_glow", "Cloud brightness", 0, 1.2, 1, 0.05),
  num("bolt_glow", "Lightning brightness", 0.1, 1.5, 1, 0.05),
  color("cloud_color", "Cloud colour", "#604ac8"),
  color("bolt_color", "Lightning colour", "#d4deff"),
  color("after_color", "Afterglow colour", "#994bed"),
  color("rain_color", "Rain colour", "#81adbc"),
  color("sheet_color", "Colour inside the clouds", "#c3a6ff", true),
  num("white_heat", "White-hot lightning", 0, 1, 1, 0.05, { advanced: true }),
  num("cloud_variety", "Cloud colour variety", 0, 2, 1, 0.05, { advanced: true }),
  num("cloud_size", "Cloud size", 0.4, 2.5, 1, 0.05, { advanced: true }),
  num("cloud_speed", "Cloud drift", 0.2, 3, 1, 0.05, { advanced: true }),
  num("sheet", "Flickers inside the clouds", 0, 3, 1, 0.05, { advanced: true }),
  num("branching", "Branching", 0.4, 2, 1, 0.05, { advanced: true }),
  num("bolt_width", "Lightning width", 0, 3, 1, 0.05, { advanced: true }),
  num("leader_time", "Leader duration", 0.3, 0.6, 0.45, 0.01, { unit: "s", advanced: true }),
  num("restrikes", "Re-strikes", 0, 2, 1, 0.05, { advanced: true }),
  num("afterglow", "Afterglow length", 0.3, 3, 1, 0.05, { advanced: true }),
  num("rain_speed", "Rain speed", 0.2, 2.5, 1, 0.05, { advanced: true }),
  num("rain_length", "Rain streak length", 0.1, 1, 0.34, 0.01, { advanced: true }),
  num("cycle_time", "Storm cycle", 30, 300, 70, 5, { unit: "s", advanced: true }),
  num("calm", "Calm between storms", 0, 1, 1, 0.05, { advanced: true }),
].map((s) => (s.key in own ? { ...s, default: own[s.key] } as ParamSpec : s));

/** How the colour parameters bend across the picture (per channel, multipliers unless noted). */
interface Tint {
  thin: Rgb; // clouds where they are thin...
  thick: Rgb; // ...and where they are thick
  haze: number; // green added to every cloud
  leader: Rgb;
  lit: Rgb; // the cloud around a bolt
  litAdd: number; // red added to it
}
/** Bruised violet in the thick parts, steel blue in the thin ones. */
const COLD: Tint = { thin: [0.55, 1.5, 1], thick: [1.35, 0.9, 1], haze: 0.012, leader: [1, 0.6, 1.2], lit: [0.45, 0.4, 1], litAdd: 0.1 };
/** Ember red in the thin parts, gold in the thick ones. LEDs turn olive when green rises without red, so red leads everywhere. */
const GOLDEN: Tint = { thin: [0.9, 0.5, 0.3], thick: [1.1, 1.3, 1.3], haze: 0, leader: [1, 0.6, 0.35], lit: [1, 0.5, 0.2], litAdd: 0.06 };

let instances = 0;

export function createStorm(ctx: SceneContext, seed: number, tint: Tint = COLD): Scene & { sim: StormSim } {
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

  const start = Object.fromEntries(stormParams().map((s) => [s.key, s.default]));
  const state: StormParams = {
    intensity: 1, strike_rate: 9, rain: 1, cloud_speed: 1, branching: 1, leader_time: 0.45, cycle_time: 70,
    calm: 1, rain_speed: 1, sheet: 1, restrikes: 1, afterglow: 1,
  };
  const colors = new ColorParams();
  let cloud!: Rgb, bolt!: Rgb, fading!: Rgb, rain!: Rgb, sheet!: Rgb;
  let cloudGlow!: number, boltGlow!: number, white!: number, variety!: number, size!: number, width!: number, tail!: number;
  const readLook = (p: ParamValues) => {
    cloud = colors.get(p, "cloud_color"); bolt = colors.get(p, "bolt_color"); fading = colors.get(p, "after_color");
    rain = colors.get(p, "rain_color"); sheet = colors.get(p, "sheet_color");
    cloudGlow = p.cloud_glow as number; boltGlow = p.bolt_glow as number; white = p.white_heat as number;
    variety = p.cloud_variety as number; size = p.cloud_size as number; width = p.bolt_width as number; tail = p.rain_length as number;
  };
  readLook(start);

  const drawClouds = (out: Float32Array) => {
    const d = sim.drift;
    const gain = cloudGlow * (0.45 + 0.55 * state.intensity), k1 = 1.7 / size, k2 = 3.6 / size;
    // both ends of the cloud's colour range; variety 0 leaves the plain cloud colour
    const thin = tint.thin.map((m, c) => cloud[c]! * Math.max(0, 1 + (m - 1) * variety)) as Rgb;
    const thick = tint.thick.map((m, c) => cloud[c]! * Math.max(0, 1 + (m - 1) * variety)) as Rgb;
    const haze = tint.haze * Math.min(1, variety);
    for (let i = 0; i < n; i++) {
      const x = pos[3 * i]!, y = pos[3 * i + 1]!, z = pos[3 * i + 2]!;
      // a big slow swell and finer curls sliding past each other, so the shapes churn instead of just moving
      const a = valueNoise(x * k1 + d * 0.22, y * k1 + d * 0.08, (z * 2.1) / size - d * 0.05);
      const b = valueNoise(x * k2 - d * 0.19 + 11, y * k2 + d * 0.27, (z * 4.2) / size + d * 0.13);
      let v = (a * 0.68 + b * 0.32 - 0.28) / 0.46;
      v = v < 0 ? 0 : v > 1 ? 1 : v;
      v = v * v * (3 - 2 * v);
      const top = h[i]! * h[i]!;
      const level = gain * (0.155 + 0.05 * top + (0.23 + 0.75 * top) * v);
      for (let c = 0; c < 3; c++) out[3 * i + c] = (thin[c]! + (thick[c]! - thin[c]!) * v) * level;
      out[3 * i + 1]! += haze * level;
    }
  };

  const drawRain = (out: Float32Array) => {
    const drops = Math.min(MAX_DROPS, Math.round(state.rain * (10 + 34 * sim.activity)));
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
        out[3 * i]! += rain[0] * f;
        out[3 * i + 1]! += rain[1] * f;
        out[3 * i + 2]! += rain[2] * f;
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
        const g = level * (1 - d2) ** 2 * (0.4 + 3 * Math.max(out[3 * i]!, out[3 * i + 1]!, out[3 * i + 2]!)) * 1.1;
        out[3 * i]! += sheet[0] * g;
        out[3 * i + 1]! += sheet[1] * g;
        out[3 * i + 2]! += sheet[2] * g;
      }
    }
  };

  const drawBolt = (out: Float32Array) => {
    const b = sim.bolt;
    if (!b) return;
    const leader = sim.sinceStroke < 0;
    const s = sim.sinceStroke, flash = sim.flash;
    const after = leader ? 0 : Math.exp(-s / (0.8 * state.afterglow));
    const cool = leader ? 0 : 1 - Math.exp(-s / (0.3 * state.afterglow)); // from the lightning's colour to its afterglow
    const ar = bolt[0] + (fading[0] - bolt[0]) * cool, ag = bolt[1] + (fading[1] - bolt[1]) * cool, ab = bolt[2] + (fading[2] - bolt[2]) * cool;
    // turning the lightning up brightens the channel, not the cloud around it: a flash has to stay local
    const boost = Math.min(1, boltGlow) * (0.7 + 0.3 * state.intensity), L = tint.lit, F = tint.leader;
    // the sky holds its breath while the leader comes down, which makes the faint thread readable
    if (leader) {
      const hush = 1 - 0.4 * Math.min(1, sim.boltAge / 0.2);
      for (let k = 0; k < 3 * n; k++) out[k]! *= hush;
    }
    for (let i = 0; i < n; i++) {
      const k = 3 * i, kind = b.kind[i]!;
      // the lit-up cloud around the channel
      const g = b.glow[i]! * boost * (flash * 0.6 + after * 0.12);
      out[k]! += g * (L[0] * bolt[0] + tint.litAdd);
      out[k + 1]! += g * L[1] * bolt[1];
      out[k + 2]! += g * L[2] * bolt[2];
      if (!kind) continue;
      if (leader) {
        const lag = sim.front - b.arrive[i]!;
        if (lag < 0) continue;
        const tip = lag < 0.09 ? 1 : 0;
        if (kind === 3) continue;
        const level = ((kind === 1 ? 0.55 : 0.32) * b.weight[i]! + tip * 1.6) * boltGlow;
        out[k] = bolt[0] * level * F[0] + 0.02;
        out[k + 1] = bolt[1] * level * F[1];
        out[k + 2] = bolt[2] * level * F[2];
      } else {
        const main = kind === 1, halo = kind === 3, gain = halo ? boltGlow * width : boltGlow;
        // side branches only really take part in the first stroke, and die sooner
        const hit = flash * (main ? 22 : halo ? 1.6 * b.weight[i]! : (s < 0.12 ? 1.8 : 0.7) * b.weight[i]!);
        const glow = main ? after * 2.2 : halo ? after * after * 0.25 : after * after * 0.8 * b.weight[i]!;
        const fade = Math.min(1, flash * 3);
        const cr = ar + (bolt[0] - ar) * fade, cg = ag + (bolt[1] - ag) * fade, cb = ab + (bolt[2] - ab) * fade;
        const level = (hit + glow) * gain;
        const under = 1 - Math.min(1, level); // the channel replaces what was there, then hands it back
        out[k] = out[k]! * under + cr * level;
        out[k + 1] = out[k + 1]! * under + cg * level;
        out[k + 2] = out[k + 2]! * under + cb * level;
      }
    }
  };

  /**
   * The output stage tone-maps each channel (x / (1 + x)), which bleaches anything very bright to white. That is right
   * for white-hot lightning; below that, pre-shape so the result is c / (1 + max): same roll-off, hue kept.
   */
  const keepHue = (out: Float32Array) => {
    for (let k = 0; k < 3 * n; k += 3) {
      const m = 1 + Math.max(out[k]!, out[k + 1]!, out[k + 2]!);
      for (let c = k; c < k + 3; c++) { const v = out[c]!, kept = v / (m - v); out[c] = kept + (v - kept) * white; }
    }
  };

  return {
    sim,
    step(dt, p) {
      for (const key of Object.keys(state) as (keyof StormParams)[]) state[key] = p[key] as number;
      readLook(p);
      sim.step(dt, state);
    },
    sample(out) {
      drawClouds(out);
      drawRain(out);
      drawFlickers(out);
      drawBolt(out);
      if (white < 0.999) keepHue(out);
    },
  };
}

export const thunderstormScene: SceneDef = {
  id: "thunderstorm",
  name: "Thunderstorm",
  description: "A dark, churning storm with rain. Lightning creeps down the branches, strikes, flickers and fades to violet; the storm builds and calms.",
  params: stormParams(),
  // a different storm every time the scene is started
  create: (ctx) => createStorm(ctx, 1225 + 7919 * instances++),
};

export const goldenStormScene: SceneDef = {
  id: "golden-storm",
  name: "Golden storm",
  description: "The thunderstorm in candlelight colours: amber clouds, a glittering golden rain, and lightning of pale gold that dies away like an ember.",
  params: stormParams({
    cloud_color: "#c4681a", bolt_color: "#ffd27a", after_color: "#ed5910", rain_color: "#d6963c", sheet_color: "#ffa838",
    white_heat: 0.15, afterglow: 1.3,
  }),
  create: (ctx) => createStorm(ctx, 2512 + 7919 * instances++, GOLDEN),
};

export const stormScenes: SceneDef[] = [thunderstormScene, goldenStormScene];

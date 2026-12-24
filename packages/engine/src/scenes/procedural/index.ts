// OWNER: T02. Export every procedural scene in this array.
import type { ParamSpec, Rgb, SceneDef } from "../../types.ts";
import { hexToLinear, hsvToLinear } from "../../color/util.ts";
import { defineProcedural, num, rgb } from "./define.ts";
import { fbm, hash3, hashAt, valueNoise } from "./noise.ts";

const TAU = Math.PI * 2;
const fract = (v: number) => v - Math.floor(v);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth01 = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t); };

const number = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });
const color = (key: string, label: string, def: string, advanced = false): ParamSpec => ({ key, label, type: "color", default: def, ...(advanced && { advanced }) });
const brightness = number("brightness", "Pattern brightness", 0.1, 3, 1, 0.05);
const ADV = { advanced: true };

/** Colour wheels to pick from: evenly spaced stops that wrap around. "rainbow" is the plain hue circle. */
const WHEELS: Record<string, Rgb[]> = Object.fromEntries(Object.entries({
  gold: ["#ff7a10", "#ffb43c", "#ffe0a0", "#ffa020", "#c84808"],
  sunset: ["#ff3010", "#ff8a18", "#ff3a70", "#8020c0"],
  christmas: ["#ff1010", "#ff1010", "#ffa030", "#10b030", "#10b030", "#ffa030"],
  ice: ["#1030ff", "#20c0ff", "#e0f4ff", "#40a0ff"],
  forest: ["#0a8030", "#70d020", "#e0b030", "#108070"],
  candy: ["#ff40a0", "#ffb0d0", "#50d0ff", "#b080ff"],
}).map(([name, stops]) => [name, stops.map(hexToLinear)]));

/** Colour at position u (in turns) of a wheel. */
function wheel(name: string, u: number, saturation: number): Rgb {
  const stops = WHEELS[name];
  if (!stops) return hsvToLinear(fract(u), saturation, 1);
  const f = fract(u) * stops.length, k = Math.floor(f) % stops.length, t = f - Math.floor(f);
  const a = stops[k]!, b = stops[(k + 1) % stops.length]!;
  return [0, 1, 2].map((c) => 1 + (a[c]! + (b[c]! - a[c]!) * t - 1) * saturation) as Rgb;
}

const rainbowSweep = defineProcedural({
  id: "rainbow-sweep",
  name: "Rainbow sweep",
  description: "Colours scroll up the tree: the whole rainbow, or gold, sunset, ice...",
  params: [
    { key: "wheel", label: "Colours", type: "select", options: ["rainbow", ...Object.keys(WHEELS)], default: "rainbow" },
    number("speed", "Speed", -2, 2, 0.25, 0.05, { unit: "cycles/s" }),
    number("repeats", "Repeats per tree height", 0.1, 4, 0.5, 0.05),
    number("saturation", "Saturation", 0, 1, 1, 0.01),
    brightness,
    number("twist", "Twist around the trunk", -4, 4, 0, 1, { unit: "turns", ...ADV }),
    number("waves", "Waviness", 0, 1, 0, 0.05, ADV),
    number("wave_speed", "Wave speed", 0, 2, 0.4, 0.05, ADV),
    number("bands", "Dark bands", 0, 1, 0, 0.05, ADV),
    number("shift", "Colour offset", 0, 360, 0, 1, { unit: "°", ...ADV }),
  ],
  rate: (p) => num(p, "speed"),
  clocks: (p) => [num(p, "wave_speed")],
  color(x, y, z, t, p, out, o, env) {
    let u = num(p, "repeats") * z - t + num(p, "shift") / 360;
    const twist = num(p, "twist"), waves = num(p, "waves"), bands = num(p, "bands");
    if (twist !== 0) u += (twist * Math.atan2(y, x)) / TAU;
    if (waves > 0) u += waves * (valueNoise(x * 1.6, y * 1.6 + env.clocks[0]!, z * 1.6) - 0.5);
    const c = wheel(p.wheel as string, u, num(p, "saturation"));
    const level = num(p, "brightness") * (1 - bands * (0.5 + 0.5 * Math.cos(2 * TAU * u)));
    for (let k = 0; k < 3; k++) out[o + k] = c[k]! * level;
  },
});

const rotatingPlane = defineProcedural({
  id: "rotating-plane",
  name: "Rotating plane",
  description: "Glowing planes through the trunk axis, spinning about z. Twist them into a helix, tilt them, or add blades.",
  params: [
    number("speed", "Rotation speed", -3, 3, 0.5, 0.05, { unit: "rad/s" }),
    number("width", "Glow width", 0.02, 0.5, 0.12, 0.01, { unit: "m" }),
    number("planes", "Planes", 1, 6, 1, 1),
    color("colorA", "Colour A", "#ff3030"),
    color("colorB", "Colour B", "#3050ff"),
    color("background", "Background", "#000000"),
    brightness,
    number("twist", "Twist with height", -4, 4, 0, 0.1, { unit: "rad/m", ...ADV }),
    number("tilt", "Tilt", 0, 90, 0, 1, { unit: "°", ...ADV }),
    number("wobble", "Wobble", 0, 45, 0, 1, { unit: "°", ...ADV }),
    number("wobble_speed", "Wobble speed", 0, 3, 0.7, 0.05, { unit: "rad/s", ...ADV }),
    number("blend", "Colour blend", 0.5, 12, 4, 0.5, ADV),
  ],
  rate: (p) => num(p, "speed"),
  clocks: (p) => [num(p, "wobble_speed")],
  color(x, y, z, t, p, out, o, env) {
    const h = z - env.z0 - env.height / 2;
    const tilt = ((num(p, "tilt") + num(p, "wobble") * Math.sin(env.clocks[0]!)) * Math.PI) / 180;
    const planes = Math.max(1, Math.round(num(p, "planes"))), ct = Math.cos(tilt), st = Math.sin(tilt);
    let d = Infinity; // signed distance to the nearest plane
    for (let k = 0; k < planes; k++) {
      const a = t + num(p, "twist") * h + (k * Math.PI) / planes;
      const dk = (x * Math.cos(a) + y * Math.sin(a)) * ct + h * st;
      if (Math.abs(dk) < Math.abs(d)) d = dk;
    }
    const glow = Math.exp(-((d / num(p, "width")) ** 2));
    const s = 0.5 + 0.5 * Math.tanh(num(p, "blend") * d); // which side of the plane
    const a = rgb(p, "colorA"), b = rgb(p, "colorB"), bg = rgb(p, "background"), level = num(p, "brightness");
    for (let k = 0; k < 3; k++) out[o + k] = ((b[k]! + (a[k]! - b[k]!) * s) * glow + bg[k]! * (1 - glow)) * level;
  },
});

const candyCane = defineProcedural({
  id: "candy-cane",
  name: "Candy cane",
  description: "Barber-pole spiral in (angle, height), in two colours or three.",
  params: [
    number("speed", "Spin speed", -2, 2, 0.3, 0.05, { unit: "turns/s" }),
    number("stripes", "Stripes", 1, 12, 6, 1),
    number("tilt", "Stripe tilt", -4, 4, 1.5, 0.05),
    color("red", "Red", "#ff1020"),
    color("white", "White", "#ffffff"),
    { key: "third", label: "Third stripe", type: "boolean", default: false },
    color("third_color", "Third colour", "#10a030"),
    brightness,
    number("share", "Width of the first stripe", 0.1, 0.9, 0.5, 0.05, ADV),
    number("softness", "Soft edges", 0, 1, 0, 0.05, ADV),
    number("waves", "Waviness", 0, 1, 0, 0.05, ADV),
    number("glitter", "Glitter", 0, 1, 0, 0.05, ADV),
  ],
  rate: (p) => num(p, "speed"),
  clocks: () => [1],
  color(x, y, z, t, p, out, o, env) {
    const theta = Math.atan2(y, x) / TAU; // in turns
    const waves = num(p, "waves"), share = num(p, "share"), soft = num(p, "softness"), glitter = num(p, "glitter");
    let v = num(p, "stripes") * theta - num(p, "tilt") * z - t;
    if (waves > 0) v += waves * (valueNoise(x * 2, y * 2, z * 2 + 0.3 * env.clocks[0]!) - 0.5);
    const u = fract(v), three = p.third === true;
    const colors = three ? [rgb(p, "red"), rgb(p, "white"), rgb(p, "third_color")] : [rgb(p, "red"), rgb(p, "white")];
    const rest = (1 - share) / (colors.length - 1);
    const k = u < share ? 0 : Math.min(colors.length - 1, 1 + Math.floor((u - share) / rest));
    const from = k === 0 ? 0 : share + (k - 1) * rest, size = k === 0 ? share : rest;
    // half of each edge's blend belongs to the stripe on either side
    const half = Math.max(1e-6, (soft * Math.min(share, rest)) / 2), below = u - from, above = from + size - u;
    const own = soft > 0 ? 0.5 + 0.5 * smooth01(Math.min(below, above) / half) : 1;
    const c = colors[k]!, d = colors[(k + (below < above ? colors.length - 1 : 1)) % colors.length]!;
    const flash = glitter > 0 ? 2 * glitter * Math.sin(TAU * (env.clocks[0]! * (0.4 + hashAt(x, y, z, 5)) + hashAt(x, y, z, 6))) ** 24 : 0;
    for (let j = 0; j < 3; j++) out[o + j] = (d[j]! + (c[j]! - d[j]!) * own + flash) * num(p, "brightness");
  },
});

const sphereBursts = defineProcedural({
  id: "sphere-bursts",
  name: "Sphere bursts",
  description: "Expanding shells from random points, fading out.",
  params: [
    number("period", "Time between bursts", 0.3, 6, 1.2, 0.1, { unit: "s" }),
    number("radius", "Burst radius", 0.2, 2, 1.5, 0.05, { unit: "m" }),
    number("life", "Burst duration", 0.6, 5, 2.2, 0.1, { unit: "s" }),
    color("colorA", "Colour A", "#ff5040"),
    color("colorB", "Colour B", "#40c0ff"),
    { key: "random_colors", label: "Random colours", type: "boolean", default: false },
    brightness,
    { key: "origin", label: "Bursts start", type: "select", options: ["anywhere", "trunk", "top", "base"], default: "anywhere" },
    number("thickness", "Shell thickness", 0.05, 0.6, 0.17, 0.01, { unit: "m", ...ADV }),
    number("core", "Glow at the centre", 0, 1, 0.25, 0.05, ADV),
    color("background", "Night sky", "#1d1d3f", true),
  ],
  rate: (p) => 1 / num(p, "period"),
  color(x, y, z, t, p, out, o, env) {
    const period = num(p, "period"), life = num(p, "life"), thickness = num(p, "thickness"), level = num(p, "brightness");
    const k = Math.floor(t); // t counts bursts
    const alive = Math.ceil(life / period) + 1;
    let [r, g, b] = rgb(p, "background") as Rgb; // the tree never goes black between bursts
    for (let j = k; j > k - alive; j--) {
      const age = (t - j) * period;
      if (age < 0 || age > life) continue;
      // Stable random centre inside the tree, and colour, per burst index.
      const spread = p.origin === "anywhere" ? 1.6 : 0.1;
      const cx = (hash3(j, 1, 0) - 0.5) * spread;
      const cy = (hash3(j, 2, 0) - 0.5) * spread;
      const cz = p.origin === "top" ? env.z0 + env.height : p.origin === "base" ? env.z0 : 0.2 + hash3(j, 3, 0) * 1.6;
      const pr = age / life;
      const shell = num(p, "radius") * (1 - (1 - pr) * (1 - pr)); // ease-out radius
      const dist = Math.hypot(x - cx, y - cy, z - cz);
      const ring = Math.exp(-(((dist - shell) / thickness) ** 2));
      const fade = 2.2 * (1 - pr);
      const c = p.random_colors ? hsvToLinear(hash3(j, 6, 0), 1, 1) : hash3(j, 5, 0) < 0.5 ? rgb(p, "colorA") : rgb(p, "colorB");
      const w = level * (ring * fade + num(p, "core") * (1 - pr) * Math.exp(-dist * dist * 2)); // shell + soft glow around the centre
      r += c[0]! * w;
      g += c[1]! * w;
      b += c[2]! * w;
    }
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
  },
});

const twinkle = defineProcedural({
  id: "twinkle",
  name: "Twinkle",
  description: "Warm-white base with random sparkles.",
  params: [
    number("speed", "Sparkle rate", 0.1, 5, 1.2, 0.1, { unit: "Hz" }),
    number("density", "Sparkle density", 0, 1, 0.15, 0.01),
    number("glow", "Sparkle brightness", 0.1, 4, 1, 0.05),
    color("sparkle", "Sparkle colour", "#ffe0a0"),
    number("base", "Base brightness", 0, 1, 0.12, 0.01),
    color("base_color", "Base colour", "#ffe7bc"),
    number("colorful", "Colourful sparkles", 0, 1, 0, 0.05),
    { key: "wander", label: "Sparkles move around", type: "boolean", default: false },
    number("sharpness", "Sparkle sharpness", 2, 40, 12, 1, ADV),
    number("breathe", "Base breathing", 0, 1, 0, 0.05, ADV),
    number("breathe_speed", "Breathing speed", 0.02, 1, 0.15, 0.01, { unit: "Hz", ...ADV }),
  ],
  rate: (p) => num(p, "speed"),
  clocks: (p) => [num(p, "breathe_speed")],
  color(x, y, z, t, p, out, o, env) {
    const cycle = t * (0.5 + hashAt(x, y, z, 3)) + hashAt(x, y, z, 2);
    // it is dark at every half cycle: the moment to hand over to other LEDs
    const chance = p.wander ? hash3(Math.floor(2 * cycle), Math.floor(1e6 * hashAt(x, y, z, 1)), 9) : hashAt(x, y, z, 1);
    const pulse = chance < num(p, "density") ? num(p, "glow") * Math.abs(Math.sin(TAU * cycle)) ** num(p, "sharpness") : 0;
    const wave = 0.5 + 0.5 * Math.sin(TAU * env.clocks[0]! - 1.5 * z);
    const base = num(p, "base") * (1 - num(p, "breathe") * wave), mix = num(p, "colorful");
    const s = rgb(p, "sparkle"), b = rgb(p, "base_color"), own = mix > 0 && pulse > 0 ? hsvToLinear(hashAt(x, y, z, 4), 1, 1) : s;
    for (let k = 0; k < 3; k++) out[o + k] = base * b[k]! + pulse * (s[k]! + (own[k]! - s[k]!) * mix);
  },
});

const aurora = defineProcedural({
  id: "aurora",
  name: "Aurora",
  description: "Scrolling 3D noise curtains, green and purple.",
  params: [
    number("speed", "Scroll speed", 0, 1, 0.15, 0.01, { unit: "units/s" }),
    number("scale", "Curtain scale", 0.3, 4, 1.2, 0.05),
    number("coverage", "Coverage", 0, 1, 0.5, 0.05),
    color("colorA", "Colour A", "#20ff90"),
    color("colorB", "Colour B", "#9020ff"),
    color("background", "Night sky", "#000000"),
    brightness,
    number("contrast", "Curtain contrast", 0.3, 3, 1, 0.05, ADV),
    number("stretch", "Fine detail with height", 0.1, 3, 0.6, 0.05, ADV),
    number("drift", "Sideways drift", -1, 1, 0, 0.01, { unit: "units/s", ...ADV }),
    number("shimmer", "Shimmer", 0, 1, 0, 0.05, ADV),
    number("balance", "Balance of A and B", 0, 1, 0.5, 0.05, ADV),
  ],
  rate: (p) => num(p, "speed"),
  clocks: (p) => [num(p, "drift"), 1],
  color(x, y, z, t, p, out, o, env) {
    const s = num(p, "scale"), up = z * s * num(p, "stretch"), shimmer = num(p, "shimmer"), side = env.clocks[0]!;
    const n = fbm(x * s + side, y * s, up - t);
    const m = fbm(x * s * 0.7 + 11 + side, y * s * 0.7, up - t * 0.5);
    let intensity = clamp01((n - 0.33 + 0.5 * (num(p, "coverage") - 0.5)) * 3.2 * num(p, "contrast")) * num(p, "brightness");
    if (shimmer > 0) intensity *= 1 - shimmer * valueNoise(5 * x, 5 * y, 0.7 * z + 2.5 * env.clocks[1]!);
    const a = rgb(p, "colorA"), b = rgb(p, "colorB"), bg = rgb(p, "background");
    const mix = clamp01((m - 0.3) * 2 + 2 * (num(p, "balance") - 0.5));
    for (let k = 0; k < 3; k++) out[o + k] = (b[k]! + (a[k]! - b[k]!) * mix) * intensity * 0.8 + bg[k]!;
  },
});

export const proceduralScenes: SceneDef[] = [rainbowSweep, rotatingPlane, candyCane, sphereBursts, twinkle, aurora];

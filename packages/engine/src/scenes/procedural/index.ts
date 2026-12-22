// OWNER: T02. Export every procedural scene in this array.
import type { SceneDef } from "../../types.ts";
import { hsvToLinear } from "../../color/util.ts";
import { defineProcedural, num, rgb } from "./define.ts";
import { fbm, hash3, hashAt } from "./noise.ts";

const TAU = Math.PI * 2;
const fract = (v: number) => v - Math.floor(v);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const rainbowSweep = defineProcedural({
  id: "rainbow-sweep",
  name: "Rainbow sweep",
  description: "Hue scrolls up the tree.",
  params: [
    { key: "speed", label: "Speed", type: "number", min: -2, max: 2, step: 0.05, default: 0.25, unit: "cycles/s" },
    { key: "repeats", label: "Hues per tree height", type: "number", min: 0.1, max: 4, step: 0.05, default: 0.5 },
    { key: "saturation", label: "Saturation", type: "number", min: 0, max: 1, step: 0.01, default: 1 },
  ],
  rate: (p) => num(p, "speed"),
  color(x, y, z, t, p, out, o) {
    const [r, g, b] = hsvToLinear(fract(num(p, "repeats") * z - t), num(p, "saturation"), 1);
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
  },
});

const rotatingPlane = defineProcedural({
  id: "rotating-plane",
  name: "Rotating plane",
  description: "A glowing plane through the trunk axis, spinning about z.",
  params: [
    { key: "speed", label: "Rotation speed", type: "number", min: -3, max: 3, step: 0.05, default: 0.5, unit: "rad/s" },
    { key: "width", label: "Glow width", type: "number", min: 0.02, max: 0.5, step: 0.01, default: 0.12, unit: "m" },
    { key: "colorA", label: "Colour A", type: "color", default: "#ff3030" },
    { key: "colorB", label: "Colour B", type: "color", default: "#3050ff" },
  ],
  rate: (p) => num(p, "speed"),
  color(x, y, z, t, p, out, o) {
    const d = x * Math.cos(t) + y * Math.sin(t); // signed distance to the plane
    const glow = Math.exp(-((d / num(p, "width")) ** 2));
    const s = 0.5 + 0.5 * Math.tanh(4 * d); // which side of the plane
    const a = rgb(p, "colorA"), b = rgb(p, "colorB");
    for (let k = 0; k < 3; k++) out[o + k] = (b[k]! + (a[k]! - b[k]!) * s) * glow;
  },
});

const candyCane = defineProcedural({
  id: "candy-cane",
  name: "Candy cane",
  description: "Barber-pole spiral in (angle, height).",
  params: [
    { key: "speed", label: "Spin speed", type: "number", min: -2, max: 2, step: 0.05, default: 0.3, unit: "turns/s" },
    { key: "stripes", label: "Stripes", type: "number", min: 1, max: 12, step: 1, default: 6 },
    { key: "tilt", label: "Stripe tilt", type: "number", min: 0, max: 4, step: 0.05, default: 1.5 },
    { key: "red", label: "Red", type: "color", default: "#ff1020" },
    { key: "white", label: "White", type: "color", default: "#ffffff" },
  ],
  rate: (p) => num(p, "speed"),
  color(x, y, z, t, p, out, o) {
    const theta = Math.atan2(y, x) / TAU; // in turns
    const u = fract(num(p, "stripes") * theta - num(p, "tilt") * z - t);
    const c = u < 0.5 ? rgb(p, "red") : rgb(p, "white");
    out[o] = c[0]!;
    out[o + 1] = c[1]!;
    out[o + 2] = c[2]!;
  },
});

const BURST_LIFE = 2.2; // seconds
const BURST_SLOTS = 3; // bursts alive at once: 2.2 s life at a 1 s period needs 3 slots

const sphereBursts = defineProcedural({
  id: "sphere-bursts",
  name: "Sphere bursts",
  description: "Expanding shells from random points, fading out.",
  params: [
    { key: "period", label: "Time between bursts", type: "number", min: 1, max: 6, step: 0.1, default: 1.2, unit: "s" },
    { key: "radius", label: "Burst radius", type: "number", min: 0.2, max: 2, step: 0.05, default: 1.5, unit: "m" },
    { key: "colorA", label: "Colour A", type: "color", default: "#ff5040" },
    { key: "colorB", label: "Colour B", type: "color", default: "#40c0ff" },
  ],
  rate: (p) => 1 / num(p, "period"),
  color(x, y, z, t, p, out, o) {
    const period = num(p, "period");
    const k = Math.floor(t); // t counts bursts
    let r = 0.012, g = 0.012, b = 0.05; // night blue, so the tree never goes black between bursts
    for (let j = k; j > k - BURST_SLOTS; j--) {
      const age = (t - j) * period;
      if (age < 0 || age > BURST_LIFE) continue;
      // Stable random centre inside the tree, and colour, per burst index.
      const cx = (hash3(j, 1, 0) - 0.5) * 1.6;
      const cy = (hash3(j, 2, 0) - 0.5) * 1.6;
      const cz = 0.2 + hash3(j, 3, 0) * 1.6;
      const pr = age / BURST_LIFE;
      const shell = num(p, "radius") * (1 - (1 - pr) * (1 - pr)); // ease-out radius
      const dist = Math.hypot(x - cx, y - cy, z - cz);
      const ring = Math.exp(-(((dist - shell) / 0.17) ** 2));
      const fade = 2.2 * (1 - pr);
      const c = hash3(j, 5, 0) < 0.5 ? rgb(p, "colorA") : rgb(p, "colorB");
      const w = ring * fade + 0.25 * (1 - pr) * Math.exp(-dist * dist * 2); // shell + soft glow around the centre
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
    { key: "speed", label: "Sparkle rate", type: "number", min: 0.1, max: 5, step: 0.1, default: 1.2, unit: "Hz" },
    { key: "density", label: "Sparkle density", type: "number", min: 0, max: 1, step: 0.01, default: 0.15 },
    { key: "base", label: "Base brightness", type: "number", min: 0, max: 1, step: 0.01, default: 0.12 },
    { key: "sparkle", label: "Sparkle colour", type: "color", default: "#ffe0a0" },
  ],
  rate: (p) => num(p, "speed"),
  color(x, y, z, t, p, out, o) {
    const base = num(p, "base");
    const sparkles = hashAt(x, y, z, 1) < num(p, "density");
    const phase = hashAt(x, y, z, 2);
    const rate = 0.5 + hashAt(x, y, z, 3);
    const pulse = sparkles ? Math.sin(TAU * (t * rate + phase)) ** 12 : 0;
    const s = rgb(p, "sparkle");
    for (let k = 0; k < 3; k++) out[o + k] = base * [1, 0.8, 0.5][k]! + pulse * s[k]!;
  },
});

const aurora = defineProcedural({
  id: "aurora",
  name: "Aurora",
  description: "Scrolling 3D noise curtains, green and purple.",
  params: [
    { key: "speed", label: "Scroll speed", type: "number", min: 0, max: 1, step: 0.01, default: 0.15, unit: "units/s" },
    { key: "scale", label: "Curtain scale", type: "number", min: 0.3, max: 4, step: 0.05, default: 1.2 },
    { key: "colorA", label: "Colour A", type: "color", default: "#20ff90" },
    { key: "colorB", label: "Colour B", type: "color", default: "#9020ff" },
  ],
  rate: (p) => num(p, "speed"),
  color(x, y, z, t, p, out, o) {
    const s = num(p, "scale");
    const n = fbm(x * s, y * s, z * s * 0.6 - t);
    const m = fbm(x * s * 0.7 + 11, y * s * 0.7, z * s * 0.6 - t * 0.5);
    const intensity = clamp01((n - 0.33) * 3.2);
    const a = rgb(p, "colorA"), b = rgb(p, "colorB");
    for (let k = 0; k < 3; k++) out[o + k] = (b[k]! + (a[k]! - b[k]!) * clamp01((m - 0.3) * 2)) * intensity * 0.8;
  },
});

export const proceduralScenes: SceneDef[] = [rainbowSweep, rotatingPlane, candyCane, sphereBursts, twinkle, aurora];

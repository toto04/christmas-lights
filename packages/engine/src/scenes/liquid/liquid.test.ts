// OWNER: S8
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type Coords, type ParamValues, type SceneContext, type SceneDef } from "../../types.ts";
import { liquidScene } from "./index.ts";
import { LiquidScene } from "./scene.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const N = coords.led_count;
const ctxOf = (c: Coords): SceneContext => ({ positions: coordsToPositions(c), count: c.leds.length, bounds: coordsBounds(c), strands: c.strands });
const defaults: ParamValues = Object.fromEntries(liquidScene.params.map((p) => [p.key, p.default]));

/** Particles outside the glass or not finite. */
function escaped(s: LiquidScene): number {
  let n = 0;
  const { px, py, pz, vx, vy, vz } = s.sim;
  for (let p = 0; p < s.sim.n; p++) {
    if (!s.hull.inside(px[p]!, py[p]!, pz[p]!) || !Number.isFinite(vx[p]! + vy[p]! + vz[p]!)) n++;
  }
  return n;
}
const volumeRatio = (s: LiquidScene) => s.sim.occupiedVolume() / s.targetVolume;

/** 60 s at the doubled step the auto show may use; sloshing stops at 50 s so the liquid can settle. Returns the volume ratio at the end. */
function run(c: Coords, over: ParamValues): number {
  const s = new LiquidScene(ctxOf(c), 3), p = { ...defaults, ...over }, out = new Float32Array(3 * c.leds.length);
  for (let i = 0; i < 1800; i++) {
    if (i === 1500) p.slosh = 0;
    s.step(1 / 30, p);
    if (i % 60 === 0) {
      s.sample(out);
      expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
      expect(escaped(s)).toBe(0);
    }
  }
  return volumeRatio(s);
}

describe("liquid", () => {
  test("a default cycle pours, sloshes and drains, as seen in the final bytes", () => {
    let scene!: LiquidScene;
    const def: SceneDef = { ...liquidScene, create: (ctx) => (scene = new LiquidScene(ctx, 1)) };
    const eng = new Engine({ coords, scenes: [def], simHz: 60 });
    const T = 80, max = (b: Uint8Array, i: number) => Math.max(b[3 * i]!, b[3 * i + 1]!, b[3 * i + 2]!);
    const upper = coords.leds.filter((l) => l.z > 1.2).map((l) => l.i);
    let prev = new Uint8Array(3 * N), lit = 0, frames = 0, below = 0, belowDark = 0, above = 0, aboveLit = 0, line = 0, body = 0, streamLit = 0;
    let swing = 0; // biggest height difference around the tree
    const motion: number[] = [], vol: number[] = [], half: number[] = [];
    for (let k = 1; k <= T * 50; k++) {
      const b = eng.tick(1 / 50), t = k / 50;
      if (k % 25) continue;
      const wall = scene.level.subarray(40), lo = Math.min(...wall), hi = Math.max(...wall);
      let n = 0, diff = 0;
      for (let i = 0; i < N; i++) {
        const m = max(b, i), z = coords.leds[i]!.z;
        if (m > 12) n++;
        diff += Math.abs(m - max(prev, i));
        if (t > 5 && z < lo - 0.1) { below++; if (m <= 12) belowDark++; }
        if (t > 25 && t < 40 && z > hi + 0.35) { above++; if (m > 40) aboveLit++; }
      }
      lit += n / N; frames++;
      if (t === 10) streamLit = upper.filter((i) => max(b, i) > 40).length / upper.length;
      if (t > 20 && t < 62) { motion.push(diff / N); swing = Math.max(swing, hi - lo); vol.push(volumeRatio(scene)); }
      if (t > 20 && hi - lo < 0.2) {
        // the surface is a line: brighter (in green, which the deep colour lacks) than the liquid under it
        const mid = (lo + hi) / 2, g = (z0: number, z1: number) => {
          const s = coords.leds.filter((l) => l.z > z0 && l.z < z1);
          return s.reduce((a, l) => a + b[3 * l.i + 1]!, 0) / Math.max(1, s.length);
        };
        if (mid > 0.7) { line += g(mid - 0.08, mid + 0.04); body += g(mid - 0.7, mid - 0.4); }
      }
      if (Number.isInteger(t / 10)) { half.push(n / N); expect(escaped(scene)).toBe(0); }
      prev = Uint8Array.from(b);
    }
    expect(lit / frames).toBeGreaterThan(0.5);
    expect(half[0]!).toBeGreaterThan(0.4); // already worth seeing at 10 s
    expect(streamLit).toBeGreaterThan(0.1); // the stream shows above the surface
    expect(half[7]!).toBeLessThan(0.3); // drained at the end
    expect(belowDark / below).toBeLessThan(0.005); // no holes under the surface
    expect(aboveLit / above).toBeLessThan(0.03); // dark above it
    expect(line).toBeGreaterThan(2 * body);
    expect(swing).toBeGreaterThan(0.5);
    expect(motion.reduce((a, b) => a + b) / motion.length).toBeGreaterThan(3); // mean change of a LED over 0.5 s
    expect(Math.min(...vol)).toBeGreaterThan(0.9);
    expect(Math.max(...vol)).toBeLessThan(1.1);
  }, 60000);

  test("survives the wildest settings at the doubled step", () => {
    const v = run(coords, { slosh: 2, viscosity: 0, gravity: 8, fill: 0.9 });
    expect(v).toBeGreaterThan(0.9);
    expect(v).toBeLessThan(1.1);
  }, 60000);

  test("syrup in a leaning, uneven tree", () => {
    const c = structuredClone(coords);
    for (const l of c.leds) {
      const depth = 1 - 0.4 * ((l.i * 0.618) % 1) ** 2; // some LEDs sit inside the branches
      l.x = 0.85 * depth * l.x + 0.12 * l.z;
      l.y = depth * l.y * (1 + 0.15 * Math.sin(3 * l.z));
    }
    const v = run(c, { slosh: 1.5, viscosity: 1, gravity: 2, fill: 0.35 });
    expect(v).toBeGreaterThan(0.9);
    expect(v).toBeLessThan(1.1);
  }, 60000);

  test("params: plain ones first, tuning marked advanced", () => {
    const plain = liquidScene.params.filter((p) => !p.advanced).map((p) => p.key);
    expect(plain).toEqual(["fill", "slosh", "viscosity", "cycle_time", "deep_color", "surface_color", "foam_color", "brightness", "motion", "drain", "glass_color"]);
  });
});

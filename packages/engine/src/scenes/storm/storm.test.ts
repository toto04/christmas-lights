// OWNER: S6
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type ParamValues, type SceneContext } from "../../types.ts";
import { growBolt } from "./bolt.ts";
import { buildGraph, components } from "./graph.ts";
import { createStorm, goldenStormScene, stormScenes } from "./index.ts";
import { makeRng } from "./rng.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = {
  positions: coordsToPositions(coords), count: coords.leds.length, bounds: coordsBounds(coords), strands: coords.strands,
};
const def = stormScenes[0]!;

/** Engine running a storm with a fixed seed; returns the scene too, to know which stage it is in. */
function storm(params: ParamValues = {}, seed = 1225) {
  let scene!: ReturnType<typeof createStorm>;
  const eng = new Engine({ coords, scenes: [{ ...def, create: (c) => (scene = createStorm(c, seed)) }] });
  eng.setParams(params);
  return { eng, sim: scene.sim };
}

const brightest = (b: Uint8Array, i: number) => Math.max(b[3 * i]!, b[3 * i + 1]!, b[3 * i + 2]!);

describe("lightning graph", () => {
  test("is one piece, also with a clump hanging far away", () => {
    expect(components(buildGraph(ctx.positions, ctx.count).adj).length).toBe(1);
    const far = Float32Array.from(ctx.positions);
    for (let i = 0; i < 40; i++) { far[3 * i]! += 6; far[3 * i + 2]! += 1; }
    const g = buildGraph(far, ctx.count);
    expect(components(g.adj).length).toBe(1);
    const b = growBolt(g, makeRng(3));
    expect(b.main.length).toBeGreaterThan(5);
  });

  test("every bolt runs from the top 15% to the bottom 15% along edges, is branched, and is new", () => {
    const g = buildGraph(ctx.positions, ctx.count);
    const rand = makeRng(7);
    const zMin = ctx.bounds.min[2], H = ctx.bounds.max[2] - zMin;
    const z = (i: number) => (ctx.positions[3 * i + 2]! - zMin) / H;
    const seen = new Set<string>();
    for (let k = 0; k < 40; k++) {
      const b = growBolt(g, rand);
      expect(z(b.main[0]!)).toBeGreaterThan(0.85);
      expect(z(b.main[b.main.length - 1]!)).toBeLessThan(0.15);
      for (const path of [b.main, ...b.branches]) {
        for (let j = 1; j < path.length; j++) expect(g.adj[path[j - 1]!]).toContain(path[j]!);
      }
      expect(b.branches.length).toBeGreaterThanOrEqual(2);
      for (const br of b.branches) expect(b.kind[br[0]!]).toBeGreaterThan(0); // attached to the bolt
      seen.add(b.main.join());
    }
    expect(seen.size).toBe(40);
  });
});

describe("thunderstorm on the LEDs", () => {
  test("first strike within 10 s: faint leader, then a bright channel that stays local and fades", () => {
    const { eng, sim } = storm();
    const bright = (b: Uint8Array) => coords.leds.filter((_, i) => brightest(b, i) > 80).length;
    let t = 0, b = eng.tick(0.02);
    const run = (until: () => boolean) => { while (!until() && t < 12) { b = eng.tick(0.02); t += 0.02; } };
    run(() => sim.front > 0.5);
    expect(t).toBeLessThan(10);
    expect(sim.sinceStroke).toBeLessThan(0);
    expect(bright(b)).toBeLessThan(20);
    run(() => sim.sinceStroke >= 0);
    const peak = bright(b);
    expect(peak).toBeGreaterThan(40);
    expect(peak).toBeLessThan(coords.led_count * 0.45);
    run(() => sim.bolt === null);
    expect(bright(b)).toBeLessThan(10);
  });

  test("between strikes it is dark but not dead, and it keeps moving (80 s, final bytes)", () => {
    const { eng } = storm();
    let litSum = 0, frames = 0, worst = 1, meanByte = 0;
    let prev = Uint8Array.from(eng.tick(0.02));
    for (let k = 1; k <= 80 * 50; k++) {
      const b = eng.tick(0.02);
      if (k % 10) continue;
      let lit = 0, sum = 0, diff = 0;
      for (let i = 0; i < coords.led_count; i++) if (brightest(b, i) > 12) lit++;
      for (let j = 0; j < b.length; j++) { sum += b[j]!; diff += Math.abs(b[j]! - prev[j]!); }
      prev = Uint8Array.from(b);
      litSum += lit / coords.led_count; frames++;
      worst = Math.min(worst, lit / coords.led_count);
      meanByte += sum / b.length;
      expect(diff / coords.led_count).toBeGreaterThan(1);
    }
    expect(litSum / frames).toBeGreaterThan(0.75);
    expect(worst).toBeGreaterThan(0.55);
    expect(meanByte / frames).toBeLessThan(40); // moody, not a lamp
  });

  for (const def of stormScenes) test(`${def.id} at maximum settings: at most 3 flashes in any second, never the whole tree, finite output`, () => {
    const max: ParamValues = {};
    for (const p of def.params) if (p.type === "number") max[p.key] = p.max;
    max.cycle_time = 30;
    max.leader_time = 0.3;
    const scene = def.create(ctx) as ReturnType<typeof createStorm>;
    const params = { ...Object.fromEntries(def.params.map((p) => [p.key, p.default])), ...max };
    const eng = new Engine({ coords, scenes: [{ ...def, create: () => scene }] });
    eng.setParams(params);
    const flashes: number[] = [];
    const recent = [0, 0, 0];
    let rising = false;
    const linear = new Float32Array(3 * ctx.count);
    for (let k = 0; k < 5 * 60 * 50; k++) {
      const b = eng.tick(0.02);
      let sum = 0, bright = 0;
      for (let i = 0; i < coords.led_count; i++) {
        sum += b[3 * i]! + b[3 * i + 1]! + b[3 * i + 2]!;
        if (brightest(b, i) > 80) bright++;
      }
      // a flash = the tree's total light jumping up (mean +4 per LED channel within 60 ms)
      const jump = k > 3 && sum - Math.min(...recent) > 4 * 3 * coords.led_count;
      // (one stroke's plateau can cross that line twice: what follows within the same 60 ms is still the same flash)
      if (jump && !rising && !(k / 50 - flashes.at(-1)! < 0.07)) flashes.push(k / 50);
      rising = jump;
      recent[k % 3] = sum;
      expect(bright).toBeLessThan(coords.led_count * 0.6);
      if (k % 7 === 0) { scene.sample(linear); expect(linear.every((v) => Number.isFinite(v) && v >= 0)).toBe(true); }
    }
    expect(scene.sim.struck).toBeGreaterThan(50);
    expect(flashes.length).toBeGreaterThan(50);
    for (let i = 3; i < flashes.length; i++) expect(flashes[i]! - flashes[i - 3]!).toBeGreaterThan(1);
  }, 30000);

  test("the golden storm is warm all the time: red leads, blue trails (final bytes)", () => {
    const eng = new Engine({ coords, scenes: [goldenStormScene], output: { dither: false } });
    eng.setParams({ strike_rate: 20 });
    let cold = 0, lit = 0, brightestRed = 0;
    for (let k = 1; k <= 60 * 50; k++) {
      const b = eng.tick(0.02);
      for (let i = 0; i < b.length; i += 3) {
        if (b[i]! > 12) lit++;
        if (b[i]! < b[i + 1]! || b[i + 1]! < b[i + 2]!) cold++;
        brightestRed = Math.max(brightestRed, b[i]!);
      }
    }
    expect(cold).toBe(0);
    expect(lit / (60 * 50 * coords.led_count)).toBeGreaterThan(0.6);
    expect(brightestRed).toBeGreaterThan(130); // and it still strikes
  });

  test("strike rate 0 means no lightning", () => {
    const { eng, sim } = storm({ strike_rate: 0 });
    for (let k = 0; k < 20 * 50; k++) eng.tick(0.02);
    expect(sim.struck).toBe(0);
  });
});

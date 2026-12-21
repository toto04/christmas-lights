// OWNER: T02
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { DEFAULT_STRANDS, type SceneContext } from "../../types.ts";
import { proceduralScenes } from "./index.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = {
  positions: coordsToPositions(coords),
  count: coords.leds.length,
  bounds: coordsBounds(coords),
  strands: coords.strands,
};

describe("procedural scenes", () => {
  test("exports six scenes with unique ids", () => {
    expect(proceduralScenes.length).toBe(6);
    expect(new Set(proceduralScenes.map((s) => s.id)).size).toBe(6);
  });

  for (const def of proceduralScenes) {
    test(`${def.id}: finite, non-negative, not black after 100 steps`, () => {
      const scene = def.create(ctx);
      const out = new Float32Array(3 * ctx.count);
      const params = Object.fromEntries(def.params.map((p) => [p.key, p.default]));
      for (let k = 0; k < 100; k++) scene.step(1 / 60, params, { gravity: [0, 0, -1], mic: 0, taps: [] });
      scene.sample(out);
      expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
      expect(out.some((v) => v > 0)).toBe(true);
    });
  }

  test("scenes respond to a parameter change", () => {
    const def = proceduralScenes.find((s) => s.id === "candy-cane")!;
    const sample = (stripes: number) => {
      const scene = def.create(ctx);
      const out = new Float32Array(3 * ctx.count);
      scene.step(0, { stripes }, { gravity: [0, 0, -1], mic: 0, taps: [] });
      scene.sample(out);
      return out;
    };
    expect(sample(3)).not.toEqual(sample(7));
  });

  test("changing the speed after hours of running does not jump", () => {
    const inputs = { gravity: [0, 0, -1] as [number, number, number], mic: 0, taps: [] };
    const scene = proceduralScenes.find((s) => s.id === "rainbow-sweep")!.create(ctx);
    const before = new Float32Array(3 * ctx.count), after = new Float32Array(3 * ctx.count);
    scene.step(7200, { speed: 0.25 }, inputs);
    scene.sample(before);
    scene.step(1 / 60, { speed: 0.3 }, inputs);
    scene.sample(after);
    expect(Math.max(...after.map((v, i) => Math.abs(v - before[i]!)))).toBeLessThan(0.1);
  });
});

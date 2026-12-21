// OWNER: T05c
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { DEFAULT_STRANDS, type SceneContext } from "../../types.ts";
import { fireScene } from "./index.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = {
  positions: coordsToPositions(coords), count: coords.leds.length, bounds: coordsBounds(coords), strands: coords.strands,
};

/** Run the scene for 600 steps and return a soot proxy (red+green emission summed over LEDs; blue chemiluminescence excluded). */
function run(phi: number) {
  const scene = fireScene.create(ctx);
  const params = { ...Object.fromEntries(fireScene.params.map((p) => [p.key, p.default])), phi };
  const out = new Float32Array(3 * ctx.count);
  let total = 0, lit = 0, samples = 0;
  for (let k = 0; k < 600; k++) {
    scene.step(1 / 60, params, { gravity: [0, 0, -1], mic: 0, taps: [] });
    if (k >= 450 && k % 30 === 0) {
      scene.sample(out);
      expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
      for (let l = 0; l < ctx.count; l++) {
        total += out[3 * l]! + out[3 * l + 1]!;
        samples++;
        if (Math.max(out[3 * l]!, out[3 * l + 1]!, out[3 * l + 2]!) > 0.05) lit++;
      }
    }
  }
  return { total, lit: lit / samples };
}

describe("fire scene", () => {
  test("stays finite for 600 steps, and rich burns much sootier (brighter orange) than lean", () => {
    const lean = run(0.7), rich = run(3);
    expect(rich.total).toBeGreaterThan(5 * lean.total);
    // The flame must reach the LEDs on the outside of the tree, not just burn inside it.
    expect(rich.lit).toBeGreaterThan(0.5);
    expect(lean.lit).toBeGreaterThan(0.02);
  }, 60000);

  test("declares advanced params and exposure_bias", () => {
    const keys = fireScene.params.map((p) => p.key);
    for (const k of ["phi", "inflow_speed", "turbulence", "exposure_bias"]) expect(keys).toContain(k);
    expect(fireScene.params.some((p) => p.advanced)).toBe(true);
  });
});

// OWNER: S9
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type ParamValues, type SceneContext } from "../../types.ts";
import { LivingPatterns, reactionScenes } from "./index.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const N = coords.leds.length;
const ctx: SceneContext = {
  positions: coordsToPositions(coords), count: N, bounds: coordsBounds(coords), strands: coords.strands,
};
const def = reactionScenes[0]!;
const defaults = Object.fromEntries(def.params.map((p) => [p.key, p.default])) as ParamValues;
const inputs = { gravity: [0, 0, -1] as [number, number, number], mic: 0, taps: [] };

/** Share of LEDs whose brightest channel is above 12 of 255. */
function lit(b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < N; i++) if (Math.max(b[3 * i]!, b[3 * i + 1]!, b[3 * i + 2]!) > 12) n++;
  return n / N;
}

/** Share of LEDs that look different in two frames. */
function changed(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < N; i++) {
    if (Math.abs(a[3 * i]! - b[3 * i]!) + Math.abs(a[3 * i + 1]! - b[3 * i + 1]!) + Math.abs(a[3 * i + 2]! - b[3 * i + 2]!) > 30) n++;
  }
  return n / N;
}

const distance = (b: Uint8Array, i: number, j: number) =>
  Math.abs(b[3 * i]! - b[3 * j]!) + Math.abs(b[3 * i + 1]! - b[3 * j + 1]!) + Math.abs(b[3 * i + 2]! - b[3 * j + 2]!);

const nearest = coords.leds.map((a, i) => {
  let best = -1, dist = Infinity;
  coords.leds.forEach((b, j) => {
    const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    if (i !== j && d < dist) [best, dist] = [j, d];
  });
  return best;
});

describe("living patterns", () => {
  test("80 s at default settings: lit, coherent between neighbours and always changing (final bytes)", () => {
    const eng = new Engine({ coords, scenes: reactionScenes });
    let prev: Uint8Array | undefined;
    let near = 0, far = 0;
    for (let k = 1; k <= 80 * 50; k++) {
      const b = eng.tick(1 / 50);
      if (k % 50) continue;
      expect(lit(b)).toBeGreaterThan(0.2);
      expect(lit(b)).toBeLessThan(0.9);
      for (let i = 0; i < N; i++) {
        near += distance(b, i, nearest[i]!);
        far += distance(b, i, (i * 397 + 211) % N);
      }
      if (k % 150) continue;
      if (prev) expect(changed(prev, b)).toBeGreaterThan(0.15);
      prev = b.slice();
    }
    // shapes, not noise: a neighbour is far more alike than a random LED
    expect(near).toBeLessThan(0.5 * far);
  }, 30_000);

  // Five minutes per regime is about 100 s of chemistry: run that with LONG=1. The default is a short
  // version that still covers the start-up transient, where a regime would die out or fill up.
  const seconds = process.env.LONG ? 300 : 20;
  for (const regime of ["drift", "spots", "worms", "coral"]) {
    test(`${regime}: still alive after ${seconds} s`, () => {
      const scene = new LivingPatterns(ctx, 3);
      const out = new Float32Array(3 * N);
      const dt = 1 / 30;
      // the short run goes through the whole drift path
      const params = { ...defaults, regime, drift_period: process.env.LONG ? 75 : seconds };
      let before: Float32Array | undefined;
      for (let k = 1; k <= seconds * 30 + 3 * 30; k++) {
        scene.step(dt, params);
        if (k % (5 * 30) === 0) {
          const fill = scene.sim.fill();
          expect(fill).toBeGreaterThan(0.05);
          expect(fill).toBeLessThan(0.9);
          scene.sample(out);
          let on = 0;
          for (let i = 0; i < N; i++) {
            const hi = Math.max(out[3 * i]!, out[3 * i + 1]!, out[3 * i + 2]!);
            expect(Number.isFinite(hi)).toBe(true);
            if (hi > 0.09) on++; // about 13/255 after tone map and default brightness
          }
          expect(on / N).toBeGreaterThan(0.1);
          expect(on / N).toBeLessThan(0.9);
          before = out.slice();
        } else if (before && k % (5 * 30) === 3 * 30) {
          scene.sample(out);
          let diff = 0;
          for (let i = 0; i < N; i++) if (Math.abs(out[3 * i]! - before[3 * i]!) + Math.abs(out[3 * i + 1]! - before[3 * i + 1]!) + Math.abs(out[3 * i + 2]! - before[3 * i + 2]!) > 0.15) diff++;
          expect(diff / N).toBeGreaterThan(0.1);
        }
      }
    }, 600_000);
  }
});

// OWNER: S7
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type ParamValues, type SceneContext } from "../../types.ts";
import { fireworksScenes } from "./index.ts";
import { BURST_TYPES, FireworksSim, MAX_SPARKS, type FireworkParams } from "./sim.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const N = coords.leds.length;
const ctx: SceneContext = {
  positions: coordsToPositions(coords), count: N, bounds: coordsBounds(coords), strands: coords.strands,
};
const def = fireworksScenes[0]!;
const defaults = Object.fromEntries(def.params.map((p) => [p.key, p.default])) as ParamValues as unknown as FireworkParams;
const quiet: FireworkParams = { ...defaults, rate: 0, finale: false };

/** Share of LEDs whose brightest channel is above 12 of 255. */
function lit(b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < N; i++) if (Math.max(b[3 * i]!, b[3 * i + 1]!, b[3 * i + 2]!) > 12) n++;
  return n / N;
}

describe("fireworks", () => {
  test("a rocket climbs, then bursts", () => {
    const sim = new FireworksSim(ctx);
    sim.step(1 / 60, quiet); // the opening shots go up even at rate 0
    const rocket = sim.rockets.find((r) => r.on)!;
    let z = rocket.z;
    let flying = 0;
    while (rocket.on) {
      expect(rocket.z).toBeGreaterThanOrEqual(z);
      z = rocket.z;
      flying = sim.count;
      sim.step(1 / 60, quiet);
      expect(sim.time).toBeLessThan(3);
    }
    expect(z).toBeGreaterThan(0.4);
    expect(sim.count).toBeGreaterThan(flying + 30);
  });

  test("every burst type lights at least 10% of the LEDs", () => {
    const out = new Float32Array(3 * N);
    for (const type of BURST_TYPES) {
      const sim = new FireworksSim(ctx);
      sim.step(1 / 60, quiet);
      for (let k = 0; k < 600; k++) sim.step(1 / 60, quiet); // let the opening shots die out
      sim.burst(type, 0.45, 0, 1, defaults.burst_size, 0);
      let peak = 0;
      for (let k = 0; k < 90; k++) {
        sim.step(1 / 60, quiet);
        sim.sample(out, 1);
        let n = 0;
        // 0.09 linear is about 13/255 after tone map and default brightness
        for (let i = 0; i < N; i++) if (Math.max(out[3 * i]!, out[3 * i + 1]!, out[3 * i + 2]!) > 0.09) n++;
        peak = Math.max(peak, n / N);
      }
      expect(peak).toBeGreaterThanOrEqual(0.1);
    }
  });

  test("80 s at default settings: nearly always something to watch, saturated, with a finale (final bytes)", () => {
    const eng = new Engine({ coords, scenes: fireworksScenes });
    const shares: number[] = [];
    let bright = 0, pale = 0, finalePeak = 0;
    const high = [0, 0, 0]; // lit samples by third of the height
    for (let k = 1; k <= 80 * 50; k++) {
      const b = eng.tick(1 / 50);
      if (k % 10) continue;
      const s = lit(b);
      shares.push(s);
      if (k > 47 * 50 && k < 66 * 50) finalePeak = Math.max(finalePeak, s);
      for (let i = 0; i < N; i++) {
        const hi = Math.max(b[3 * i]!, b[3 * i + 1]!, b[3 * i + 2]!);
        if (hi <= 40) continue;
        bright++;
        if (Math.min(b[3 * i]!, b[3 * i + 1]!, b[3 * i + 2]!) > hi / 2) pale++;
        high[Math.min(2, Math.floor((coords.leds[i]!.z / 2.5) * 3))]!++;
      }
    }
    expect(shares.reduce((a, b) => a + b) / shares.length).toBeGreaterThan(0.25);
    expect(shares.filter((s) => s < 0.1).length / shares.length).toBeLessThan(0.08);
    expect(finalePeak).toBeGreaterThan(0.7);
    expect(pale / bright).toBeLessThan(0.12); // only the crackle glitter is near white
    for (const h of high) expect(h / bright).toBeGreaterThan(0.1);
  }, 20000);

  test("5 minutes at maximum rate: bounded sparks, finite output, fast enough", () => {
    const sim = new FireworksSim(ctx);
    const p: FireworkParams = { ...defaults, rate: 3, finale_every: 30, burst_size: 1, trail: 1, gravity: 3 };
    const out = new Float32Array(3 * N);
    let most = 0;
    const steps = 300 * 60;
    const start = performance.now();
    for (let k = 0; k < steps; k++) {
      sim.step(1 / 60, p);
      sim.sample(out, p.brightness);
      most = Math.max(most, sim.count);
      if (k % 300 === 0) expect(out.every((v) => Number.isFinite(v) && v >= 0 && v < 100)).toBe(true);
    }
    expect((performance.now() - start) / steps).toBeLessThan(2);
    expect(most).toBeLessThanOrEqual(MAX_SPARKS);
  }, 30000);
});

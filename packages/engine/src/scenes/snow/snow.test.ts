// OWNER: S5
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type SceneContext } from "../../types.ts";
import { snowScenes } from "./index.ts";
import { SnowSim } from "./sim.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = {
  positions: coordsToPositions(coords), count: coords.leds.length, bounds: coordsBounds(coords), strands: coords.strands,
};
const CYCLE = 60; // seconds, shorter than the default to keep the test quick

/** Share of LEDs that look snow-covered in the final bytes (blue-white: blue clearly above the green tree tint). */
function snowShare(b: Uint8Array, older: Uint8Array[]): number {
  let n = 0;
  for (let i = 0; i < b.length / 3; i++) {
    // flake glints move on within a frame or two, settled snow stays: require it in every recent frame
    let blue = b[3 * i + 2]!;
    for (const o of older) blue = Math.min(blue, o[3 * i + 2]!);
    if (blue > 45 && b[3 * i + 2]! >= b[3 * i + 1]! && b[3 * i]! > 25) n++;
  }
  return n / (b.length / 3);
}

describe("snowfall", () => {
  test("covers the tree, then thaws, with finite motion at every stage (final bytes)", () => {
    const eng = new Engine({ coords, scenes: snowScenes, simHz: 60 });
    eng.setParams({ cycle_time: CYCLE });
    // let the 0.3 s param smoothing settle
    let prev = Uint8Array.from(eng.tick(1 / 50));
    const recent: Uint8Array[] = [];
    const shares: number[] = [];
    let minMotion = Infinity, maxLit = 0, early = -1;
    for (let k = 1; k <= CYCLE * 50 * 1.05; k++) {
      const b = eng.tick(1 / 50);
      if (k % 5 === 0) { recent.push(Uint8Array.from(b)); if (recent.length > 3) recent.shift(); }
      if (k % 25 === 0) {
        let diff = 0, sum = 0;
        for (let i = 0; i < b.length; i++) { diff += Math.abs(b[i]! - prev[i]!); sum += b[i]!; }
        expect(Number.isFinite(sum)).toBe(true);
        minMotion = Math.min(minMotion, diff / coords.led_count);
        const s = snowShare(b, recent);
        shares.push(s);
        if (early < 0) early = s;
        maxLit = Math.max(maxLit, s);
      }
      prev = Uint8Array.from(b);
    }
    expect(shares[0]!).toBeLessThan(0.1);
    expect(maxLit).toBeGreaterThan(0.8);
    expect(shares[shares.length - 1]!).toBeLessThan(0.5); // thawing again at the end of the cycle
    expect(Math.min(...shares.slice(-8))).toBeLessThan(0.3);
    // a frame to frame change a viewer can see (mean |Δbyte| per LED over 0.5 s)
    expect(minMotion).toBeGreaterThan(0.5);
  }, 30000);

  test("snow field stays in 0..1 and output is finite and non-negative", () => {
    const def = snowScenes[0]!;
    const scene = def.create(ctx);
    const params = Object.fromEntries(def.params.map((p) => [p.key, p.default]));
    params.cycle_time = 30;
    const out = new Float32Array(3 * ctx.count);
    for (let k = 0; k < 60 * 35; k++) {
      scene.step(1 / 60, params, { gravity: [0, 0, -1], mic: 0, taps: [] });
      if (k % 120 === 0) {
        scene.sample(out);
        expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
      }
    }
  });

  test("avalanches conserve or lose snow, never create it", () => {
    const sim = new SnowSim(ctx, 5);
    const p = { snowfall: 0, wind: 0, cycle_time: 1e6, fall_speed: 1 };
    sim.cyc = 0.3; // no flakes, no thaw: only avalanches move snow
    for (let i = 0; i < sim.n; i++) sim.snow[i] = 0.95;
    let slides = 0;
    let budget = sim.totalSnow() + sim.carried();
    let added = sim.added; // flakes already in the air may still land; that is the only way snow appears
    for (let k = 0; k < 60 * 20; k++) {
      if (k % 20 === 0) {
        const top = (k * 37) % sim.n;
        if (sim.startAvalanche(top)) slides++;
      }
      sim.step(1 / 60, p);
      const now = sim.totalSnow() + sim.carried();
      expect(now).toBeLessThanOrEqual(budget + (sim.added - added) + 1e-4);
      budget = now; added = sim.added;
      for (let i = 0; i < sim.n; i++) { expect(sim.snow[i]!).toBeGreaterThanOrEqual(-1e-6); expect(sim.snow[i]!).toBeLessThanOrEqual(1 + 1e-6); }
    }
    expect(slides).toBeGreaterThan(10);
  });

  test("declares params with advanced tuning", () => {
    const keys = snowScenes[0]!.params.map((p) => p.key);
    for (const k of ["snowfall", "wind", "cycle_time", "sparkle", "snow_color", "tree_color"]) expect(keys).toContain(k);
    expect(snowScenes[0]!.params.some((p) => p.advanced)).toBe(true);
  });
});

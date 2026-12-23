import { afterEach, describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type ParamValues, type SceneContext } from "../../types.ts";
import { BoxSampler } from "../projection.ts";
import { badAppleScene, encodeClip, parseClip, setClipLoader } from "./index.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = {
  positions: coordsToPositions(coords), count: coords.leds.length, bounds: coordsBounds(coords), strands: coords.strands,
};
const W = 64, H = 48;

/** A still clip: pixel (x, y) is white where on(x, y). */
function still(on: (x: number, y: number) => boolean, frames = 90) {
  const px = new Uint8Array(frames * W * H);
  for (let k = 0; k < frames; k++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px[k * W * H + y * W + x] = on(x, y) ? 255 : 0;
  return parseClip(encodeClip(W, H, 30, px));
}

/** Final bytes after a second of play. */
function render(params: ParamValues): Uint8Array {
  const eng = new Engine({ coords, scenes: [badAppleScene], simHz: 60 });
  eng.setParams(params);
  let b = eng.tick(1 / 50);
  for (let k = 0; k < 50; k++) b = eng.tick(1 / 50);
  return Uint8Array.from(b);
}

const lit = (b: Uint8Array, i: number) => b[3 * i]! + b[3 * i + 1]! + b[3 * i + 2]! > 60;
/** Mean of f over the lit LEDs and over the dark ones. */
function split(b: Uint8Array, f: (l: (typeof coords.leds)[number]) => number): { on: number; off: number; share: number } {
  let on = 0, off = 0, nOn = 0;
  for (const l of coords.leds) {
    if (lit(b, l.i)) { on += f(l); nOn++; } else off += f(l);
  }
  return { on: on / Math.max(1, nOn), off: off / Math.max(1, coords.leds.length - nOn), share: nOn / coords.leds.length };
}

afterEach(() => setClipLoader(null));

describe("bad apple", () => {
  test("clip format round-trips and rejects garbage", () => {
    const px = Uint8Array.from({ length: 2 * 4 * 3 }, (_, i) => i * 10);
    const c = parseClip(encodeClip(4, 3, 25, px));
    expect([c.width, c.height, c.fps, c.frames]).toEqual([4, 3, 25, 2]);
    const out = new Float32Array(12);
    c.render(1, out);
    expect(out[0]).toBeCloseTo((120 / 255 + 0.055) ** 2.4 / 1.055 ** 2.4, 4);
    expect(() => parseClip(new Uint8Array(20))).toThrow();
  });

  test("box sampler averages with fractional edges", () => {
    const s = new BoxSampler(4, 4);
    s.build(Float32Array.from({ length: 16 }, (_, i) => (i % 4 < 2 ? 1 : 0))); // left half white
    expect(s.box(1, 2, 1)).toBeCloseTo(1);
    expect(s.box(2, 2, 1)).toBeCloseTo(0.5);
    expect(s.box(2.5, 2, 0.5)).toBeCloseTo(0);
    expect(s.box(-1, 2, 1)).toBeCloseTo(0); // outside is black
  });

  test("the picture lands on the viewer's left, from every side (final bytes)", () => {
    setClipLoader(() => still((x) => x < W / 2));
    // viewer at azimuth a sees their left towards (sin a, -cos a)
    for (const az of [0, 90, 180, 270, 45]) {
      const a = (az * Math.PI) / 180;
      const s = split(render({ azimuth: az }), (l) => l.x * Math.sin(a) - l.y * Math.cos(a));
      expect(s.share).toBeGreaterThan(0.3);
      expect(s.share).toBeLessThan(0.7);
      expect(s.on).toBeGreaterThan(0.2);
      expect(s.off).toBeLessThan(-0.2);
    }
  });

  test("top of the picture is the top of the tree", () => {
    setClipLoader(() => still((_, y) => y < H / 2));
    const s = split(render({}), (l) => l.z);
    expect(s.on).toBeGreaterThan(s.off + 0.6);
  });

  test("far side off darkens the LEDs facing away", () => {
    setClipLoader(() => still(() => true));
    const s = split(render({ azimuth: 0, far_side: 0 }), (l) => l.x);
    expect(s.on).toBeGreaterThan(0.25);
    expect(s.off).toBeLessThan(-0.25);
    expect(split(render({ azimuth: 0, far_side: 1 }), (l) => l.x).share).toBeGreaterThan(0.9);
  });

  test("invert swaps lit and dark", () => {
    setClipLoader(() => still((x) => x < W / 2));
    const a = render({ azimuth: 0 }), b = render({ azimuth: 0, invert: true });
    let same = 0;
    for (let i = 0; i < coords.led_count; i++) if (lit(a, i) === lit(b, i)) same++;
    expect(same / coords.led_count).toBeLessThan(0.2);
  });

  test("placeholder plays when there is no clip: moving picture, finite, under budget", () => {
    setClipLoader(() => { throw new Error("no file"); });
    const scene = badAppleScene.create(ctx);
    const params = Object.fromEntries(badAppleScene.params.map((p) => [p.key, p.default]));
    const out = new Float32Array(3 * ctx.count), prev = new Float32Array(3 * ctx.count);
    const inputs = { gravity: [0, 0, -1] as [number, number, number], mic: 0, taps: [] };
    let maxDiff = 0, minLit = 1, maxLit = 0;
    const t0 = performance.now();
    for (let k = 0; k < 60 * 20; k++) {
      scene.step(1 / 60, params, inputs);
      scene.sample(out);
      if (k % 60 === 0) {
        expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true);
        let diff = 0, n = 0;
        for (let i = 0; i < out.length; i++) diff += Math.abs(out[i]! - prev[i]!);
        for (let i = 0; i < ctx.count; i++) if (out[3 * i]! > 0.3) n++;
        maxDiff = Math.max(maxDiff, diff / ctx.count);
        minLit = Math.min(minLit, n / ctx.count); maxLit = Math.max(maxLit, n / ctx.count);
        prev.set(out);
      }
    }
    const ms = (performance.now() - t0) / (60 * 20);
    expect(maxDiff).toBeGreaterThan(0.1);
    expect(maxLit).toBeGreaterThan(0.5); // white background
    expect(minLit).toBeLessThan(0.5); // inverted stretch
    expect(ms).toBeLessThan(5);
  });

  test("reports its playhead for the soundtrack, and pauses it in the loop gap", () => {
    const params = Object.fromEntries(badAppleScene.params.map((p) => [p.key, p.default]));
    const inputs = { gravity: [0, 0, -1] as [number, number, number], mic: 0, taps: [] };
    setClipLoader(() => null);
    expect(badAppleScene.create(ctx).media?.()).toBeNull(); // placeholder: no song
    setClipLoader(() => Object.assign(still(() => true, 60), { audio: "bad-apple" })); // 2 s
    const scene = badAppleScene.create(ctx);
    for (let k = 0; k < 60; k++) scene.step(1 / 60, { ...params, speed: 1.5 }, inputs);
    expect(scene.media?.()).toMatchObject({ audio: "bad-apple", rate: 1.5, playing: true });
    expect(scene.media!()!.time).toBeCloseTo(1.5, 5);
    for (let k = 0; k < 60; k++) scene.step(1 / 60, params, inputs);
    expect(scene.media!()!.playing).toBe(false); // past the end, in the gap
    for (let k = 0; k < 120; k++) scene.step(1 / 60, params, inputs);
    expect(scene.media!()!.playing).toBe(true); // looped
    expect(scene.media!()!.time).toBeLessThan(1);
  });
});

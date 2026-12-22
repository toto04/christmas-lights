import { expect, test } from "bun:test";
import { Engine } from "./engine.ts";
import { OutputStage } from "./output.ts";
import { coordsBounds, coordsToGiftCsv, coordsToPositions, parseCoords, sampleTree } from "./coords.ts";
import { hexToLinear } from "./color/util.ts";
import { DEFAULT_OUTPUT, type SceneDef } from "./types.ts";

test("coords round-trip and sampleTree", () => {
  const t = sampleTree();
  expect(t.leds.length).toBe(800);
  expect(parseCoords(JSON.parse(JSON.stringify(t)))).toEqual(t);
  expect(sampleTree()).toEqual(t);
  const b = coordsBounds(t);
  expect(b.min[2]).toBeGreaterThanOrEqual(0);
  expect(b.max[2]).toBeGreaterThan(2.3);
  expect(b.max[2]).toBeLessThan(2.7);
  expect(Math.min(b.min[0], b.min[1])).toBeGreaterThanOrEqual(-1);
  expect(Math.max(b.max[0], b.max[1])).toBeLessThanOrEqual(1);
  expect(coordsToPositions(t).length).toBe(2400);
  expect(coordsToGiftCsv(t).trim().split("\n").length).toBe(800);
  expect(() => parseCoords({ version: 2 })).toThrow();
  const minimal = parseCoords({ version: 1, leds: [{ i: 0, x: 0, y: 0, z: 0 }] });
  expect(minimal.leds[0]!.confidence).toBe(1);
});

test("hexToLinear", () => {
  expect(hexToLinear("#ffffff")).toEqual([1, 1, 1]);
});

test("output stage", () => {
  const s = new OutputStage(10, { ...DEFAULT_OUTPUT, dither: false });
  const out = new Uint8Array(30);
  s.process(new Float32Array(30), out);
  expect(out.every((v) => v === 0)).toBe(true);

  const big = new Float32Array(30).fill(100);
  const lim = new OutputStage(10, { ...DEFAULT_OUTPUT, toneMap: "none", brightness: 1, maxCurrentA: 0.1, dither: false });
  lim.process(big, out);
  const amps = out.reduce((a, v) => a + v / 255, 0) * DEFAULT_OUTPUT.mAPerChannel / 1000;
  expect(amps).toBeLessThanOrEqual(0.1 + 0.005);

  // Averages out to the exact level where a step can't be seen.
  const d = new OutputStage(1, { ...DEFAULT_OUTPUT, toneMap: "none", brightness: 1, dither: true });
  const o1 = new Uint8Array(3);
  let total = 0;
  for (let f = 0; f < 100; f++) {
    d.process(new Float32Array(3).fill(60.5 / 255), o1);
    total += o1[0]!;
  }
  expect(total).toBe(6050);
});

test("dim LEDs hold still instead of sparkling", () => {
  const d = new OutputStage(1, { ...DEFAULT_OUTPUT, toneMap: "none", brightness: 1, dither: true });
  const out = new Uint8Array(3);
  const show = (...levels: number[]) => { d.process(Float32Array.from(levels, (v) => v / 255), out); return [...out]; };
  for (let f = 0; f < 200; f++) expect(show(0.05, 0.3, 0.6)).toEqual([0, 0, 0]);
  show(1, 2, 5);
  // noise around the halfway point between two bytes
  for (let f = 0; f < 200; f++) expect(show(1.5 + 0.15 * Math.sin(f), 2.5 + 0.15 * Math.cos(f), 5.4)).toEqual([1, 2, 5]);
  expect(show(0, 0, 0)).toEqual([0, 0, 0]);
  // coming down from bright leaves nothing behind
  for (let f = 0; f < 10; f++) show(80.4, 80.4, 80.4);
  for (let f = 0; f < 50; f++) expect(show(0.1, 0, 0.2)).toEqual([0, 0, 0]);
});

test("engine stepping and smoothing", () => {
  let steps = 0;
  let last: any = {};
  let disposed = 0;
  const def: SceneDef = {
    id: "dummy", name: "Dummy",
    params: [{ key: "v", label: "v", type: "number", min: 0, max: 10, default: 0 }],
    create: (ctx) => ({
      step: (_dt, p) => { steps++; last = p; },
      sample: (o) => o.fill(0.5),
      dispose: () => { disposed++; },
    }),
  };
  const bad: SceneDef = { id: "bad", name: "Bad", params: [], create: () => ({ step() { throw new Error("x"); }, sample() {} }) };
  const e = new Engine({ coords: sampleTree([10]), scenes: [def, bad], simHz: 60 });
  e.tick(1.0);
  expect(steps).toBe(5); // max catch-up
  steps = 0;
  for (let i = 0; i < 60; i++) e.tick(1 / 60);
  expect(steps).toBe(60);
  e.setParams({ v: 10 });
  for (let i = 0; i < 600; i++) e.tick(1 / 60);
  expect(Math.abs(last.v - 10)).toBeLessThan(0.01);
  e.setScene("nope");
  expect(e.state.sceneId).toBe("dummy");
  e.setScene("bad");
  expect(disposed).toBe(1);
  const frame = e.tick(0.1);
  expect(frame.every((v) => v === 0)).toBe(true);
  e.input({ tap: [0, 0, 1] });
  const m = e.renderMask(new Uint8Array(10).fill(1), 255);
  expect(m[0]).toBe(255);
});

test("a scene whose create() throws gives black, and the engine can move on", () => {
  const bad: SceneDef = { id: "bad", name: "Bad", params: [], create() { throw new Error("x"); } };
  const ok: SceneDef = { id: "ok", name: "Ok", params: [], create: () => ({ step() {}, sample: (o) => o.fill(0.5) }) };
  const e = new Engine({ coords: sampleTree([10]), scenes: [ok, bad], initialScene: "bad" });
  expect(e.state.sceneId).toBe("bad");
  expect(e.tick(0.1).every((v) => v === 0)).toBe(true);
  e.setScene("ok");
  expect(e.tick(0.1).some((v) => v > 0)).toBe(true);
});

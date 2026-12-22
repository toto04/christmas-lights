import { describe, expect, test } from "bun:test";
import { sampleTree } from "@xmas/engine/coords.ts";
import { between, confirmed, Editor, jumps, nextSuspicious, pick, strandRange, suspicious, translated } from "./model.ts";

describe("suspicious", () => {
  test("a clean tree has none", () => expect(suspicious(sampleTree()).size).toBe(0));

  test("blames the stray LED, not its neighbours", () => {
    const c = sampleTree();
    c.leds[50]!.x = -c.leds[50]!.x;
    c.leds[50]!.y = -c.leds[50]!.y;
    expect([...jumps(c)]).toEqual([50]);
  });

  test("flags both sides of a displaced block, never across a strand boundary", () => {
    const c = sampleTree();
    for (let i = 100; i < 110; i++) c.leds[i]!.z += 0.6;
    expect([...jumps(c)].sort((a, b) => a - b)).toEqual([99, 100, 109, 110]);
    // Strands end at the top and the next starts at the bottom: not a jump.
    expect(jumps(sampleTree()).size).toBe(0);
  });

  test("interpolated and low confidence, unless reviewed or all confidences are low", () => {
    const c = sampleTree();
    c.leds[3]!.interpolated = true;
    c.leds[7]!.confidence = 0.1;
    expect([...suspicious(c).keys()]).toEqual([3, 7]);
    expect([...suspicious(c, new Set([3])).keys()]).toEqual([7]);
    for (const l of c.leds) l.confidence = 0.3;
    expect([...suspicious(c).keys()]).toEqual([3]);
  });

  test("next wraps", () => {
    expect(nextSuspicious([9, 2], 2)).toBe(9);
    expect(nextSuspicious([9, 2], 9)).toBe(2);
    expect(nextSuspicious([], 0)).toBeNull();
  });
});

describe("pick", () => {
  // x, y, depth
  const screen = new Float32Array([100, 100, 4, 104, 100, 2, 300, 300, 1]);
  test("prefers the front one among near dots", () => expect(pick(screen, 101, 100)).toBe(1));
  test("nothing within the radius", () => expect(pick(screen, 200, 200)).toBeNull());
  test("closeness wins at equal depth", () => expect(pick(new Float32Array([0, 0, 1, 10, 0, 1]), 8, 0)).toBe(1));
});

describe("editing", () => {
  test("between neighbours, inside one strand only", () => {
    const c = sampleTree([10, 10]);
    const out = between(c, 3, 4)!;
    expect(out.map((l) => l.i)).toEqual([3, 4]);
    expect(out[0]!.x).toBeCloseTo(c.leds[2]!.x + (c.leds[5]!.x - c.leds[2]!.x) / 3);
    expect(out[0]!.interpolated).toBe(true);
    expect(between(c, 0, 1)).toBeNull();
    expect(between(c, 8, 9)).toBeNull();
    expect(between(c, 8, 11)).toBeNull();
    expect(strandRange(c.strands, 10)).toEqual({ strand: 1, lo: 10, hi: 20 });
  });

  test("apply, undo, saved", () => {
    const c = sampleTree([10]);
    const e = new Editor(c);
    e.apply(translated(e.range(2, 3), [0, 0, 0.5]));
    e.apply(confirmed(e.range(5, 5).map((l) => ({ ...l, confidence: 0.2 }))));
    expect(e.changed).toBe(2); // LED 5 already had confidence 1
    expect(e.coords.leds[2]!.z).toBeCloseTo(c.leds[2]!.z + 0.5);
    expect(e.reviewed.has(5)).toBe(true);
    e.undo();
    e.undo();
    expect(e.changed).toBe(0);
    expect(e.reviewed.size).toBe(0);
    expect(e.canUndo).toBe(false);
  });
});

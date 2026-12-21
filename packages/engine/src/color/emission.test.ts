import { describe, expect, test } from "bun:test";
import { blackbodyChroma, blackbodyRgb, CH_STAR_RGB, C2_SWAN_RGB } from "./emission.ts";

const lum = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

describe("blackbody emission", () => {
  test("1000 K is red-dominant (r > g > b)", () => {
    const [r, g, b] = blackbodyRgb(1000);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });

  test("2000 K is orange (r > g > b, r clearly above b)", () => {
    const [r, g, b] = blackbodyRgb(2000);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
    expect(r).toBeGreaterThan(b * 2);
  });

  test("6500 K chroma is roughly white (channels within 10%)", () => {
    const [r, g, b] = blackbodyChroma(6500);
    const max = Math.max(r, g, b);
    expect(Math.min(r, g, b) / max).toBeGreaterThan(0.9);
  });

  test("luminance is monotonic in T and Y(2000 K) = 1", () => {
    let prev = -Infinity;
    for (let T = 500; T <= 6500; T += 10) {
      const y = lum(blackbodyRgb(T));
      expect(y).toBeGreaterThanOrEqual(prev);
      prev = y;
    }
    expect(lum(blackbodyRgb(2000))).toBeCloseTo(1, 6);
  });

  test("temperatures outside 500..6500 K clamp", () => {
    expect(blackbodyRgb(100)).toEqual(blackbodyRgb(500));
    expect(blackbodyRgb(9000)).toEqual(blackbodyRgb(6500));
  });

  test("chroma has max channel = 1 and no negatives", () => {
    for (const T of [500, 1200, 2000, 3500, 4000, 6500]) {
      const c = blackbodyChroma(T);
      expect(Math.max(...c)).toBeCloseTo(1, 9);
      expect(Math.min(...c)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("chemiluminescence colours", () => {
  test("CH* is blue-dominant", () => {
    const [r, g, b] = CH_STAR_RGB;
    expect(b).toBeGreaterThan(r);
    expect(b).toBeGreaterThan(g);
    expect(Math.max(r, g, b)).toBeCloseTo(1, 9);
  });

  test("C2* Swan is green-dominant (g > r, g > b)", () => {
    const [r, g, b] = C2_SWAN_RGB;
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
    expect(Math.max(r, g, b)).toBeCloseTo(1, 9);
  });
});

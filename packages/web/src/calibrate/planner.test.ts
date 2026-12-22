import { expect, test } from "bun:test";
import { coverage, edgesTouched, hint, isFinal, largestGap } from "./planner.ts";

test("largest gap wraps around", () => {
  expect(largestGap([0, 90, 180]).size).toBe(180);
  expect(largestGap([-170, 170, 0])).toEqual({ from: 0, size: 170 });
  expect(largestGap([]).size).toBe(360);
});

test("coverage counts the spots within 60°", () => {
  const c = coverage([0, 45], 8);
  expect(c[0]).toBe(2);
  expect(c[4]).toBe(0);
});

test("hints walk the user around, to the right when azimuth increases", () => {
  expect(hint([])).toContain("base");
  expect(hint([0])).toContain("side");
  // Spots at 0 and 45: the shorter walk to fill the gap goes on counter-clockwise, to the right.
  expect(hint([0, 45])).toContain("right");
  expect(hint([0, -45])).toContain("left");
  expect(hint([0, null])).toContain("Spot 2");
  expect(hint([0, 45, 90, 135, 180, 225, 270, 315])).toContain("Finish");
});

test("a result is final only with six spots all the way around", () => {
  expect(isFinal([0, 60, 120, 180, 240, 300])).toBe(true);
  expect(isFinal([0, 30, 60, 90, 120, 150])).toBe(false);
  expect(isFinal([0, 60, 120, 180, 240, null])).toBe(false);
});

test("warns about detections on the picture's edge", () => {
  const at = (u: number, v: number) => ({ i: 0, u, v, weight: 1 });
  expect(edgesTouched({ width: 100, height: 200, points: [at(50, 199), at(40, 198), at(1, 100)] })).toEqual(["bottom"]);
});

import { expect, test } from "bun:test";
import { sampleTree } from "../coords.ts";
import { calBits, calFrameMask, calSequence } from "./patterns.ts";
import { decodeView } from "./decode.ts";
import { synthView } from "./synth.ts";

test("pattern sizes and masks", () => {
  expect(calBits(800)).toBe(11);
  expect(calSequence(800).length).toBe(24);
  const seq = calSequence(800);
  const a = calFrameMask(seq[2]!, 800), b = calFrameMask(seq[3]!, 800);
  for (let i = 0; i < 800; i++) expect(a[i]! ^ b[i]!).toBe(1);
});

test("decode synthetic views", () => {
  const tree = sampleTree();
  for (const angle of [0, 40, 100]) {
    const view = synthView(tree, angle, { width: 640, height: 480, noise: 4, occlusion: 0.15 });
    const t0 = performance.now();
    const det = decodeView(view.frames, 800);
    const ms = performance.now() - t0;
    const visible = view.truth.filter((t) => t.visible);
    const byId = new Map(det.points.map((p) => [p.i, p]));
    let good = 0;
    for (const t of visible) {
      const p = byId.get(t.i);
      if (p && Math.hypot(p.u - t.u, p.v - t.v) <= 2) good++;
    }
    const wrong = det.points.filter((p) => {
      const t = view.truth[p.i]!;
      return !t.visible || Math.hypot(p.u - t.u, p.v - t.v) > 2;
    }).length;
    console.log(`angle ${angle}: ${good}/${visible.length} decoded, ${wrong}/${det.points.length} wrong, ${ms.toFixed(0)} ms`);
    expect(good / visible.length).toBeGreaterThanOrEqual(0.9);
    expect(wrong / Math.max(1, det.points.length)).toBeLessThan(0.01);
  }
});

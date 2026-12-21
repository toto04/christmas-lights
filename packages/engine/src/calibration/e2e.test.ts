// End-to-end: synthetic camera views -> decodeView -> reconstruct, checks axis conventions agree.
import { expect, test } from "bun:test";
import { DEFAULT_STRANDS, sampleTree } from "../index.ts";
import { synthView } from "./synth.ts";
import { decodeView } from "./decode.ts";
import { normalizeGift, reconstruct } from "./reconstruct.ts";

test("synth -> decode -> reconstruct recovers the tree (no rotation/mirror)", () => {
  const truth = sampleTree(DEFAULT_STRANDS);
  const views = [0, 90, 180, 270].map((a) => ({ angleDeg: a, det: decodeView(synthView(truth, a, { noise: 3 }).frames, 800) }));
  const out = reconstruct(views, DEFAULT_STRANDS);
  const t = truth.leds.map((l) => ({ x: l.x, y: l.y, z: l.z }));
  normalizeGift(t);
  let e = 0;
  out.leds.forEach((l, i) => { e += Math.hypot(l.x - t[i].x, l.y - t[i].y, l.z - t[i].z); });
  expect(e / out.leds.length).toBeLessThan(0.25);
});

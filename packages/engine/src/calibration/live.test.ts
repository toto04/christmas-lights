import { expect, test } from "bun:test";
import { sampleTree } from "../coords.ts";
import { DEFAULT_STRANDS, type Coords } from "../types.ts";
import { BlobFinder } from "./live-blobs.ts";
import { CODE_LENGTH, liveFrame, liveWords } from "./live-code.ts";
import { packFrame, unpackFrames } from "./live-log.ts";
import { LiveMap } from "./live-map.ts";
import { LiveScan } from "./live-scan.ts";
import { SynthWalk, type WalkOpts } from "./live-synth.ts";
import type { SolveResult } from "./solve.ts";

const TREE = sampleTree(DEFAULT_STRANDS);

/** Film a pretend walk and map it as the page does. */
function film(o: WalkOpts & { seconds: number }, onFrame?: (packed: Uint8Array) => void) {
  const walk = new SynthWalk(TREE, o), finder = new BlobFinder(), scan = new LiveScan(TREE.led_count), map = new LiveMap(DEFAULT_STRANDS);
  let wrong = 0, named = 0, firstMap = Infinity;
  for (let t = 0; t < o.seconds * 1000; t += 1000 / 30) {
    const img = walk.frame(t), blobs = finder.find(img), f = scan.push(blobs, img.width, img.height, t, walk.up(t));
    onFrame?.(packFrame({ t, width: img.width, height: img.height, up: walk.up(t), blobs }));
    if (!f.view) continue;
    const truth = new Map(walk.visible(t).map((l) => [l.i, l]));
    for (const p of f.view.points) { named++; const q = truth.get(p.i); if (!q || Math.hypot(q.u - p.u, q.v - p.v) > 20) wrong++; }
    const r = map.add(f.view);
    if (r) { firstMap = Math.min(firstMap, t); scan.setMap(r.coords, r.focal); }
  }
  return { result: map.finish(), wrong: wrong / Math.max(1, named), firstMap };
}

/** Median distance of the placed LEDs from the truth, after the best turn around the trunk, shift and scale. The vertical has to be right. */
function shapeError(truth: Coords, r: SolveResult): number {
  const A = r.coords.leds.filter((l) => !l.interpolated), B = A.map((l) => truth.leds[l.i]!);
  const mean = (v: { x: number; y: number; z: number }[]) => (["x", "y", "z"] as const).map((c) => v.reduce((s, p) => s + p[c], 0) / v.length);
  const ma = mean(A), mb = mean(B), P = A.map((l) => [l.x - ma[0]!, l.y - ma[1]!, l.z - ma[2]!]), Q = B.map((l) => [l.x - mb[0]!, l.y - mb[1]!, l.z - mb[2]!]);
  let c = 0, s = 0, up = 0, norm = 0;
  P.forEach((p, k) => {
    const q = Q[k]!;
    c += p[0]! * q[0]! + p[1]! * q[1]!; s += p[0]! * q[1]! - p[1]! * q[0]!; up += p[2]! * q[2]!;
    norm += p[0]! ** 2 + p[1]! ** 2 + p[2]! ** 2;
  });
  const h = Math.hypot(c, s), k = (h + up) / norm;
  c /= h; s /= h;
  return P.map((p, i) => Math.hypot(k * (c * p[0]! - s * p[1]!) - Q[i]![0]!, k * (s * p[0]! + c * p[1]!) - Q[i]![1]!, k * p[2]! - Q[i]![2]!)).sort((a, b) => a - b)[P.length >> 1]!;
}

test("colour code: words are far apart, every LED lit in one colour at every step", () => {
  const words = liveWords(800);
  for (let a = 0; a < 800; a++) for (let b = 0; b < a; b++) {
    let d = 0;
    for (let k = 0; k < CODE_LENGTH; k++) if (words[a]![k] !== words[b]![k]) d++;
    if (d < 3) throw new Error(`${a} and ${b} differ in ${d} steps`);
  }
  const f = liveFrame(-3, 800, 90);
  for (let i = 0; i < 800; i++) expect([...f.subarray(3 * i, 3 * i + 3)].sort((a, b) => a - b)).toEqual([0, 0, 90]);
  expect(liveFrame(CODE_LENGTH - 3, 800, 90)).toEqual(f);
});

test("a walk around part of the tree, close up: most LEDs in view are placed, accurately", () => {
  const { result, wrong, firstMap } = film({ seconds: 18, arc: 130, distance: 2 });
  expect(firstMap).toBeLessThan(5000);
  expect(wrong).toBeLessThan(0.02);
  expect(result!.measured).toBeGreaterThan(300);
  expect(shapeError(TREE, result!)).toBeLessThan(0.02);
}, 60_000);

test("blown-out LEDs and a shaky hand still give the right shape", () => {
  const { result } = film({ seconds: 18, arc: 130, distance: 2, gain: 1500, shake: 1.8, seed: 3 });
  expect(result!.measured).toBeGreaterThan(200);
  expect(shapeError(TREE, result!)).toBeLessThan(0.04);
}, 60_000);

test("a recording survives packing", () => {
  const packed: Uint8Array[] = [];
  film({ seconds: 0.2 }, (p) => packed.push(p));
  const all = new Uint8Array(packed.reduce((s, p) => s + p.length, 0));
  packed.reduce((o, p) => (all.set(p, o), o + p.length), 0);
  const frames = [...unpackFrames(all)];
  expect(frames.length).toBe(packed.length);
  expect(frames[1]!.t).toBeCloseTo(1000 / 30);
  expect(packFrame(frames[1]!)).toEqual(packed[1]!);
});

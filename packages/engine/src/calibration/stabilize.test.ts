import { expect, test } from "bun:test";
import { sampleTree } from "../coords.ts";
import { DEFAULT_STRANDS } from "../types.ts";
import { decodeView, type GrayImage } from "./decode.ts";
import { calFrameMask, calSequence } from "./patterns.ts";
import { seededRandom } from "./solve-math.ts";
import { stabilize } from "./stabilize.ts";
import { synthView, type SynthView } from "./synth.ts";

const TREE = sampleTree(DEFAULT_STRANDS);
const W = 960, H = 720;

interface Pose { dx: number; dy: number; roll: number }

/** The frames of `view` as a moving camera would record them: blobs re-rendered at the shaken positions. */
function shaken(view: SynthView, pose: (f: number, n: number) => Pose, seed: number): GrayImage[] {
  const rand = seededRandom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
  const seq = calSequence(TREE.led_count);
  return seq.map((frame, f) => {
    const mask = calFrameMask(frame, TREE.led_count);
    const { dx, dy, roll } = pose(f, seq.length);
    const c = Math.cos(roll), s = Math.sin(roll);
    const data = new Float32Array(W * H).fill(10);
    view.truth.forEach((t, i) => {
      if (!mask[i] || !t.visible) return;
      const u = c * (t.u - W / 2) - s * (t.v - H / 2) + W / 2 + dx, v = s * (t.u - W / 2) + c * (t.v - H / 2) + H / 2 + dy;
      for (let y = Math.floor(v) - 4; y <= v + 4; y++) {
        for (let x = Math.floor(u) - 4; x <= u + 4; x++) {
          if (x >= 0 && y >= 0 && x < W && y < H) data[y * W + x] += 200 * Math.exp(-((x + 0.5 - u) ** 2 + (y + 0.5 - v) ** 2) / (2 * 1.3 ** 2));
        }
      }
    });
    for (let p = 0; p < data.length; p++) data[p] = Math.min(255, Math.max(0, data[p] + 2 * gauss()));
    return { width: W, height: H, data };
  });
}

/** Correctly decoded LEDs: right id within 2.5 px of where the LED is in the "on" frame. */
function correct(frames: GrayImage[], view: SynthView, on: Pose): number {
  const c = Math.cos(on.roll), s = Math.sin(on.roll);
  return decodeView(frames, TREE.led_count).points.filter((p) => {
    const t = view.truth[p.i];
    const u = c * (t.u - W / 2) - s * (t.v - H / 2) + W / 2 + on.dx, v = s * (t.u - W / 2) + c * (t.v - H / 2) + H / 2 + on.dy;
    return t.visible && Math.hypot(p.u - u, p.v - v) < 2.5;
  }).length;
}

const STILL: Pose = { dx: 0, dy: 0, roll: 0 };
const view = synthView(TREE, 30, { width: W, height: H, occlusion: 0.05 });
const baseline = correct(shaken(view, () => STILL, 1), view, STILL);

/** Slow drift of ±8 px and 1° of roll over the sequence, plus a little jitter from frame to frame. */
function drift(seed: number): (f: number, n: number) => Pose {
  const rand = seededRandom(seed);
  const jitter = () => (rand() - 0.5) * 2;
  return (f, n) => {
    const t = f / (n - 1);
    return {
      dx: -8 + 16 * t + jitter(),
      dy: 8 * Math.sin(2 * Math.PI * t + seed) + jitter(),
      roll: ((t - 0.5) * Math.PI) / 180,
    };
  };
}

test("a still camera decodes most of what it sees", () => {
  expect(baseline).toBeGreaterThan(200);
});

test("recovers ≥ 90% of a still camera under ±8 px drift and 1° roll", () => {
  for (const seed of [2, 3]) {
    const pose = drift(seed);
    const n = calSequence(TREE.led_count).length;
    const poses = Array.from({ length: n }, (_, f) => pose(f, n));
    const frames = shaken(view, (f) => poses[f], seed);
    const result = stabilize(frames);
    expect(result.ok).toBe(true);
    expect(correct(result.frames, view, poses[1])).toBeGreaterThanOrEqual(0.9 * baseline);
    expect(correct(frames, view, poses[1])).toBeLessThan(0.5 * baseline); // the test would mean nothing otherwise
  }
}, 30_000);

test("follows a large but smooth movement", () => {
  const n = calSequence(TREE.led_count).length;
  const pose = (f: number): Pose => ({ dx: 70 * (f / (n - 1)), dy: -40 * (f / (n - 1)), roll: (3 * (f / (n - 1)) * Math.PI) / 180 });
  const result = stabilize(shaken(view, pose, 5));
  expect(result.ok).toBe(true);
  expect(correct(result.frames, view, pose(1))).toBeGreaterThanOrEqual(0.85 * baseline);
}, 30_000);

test("says so when the movement is too large", () => {
  const result = stabilize(shaken(view, (f) => (f === 9 ? { dx: 300, dy: 200, roll: 0.3 } : STILL), 6));
  expect(result.ok).toBe(false);
  expect(result.problem).toBe("moved");
}, 30_000);

test("says so when there is nothing to follow", () => {
  const blank = calSequence(TREE.led_count).map(() => ({ width: 64, height: 48, data: new Float32Array(64 * 48).fill(10) }));
  expect(stabilize(blank).problem).toBe("few-leds");
});

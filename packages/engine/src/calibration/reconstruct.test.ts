import { expect, test } from "bun:test";
import { sampleTree } from "../coords.ts";
import { normalizeGift, reconstruct, type ViewInput } from "./reconstruct.ts";

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function synth(angles: number[], dropout: number, strands = [200, 200, 200, 200]) {
  const truth = sampleTree(strands);
  const r = rng(7);
  const D = 6;
  const views: ViewInput[] = angles.map((deg) => {
    const th = (deg * Math.PI) / 180;
    const f = 300 + r() * 200, ou = 400 + r() * 100, ov = 900 + r() * 100;
    const points = [];
    for (const l of truth.leds) {
      if (r() < dropout) continue;
      const w = -(l.x * Math.cos(th) + l.y * Math.sin(th)); // depth axis (camera sits at +(cos θ, sin θ))
      const m = D / (D + w);
      points.push({
        i: l.i,
        u: ou + f * m * (-l.x * Math.sin(th) + l.y * Math.cos(th)) + (r() - 0.5) * 1.5,
        v: ov - f * m * l.z + (r() - 0.5) * 1.5,
        weight: 1,
      });
    }
    return { angleDeg: deg, det: { width: 800, height: 1200, points } };
  });
  return { truth, views, strands };
}

function medianError(strands: number[], angles: number[], dropout: number) {
  const { truth, views } = synth(angles, dropout, strands);
  const out = reconstruct(views, strands);
  const gt = truth.leds.map((l) => ({ x: l.x, y: l.y, z: l.z }));
  normalizeGift(gt);
  expect(out.leds.length).toBe(truth.led_count);
  const errs = out.leds.map((l, i) => {
    expect(Number.isFinite(l.x + l.y + l.z)).toBe(true);
    return Math.hypot(l.x - gt[i].x, l.y - gt[i].y, l.z - gt[i].z);
  });
  errs.sort((a, b) => a - b);
  return { med: errs[errs.length >> 1], out };
}

test("4 views, 15% dropouts: median error < 0.05, every LED placed", () => {
  const { med, out } = medianError([200, 200, 200, 200], [0, 90, 180, 270], 0.15);
  expect(med).toBeLessThan(0.05);
  expect(out.leds.some((l) => l.interpolated)).toBe(true);
  expect(Math.max(...out.leds.map((l) => Math.max(Math.abs(l.x), Math.abs(l.y))))).toBeCloseTo(1, 5);
  expect(Math.min(...out.leds.map((l) => l.z))).toBeCloseTo(0, 5);
});

test("2 adjacent views still place every LED", () => {
  const { med } = medianError([200, 200], [0, 90], 0.1);
  expect(med).toBeLessThan(0.15);
});

test("gross outlier is dropped and interpolated", () => {
  const { views, strands } = synth([0, 90, 180, 270], 0);
  for (const v of views.slice(0, 2)) v.det.points.find((p) => p.i === 50)!.u += 400;
  const out = reconstruct(views, strands);
  expect(out.leds[50].interpolated).toBe(true);
  const a = out.leds[49], b = out.leds[51], c = out.leds[50];
  expect(Math.hypot(c.x - (a.x + b.x) / 2, c.y - (a.y + b.y) / 2)).toBeLessThan(0.1);
});

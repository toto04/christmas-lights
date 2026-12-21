import { test, expect } from "bun:test";
import { FluidSolver, Field3 } from "./fluid3d.ts";
import { smokeScene } from "../scenes/fire/smoke.ts";
import type { Inputs } from "../types.ts";

test("Field3 sample is trilinear with cell centres at +0.5", () => {
  const f = new Field3(4, 4, 4);
  f.data[f.idx(1, 1, 1)] = 1;
  expect(f.sample(1.5, 1.5, 1.5)).toBeCloseTo(1);
  expect(f.sample(2.0, 1.5, 1.5)).toBeCloseTo(0.5);
  expect(f.sample(-10, -10, -10)).toBe(0);
});

test("project() reduces max divergence by >10x", () => {
  const s = new FluidSolver({ nx: 24, ny: 24, nz: 48, cellSize: 0.1, pressureIterations: 20 });
  let seed = 1;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (const f of [s.u, s.v, s.w]) for (let i = 0; i < f.data.length; i++) f.data[i] = rnd();
  const before = s.maxDivergence();
  s.project();
  const after = s.maxDivergence();
  console.log(`divergence ${before.toFixed(2)} -> ${after.toFixed(2)}`);
  expect(after).toBeLessThan(before / 10);
});

test("smoke stays finite and rises", () => {
  const n = 50;
  const positions = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { positions[3 * i] = 0; positions[3 * i + 1] = 0; positions[3 * i + 2] = i / n * 2; }
  const scene = smokeScene.create({ positions, count: n, bounds: { min: [-1, -1, 0], max: [1, 1, 2] }, strands: [n] });
  const params = Object.fromEntries(smokeScene.params.map((p) => [p.key, p.default]));
  const inputs: Inputs = { gravity: [0, 0, -1], mic: 0, taps: [] };
  const out = new Float32Array(3 * n);
  const centroid = () => {
    scene.sample(out);
    let m = 0, mz = 0;
    for (let i = 0; i < n; i++) { const d = out[3 * i]!; m += d; mz += d * positions[3 * i + 2]!; }
    return mz / Math.max(m, 1e-9);
  };
  for (let i = 0; i < 60; i++) scene.step(1 / 60, params, inputs);
  const c1 = centroid();
  const t0 = performance.now();
  for (let i = 0; i < 240; i++) scene.step(1 / 60, params, inputs);
  console.log(`smoke step: ${((performance.now() - t0) / 240).toFixed(2)} ms`);
  const c2 = centroid();
  scene.sample(out);
  for (const x of out) { expect(Number.isFinite(x)).toBe(true); expect(x).toBeLessThan(5); expect(x).toBeGreaterThanOrEqual(0); }
  expect(c2).toBeGreaterThan(c1);
});

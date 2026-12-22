import { expect, test } from "bun:test";
import { sampleTree } from "../coords.ts";
import { DEFAULT_STRANDS, type Coords } from "../types.ts";
import { decodeView, type ViewDetections } from "./decode.ts";
import { seededRandom } from "./solve-math.ts";
import { type HandheldOpts, handheldViews } from "./solve-synth.ts";
import { type SolveResult, solveViews } from "./solve.ts";
import { synthView } from "./synth.ts";

const TREE = sampleTree(DEFAULT_STRANDS);

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** One azimuth per equal sector, anywhere within the middle 2/3 of it. */
function around(count: number, seed: number): number[] {
  const rand = seededRandom(seed + 500);
  return Array.from({ length: count }, (_, k) => ((k + (rand() - 0.5) * 0.67) * 360) / count);
}
const detections = (tree: Coords, o: HandheldOpts): ViewDetections[] => handheldViews(tree, o).map((v) => v.det);
/** The real focal length differs per seed, and the solver isn't told. */
const fovOf = (seed: number) => 55 + ((seed * 7) % 21);

/** Error per LED after the best rotation about z and the GIFT scaling of the truth, nothing else. */
function errors(truth: Coords, out: Coords): number[] {
  const T = truth.leds.map((l) => [l.x, l.y, l.z]);
  let a = 0, b = 0;
  out.leds.forEach((o, i) => {
    if (o.interpolated) return;
    a += T[i][0] * o.x + T[i][1] * o.y;
    b += T[i][0] * o.y - T[i][1] * o.x;
  });
  const th = Math.atan2(b, a), c = Math.cos(th), s = Math.sin(th);
  const R = T.map(([x, y, z]) => [c * x - s * y, s * x + c * y, z]);
  const z0 = Math.min(...R.map((p) => p[2])), k = 1 / Math.max(...R.map((p) => Math.max(Math.abs(p[0]), Math.abs(p[1]))));
  return out.leds.map((o, i) => Math.hypot(R[i][0] * k - o.x, R[i][1] * k - o.y, (R[i][2] - z0) * k - o.z));
}

/** Handedness without any alignment: tetrahedra of LEDs must be oriented as in the truth. */
function expectNotMirrored(truth: Coords, r: SolveResult) {
  const rand = seededRandom(1), ids = r.coords.leds.filter((l) => !l.interpolated).map((l) => l.i);
  const volume = (c: Coords, q: number[]) => {
    const [a, b, d, e] = q.map((i) => c.leds[i]);
    const [u, v, w] = [b, d, e].map((p) => [p.x - a.x, p.y - a.y, p.z - a.z]);
    return u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
  };
  let same = 0, all = 0;
  while (all < 300) {
    const q = [0, 0, 0, 0].map(() => ids[Math.floor(rand() * ids.length)]);
    const v = volume(truth, q);
    if (Math.abs(v) < 0.2) continue;
    all++;
    if (v * volume(r.coords, q) > 0) same++;
  }
  expect(same / all).toBeGreaterThan(0.95);
}

test("8 handheld views: accurate and never mirrored, 24 seeds", () => {
  const meds: number[] = [];
  for (let seed = 0; seed < 24; seed++) {
    const r = solveViews(detections(TREE, { seed, azimuths: around(8, seed), fov: fovOf(seed) }), DEFAULT_STRANDS)!;
    expect(r).not.toBeNull();
    expectNotMirrored(TREE, r);
    const e = errors(TREE, r.coords);
    meds.push(median(e));
    expect(median(e)).toBeLessThan(0.04);
    expect(e.filter((v, i) => v > 0.15 && r.coords.leds[i].confidence > 0.5).length).toBeLessThan(3);
  }
  // The shape is always good to ~0.005; what varies is the scale and base, which hang on a few LEDs at the bottom.
  expect(median(meds)).toBeLessThan(0.02);
  expect(meds.filter((m) => m < 0.03).length).toBeGreaterThanOrEqual(22);
}, 30_000);

test("handedness survives distance, where perspective is weak", () => {
  for (let seed = 0; seed < 5; seed++) {
    const r = solveViews(detections(TREE, { seed, azimuths: around(8, seed), fov: 35, distance: [6, 9] }), DEFAULT_STRANDS)!;
    expectNotMirrored(TREE, r);
    expect(median(errors(TREE, r.coords))).toBeLessThan(0.05);
  }
}, 30_000);

test("4 views 90° apart: solved, or not claimed with confidence", () => {
  let good = 0;
  for (let seed = 0; seed < 12; seed++) {
    const r = solveViews(detections(TREE, { seed, azimuths: [0, 90, 180, 270], fov: fovOf(seed) }), DEFAULT_STRANDS);
    if (!r) continue;
    const e = errors(TREE, r.coords);
    if (median(e) < 0.06) good++;
    expect(e.filter((v, i) => v > 0.15 && r.coords.leds[i].confidence > 0.5).length).toBe(0);
  }
  expect(good).toBeGreaterThanOrEqual(8);
}, 30_000);

test("a bogus view is rejected and does not spoil the rest", () => {
  for (let seed = 0; seed < 4; seed++) {
    const views = detections(TREE, { seed, azimuths: around(8, seed) });
    const rand = seededRandom(seed);
    const bad = views[3];
    if (seed % 2) for (const p of bad.points) { p.u = rand() * bad.width; p.v = rand() * bad.height; }
    else for (const p of bad.points) p.i = (p.i + 37) % 800; // out of step with the pattern
    const r = solveViews(views, DEFAULT_STRANDS)!;
    expect(r.views.map((v) => v.registered)).toEqual(views.map((_, k) => k !== 3));
    expect(r.views[3].position).toBeUndefined();
    expect(median(errors(TREE, r.coords))).toBeLessThan(0.04);
  }
}, 30_000);

/** A tree nobody would call a cone: fat on one side, bumps and dents, leaning crown, strands wandering about. */
function lopsidedTree(): { tree: Coords; axis: (z: number) => [number, number] } {
  const rand = seededRandom(77);
  const bumps = Array.from({ length: 6 }, () => ({ a: rand() * 6.28, z: rand() * 2.5, h: (rand() < 0.4 ? -1 : 1) * (0.12 + rand() * 0.15) }));
  const axis = (z: number): [number, number] => [0.12 * Math.sin(z * 1.1), 0.07 * z];
  let wander = 0;
  const leds = TREE.leds.map((l) => {
    wander = 0.93 * wander + 0.09 * (rand() - 0.5);
    const a = Math.atan2(l.y, l.x) + wander;
    let r = Math.hypot(l.x, l.y) * (1 + 0.25 * Math.cos(a - 1)) + 0.1 * Math.sin(l.z * 2.2);
    for (const b of bumps) r += b.h * Math.exp(-((Math.sin((a - b.a) / 2) * 2) ** 2) / 0.3 - (l.z - b.z) ** 2 / 0.15);
    r = Math.max(0.03, r + (rand() - 0.5) * 0.06);
    const [x, y] = axis(l.z);
    return { ...l, x: x + r * Math.cos(a), y: y + r * Math.sin(a), z: Math.max(0, l.z + (rand() - 0.5) * 0.1) };
  });
  return { tree: { ...TREE, leds }, axis };
}

test("a lopsided, bumpy tree keeps its shape", () => {
  const { tree, axis } = lopsidedTree();
  for (let seed = 0; seed < 4; seed++) {
    const r = solveViews(detections(tree, { seed, azimuths: around(8, seed), fov: fovOf(seed), axis }), DEFAULT_STRANDS)!;
    expect(r.views.every((v) => v.registered)).toBe(true);
    expectNotMirrored(tree, r);
    // Where the "middle" and the vertical of such a tree are is debatable, so compare distances between measured LEDs.
    const rand = seededRandom(seed), ids = r.coords.leds.filter((l) => !l.interpolated).map((l) => l.i);
    const ratios: number[] = [];
    while (ratios.length < 2000) {
      const i = ids[Math.floor(rand() * ids.length)], j = ids[Math.floor(rand() * ids.length)];
      const d = (c: Coords) => Math.hypot(c.leds[i].x - c.leds[j].x, c.leds[i].y - c.leds[j].y, c.leds[i].z - c.leds[j].z);
      if (d(tree) > 0.5) ratios.push(d(r.coords) / d(tree));
    }
    const scale = median(ratios);
    expect(median(ratios.map((v) => Math.abs(v / scale - 1)))).toBeLessThan(0.01);
    // And upright within a few degrees: heights must follow the true ones.
    const top = r.coords.leds.filter((l) => tree.leds[l.i].z > 2.3), low = r.coords.leds.filter((l) => tree.leds[l.i].z < 0.2);
    expect(Math.min(...top.map((l) => l.z))).toBeGreaterThan(Math.max(...low.map((l) => l.z)) + 1.2);
  }
}, 30_000);

test("GIFT frame, camera positions, interpolation and repeatability", () => {
  const views = handheldViews(TREE, { seed: 5, azimuths: around(8, 5) });
  // Hide a run of LEDs across a strand boundary, and one strand's end.
  for (const v of views) v.det.points = v.det.points.filter((p) => !(p.i >= 190 && p.i < 206) && p.i < 795);
  const det = views.map((v) => v.det);
  const r = solveViews(det, DEFAULT_STRANDS)!;
  const { leds } = r.coords;
  expect(leds.map((l) => l.i)).toEqual(TREE.leds.map((l) => l.i));
  expect(Math.min(...leds.map((l) => l.z))).toBe(0);
  expect(Math.max(...leds.map((l) => Math.max(Math.abs(l.x), Math.abs(l.y))))).toBe(1);
  expect(leds.filter((l) => !l.interpolated).length).toBe(r.measured);
  for (const l of leds) {
    expect(Number.isFinite(l.x + l.y + l.z)).toBe(true);
    expect(l.confidence).toBeGreaterThan(0);
    expect(l.confidence).toBeLessThanOrEqual(l.interpolated ? 0.3 : 1);
  }
  // Strand 0 ends at the top, strand 1 starts at the bottom: a gap bridged across the boundary would end up in between.
  for (let i = 190; i < 206; i++) expect(leds[i].interpolated).toBe(true);
  const e = errors(TREE, r.coords);
  expect(Math.max(...e.slice(190, 206), ...e.slice(795))).toBeLessThan(0.25);

  // First camera on +x, the others where they really were relative to it.
  const first = r.views[0].position!;
  expect(first[0]).toBeGreaterThan(1.5);
  expect(first[1]).toBeCloseTo(0, 6);
  const az = Math.atan2(views[0].camera[1], views[0].camera[0]);
  r.views.forEach((v, k) => {
    const c = views[k].camera, x = Math.cos(az) * c[0] + Math.sin(az) * c[1], y = Math.cos(az) * c[1] - Math.sin(az) * c[0];
    expect(Math.hypot(v.position![0] - x, v.position![1] - y, v.position![2] - c[2])).toBeLessThan(0.35);
    expect(v.rmsPx).toBeLessThan(3);
  });
  expect(solveViews(det, DEFAULT_STRANDS)!.coords.leds).toEqual(leds);
});

test("too little to go on gives null", () => {
  const views = detections(TREE, { seed: 1, azimuths: [0, 180, 40] });
  expect(solveViews([], DEFAULT_STRANDS)).toBeNull();
  expect(solveViews(views.slice(0, 1), DEFAULT_STRANDS)).toBeNull();
  expect(solveViews(views.slice(0, 2), DEFAULT_STRANDS)).toBeNull(); // opposite sides share nothing
  expect(solveViews([views[0], views[2]], DEFAULT_STRANDS)).not.toBeNull();
});

test("through real pixels: synthView → decodeView → solveViews", () => {
  // Uneven spots, listed out of order and at different distances.
  const spots = [100, 10, 330, 55, 190, 145, 235, 285];
  const views = spots.map((deg, k) => decodeView(synthView(TREE, deg, { noise: 3, occlusion: 0.1, distance: 2.6 + 0.2 * (k % 4), seed: k + 1 }).frames, 800));
  const r = solveViews(views, DEFAULT_STRANDS)!;
  expect(r.views.every((v) => v.registered)).toBe(true);
  expectNotMirrored(TREE, r);
  expect(median(errors(TREE, r.coords))).toBeLessThan(0.03);
  // Camera azimuths count up counter-clockwise from the first spot, as in the real world.
  r.views.forEach((v, k) => {
    const deg = (Math.atan2(v.position![1], v.position![0]) * 180) / Math.PI - (spots[k] - spots[0]);
    expect(Math.abs(deg - 360 * Math.round(deg / 360))).toBeLessThan(3);
  });
}, 30_000);

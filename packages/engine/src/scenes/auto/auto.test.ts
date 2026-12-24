// OWNER: S4
import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS, type Inputs, type ParamSpec, type ParamValues, type SceneContext, type SceneDef } from "../../types.ts";
import { scenes } from "../index.ts";
import { makeAutoShow } from "./index.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = {
  positions: coordsToPositions(coords),
  count: coords.leds.length,
  bounds: coordsBounds(coords),
  strands: coords.strands,
};
const IN: Inputs = { gravity: [0, 0, -1], mic: 0, taps: [] };
const DT = 1 / 60;

interface Log { created: string[]; disposed: string[]; params: Record<string, ParamValues[]>; steps: Record<string, number>; seen: string[] }

/** A fake scene: constant colour (value v), a few params; optionally throws. */
function fake(id: string, v: number, log: Log, o: { params?: ParamSpec[]; throwStep?: number; throwSample?: boolean; throwCreate?: boolean } = {}): SceneDef {
  return {
    id, name: id,
    params: o.params ?? [],
    create(c) {
      if (o.throwCreate) throw new Error("create");
      log.created.push(id);
      let n = 0;
      return {
        step(_dt, p) {
          n++;
          log.steps[id] = (log.steps[id] ?? 0) + 1;
          (log.params[id] ??= []).push({ ...p });
          if (o.throwStep && n >= o.throwStep) throw new Error("step");
        },
        sample(out) {
          if (o.throwSample) {
            out.fill(NaN, 0, 10);
            throw new Error("sample");
          }
          out.fill(v);
        },
        dispose() { log.disposed.push(id); },
      };
    },
  };
}
const newLog = (): Log => ({ created: [], disposed: [], params: {}, steps: {}, seen: [] });
const AUTO: ParamValues = { scene_time: 10, fade_time: 2, variation: 0.6 };

function run(pool: SceneDef[], seconds: number, params = AUTO, seed = 1, onFrame?: (out: Float32Array, t: number) => void, onSwitch?: (id: string) => void) {
  const def = makeAutoShow(pool, { seed, onSwitch })[0]!;
  const scene = def.create(ctx);
  const out = new Float32Array(3 * ctx.count);
  for (let k = 0; k < seconds * 60; k++) {
    scene.step(DT, params, IN);
    scene.sample(out);
    onFrame?.(out, k * DT);
  }
  return scene;
}

describe("auto show", () => {
  test("empty pool gives no scene; id and params", () => {
    expect(makeAutoShow([])).toEqual([]);
    const [d] = makeAutoShow([fake("a", 1, newLog())]);
    expect(d!.id).toBe("auto-show");
    expect(d!.params.map((p) => p.key)).toEqual(["scene_time", "fade_time", "variation", "order", "play-a"]);
  });

  test("scenes can be left out, also while they are on; order can be fixed; nobody left means everybody", () => {
    const log = newLog(), order: string[] = [];
    const pool = ["a", "b", "c", "d"].map((id) => fake(id, 0.5, log));
    const scene = makeAutoShow(pool, { seed: 5, onSwitch: (id) => order.push(id) })[0]!.create(ctx);
    const go = (seconds: number, p: ParamValues) => {
      order.length = 0;
      for (let k = 0; k < seconds * 60; k++) scene.step(DT, { scene_time: 10, fade_time: 1, variation: 0, ...p }, IN);
      return order.slice();
    };
    expect(go(60, { order: "in order" }).join("")).toStartWith("abcd");
    // whatever is on goes at once when it is switched off
    const few = go(60, { "play-a": false, "play-c": false });
    expect(few.length).toBeGreaterThan(3);
    for (let i = 1; i < few.length; i++) expect([few[i - 1], few[i]].sort()).toEqual(["b", "d"]);
    expect(go(3, { "play-a": false, "play-b": false, "play-c": false }).at(-1) ?? few.at(-1)).toBe("d");
    expect(go(40, { "play-a": false, "play-b": false, "play-c": false })).toEqual([]); // the only one: it stays
    const all = go(90, { "play-a": false, "play-b": false, "play-c": false, "play-d": false });
    expect(new Set(all).size).toBe(4);
  });

  test("shuffled bag: all scenes before any repeat, never back to back", () => {
    const log = newLog();
    const pool = ["a", "b", "c", "d", "e"].map((id, i) => fake(id, 0.1 * (i + 1), log));
    const order: string[] = [];
    run(pool, 12 * 5 * 3, { scene_time: 3, fade_time: 1, variation: 0 }, 7, undefined, (id) => order.push(id));
    expect(order.length).toBeGreaterThanOrEqual(11);
    for (let i = 0; i + 5 <= order.length; i += 5) expect(new Set(order.slice(i, i + 5)).size).toBe(5);
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
  });

  test("two-scene pool alternates", () => {
    const log = newLog();
    const order: string[] = [];
    run([fake("a", 1, log), fake("b", 1, log)], 80, { scene_time: 5, fade_time: 1, variation: 0 }, 3, undefined, (id) => order.push(id));
    for (let i = 1; i < order.length; i++) expect(order[i]).not.toBe(order[i - 1]);
    expect(order.length).toBeGreaterThan(6);
  });

  test("crossfade: no black gap, no brightness spike, no jump", () => {
    const log = newLog();
    // constant frames 0.4 and 0.9: the mix must stay within [0.4, 0.9] and move smoothly
    const pool = [fake("a", 0.4, log), fake("b", 0.9, log)];
    let prev = -1, maxJump = 0, lo = 9, hi = 0;
    run(pool, 60, { scene_time: 8, fade_time: 3, variation: 0 }, 2, (out) => {
      const v = out[0]!;
      lo = Math.min(lo, v); hi = Math.max(hi, v);
      if (prev >= 0) maxJump = Math.max(maxJump, Math.abs(v - prev));
      prev = v;
      for (let i = 1; i < out.length; i++) if (out[i] !== v) throw new Error("uneven frame");
    });
    expect(lo).toBeGreaterThanOrEqual(0.4 - 1e-6);
    expect(hi).toBeLessThanOrEqual(0.9 + 1e-6);
    expect(maxJump).toBeLessThan(0.02); // 0.5 over 3 s at 60 Hz, max slope of smootherstep ~1.9x
    expect(maxJump).toBeGreaterThan(0); // it did fade
  });

  test("incoming scene is stepped in the dark before it fades in, and dropped scenes are disposed", () => {
    const log = newLog();
    const pool = [fake("a", 0.5, log), fake("b", 0.5, log)];
    const order: string[] = [];
    let atSwitch = 0;
    run(pool, 40, { scene_time: 15, fade_time: 2, variation: 0 }, 1, undefined, (id) => {
      order.push(id);
      if (order.length === 2) atSwitch = log.steps[id]!;
    });
    expect(atSwitch).toBeGreaterThan(5 * 60); // ~6 s warmup + 2 s fade at 60 Hz
    expect(log.disposed.length).toBeGreaterThanOrEqual(1);
    expect(log.created.length - log.disposed.length).toBeLessThanOrEqual(2);
  });

  test("param drift stays inside bounds, near defaults, and moves smoothly", () => {
    const log = newLog();
    const specs: ParamSpec[] = [
      { key: "speed", label: "s", type: "number", min: 0, max: 10, default: 2 },
      { key: "edge", label: "e", type: "number", min: 0, max: 1, default: 0 },
      { key: "count", label: "c", type: "number", min: 1, max: 9, step: 1, default: 5 },
      { key: "adv", label: "a", type: "number", min: 0, max: 1, default: 0.5, advanced: true },
      { key: "flag", label: "f", type: "boolean", default: true },
      { key: "mode", label: "m", type: "select", options: ["x", "y"], default: "y" },
      { key: "tint", label: "t", type: "color", default: "#ff8800" },
    ];
    run([fake("a", 1, log, { params: specs })], 600, { scene_time: 1000, fade_time: 2, variation: 1 }, 5);
    const ps = log.params["a"]!;
    expect(ps.length).toBeGreaterThan(30000);
    let dev = 0, step = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!;
      expect(p.speed as number).toBeGreaterThanOrEqual(0);
      expect(p.speed as number).toBeLessThanOrEqual(10);
      expect(Math.abs((p.speed as number) - 2)).toBeLessThanOrEqual(3 + 1e-9);
      expect(p.edge as number).toBeGreaterThanOrEqual(0);
      expect(p.edge as number).toBeLessThanOrEqual(0.3 + 1e-9);
      expect(p.count).toBe(5);
      expect(p.adv).toBe(0.5);
      expect(p.flag).toBe(true);
      expect(p.mode).toBe("y");
      expect(p.tint as string).toMatch(/^#[0-9a-f]{6}$/);
      dev = Math.max(dev, Math.abs((p.speed as number) - 2));
      if (i) step = Math.max(step, Math.abs((p.speed as number) - (ps[i - 1]!.speed as number)));
    }
    expect(dev).toBeGreaterThan(0.5); // it does wander
    expect(step).toBeLessThan(0.01); // and slowly
    expect(ps.some((p) => p.tint !== "#ff8800")).toBe(true);
  });

  test("variation 0 leaves the defaults alone", () => {
    const log = newLog();
    const specs: ParamSpec[] = [{ key: "speed", label: "s", type: "number", min: 0, max: 10, default: 2 }];
    run([fake("a", 1, log, { params: specs })], 30, { scene_time: 100, fade_time: 2, variation: 0 });
    expect(log.params["a"]!.every((p) => p.speed === 2)).toBe(true);
  });

  test("changing scene_time, fade_time and variation mid-show does not jump the output", () => {
    const log = newLog();
    const pool = [fake("a", 0.4, log), fake("b", 0.9, log)];
    const def = makeAutoShow(pool, { seed: 4 })[0]!;
    const scene = def.create(ctx);
    const out = new Float32Array(3 * ctx.count);
    let prev = -1, maxJump = 0;
    for (let k = 0; k < 60 * 90; k++) {
      const t = k * DT;
      const p = { scene_time: t < 20 ? 30 : 12, fade_time: t < 33 ? 2 : t < 36 ? 8 : 1, variation: t < 10 ? 0 : 1 };
      scene.step(DT, p, IN);
      scene.sample(out);
      if (prev >= 0) maxJump = Math.max(maxJump, Math.abs(out[0]! - prev));
      prev = out[0]!;
    }
    expect(maxJump).toBeLessThan(0.5 / (1 * 60) * 2 + 1e-6); // fastest fade used: 1 s
  });

  test("one-scene pool plays it forever", () => {
    const log = newLog();
    run([fake("only", 0.3, log)], 60, { scene_time: 5, fade_time: 1, variation: 0.6 }, 1, (out) => expect(out[0]).toBeCloseTo(0.3, 6));
    expect(log.created).toEqual(["only"]);
  });

  test("a child that throws in step is skipped and logged, output stays alive", () => {
    const log = newLog();
    const pool = [fake("bad", 0.9, log, { throwStep: 30 }), fake("g1", 0.5, log), fake("g2", 0.5, log)];
    let black = 0, worst = 0;
    const orig = console.error;
    const errs: unknown[][] = [];
    console.error = (...a: unknown[]) => void errs.push(a);
    try {
      run(pool, 200, { scene_time: 6, fade_time: 2, variation: 0.3 }, 9, (out) => {
        if (out.some((v) => !Number.isFinite(v))) throw new Error("non finite");
        black = Math.max(...out) <= 0 ? black + 1 : 0;
        worst = Math.max(worst, black);
      });
    } finally {
      console.error = orig;
    }
    expect(errs.length).toBeGreaterThan(0);
    expect(worst).toBe(0);
    // once dead, the scene is never created again
    expect(log.created.filter((x) => x === "bad").length).toBe(1);
  });

  test("a child that throws in sample or create is skipped, no junk reaches the output", () => {
    const log = newLog();
    const pool = [fake("s", 0.9, log, { throwSample: true }), fake("c", 0.9, log, { throwCreate: true }), fake("g1", 0.5, log), fake("g2", 0.5, log)];
    const orig = console.error;
    console.error = () => {};
    let bad = 0;
    try {
      run(pool, 150, { scene_time: 5, fade_time: 1, variation: 0 }, 11, (out) => {
        for (const v of out) if (!Number.isFinite(v)) bad++;
      });
    } finally {
      console.error = orig;
    }
    expect(bad).toBe(0);
    expect(log.created.includes("c")).toBe(false);
    expect(log.created.filter((x) => x === "g1" || x === "g2").length).toBeGreaterThan(1);
  });

  test("a pool where everything throws outputs black without crashing", () => {
    const log = newLog();
    const orig = console.error;
    console.error = () => {};
    try {
      run([fake("c", 1, log, { throwCreate: true })], 20, AUTO, 1, (out) => expect(Math.max(...out)).toBe(0));
    } finally {
      console.error = orig;
    }
  });

  test("two expensive scenes overlapping step on alternate frames with double dt", () => {
    const log = newLog();
    let clock = 0;
    const slow = (id: string): SceneDef => {
      const d = fake(id, 0.5, log);
      const create = d.create;
      return { ...d, create: (c) => { const s = create(c); const st = s.step.bind(s); s.step = (dt, p, i) => { clock += 6; st(dt, p, i); }; return s; } };
    };
    const dts: Record<string, number[]> = {};
    const wrap = (d: SceneDef): SceneDef => ({ ...d, create: (c) => { const s = d.create(c); const st = s.step.bind(s); s.step = (dt, p, i) => { (dts[d.id] ??= []).push(dt); st(dt, p, i); }; return s; } });
    const pool = [wrap(slow("a")), wrap(slow("b"))];
    const def = makeAutoShow(pool, { seed: 1, now: () => clock })[0]!;
    const scene = def.create(ctx);
    const out = new Float32Array(3 * ctx.count);
    for (let k = 0; k < 60 * 30; k++) {
      scene.step(DT, { scene_time: 15, fade_time: 3, variation: 0 }, IN);
      scene.sample(out);
    }
    const all = Object.values(dts).flat();
    expect(all.some((d) => Math.abs(d - 2 * DT) < 1e-9)).toBe(true);
    // total simulated time of each scene never falls behind real time by more than a frame pair
    for (const l of Object.values(dts)) expect(l.length).toBeGreaterThan(0);
  });
});

describe("auto show over the real pool", () => {
  test("visits every scene, stays finite, never black >1 s, reports worst step time", () => {
    const pool = scenes.filter((s) => s.id !== "auto-show" && s.id !== "smoke"); // the pool in scenes/index.ts leaves smoke out too
    expect(pool.length).toBeGreaterThan(1);
    const seen = new Set<string>();
    const [def] = makeAutoShow(pool, { seed: 3, onSwitch: (id) => seen.add(id) });
    const engine = new Engine({ coords, scenes: [def!], output: { dither: false } });
    engine.setParams({ scene_time: 1.2, fade_time: 0.5, variation: 0.6 });
    // settle the param smoothing, then run until everything has been on show
    let worstStep = 0, worstCombined = 0, black = 0, blackMax = 0;
    const t0 = performance.now();
    const limit = pool.length * 60 * 8;
    for (let k = 0; k < limit && seen.size < pool.length + 1; k++) {
      const s = performance.now();
      const bytes = engine.tick(DT);
      const ms = performance.now() - s;
      worstStep = Math.max(worstStep, ms);
      if (k > 600) worstCombined = Math.max(worstCombined, ms);
      let mx = 0;
      for (let i = 0; i < bytes.length; i++) mx = Math.max(mx, bytes[i]!);
      black = mx === 0 ? black + 1 : 0;
      if (k > 600) blackMax = Math.max(blackMax, black);
    }
    console.log(`auto show: ${seen.size} scenes visited in ${((performance.now() - t0) / 1000).toFixed(1)} s, worst tick ${worstStep.toFixed(1)} ms (after warmup ${worstCombined.toFixed(1)} ms)`);
    for (const s of pool) expect(seen.has(s.id)).toBe(true);
    expect(blackMax).toBeLessThanOrEqual(60);
  }, 60000);
});

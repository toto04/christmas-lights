import { describe, expect, test } from "bun:test";
import { coordsBounds, coordsToPositions, sampleTree } from "../coords.ts";
import { PRESET_NAME_MAX, cleanParams, lookOf, sameLook } from "../presets.ts";
import { DEFAULT_STRANDS, type ParamSpec, type ParamValue, type ParamValues, type SceneContext, type SceneDef } from "../types.ts";
import { scenes } from "./index.ts";
import { looks } from "./looks.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const ctx: SceneContext = { positions: coordsToPositions(coords), count: coords.leds.length, bounds: coordsBounds(coords), strands: coords.strands };

/** Two seconds of the scene: usable light all the way. */
function check(def: SceneDef, look: ParamValues) {
  const scene = def.create(ctx), out = new Float32Array(3 * ctx.count), p = lookOf(def.params, look);
  for (let k = 1; k <= 60; k++) {
    scene.step(1 / 30, p, { gravity: [0, 0, -1], mic: 0, taps: [] });
    if (k % 10 === 0) { scene.sample(out); expect(out.every((v) => Number.isFinite(v) && v >= 0)).toBe(true); }
  }
  scene.dispose?.();
}

describe("built-in presets", () => {
  for (const [id, presets] of Object.entries(looks)) {
    test(id, () => {
      const def = scenes.find((s) => s.id === id)!;
      expect(def.presets).toBe(presets);
      const seen: ParamValues[] = [{}];
      for (const [name, params] of Object.entries(presets)) {
        expect(name.length).toBeLessThanOrEqual(PRESET_NAME_MAX);
        expect(cleanParams(def.params, params)).toEqual(params); // every parameter exists, with a value it can have
        for (const other of seen) expect(sameLook(def.params, params, other)).toBe(false);
        seen.push(params);
        if (id !== "auto-show") check(def, params);
      }
    }, 30000);
  }

  test("the auto show's presets know every scene it can play", () => {
    const def = scenes.find((s) => s.id === "auto-show")!;
    const inPool = def.params.filter((p) => p.key.startsWith("play-")).map((p) => p.key);
    // "Simulations" and "Colour party" have the fireworks in common; everything else is in one of them, bar twinkle
    const { Simulations: a, "Colour party": b } = def.presets!;
    expect(inPool.filter((k) => a![k] !== false && b![k] !== false)).toEqual(["play-fireworks"]);
    expect(inPool.filter((k) => a![k] === false && b![k] === false)).toEqual(["play-twinkle"]);
  });
});

describe("every scene survives its extreme settings", () => {
  const numbers = (specs: ParamSpec[], end: "min" | "max") => Object.fromEntries(specs.flatMap((s) => (s.type === "number" ? [[s.key, s[end]]] : [])));
  for (const def of scenes.filter((s) => s.id !== "auto-show" && !s.projected)) {
    test(def.id, () => {
      expect(new Set(def.params.map((p) => p.key)).size).toBe(def.params.length);
      check(def, numbers(def.params, "min"));
      check(def, numbers(def.params, "max"));
      check(def, Object.fromEntries(def.params.flatMap((s): [string, ParamValue][] => (s.type === "boolean" ? [[s.key, !s.default]] : s.type === "color" ? [[s.key, "#ffffff"]] : []))));
      for (const s of def.params) if (s.type === "select") for (const o of s.options) check(def, { [s.key]: o });
    }, 30000);
  }
});

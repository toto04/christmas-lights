// OWNER: S8. Liquid sloshing inside the tree: hull.ts is the glass, flip.ts the fluid, scene.ts the show.
import type { ParamSpec, SceneDef } from "../../types.ts";
import { LiquidScene } from "./scene.ts";

const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });

let runs = 0; // every start in the auto show sloshes differently, but reproducibly

export const liquidScene: SceneDef = {
  id: "liquid",
  name: "Liquid tree",
  description: "The tree is a glass vessel: glowing liquid pours in from the top, sloshes and swirls around, then drains away in a whirlpool.",
  params: [
    num("fill", "Fill level", 0.2, 0.9, 0.62, 0.01),
    num("slosh", "Slosh", 0, 2, 1, 0.05),
    num("viscosity", "Viscosity", 0, 1, 0.15, 0.01),
    num("cycle_time", "Cycle time", 40, 600, 80, 5, { unit: "s" }),
    { key: "deep_color", label: "Deep colour", type: "color", default: "#1a2cff" },
    { key: "surface_color", label: "Surface colour", type: "color", default: "#2effd0" },
    { key: "foam_color", label: "Foam colour", type: "color", default: "#ffffff" },
    num("brightness", "Pattern brightness", 0.1, 3, 1, 0.05),
    { key: "motion", label: "Motion", type: "select", options: ["mixed", "sway", "whirl", "calm"], default: "mixed" },
    { key: "drain", label: "Drain and refill", type: "boolean", default: true },
    { key: "glass_color", label: "Empty glass colour", type: "color", default: "#000000" },
    num("gravity", "Gravity", 2, 8, 4, 0.1, { advanced: true }),
    num("foam", "Foam", 0, 2, 1, 0.05, { advanced: true }),
    num("caustics", "Caustics", 0, 2, 1, 0.05, { advanced: true }),
    num("surface_glow", "Surface glow", 0, 2, 1, 0.05, { advanced: true }),
    num("wet", "Wet glass and drips", 0, 4, 1, 0.05, { advanced: true }),
    num("swirl", "Steady whirl", -2, 2, 0, 0.05, { advanced: true }),
    num("whirlpool", "Whirlpool while draining", 0, 2, 1, 0.05, { advanced: true }),
  ],
  create: (ctx) => new LiquidScene(ctx, 20261225 + 7919 * runs++),
};

export const liquidScenes: SceneDef[] = [liquidScene];

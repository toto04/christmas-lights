// OWNER: S7. Fireworks.
import { ColorParams } from "../../color/util.ts";
import type { ParamValues, Rgb, SceneDef } from "../../types.ts";
import { BURST_TYPES, FireworksSim, PALETTES, type FireworkParams } from "./sim.ts";

let created = 0; // a different show every time the scene starts

export const fireworksScenes: SceneDef[] = [
  {
    id: "fireworks",
    name: "Fireworks",
    description: "Rockets climb the tree and burst into peonies, rings, willows and crackles, with a finale every minute.",
    params: [
      { key: "rate", label: "Rockets per second", type: "number", min: 0.2, max: 3, step: 0.05, default: 0.9 },
      { key: "burst_size", label: "Burst size", type: "number", min: 0.3, max: 1, step: 0.01, default: 0.65 },
      { key: "kind", label: "Kind of burst", type: "select", options: ["mixed", ...BURST_TYPES], default: "mixed" },
      { key: "colors", label: "Colours", type: "select", options: [...Object.keys(PALETTES), "custom"], default: "mixed" },
      { key: "color_a", label: "Custom colour A", type: "color", default: "#ffb030" },
      { key: "color_b", label: "Custom colour B", type: "color", default: "#ff2040" },
      { key: "gravity", label: "Gravity", type: "number", min: 0, max: 3, step: 0.05, default: 1 },
      { key: "trail", label: "Trail length", type: "number", min: 0.05, max: 1, step: 0.01, default: 0.24, unit: "s" },
      { key: "finale", label: "Finale", type: "boolean", default: true },
      { key: "finale_every", label: "Finale every", type: "number", min: 30, max: 300, step: 5, default: 65, unit: "s", advanced: true },
      { key: "brightness", label: "Spark brightness", type: "number", min: 0.3, max: 2, step: 0.05, default: 1, advanced: true },
      { key: "sparks", label: "Sparks per burst", type: "number", min: 0.2, max: 2, step: 0.05, default: 1, advanced: true },
      { key: "spark_life", label: "Spark lifetime", type: "number", min: 0.3, max: 2.5, step: 0.05, default: 1, advanced: true },
      { key: "rocket_speed", label: "Rocket speed", type: "number", min: 0.3, max: 3, step: 0.05, default: 1, advanced: true },
      { key: "wind", label: "Wind around the tree", type: "number", min: -2, max: 2, step: 0.05, default: 0, advanced: true },
      { key: "sky", label: "Night sky brightness", type: "number", min: 0, max: 6, step: 0.1, default: 1, advanced: true },
      { key: "sky_color", label: "Night sky colour", type: "color", default: "#617cff", advanced: true },
    ],
    create(ctx) {
      const sim = new FireworksSim(ctx, 7 + 7919 * created++);
      let brightness = 1, sky = 1, skyColor: Rgb = [0.12, 0.2, 1];
      const colors = new ColorParams();
      return {
        step(dt, params: ParamValues) {
          const p = params as unknown as FireworkParams;
          brightness = p.brightness;
          sky = params.sky as number;
          skyColor = colors.get(params, "sky_color");
          sim.setCustom(colors.get(params, "color_a"), colors.get(params, "color_b"));
          sim.step(dt, p);
        },
        sample(out) {
          sim.sample(out, brightness, sky, skyColor);
        },
      };
    },
  },
];

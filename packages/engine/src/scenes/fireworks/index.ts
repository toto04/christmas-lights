// OWNER: S7. Fireworks.
import type { ParamValues, SceneDef } from "../../types.ts";
import { FireworksSim, type FireworkParams } from "./sim.ts";

let created = 0; // a different show every time the scene starts

export const fireworksScenes: SceneDef[] = [
  {
    id: "fireworks",
    name: "Fireworks",
    description: "Rockets climb the tree and burst into peonies, rings, willows and crackles, with a finale every minute.",
    params: [
      { key: "rate", label: "Rockets per second", type: "number", min: 0.2, max: 3, step: 0.05, default: 0.9 },
      { key: "burst_size", label: "Burst size", type: "number", min: 0.3, max: 1, step: 0.01, default: 0.65 },
      { key: "gravity", label: "Gravity", type: "number", min: 0, max: 3, step: 0.05, default: 1 },
      { key: "trail", label: "Trail length", type: "number", min: 0.05, max: 1, step: 0.01, default: 0.24, unit: "s" },
      { key: "finale", label: "Finale", type: "boolean", default: true },
      { key: "finale_every", label: "Finale every", type: "number", min: 30, max: 300, step: 5, default: 65, unit: "s", advanced: true },
      { key: "brightness", label: "Spark brightness", type: "number", min: 0.3, max: 2, step: 0.05, default: 1, advanced: true },
    ],
    create(ctx) {
      const sim = new FireworksSim(ctx, 7 + 7919 * created++);
      let brightness = 1;
      return {
        step(dt, params: ParamValues) {
          const p = params as unknown as FireworkParams;
          brightness = p.brightness;
          sim.step(dt, p);
        },
        sample(out) {
          sim.sample(out, brightness);
        },
      };
    },
  },
];

// OWNER: S5. Snowfall that settles on the LEDs, then thaws; see sim.ts for the physics-ish part.
import { hexToLinear } from "../../color/util.ts";
import type { ParamSpec, Rgb, SceneDef } from "../../types.ts";
import { SnowSim } from "./sim.ts";

const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });

const WARM: Rgb = [1.0, 0.45, 0.14];

export const snowfallScene: SceneDef = {
  id: "snowfall",
  name: "Snowfall",
  description: "Snow drifts through the tree on a swirling wind and settles on the LEDs in patches. Avalanches slip down, then a warm thaw creeps up from the base and it starts again.",
  params: [
    num("snowfall", "Snowfall", 0.2, 2.5, 1, 0.05),
    num("wind", "Wind", 0, 2, 0.7, 0.05),
    num("cycle_time", "Cycle time", 30, 600, 120, 5, { unit: "s" }),
    num("sparkle", "Sparkle", 0, 2, 1, 0.05),
    { key: "snow_color", label: "Snow colour", type: "color", default: "#cfe4ff" },
    { key: "tree_color", label: "Bare tree colour", type: "color", default: "#0e5a58" },
    num("fall_speed", "Fall speed", 0.3, 2, 1, 0.05, { advanced: true }),
  ],
  create(ctx) {
    const sim = new SnowSim(ctx);
    let snowHex = "", treeHex = "";
    let snowC: Rgb = [1, 1, 1], treeC: Rgb = [0, 0, 0];
    let sparkle = 1;
    return {
      step(dt, params) {
        sparkle = params.sparkle as number;
        const sh = params.snow_color as string, th = params.tree_color as string;
        if (sh !== snowHex) { snowHex = sh; snowC = hexToLinear(sh); }
        if (th !== treeHex) { treeHex = th; treeC = hexToLinear(th); }
        sim.step(dt, {
          snowfall: params.snowfall as number, wind: params.wind as number,
          cycle_time: params.cycle_time as number, fall_speed: params.fall_speed as number,
        });
      },
      sample(out) {
        const { snow, fresh, spark, wet, warm, glint, sparklePh } = sim;
        for (let i = 0; i < sim.n; i++) {
          const s = snow[i]!;
          const cover = s <= 0 ? 0 : Math.min(1, s / 0.7);
          const cv = cover * cover * (3 - 2 * cover);
          // slow, sparse twinkle on settled snow: two incommensurate sines, only their peaks show
          const ph = sparklePh[i]!;
          const a = 0.5 + 0.5 * Math.sin(ph), b = 0.5 + 0.5 * Math.sin(ph * 0.37 + i);
          const tw = a ** 18 * b ** 3 * sparkle;
          // bare tree breathes a little so even an empty tree is alive
          const bare = (1 - cv) * (0.85 + 0.3 * Math.sin(ph * 0.5));
          const level = cv * (0.8 + 0.4 * fresh[i]! + 0.9 * tw);
          const wm = Math.min(1, warm[i]! * 1.3); // melting snow turns amber
          const g = glint[i]! * 1.1 + spark[i]! * 1.3;
          const w = warm[i]! * 0.8;
          const wt = wet[i]! * 0.9;
          out[3 * i] = treeC[0] * bare + (snowC[0] + (WARM[0] - snowC[0]) * wm) * level + g * 0.8 + w * WARM[0] + wt * 0.15;
          out[3 * i + 1] = treeC[1] * bare + (snowC[1] + (WARM[1] * 1.3 - snowC[1]) * wm) * level + g * 0.92 + w * WARM[1] + wt * 0.5;
          out[3 * i + 2] = treeC[2] * bare + (snowC[2] + (WARM[2] * 1.5 - snowC[2]) * wm) * level + g + w * WARM[2] + wt * 0.9;
        }
      },
    };
  },
};

export const snowScenes: SceneDef[] = [snowfallScene];

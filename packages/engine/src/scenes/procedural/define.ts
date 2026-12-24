// OWNER: T02. Helper for stateless procedural scenes: f(x, y, z, t, params) → colour per LED.
import { hexToLinear } from "../../color/util.ts";
import type { ParamSpec, ParamValues, Rgb, Scene, SceneContext, SceneDef } from "../../types.ts";

/** Params after defaults are filled in and colour params converted to linear RGB. */
export type Resolved = Record<string, number | boolean | string | Rgb>;

export interface ProceduralDef {
  id: string;
  name: string;
  description?: string;
  params: ParamSpec[];
  /**
   * How fast the `t` given to color() runs. It is integrated over time, so moving a speed slider changes
   * the speed only; `speed * t` in color() would jump by hours' worth of phase on a long-running server.
   */
  rate(p: Resolved): number;
  /** Further clocks for things that move at their own speed, integrated in the same way: env.clocks. */
  clocks?(p: Resolved): number[];
  /** Write the linear RGB of one LED at (x, y, z) into out[o], out[o+1], out[o+2]. */
  color(x: number, y: number, z: number, t: number, p: Resolved, out: Float32Array, o: number, env: Env): void;
}

export interface Env {
  clocks: number[];
  /** Height of the lowest LED, and from there to the highest. */
  z0: number;
  height: number;
}

const HEX = /^#?[0-9a-f]{6}$/i;

/** Typed accessors for resolved params (the scene's own spec guarantees the types). */
export const num = (p: Resolved, k: string) => p[k] as number;
export const rgb = (p: Resolved, k: string) => p[k] as Rgb;

export function defineProcedural(def: ProceduralDef): SceneDef {
  const resolve = (raw: ParamValues): Resolved => {
    const out: Resolved = {};
    for (const spec of def.params) {
      const v = raw[spec.key];
      if (spec.type === "color") {
        out[spec.key] = hexToLinear(typeof v === "string" && HEX.test(v) ? v : spec.default);
      } else {
        out[spec.key] = v ?? spec.default;
      }
    }
    return out;
  };

  return {
    id: def.id,
    name: def.name,
    description: def.description,
    params: def.params,
    create(ctx: SceneContext): Scene {
      const pos = ctx.positions;
      let t = 0;
      let p = resolve({});
      const env: Env = { clocks: (def.clocks?.(p) ?? []).map(() => 0), z0: ctx.bounds.min[2], height: Math.max(1e-6, ctx.bounds.max[2] - ctx.bounds.min[2]) };
      return {
        step(dt, raw) {
          p = resolve(raw);
          t += dt * def.rate(p);
          def.clocks?.(p).forEach((rate, k) => { env.clocks[k]! += dt * rate; });
        },
        sample(out) {
          for (let i = 0; i < ctx.count; i++) {
            def.color(pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!, t, p, out, 3 * i, env);
          }
        },
      };
    },
  };
}

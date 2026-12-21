// OWNER: T01
import type { Coords, Inputs, OutputSettings, ParamValues, SceneDef, Vec3 } from "./types.ts";

export interface EngineState { sceneId: string; params: ParamValues; output: OutputSettings }

/**
 * Host-agnostic runner (used by the server; usable in the browser too).
 * - Fixed timestep: steps the scene at 1/simHz, accumulating real dt, max 5 catch-up steps per tick.
 * - Numeric params are smoothed toward their targets (time constant ~0.3 s); others switch instantly.
 * - setScene() disposes the old scene and creates the new one with its default params merged with the given ones.
 */
export class Engine {
  readonly scenes: SceneDef[];
  constructor(opts: { coords: Coords; scenes: SceneDef[]; output?: Partial<OutputSettings>; simHz?: number; initialScene?: string }) {
    throw new Error("TODO(T01)");
  }
  get state(): EngineState { throw new Error("TODO(T01)"); }
  setScene(id: string, params?: ParamValues): void { throw new Error("TODO(T01)"); }
  setParams(params: ParamValues): void { throw new Error("TODO(T01)"); }
  setOutput(o: Partial<OutputSettings>): void { throw new Error("TODO(T01)"); }
  setCoords(c: Coords): void { throw new Error("TODO(T01)"); }
  /** gravity/mic replace; a tap is queued until the next step. */
  input(i: { gravity?: Vec3; mic?: number; tap?: Vec3 }): void { throw new Error("TODO(T01)"); }
  /** Advance by real elapsed seconds and return the frame bytes (3N). The returned buffer is reused. */
  tick(realDt: number): Uint8Array { throw new Error("TODO(T01)"); }
  /** Calibration: bypass scene + output stage. LEDs with mask[i]=1 get (level,level,level), others 0. */
  renderMask(mask: Uint8Array, level: number): Uint8Array { throw new Error("TODO(T01)"); }
}

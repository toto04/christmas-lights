// OWNER: S4. Auto show: a scene that plays the other scenes in turn, with crossfades and drifting params.
import type { SceneDef } from "../../types.ts";

/** Returns [] or the auto-show scene(s) playing `pool`. The pool never contains the auto show itself. */
export function makeAutoShow(_pool: SceneDef[]): SceneDef[] {
  return [];
}

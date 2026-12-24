// Scene registry. Every group is already wired in: scene tasks only fill their own folder's array.
import type { SceneDef } from "../types.ts";
import { looks } from "./looks.ts";
import { makeAutoShow } from "./auto/index.ts";
import { badAppleScenes } from "./bad-apple/index.ts";
import { clipScenes } from "./clips/index.ts";
import { doomScenes } from "./doom/index.ts";
import { fireScene } from "./fire/index.ts";
import { smokeScene } from "./fire/smoke.ts";
import { fireworksScenes } from "./fireworks/index.ts";
import { liquidScenes } from "./liquid/index.ts";
import { proceduralScenes } from "./procedural/index.ts";
import { reactionScenes } from "./reaction/index.ts";
import { snowScenes } from "./snow/index.ts";
import { stormScenes } from "./storm/index.ts";

/** Everything the auto show may play. */
const pool: SceneDef[] = [
  fireScene, ...snowScenes, ...stormScenes, ...fireworksScenes, ...liquidScenes, ...reactionScenes, ...proceduralScenes,
];

/** The first scene is the default when nothing is saved: the auto show. Clips, Bad Apple and Doom stay out of it: they want a viewer in one spot, for minutes. */
export const scenes: SceneDef[] = [...makeAutoShow(pool), ...pool, smokeScene, ...clipScenes, ...badAppleScenes, ...doomScenes]
  .map((s) => (looks[s.id] ? { ...s, presets: looks[s.id] } : s));

// Scene registry. Add new scene modules here (one line each).
import type { SceneDef } from "../types.ts";
import { proceduralScenes } from "./procedural/index.ts";
import { smokeScene } from "./fire/smoke.ts";
import { fireScene } from "./fire/index.ts";

export const scenes: SceneDef[] = [...proceduralScenes, fireScene, smokeScene];

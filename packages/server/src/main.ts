// Entry point: load coords + saved state, create Engine, start HTTP/WS + render loop + WLED poll + HA bridge.
import { CLIPS_ID, Engine, SceneMemory, parseClip, parseCoords, sampleTree, scenes, setClipLoader, setClipOpener, setDoomLoader } from "@xmas/engine";
import type { Coords, OutputSettings, ParamValues, SavedScene, ServerState } from "@xmas/engine";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { ClipLibrary } from "./clips.ts";
import { config } from "./config.ts";
import { DdpSender } from "./ddp.ts";
import { startHaBridge } from "./ha.ts";
import { startWledPoll } from "./wled.ts";

interface SavedState {
  sceneId?: string;
  params?: ParamValues; // of that scene
  scenes?: Record<string, SavedScene>; // every scene as it was last seen
  favourites?: string[]; // ids of presets
  shared?: ParamValues; // parameters that all scenes share: where the viewer is
  output?: Partial<OutputSettings>;
  streaming?: boolean;
  clipParams?: ParamValues; // only in files from before `scenes`
}

async function readJson(path: string): Promise<unknown | null> {
  const f = Bun.file(path);
  return (await f.exists()) ? f.json() : null;
}

/** Through a temporary file, so that a power cut leaves the old one or the new one, never half. One write at a time per file. */
const writes = new Map<string, Promise<unknown>>();
function writeJson(path: string, data: unknown) {
  const text = JSON.stringify(data, null, 2);
  const next = (writes.get(path) ?? Promise.resolve())
    .then(() => Bun.write(`${path}.tmp`, text)).then(() => rename(`${path}.tmp`, path))
    .catch((e) => console.error("could not save", path, e));
  writes.set(path, next);
}

await mkdir(config.dataDir, { recursive: true });
let coords: Coords;
try {
  const raw = await readJson(join(config.dataDir, "coords.json"));
  coords = raw ? parseCoords(raw) : sampleTree(config.strands);
  if (!raw) console.log("no data/coords.json: using synthetic sample tree");
} catch (e) {
  console.error("bad coords.json, using sample tree:", e);
  coords = sampleTree(config.strands);
}

// Bad Apple: decoded only while that scene is on (~20 MB), from the file scripts/bad-apple.ts writes.
const clipPath = join(config.dataDir, "bad-apple.xmv.gz");
setClipLoader(() => {
  if (!existsSync(clipPath)) return null;
  const clip = parseClip(Bun.gunzipSync(readFileSync(clipPath)));
  // the song, if the converter found one; browsers play it from /api/audio/bad-apple in step with the scene
  if (existsSync(join(config.dataDir, "bad-apple.m4a"))) clip.audio = "bad-apple";
  return clip;
});

// Doom: the engine and its WAD, from scripts/doom/build.ts.
const doomFile = (name: string) => join(config.dataDir, name);
setDoomLoader(() => existsSync(doomFile("doom.wasm")) && existsSync(doomFile("doom1.wad"))
  ? { wasm: readFileSync(doomFile("doom.wasm")), wad: readFileSync(doomFile("doom1.wad")) } : null);

// Clips: videos uploaded from the portal.
const clips = new ClipLibrary(join(config.dataDir, "clips"));
setClipOpener((id) => clips.open(id));

const statePath = join(config.dataDir, "state.json");
const saved = ((await readJson(statePath).catch(() => null)) ?? {}) as SavedState;

const presetsPath = join(config.dataDir, "presets.json");
const presets = await readJson(presetsPath).catch(async (e) => {
  console.error("presets.json is unreadable: kept as presets.json.bad", e);
  await rename(presetsPath, `${presetsPath}.bad`);
  return null;
});
const memory = new SceneMemory(scenes, { scenes: saved.scenes, shared: saved.shared, presets, favourites: saved.favourites });
if (!saved.scenes) {
  if (saved.clipParams) memory.remember(CLIPS_ID, saved.clipParams);
  if (scenes.some((s) => s.id === saved.sceneId)) memory.remember(saved.sceneId!, saved.params ?? {});
}

const engine = new Engine({ coords, scenes, output: saved.output, initialScene: saved.sceneId });
engine.setScene(engine.state.sceneId, memory.recall(engine.state.sceneId));

let persistTimer: ReturnType<typeof setTimeout> | undefined;
const persist = (s: ServerState) => {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const out: SavedState = { sceneId: s.sceneId, params: s.params, scenes: memory.savedScenes(), favourites: memory.savedFavourites(), shared: memory.savedShared(), output: s.output, streaming: s.streaming };
    writeJson(statePath, out);
  }, 500);
};

const ddp = config.wledHost ? new DdpSender(config.wledHost) : null;
const app = createApp({
  engine, coords, ddp,
  httpPort: config.httpPort, fps: config.fps, dataDir: config.dataDir, webDist: config.webDist,
  streaming: saved.streaming ?? true,
  clips, memory,
  onPersist: persist,
  onPresets: (p) => writeJson(presetsPath, p),
});

if (config.wledHost) startWledPoll(config.wledHost, app.setWled);

if (config.mqttUrl) {
  try {
    startHaBridge(app.controller, { url: config.mqttUrl, username: config.mqttUser, password: config.mqttPass });
  } catch (e) {
    console.error("HA bridge failed to start:", e);
  }
}
console.log(`server on :${app.port}, ${coords.led_count} LEDs, wled=${config.wledHost || "none"}`);

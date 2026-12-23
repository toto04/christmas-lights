// Entry point: load coords + saved state, create Engine, start HTTP/WS + render loop + WLED poll + HA bridge.
import { Engine, parseClip, parseCoords, sampleTree, scenes, setClipLoader, setClipOpener, setDoomLoader } from "@xmas/engine";
import type { Coords, OutputSettings, ParamValues, ServerState } from "@xmas/engine";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { ClipLibrary } from "./clips.ts";
import { config } from "./config.ts";
import { DdpSender } from "./ddp.ts";
import { startHaBridge } from "./ha.ts";
import { startWledPoll } from "./wled.ts";

interface SavedState { sceneId?: string; params?: ParamValues; output?: Partial<OutputSettings>; streaming?: boolean; clipParams?: ParamValues }

async function readJson(path: string): Promise<unknown | null> {
  const f = Bun.file(path);
  return (await f.exists()) ? f.json() : null;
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

const engine = new Engine({ coords, scenes, output: saved.output, initialScene: saved.sceneId });
if (saved.sceneId && saved.params) {
  try { engine.setScene(saved.sceneId, saved.params); } catch (e) { console.error("restore scene", e); }
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
const persist = (s: ServerState, clipParams: ParamValues) => {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const out: SavedState = { sceneId: s.sceneId, params: s.params, output: s.output, streaming: s.streaming, clipParams };
    Bun.write(statePath, JSON.stringify(out, null, 2)).catch((e) => console.error("save state", e));
  }, 500);
};

const ddp = config.wledHost ? new DdpSender(config.wledHost) : null;
const app = createApp({
  engine, coords, ddp,
  httpPort: config.httpPort, fps: config.fps, dataDir: config.dataDir, webDist: config.webDist,
  streaming: saved.streaming ?? true,
  clips, clipParams: saved.clipParams,
  onPersist: persist,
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

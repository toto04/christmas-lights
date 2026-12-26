// SHARED CONTRACT: WebSocket protocol between server (/ws) and browsers.
// Text messages are JSON of the types below. Binary messages server→client are
// preview frames: Uint8Array of length 3 * led_count, the exact RGB bytes sent to WLED.
// (Bytes are linear PWM: the preview must convert linear→sRGB for display.)
// A client that asked for them with { type: "picture" } also gets the scene's flat pictures (encodePicture).

import type { Preset } from "./presets.ts";
import type { Coords, OutputSettings, ParamValues, SceneInfo, SceneMedia, ScenePicture, Vec3 } from "./types.ts";

export interface PlugState {
  on: boolean;
  watts: number | null; // drawn from the mains
}

export interface ServerState {
  mode: "show" | "calibration";
  streaming: boolean; // the lights' switch. false = the server sends nothing, and WLED is dark without it
  sceneId: string;
  params: ParamValues; // current (target) params of the active scene
  preset: string | null; // id of the preset the params started from (they may have moved since); null = the scene's defaults
  output: OutputSettings;
  wled: { reachable: boolean };
  plug?: PlugState; // the smart plug of the LED supply, once Home Assistant has told
}

/** A video in the clip library (data/clips/<id>/). */
export interface ClipInfo {
  id: string;
  name: string;
  status: "uploading" | "queued" | "converting" | "ready" | "failed";
  /** 0..1 while uploading or converting. */
  progress: number;
  /** Why it failed. */
  error?: string;
  /** Known once ready. */
  duration?: number; // seconds
  bytes?: number; // on disk
  audio?: boolean;
}

export type ServerMsg =
  | { type: "hello"; coords: Coords; scenes: SceneInfo[]; state: ServerState }
  | { type: "state"; state: ServerState }
  | { type: "coords"; coords: Coords } // after a new calibration is saved
  | { type: "cal.shown"; frame: number } // pattern `frame` is now on the tree (DDP sent)
  | { type: "media"; media: SceneMedia | null } // soundtrack playhead: on connect, on change, then every 0.5 s while one is on
  | { type: "clips"; clips: ClipInfo[] } // the whole library, newest first: on connect and on change
  | { type: "presets"; presets: Preset[]; favourites: string[] } // of every scene: on connect and on change. Favourites: ids of presets, or defaultId(scene)
  | { type: "error"; message: string };

export type ClientMsg =
  | { type: "setScene"; id: string } // fresh scene, with the params it had when it was last on
  | { type: "playClip"; id: string } // the clips scene from the start with this clip, keeping the view it last had
  | { type: "restartScene" } // the active scene from the start, keeping its current params (Bad Apple: song from 0)
  | { type: "setParams"; params: ParamValues; preset?: string | null } // partial, merged. With preset: says which one they started from (undo)
  | { type: "applyPreset"; id: string | null } // a preset or defaultId(scene): also switches to its scene; null = the active scene's defaults. Leaves the clip alone.
  | { type: "savePreset"; sceneId: string; name: string; params?: ParamValues; favourite?: boolean } // without params: the active scene as it is now. A name the scene already has is overwritten.
  | { type: "renamePreset"; id: string; name: string }
  | { type: "deletePreset"; id: string }
  | { type: "setFavourite"; id: string; on: boolean } // Home Assistant lists only these
  | { type: "setStreaming"; on: boolean } // the lights' switch
  | { type: "setOutput"; output: Partial<OutputSettings> }
  | { type: "picture"; on: boolean } // send this client the flat picture of projected scenes, next to the preview frames
  | { type: "input"; gravity?: Vec3; mic?: number; tap?: Vec3 } // stretch
  // Calibration (see calibration/patterns.ts for the frame sequence)
  | { type: "cal.start"; level: number } // enter calibration mode, all LEDs off; level 0..255 for lit LEDs
  | { type: "cal.show"; frame: number } // light frame index of calSequence(led_count); server replies cal.shown
  | { type: "cal.run"; level: number } // calibration on the move: the colour code of calibration/live-code.ts, over and over
  | { type: "cal.light"; leds: number[] } // light only these LEDs (manual touch-up, stretch)
  | { type: "cal.stop" }; // back to show mode

// HTTP API (server):
//   GET  /api/coords        -> Coords
//   PUT  /api/coords        <- Coords (validated, saved as data/coords.json + data/coords-history/<iso>.json, broadcast)
//   POST /api/cal-log       <- recording of a calibration walk (calibration/live-log.ts), saved under data/cal-logs/
//   GET  /api/coords.csv    -> GIFT CSV "x,y,z" per line
//   GET  /api/state         -> ServerState
//   POST /api/scene         <- { id, preset? }: preset is a name; "Default" for the scene's defaults, without it the scene is as it was
//   POST /api/power         <- { on }: the lights' switch
//   GET  /api/audio/<name>  -> the soundtrack named by SceneMedia.audio (range requests)
//   GET  /api/clips         -> ClipInfo[]
//   POST /api/clips         <- { name, size }: starts an upload -> ClipInfo
//   PUT  /api/clips/<id>?offset=<n>  <- the file's bytes from n on, in order, up to 8 MB a request. After the last one the server converts it.
//   DELETE /api/clips/<id>  -> cancels or removes it
//   GET  /ws                -> WebSocket
//   everything else         -> static files from packages/web/dist

const PICTURE_MAGIC = 0x54434950; // "PICT"
const PICTURE_HEADER = 12;

/** "PICT", u16 width, u16 height, f32 aspect (little-endian), then the RGB bytes. */
export function encodePicture(p: ScenePicture): Uint8Array {
  const out = new Uint8Array(PICTURE_HEADER + p.rgb.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, PICTURE_MAGIC, true);
  dv.setUint16(4, p.width, true);
  dv.setUint16(6, p.height, true);
  dv.setFloat32(8, p.aspect, true);
  out.set(p.rgb, PICTURE_HEADER);
  return out;
}

/** null: not a picture, so a preview frame. */
export function decodePicture(b: Uint8Array): ScenePicture | null {
  if (b.length < PICTURE_HEADER) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const width = dv.getUint16(4, true), height = dv.getUint16(6, true);
  if (dv.getUint32(0, true) !== PICTURE_MAGIC || b.length !== PICTURE_HEADER + 3 * width * height) return null;
  return { width, height, aspect: dv.getFloat32(8, true), rgb: b.subarray(PICTURE_HEADER) };
}

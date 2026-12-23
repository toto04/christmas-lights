// SHARED CONTRACT: WebSocket protocol between server (/ws) and browsers.
// Text messages are JSON of the types below. Binary messages server→client are
// preview frames: Uint8Array of length 3 * led_count, the exact RGB bytes sent to WLED.
// (Bytes are linear PWM: the preview must convert linear→sRGB for display.)

import type { Coords, OutputSettings, ParamValues, SceneInfo, SceneMedia, Vec3 } from "./types.ts";

export interface ServerState {
  mode: "show" | "calibration";
  streaming: boolean; // false = server sends nothing, WLED falls back to its own effects
  sceneId: string;
  params: ParamValues; // current (target) params of the active scene
  output: OutputSettings;
  wled: { reachable: boolean; on: boolean | null };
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
  | { type: "error"; message: string };

export type ClientMsg =
  | { type: "setScene"; id: string } // fresh scene with its default params
  | { type: "playClip"; id: string } // the clips scene from the start with this clip, keeping the view it last had
  | { type: "restartScene" } // the active scene from the start, keeping its current params (Bad Apple: song from 0)
  | { type: "setParams"; params: ParamValues } // partial, merged
  | { type: "setStreaming"; on: boolean }
  | { type: "setOutput"; output: Partial<OutputSettings> }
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
//   POST /api/scene         <- { id }
//   POST /api/streaming     <- { on }
//   GET  /api/audio/<name>  -> the soundtrack named by SceneMedia.audio (range requests)
//   GET  /api/clips         -> ClipInfo[]
//   POST /api/clips         <- { name, size }: starts an upload -> ClipInfo
//   PUT  /api/clips/<id>?offset=<n>  <- the file's bytes from n on, in order, up to 8 MB a request. After the last one the server converts it.
//   DELETE /api/clips/<id>  -> cancels or removes it
//   GET  /ws                -> WebSocket
//   everything else         -> static files from packages/web/dist

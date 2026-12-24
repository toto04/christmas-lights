// SHARED CONTRACT. Do not change without updating every task that uses it.
// Coordinate convention (GIFT-like): x, y in [-1, 1], z up from 0 at the base, same scale as x/y.

export type Vec3 = [number, number, number];
/** Linear-light RGB, 0..1 nominal, may exceed 1 (HDR). */
export type Rgb = [number, number, number];

// ---------- Coordinates file (data/coords.json) ----------

export interface Led {
  i: number; // global index 0..N-1, as WLED sees it (strands concatenated)
  x: number;
  y: number;
  z: number;
  confidence: number; // 0..1
  interpolated: boolean;
}

export interface Coords {
  version: 1;
  created: string; // ISO date
  led_count: number;
  convention: "gift-normalized";
  /** Lengths of the physical strands, in index order. Sum = led_count. Never interpolate across a strand boundary. */
  strands: number[];
  leds: Led[]; // sorted by i, length led_count
}

// ---------- Scene parameters (portal UI is generated from these) ----------

interface ParamBase {
  key: string;
  label: string;
  advanced?: boolean; // hidden behind an "advanced" toggle in the UI
  shared?: boolean; // one value for all the scenes that have it (where the viewer is). Not part of presets.
}
export type ParamSpec =
  | (ParamBase & { type: "number"; min: number; max: number; step?: number; default: number; unit?: string })
  | (ParamBase & { type: "boolean"; default: boolean })
  | (ParamBase & { type: "color"; default: string }) // sRGB hex "#rrggbb"; convert with hexToLinear()
  | (ParamBase & { type: "select"; options: string[]; default: string })
  | (ParamBase & { type: "clip"; default: string }); // id in the clip library; picked there, not in the parameter list

export type ParamValue = number | boolean | string;
export type ParamValues = Record<string, ParamValue>;

// ---------- Interactive inputs (stretch goal; scenes may ignore) ----------

export interface Inputs {
  /** Unit "down" vector in tree space from phone tilt. Default [0, 0, -1]. */
  gravity: Vec3;
  /** Mic loudness 0..1 (blow on the fire). */
  mic: number;
  /** Taps raycast into tree space since the last step. Consumed (cleared) by the engine after each step. */
  taps: Vec3[];
}

// ---------- Scenes ----------

export interface SceneContext {
  /** LED positions, interleaved xyz, length 3 * count. Fixed for the scene's lifetime. */
  positions: Float32Array;
  count: number;
  bounds: { min: Vec3; max: Vec3 };
  strands: number[];
}

/** A soundtrack the browser plays in step with the scene. */
export interface SceneMedia {
  /** Name of the soundtrack, served at /api/audio/<audio>: data/<audio>.m4a, or clip-<id> for one in the clip library. */
  audio: string;
  /** Playhead in seconds, and how fast it advances per real second. */
  time: number;
  rate: number;
  /** false in gaps (e.g. the pause before a loop): the browser pauses. */
  playing: boolean;
}

/** The flat picture behind a projected scene, for people to compare the tree with. */
export interface ScenePicture {
  width: number;
  height: number;
  /** Shape it is meant to be seen in, width / height: Doom's pixels aren't square. */
  aspect: number;
  /** sRGB bytes, 3 · width · height, from the top left. Reused by the next call. */
  rgb: Uint8Array;
}

export interface Scene {
  /** Advance by a fixed dt (seconds). Numeric params arrive already smoothed. */
  step(dt: number, params: ParamValues, inputs: Inputs): void;
  /** Write linear RGB (may be HDR) for every LED into out (interleaved rgb, length 3 * count). */
  sample(out: Float32Array): void;
  /** Optional soundtrack and where it is now. */
  media?(): SceneMedia | null;
  /** Optional flat picture, as last sampled. Only called while somebody is looking at it. */
  picture?(): ScenePicture | null;
  dispose?(): void;
}

export interface SceneDef {
  id: string; // kebab-case, stable (used by HA + presets)
  name: string;
  description?: string;
  params: ParamSpec[];
  /** Looks it comes with: name → what differs from the defaults (see scenes/looks.ts). */
  presets?: Record<string, ParamValues>;
  /** Its scenes have a picture(), projected with the parameters of scenes/projection.ts. */
  projected?: boolean;
  create(ctx: SceneContext): Scene;
}

/** Serializable subset of SceneDef sent to browsers. */
export type SceneInfo = Omit<SceneDef, "create" | "presets">;

// ---------- Output stage ----------

export interface OutputSettings {
  brightness: number; // 0..1 global multiplier
  exposure: number; // multiplier applied before tone mapping
  toneMap: "none" | "reinhard" | "aces";
  whiteBalance: Rgb; // per-channel gain
  maxCurrentA: number; // budget for the whole tree; frame is scaled down if the estimate exceeds it
  mAPerChannel: number; // ~20 mA per channel at full PWM for WS2812B
  dither: boolean; // temporal dithering
}

export const DEFAULT_OUTPUT: OutputSettings = {
  brightness: 0.6,
  exposure: 1,
  toneMap: "reinhard",
  whiteBalance: [1, 1, 1],
  maxCurrentA: 15,
  mAPerChannel: 20,
  dither: true,
};

export const DEFAULT_STRANDS = [200, 200, 200, 200];

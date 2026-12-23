// Plays a video from the clip library, in colour, projection-mapped to read from one viewpoint. The server converts
// uploads (packages/server/src/clips.ts) and hands the scene an opened clip that reads frames from disk one at a time.

import { srgbToLinear } from "../../color/util.ts";
import type { SceneDef } from "../../types.ts";
import { ColourSampler, type Picture, PictureOut, Projection, newPicture, num, viewOf, viewParams } from "../projection.ts";

export const CLIPS_ID = "clips";

/** An open video: small frames of 8-bit sRGB. */
export interface ClipVideo {
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** SceneMedia.audio of its soundtrack, if it has one. */
  audio?: string;
  /** Read frame k (0 ≤ k < frames) into out (3 · width · height bytes, RGB, from the top left). */
  read(k: number, out: Uint8Array): void;
  close(): void;
}

let opener: ((id: string) => ClipVideo | null) | null = null;

/** The host registers how to open a clip by its library id. */
export function setClipOpener(open: ((id: string) => ClipVideo | null) | null): void {
  opener = open;
}

/** Shown when there is no clip: colour bars, handy for setting up the view. */
function testCard(): ClipVideo {
  const width = 64, height = 48;
  const bars = [[255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0], [255, 0, 255], [255, 0, 0], [0, 0, 255]];
  return {
    width, height, fps: 1, frames: 1,
    read(_k, out) {
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        // the bars share the middle of the picture, which is all a tree shows of it
        const bar = bars[Math.min(6, Math.max(0, Math.floor(((x + 0.5) / width - 0.2) / 0.6 * 7)))]!;
        out.set(bar, 3 * (y * width + x));
      }
    },
    close() {},
  };
}

/** Seconds of darkness before a clip starts over. */
const LOOP_GAP = 1;
/** Luminance that contrast leaves alone. */
const PIVOT = 0.2;
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => srgbToLinear(v / 255));

export const clipsScene: SceneDef = {
  id: CLIPS_ID,
  name: "Clips",
  description:
    "Plays your videos on the tree. Upload and pick them under Clips; set the direction you're watching from (0° = +x, where calibration started). " +
    "The portal plays the sound in sync (🔊 button, top left).",
  projected: true,
  params: [
    { key: "clip", label: "Clip", type: "clip", default: "" },
    ...viewParams(),
    num("boost", "Boost", 0.2, 4, 1, 0.05),
    num("saturation", "Saturation", 0, 3, 1.3, 0.05),
    num("contrast", "Contrast", 0.5, 2.5, 1.2, 0.05),
    num("speed", "Playback speed", 0.25, 2, 1, 0.05, { advanced: true }),
  ],
  create(ctx) {
    let id: string | undefined;
    let clip!: ClipVideo, proj!: Projection, screen!: ColourSampler, flat!: PictureOut;
    let bytes!: Uint8Array;
    // the two frames either side of the playhead
    let a!: Picture, b!: Picture, aK = -1, bK = -1;
    let t = 0;
    let boost = 1, saturation = 1, contrast = 1, speed = 1;

    const open = (next: string) => {
      const c = (next && opener?.(next)) || testCard();
      clip?.close();
      id = next; clip = c; t = 0; aK = bK = -1;
      proj = new Projection(ctx, c.width, c.height);
      screen = new ColourSampler(proj, c.width, c.height);
      flat = new PictureOut(c.width, c.height);
      bytes = new Uint8Array(3 * c.width * c.height);
      a = newPicture(c.width, c.height);
      b = newPicture(c.width, c.height);
    };
    const load = (k: number, into: Picture) => {
      clip.read(k, bytes);
      for (let ch = 0; ch < 3; ch++) {
        const plane = into[ch]!;
        for (let i = 0, p = ch; i < plane.length; i++, p += 3) plane[i] = LINEAR[bytes[p]!]!;
      }
    };
    const duration = () => clip.frames / clip.fps;

    return {
      step(dt, params) {
        if (params.clip !== id) open(params.clip as string);
        else t += dt * speed;
        proj.update(viewOf(params));
        boost = params.boost as number;
        saturation = params.saturation as number;
        contrast = params.contrast as number;
        speed = params.speed as number;
        if (clip.frames === 1) t = 0; // a still
        else if (t >= duration() + LOOP_GAP) t = 0;
      },
      sample(out) {
        if (!clip || t >= duration()) { out.fill(0); return; }
        const f = Math.min(clip.frames - 1, t * clip.fps);
        const k0 = Math.floor(f), k1 = Math.min(clip.frames - 1, k0 + 1);
        if (aK !== k0) {
          if (bK === k0) { [a, b] = [b, a]; bK = aK; aK = k0; }
          else { load(k0, a); aK = k0; }
        }
        if (bK !== k1) { load(k1, b); bK = k1; }
        screen.read(a, b, f - k0);
        screen.grade(out, { gain: 1, boost, saturation, contrast, pivot: PIVOT });
      },
      picture: () => (!clip ? null : t >= duration() || aK < 0 ? flat.black() : flat.write(a)),
      media: () => (clip?.audio ? { audio: clip.audio, time: Math.min(t, duration()), rate: speed, playing: t < duration() } : null),
      dispose() { clip?.close(); },
    };
  },
};

export const clipScenes: SceneDef[] = [clipsScene];

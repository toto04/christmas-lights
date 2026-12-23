// Projection mapping: plays a black-and-white clip (Bad Apple!!) so that it reads as a flat picture from one viewpoint.
//
// The projection itself is in ../projection.ts.
// The clip comes from data/bad-apple.xmv.gz (scripts/bad-apple.ts makes it); without it a placeholder plays.

import { hexToLinear } from "../../color/util.ts";
import type { Rgb, SceneDef } from "../../types.ts";
import { BoxSampler, Projection, num } from "../projection.ts";
import { type Clip, loadClip } from "./clip.ts";

export { encodeClip, parseClip, placeholderClip, setClipLoader, type Clip } from "./clip.ts";

/** Seconds of darkness between the end of the clip and the restart. */
const LOOP_GAP = 2;

export const badAppleScene: SceneDef = {
  id: "bad-apple",
  name: "Bad Apple",
  description:
    "Projection mapping: the Bad Apple!! shadow-art video, drawn so it reads as a flat picture from one spot. " +
    "Set the direction you're watching from (0° = +x, where calibration started). Run scripts/bad-apple.ts once to install the video; until then a placeholder apple bounces. " +
    "The portal plays the song in sync (🔊 button, top left).",
  params: [
    num("azimuth", "View from", 0, 360, 45, 1, { unit: "°" }),
    num("elevation", "View height", -20, 60, 10, 1, { unit: "°" }),
    num("zoom", "Zoom", 0.5, 2, 1, 0.05),
    num("far_side", "Far side", 0, 1, 1, 0.05),
    { key: "invert", label: "Invert", type: "boolean", default: false },
    { key: "light_color", label: "Light colour", type: "color", default: "#fff2e0" },
    num("distance", "Viewing distance", 1.5, 20, 4.8, 0.1, { advanced: true }),
    num("lift", "Picture height", -0.5, 0.5, 0, 0.01, { advanced: true }),
    num("speed", "Playback speed", 0.25, 2, 1, 0.05, { advanced: true }),
    { key: "dark_color", label: "Dark colour", type: "color", default: "#000000", advanced: true },
  ],
  create(ctx) {
    const clip: Clip = loadClip();
    const size = clip.width * clip.height;
    const proj = new Projection(ctx, clip.width, clip.height);
    const box = new BoxSampler(clip.width, clip.height);
    // the two frames either side of the playhead; the old "next" becomes "this" as playback walks forward
    let fa = new Float32Array(size), fb = new Float32Array(size), faK = -1, fbK = -1;
    const mix = new Float32Array(size);
    let t = 0; // clip time, seconds
    const duration = clip.frames / clip.fps;
    let invert = false;
    let speed = 1;
    let lightHex = "", darkHex = "";
    let light: Rgb = [1, 1, 1], dark: Rgb = [0, 0, 0];
    let dirty = true; // picture changed since the last sample

    return {
      step(dt, params) {
        proj.update({
          az: params.azimuth as number, el: params.elevation as number, dist: params.distance as number,
          zoom: params.zoom as number, lift: params.lift as number, far: params.far_side as number,
        });
        invert = params.invert as boolean;
        const lh = params.light_color as string, dh = params.dark_color as string;
        if (lh !== lightHex) { lightHex = lh; light = hexToLinear(lh); }
        if (dh !== darkHex) { darkHex = dh; dark = hexToLinear(dh); }
        speed = params.speed as number;
        t += dt * speed;
        if (t >= duration + LOOP_GAP) { t = 0; faK = fbK = -1; }
        dirty = true;
      },
      sample(out) {
        if (dirty) {
          dirty = false;
          if (t >= duration) mix.fill(0); // dark gap before the loop
          else {
            // blend neighbouring frames: the clip runs at 30 fps, the tree at 50–60
            const f = Math.min(clip.frames - 1, t * clip.fps);
            const k0 = Math.floor(f), k1 = Math.min(clip.frames - 1, k0 + 1), a = f - k0;
            if (faK !== k0) {
              if (fbK === k0) { const b = fa; fa = fb; fb = b; fbK = faK; faK = k0; }
              else { clip.render(k0, fa); faK = k0; }
            }
            if (fbK !== k1) { clip.render(k1, fb); fbK = k1; }
            for (let i = 0; i < size; i++) {
              const v = fa[i]! + (fb[i]! - fa[i]!) * a;
              mix[i] = invert ? 1 - v : v;
            }
          }
          box.build(mix);
        }
        const { px, py, weight, radius } = proj;
        for (let i = 0; i < proj.n; i++) {
          const v = weight[i]! > 0 ? box.box(px[i]!, py[i]!, radius) * weight[i]! : 0;
          const d = weight[i]!;
          out[3 * i] = dark[0] * d + (light[0] - dark[0]) * v;
          out[3 * i + 1] = dark[1] * d + (light[1] - dark[1]) * v;
          out[3 * i + 2] = dark[2] * d + (light[2] - dark[2]) * v;
        }
      },
      media: () => (clip.audio ? { audio: clip.audio, time: Math.min(t, duration), rate: speed, playing: t < duration } : null),
    };
  },
};

export const badAppleScenes: SceneDef[] = [badAppleScene];

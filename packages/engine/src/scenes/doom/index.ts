// Doom, the real one: the original engine compiled to WebAssembly plays the demos recorded in its WAD (nobody holds
// a controller), and the tree shows its screen, projection-mapped to read from one viewpoint like Bad Apple.
//
// Doom draws for a dark room and a 320×200 CRT. Here a few hundred LEDs share the picture, so what survives is colour and
// motion: an automatic exposure keeps dark corridors visible (slowly, so that muzzle flashes and the red of a hit still
// jump out), and saturation and contrast are pushed.
//
// Neither the engine (GPL) nor the WAD is in the repo: scripts/doom/build.ts puts both in data/. Without them the tree
// glows a slow red.

import { srgbToLinear } from "../../color/util.ts";
import type { SceneDef } from "../../types.ts";
import { ColourSampler, type Picture, PictureOut, Projection, luma, newPicture, num, viewOf, viewParams } from "../projection.ts";
import { DOOM_H, DOOM_HZ, DOOM_W, Doom, loadDoom } from "./wasm.ts";

/** Pictures are averaged down to this on arrival: still finer than the LEDs. */
const W = DOOM_W / 2, H = DOOM_H / 2;
/** Doom's 320×200 filled a 4:3 screen, so its pixels are taller than wide. The projection works in square ones. */
const SCREEN_H = (W * 3) / 4;
const LINEAR = Float32Array.from({ length: 256 }, (_, v) => srgbToLinear(v / 255));

/** Automatic exposure: mean luminance over the LEDs it aims for, its limits, and how slowly it follows (seconds). */
const TARGET = 0.3, GAIN_MIN = 0.7, GAIN_MAX = 25, ADAPT = 1.5;

/** 320×200 BGRx → 160×100, averaged in linear light. */
function shrink(src: Uint8Array, out: Picture): void {
  for (let ch = 0; ch < 3; ch++) {
    const plane = out[ch]!, o = 2 - ch;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (2 * y * DOOM_W + 2 * x) * 4 + o, q = p + DOOM_W * 4;
        plane[y * W + x] = (LINEAR[src[p]!]! + LINEAR[src[p + 4]!]! + LINEAR[src[q]!]! + LINEAR[src[q + 4]!]!) / 4;
      }
    }
  }
}

export const doomScene: SceneDef = {
  id: "doom",
  name: "Doom",
  description:
    "Yes, it runs Doom: the original engine plays its own demos on the server, and the tree is the screen. " +
    "Set the direction you're watching from (0° = +x, where calibration started). Run scripts/doom/build.ts once to install the game; until then the tree just glows red.",
  projected: true,
  params: [
    ...viewParams(1.1),
    num("boost", "Boost", 0.2, 4, 1, 0.05),
    num("saturation", "Saturation", 0, 3, 1.5, 0.05),
    num("contrast", "Contrast", 0.5, 2.5, 1.4, 0.05),
    num("speed", "Game speed", 0.25, 3, 1, 0.05, { advanced: true }),
  ],
  create(ctx) {
    const files = loadDoom();
    const n = ctx.count;
    if (!files) {
      let t = 0;
      return {
        step(dt) { t += dt; },
        sample(out) {
          const v = 0.15 + 0.1 * Math.sin(t * 1.5);
          for (let i = 0; i < n; i++) { out[3 * i] = v; out[3 * i + 1] = out[3 * i + 2] = 0; }
        },
      };
    }

    const queue: Picture[] = [], spare: Picture[] = [];
    const doom = new Doom(files, (bgrx) => {
      const p = spare.pop() ?? newPicture(W, H);
      shrink(bgrx, p);
      queue.push(p);
    });
    /** The next picture. The melt between screens queues a second's worth at once; the game waits until it has been shown. */
    const next = (): Picture => {
      while (!queue.length) doom.tick();
      return queue.shift()!;
    };

    const proj = new Projection(ctx, W, SCREEN_H);
    const screen = new ColourSampler(proj, W, H, H / SCREEN_H);
    const flat = new PictureOut(W, H, W / SCREEN_H);
    let from = next(), to = next();
    let phase = 0; // 0..1 between the two pictures
    let gain = 0; // 0: not adapted yet
    let since = 0; // seconds since the last sample
    let boost = 1, saturation = 1, contrast = 1;

    return {
      step(dt, params) {
        proj.update(viewOf(params));
        boost = params.boost as number;
        saturation = params.saturation as number;
        contrast = params.contrast as number;
        since += dt;
        phase += dt * DOOM_HZ * (params.speed as number);
        while (phase >= 1) {
          phase--;
          spare.push(from);
          from = to;
          to = next();
        }
      },
      sample(out) {
        screen.read(from, to, phase);
        const { rgb } = screen;
        let sum = 0;
        for (let i = 0; i < n; i++) sum += luma(rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!);
        const want = Math.min(GAIN_MAX, Math.max(GAIN_MIN, TARGET / (sum / Math.max(1, n) + 1e-6)));
        gain = gain ? gain * Math.pow(want / gain, 1 - Math.exp(-since / ADAPT)) : want;
        since = 0;
        screen.grade(out, { gain, boost, saturation, contrast, pivot: TARGET });
      },
      picture: () => flat.write(phase < 0.5 ? from : to),
    };
  },
};

export const doomScenes: SceneDef[] = [doomScene];

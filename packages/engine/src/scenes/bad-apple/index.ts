// Projection mapping: plays a black-and-white clip (Bad Apple!!) so that it reads as a flat picture from one viewpoint.
//
// Every LED is projected through a pinhole at the viewer's eye onto the picture plane, and the clip is
// sampled there with a box the size of one LED's share of the picture (a summed-area table, so edges
// antialias instead of flickering). LEDs on the far side of the trunk land in the same picture, seen through
// the branches, so they add resolution from the front; "Far side" dims them for viewers standing elsewhere.
//
// Azimuth 0° is the +x axis, which the calibration points at the first camera it registered.
// The clip comes from data/bad-apple.xmv.gz (scripts/bad-apple.ts makes it); without it a placeholder plays.

import { hexToLinear } from "../../color/util.ts";
import type { ParamSpec, Rgb, SceneContext, SceneDef } from "../../types.ts";
import { type Clip, loadClip } from "./clip.ts";

export { encodeClip, parseClip, placeholderClip, setClipLoader, type Clip } from "./clip.ts";

const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });

/** Seconds of darkness between the end of the clip and the restart. */
const LOOP_GAP = 2;
/** Picture fit uses these quantiles of the projected LEDs, so a few stray calibration points don't shrink it. */
const FIT_LO = 0.02, FIT_HI = 0.98;

interface View { az: number; el: number; dist: number; zoom: number; lift: number; far: number }

export class Projection {
  readonly n: number;
  /** Per LED: picture coordinates in clip pixels (may fall outside), and brightness weight (far side, behind the eye). */
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly weight: Float32Array;
  /** Half-size of the sampling box, in clip pixels. */
  radius = 1;
  private sx: Float32Array;
  private sy: Float32Array;
  private sort: Float32Array;
  private centre: [number, number, number];
  private last: View = { az: NaN, el: NaN, dist: NaN, zoom: NaN, lift: NaN, far: NaN };

  constructor(private ctx: SceneContext, private clipW: number, private clipH: number) {
    this.n = ctx.count;
    this.px = new Float32Array(this.n);
    this.py = new Float32Array(this.n);
    this.weight = new Float32Array(this.n);
    this.sx = new Float32Array(this.n);
    this.sy = new Float32Array(this.n);
    this.sort = new Float32Array(this.n);
    // trunk axis: mean x/y of the LEDs (more robust than the bounds' midpoint on a lopsided tree)
    let mx = 0, my = 0;
    for (let i = 0; i < this.n; i++) { mx += ctx.positions[3 * i]!; my += ctx.positions[3 * i + 1]!; }
    const { min, max } = ctx.bounds;
    this.centre = [this.n ? mx / this.n : 0, this.n ? my / this.n : 0, (min[2] + max[2]) / 2];
  }

  /** Recompute only when the view moved (params are smoothed, so they glide in small steps while a slider moves). */
  update(v: View): void {
    const l = this.last;
    if (Math.abs(v.az - l.az) < 1e-4 && Math.abs(v.el - l.el) < 1e-4 && Math.abs(v.dist - l.dist) < 1e-4 &&
      Math.abs(v.zoom - l.zoom) < 1e-5 && Math.abs(v.lift - l.lift) < 1e-5 && Math.abs(v.far - l.far) < 1e-4) return;
    this.last = { ...v };
    const { positions: P } = this.ctx;
    const [cx, cy, cz] = this.centre;
    const az = (v.az * Math.PI) / 180, el = (v.el * Math.PI) / 180;
    const ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    // eye on a sphere around the centre; f looks at the centre, r = viewer's right, u = viewer's up
    const ex = cx + v.dist * ce * ca, ey = cy + v.dist * ce * sa, ez = cz + v.dist * se;
    const fx = -ce * ca, fy = -ce * sa, fz = -se;
    const rx = -sa, ry = ca; // f × z, normalised (rz = 0)
    const ux = -ry * fz, uy = rx * fz, uz = rx * fy - ry * fx; // r × f
    let valid = 0, front = 0;
    for (let i = 0; i < this.n; i++) {
      const dx = P[3 * i]! - ex, dy = P[3 * i + 1]! - ey, dz = P[3 * i + 2]! - ez;
      const depth = dx * fx + dy * fy + dz * fz;
      if (depth < 0.05) { this.weight[i] = 0; this.sx[i] = NaN; continue; }
      this.sx[i] = (dx * rx + dy * ry) / depth;
      this.sy[i] = (dx * ux + dy * uy + dz * uz) / depth;
      // facing: horizontal direction from the trunk towards the viewer, blended over a band around the sides
      const ox = P[3 * i]! - cx, oy = P[3 * i + 1]! - cy;
      const facing = (ox * ca + oy * sa) / (Math.hypot(ox, oy) + 0.05);
      const t = Math.min(1, Math.max(0, (facing + 0.25) / 0.5));
      this.weight[i] = v.far + (1 - v.far) * t * t * (3 - 2 * t);
      valid++;
      if (facing > 0) front++;
    }
    if (!valid) return;
    const [x0, x1] = this.quantiles(this.sx);
    const [y0, y1] = this.quantiles(this.sy);
    // picture: its height spans the tree's at zoom 1, its width follows the clip's aspect, centred on the tree
    const H = Math.max(1e-3, y1 - y0) * v.zoom;
    const W = (H * this.clipW) / this.clipH;
    const xc = (x0 + x1) / 2, yc = (y0 + y1) / 2 + v.lift * (y1 - y0);
    const kx = this.clipW / W, ky = this.clipH / H;
    for (let i = 0; i < this.n; i++) {
      if (Number.isNaN(this.sx[i]!)) { this.px[i] = -1e6; this.py[i] = -1e6; continue; }
      this.px[i] = (this.sx[i]! - xc) * kx + this.clipW / 2;
      this.py[i] = (yc - this.sy[i]!) * ky + this.clipH / 2;
    }
    // one LED's share of the silhouette (roughly a triangle), counting only the near side so the far one doesn't halve it
    const area = 0.5 * (x1 - x0) * (y1 - y0);
    const spacing = Math.sqrt(area / Math.max(1, front));
    this.radius = Math.max(0.5, 0.5 * spacing * ky);
  }

  private quantiles(a: Float32Array): [number, number] {
    let m = 0;
    for (let i = 0; i < this.n; i++) if (!Number.isNaN(a[i]!)) this.sort[m++] = a[i]!;
    const s = this.sort.subarray(0, m).sort();
    return [s[Math.floor(FIT_LO * (m - 1))]!, s[Math.ceil(FIT_HI * (m - 1))]!];
  }
}

/** Summed-area table over a w × h image: box averages with fractional edges in O(1). Outside the image counts as 0. */
export class BoxSampler {
  readonly sat: Float32Array;
  constructor(readonly w: number, readonly h: number) {
    this.sat = new Float32Array((w + 1) * (h + 1));
  }

  build(img: Float32Array): void {
    const { w, h, sat } = this;
    const W = w + 1;
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += img[y * w + x]!;
        sat[(y + 1) * W + x + 1] = sat[y * W + x + 1]! + row;
      }
    }
  }

  /** Bilinear lookup of the table at continuous corner coordinates (clamped to the image). */
  private at(x: number, y: number): number {
    const { w, h, sat } = this;
    x = Math.min(w, Math.max(0, x));
    y = Math.min(h, Math.max(0, y));
    const x0 = Math.min(w - 1, Math.floor(x)), y0 = Math.min(h - 1, Math.floor(y));
    const fx = x - x0, fy = y - y0, W = w + 1;
    const a = sat[y0 * W + x0]!, b = sat[y0 * W + x0 + 1]!, c = sat[(y0 + 1) * W + x0]!, d = sat[(y0 + 1) * W + x0 + 1]!;
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }

  /** Mean over the square centred at (x, y) with half-size r; area outside the image is black. */
  box(x: number, y: number, r: number): number {
    const sum = this.at(x + r, y + r) - this.at(x - r, y + r) - this.at(x + r, y - r) + this.at(x - r, y - r);
    return Math.max(0, sum / (4 * r * r));
  }
}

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

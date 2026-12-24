// Shows a flat picture on the tree so that it reads from one viewpoint (Bad Apple, Doom, clips).
//
// Every LED is projected through a pinhole at the viewer's eye onto the picture plane, and the picture is
// sampled there with a box the size of one LED's share of it (a summed-area table, so edges
// antialias instead of flickering). LEDs on the far side of the trunk land in the same picture, seen through
// the branches, so they add resolution from the front; "Far side" dims them for viewers standing elsewhere.
//
// Azimuth 0° is the +x axis, which the calibration points at the first camera it registered.

import { linearToSrgb } from "../color/util.ts";
import type { ParamSpec, ParamValues, SceneContext, ScenePicture } from "../types.ts";

/** Shorthand for a number parameter. */
export const num = (key: string, label: string, min: number, max: number, def: number, step: number, extra: { unit?: string; advanced?: boolean; shared?: boolean } = {}): ParamSpec =>
  ({ key, label, type: "number", min, max, step, default: def, ...extra });

/** Picture fit uses these quantiles of the projected LEDs, so a few stray calibration points don't shrink it. */
const FIT_LO = 0.02, FIT_HI = 0.98;

export interface View { az: number; el: number; dist: number; zoom: number; lift: number; far: number }

export class Projection {
  readonly n: number;
  /** Per LED: picture coordinates in picture pixels (may fall outside), and brightness weight (far side, behind the eye). */
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly weight: Float32Array;
  /** Half-size of the sampling box, in picture pixels. */
  radius = 1;
  private sx: Float32Array;
  private sy: Float32Array;
  private sort: Float32Array;
  private centre: [number, number, number];
  private last: View = { az: NaN, el: NaN, dist: NaN, zoom: NaN, lift: NaN, far: NaN };

  constructor(private ctx: SceneContext, private picW: number, private picH: number) {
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
    // picture: its height spans the tree's at zoom 1, its width follows the picture's aspect, centred on the tree
    const H = Math.max(1e-3, y1 - y0) * v.zoom;
    const W = (H * this.picW) / this.picH;
    const xc = (x0 + x1) / 2, yc = (y0 + y1) / 2 + v.lift * (y1 - y0);
    const kx = this.picW / W, ky = this.picH / H;
    for (let i = 0; i < this.n; i++) {
      if (Number.isNaN(this.sx[i]!)) { this.px[i] = -1e6; this.py[i] = -1e6; continue; }
      this.px[i] = (this.sx[i]! - xc) * kx + this.picW / 2;
      this.py[i] = (yc - this.sy[i]!) * ky + this.picH / 2;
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

// ---------- parameters every projected scene has ----------

/** Where the viewer stands: a fact about the room, so all projected scenes share it. */
export const viewerParams: ParamSpec[] = [
  num("azimuth", "View from", 0, 360, 45, 1, { unit: "°", shared: true }),
  num("elevation", "View height", -20, 60, 10, 1, { unit: "°", shared: true }),
  num("distance", "Viewing distance", 1.5, 20, 4.8, 0.1, { shared: true }),
];

/** Where the viewer stands and how the picture fits the tree. */
export const viewParams = (zoom = 1): ParamSpec[] => [
  ...viewerParams,
  num("zoom", "Zoom", 0.5, 2, zoom, 0.05),
  num("far_side", "Far side", 0, 1, 1, 0.05),
  num("lift", "Picture height", -0.5, 0.5, 0, 0.01, { advanced: true }),
];

export const viewOf = (p: ParamValues): View => ({
  az: p.azimuth as number, el: p.elevation as number, dist: p.distance as number,
  zoom: p.zoom as number, lift: p.lift as number, far: p.far_side as number,
});

// ---------- colour pictures ----------

/** A picture in linear light, one w × h plane per channel, row 0 at the top. */
export type Picture = [Float32Array, Float32Array, Float32Array];
export const newPicture = (w: number, h: number): Picture => [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];

const SRGB8 = Uint8Array.from({ length: 4097 }, (_, v) => Math.round(255 * linearToSrgb(v / 4096)));

/** For Scene.picture(): turns linear planes into the bytes a screen shows. The same plane may serve all channels. */
export class PictureOut {
  private out: ScenePicture;
  constructor(width: number, height: number, aspect = width / height) {
    this.out = { width, height, aspect, rgb: new Uint8Array(3 * width * height) };
  }
  /** gain and offset per channel: Bad Apple's two colours. */
  write(p: Picture, gain: ArrayLike<number> = [1, 1, 1], offset: ArrayLike<number> = [0, 0, 0]): ScenePicture {
    const { rgb } = this.out;
    for (let ch = 0; ch < 3; ch++) {
      const plane = p[ch]!, g = gain[ch]!, o = offset[ch]!;
      for (let i = 0, k = ch; i < plane.length; i++, k += 3) rgb[k] = SRGB8[Math.min(4096, Math.max(0, (o + g * plane[i]!) * 4096 + 0.5)) | 0]!;
    }
    return this.out;
  }
  black(): ScenePicture {
    this.out.rgb.fill(0);
    return this.out;
  }
}

export const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Reads colour pictures at the LEDs of a projection. */
export class ColourSampler {
  /** Linear RGB per LED, as in the picture: not weighted for the far side. */
  readonly rgb: Float32Array;
  private boxes: BoxSampler[];
  private mix: Float32Array;

  /** rowScale: picture rows per projection row, for pictures whose pixels aren't square. */
  constructor(private proj: Projection, w: number, h: number, private rowScale = 1) {
    this.rgb = new Float32Array(3 * proj.n);
    this.boxes = [0, 1, 2].map(() => new BoxSampler(w, h));
    this.mix = new Float32Array(w * h);
  }

  /** Blend of two pictures, t = 0..1 from a to b. */
  read(a: Picture, b: Picture, t: number): void {
    const { mix, rgb, rowScale } = this;
    const { n, px, py, weight, radius } = this.proj;
    for (let ch = 0; ch < 3; ch++) {
      const pa = a[ch]!, pb = b[ch]!, box = this.boxes[ch]!;
      for (let k = 0; k < mix.length; k++) mix[k] = pa[k]! + (pb[k]! - pa[k]!) * t;
      box.build(mix);
      for (let i = 0; i < n; i++) rgb[3 * i + ch] = weight[i]! > 0 ? box.box(px[i]!, py[i]! * rowScale, radius) : 0;
    }
  }

  /** Final colours. Contrast pivots on a luminance (after gain), which it leaves alone. */
  grade(out: Float32Array, g: { gain: number; boost: number; saturation: number; contrast: number; pivot: number }): void {
    const { rgb } = this;
    const { n, weight } = this.proj;
    for (let i = 0; i < n; i++) {
      const r = rgb[3 * i]! * g.gain, gr = rgb[3 * i + 1]! * g.gain, b = rgb[3 * i + 2]! * g.gain;
      const l = luma(r, gr, b);
      const k = l > 1e-6 ? Math.pow(l / g.pivot, g.contrast - 1) * weight[i]! * g.boost : 0;
      out[3 * i] = Math.max(0, l + (r - l) * g.saturation) * k;
      out[3 * i + 1] = Math.max(0, l + (gr - l) * g.saturation) * k;
      out[3 * i + 2] = Math.max(0, l + (b - l) * g.saturation) * k;
    }
  }
}

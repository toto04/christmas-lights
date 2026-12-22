// Find small bright spots and their colour in one camera frame.
export interface RgbaImage { width: number; height: number; data: Uint8ClampedArray }

export interface ColorBlobs {
  n: number;
  x: Float32Array;
  y: Float32Array;
  /** Mean colour above the surroundings, interleaved, r + g + b = 1. */
  rgb: Float32Array;
}

const MAX_BLOBS = 900;
const RING = 9;

/** 3x3 box filter (sums, not means) of a w x h image. */
function box(src: ArrayLike<number>, dst: Uint16Array | Uint32Array, tmp: Uint32Array, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 1; x < w - 1; x++) tmp[o + x] = src[o + x - 1] + src[o + x] + src[o + x + 1];
  }
  for (let y = 1; y < h - 1; y++) {
    const o = y * w;
    for (let x = 1; x < w - 1; x++) dst[o + x] = tmp[o + x - w] + tmp[o + x] + tmp[o + x + w];
  }
}

export class BlobFinder {
  private w = 0;
  private h = 0;
  private max = new Uint8Array(0);
  private a = new Uint16Array(0);
  private b = new Uint32Array(0);
  private tmp = new Uint32Array(0);

  find(img: RgbaImage): ColorBlobs {
    const { width: w, height: h, data } = img;
    if (w !== this.w || h !== this.h) {
      this.w = w; this.h = h;
      this.max = new Uint8Array(w * h); this.a = new Uint16Array(w * h); this.b = new Uint32Array(w * h); this.tmp = new Uint32Array(w * h);
    }
    const { max, a, b, tmp } = this;
    const bins = new Uint32Array(256);
    for (let p = 0, q = 0; p < max.length; p++, q += 4) {
      const r = data[q], g = data[q + 1], l = data[q + 2], m = r > g ? (r > l ? r : l) : g > l ? g : l;
      max[p] = m;
      bins[m]++;
    }
    box(max, a, tmp, w, h);
    box(a, b, tmp, w, h);
    // LEDs are a small share of the picture: the bright tail sets the scale, the ring around each spot its background.
    let peak = 255;
    for (let acc = 0; peak > 0; peak--) if ((acc += bins[peak]) >= max.length * 0.0005) break;
    const contrast = Math.max(14, 0.16 * peak), floor = contrast * 81;

    const found: { x: number; y: number; v: number }[] = [];
    for (let y = RING; y < h - RING; y++) {
      for (let p = y * w + RING, end = y * w + w - RING; p < end; p++) {
        const v = b[p];
        // strictly above the pixels before it, at least level with those after: one maximum per plateau
        if (v < floor || b[p - 1] >= v || b[p - w] >= v || b[p + 1] > v || b[p + w] > v) continue;
        if (b[p - w - 1] >= v || b[p - w + 1] >= v || b[p + w - 1] > v || b[p + w + 1] > v) continue;
        found.push({ x: p - y * w, y, v });
      }
    }
    found.sort((p, q) => q.v - p.v);

    // Drop shoulders and ripples of brighter spots: a separate LED has a dip in between.
    const CELL = 16, cols = Math.ceil(w / CELL), cells = new Map<number, number[]>();
    const kept: typeof found = [];
    for (const f of found) {
      if (kept.length >= MAX_BLOBS) break;
      const cx = (f.x / CELL) | 0, cy = (f.y / CELL) | 0;
      let own = true;
      for (let gy = cy - 1; gy <= cy + 1 && own; gy++) {
        for (let gx = cx - 1; gx <= cx + 1 && own; gx++) {
          for (const j of cells.get(gy * cols + gx) ?? []) {
            const k = kept[j], d = Math.hypot(k.x - f.x, k.y - f.y);
            if (d > 14) continue;
            if (d < 3.5 || b[Math.round((k.y + f.y) / 2) * w + Math.round((k.x + f.x) / 2)] > 0.88 * f.v) { own = false; break; }
          }
        }
      }
      if (!own) continue;
      const cell = cy * cols + cx, list = cells.get(cell);
      if (list) list.push(kept.length); else cells.set(cell, [kept.length]);
      kept.push(f);
    }

    const out: ColorBlobs = { n: 0, x: new Float32Array(kept.length), y: new Float32Array(kept.length), rgb: new Float32Array(3 * kept.length) };
    const ring = [new Array<number>(16), new Array<number>(16), new Array<number>(16)];
    for (const f of kept) {
      const p0 = f.y * w + f.x;
      for (let k = 0; k < 16; k++) {
        const q = 4 * (p0 + RING_AT[2 * k + 1] * w + RING_AT[2 * k]);
        for (let c = 0; c < 3; c++) ring[c][k] = data[q + c];
      }
      // Lower quartile, because other LEDs may sit on the ring.
      const back = ring.map((v) => v.sort((s, t) => s - t)[4]);
      if (f.v / 81 - Math.max(...back) < contrast) continue;
      let sr = 0, sg = 0, sb = 0, sw = 0, sx = 0, sy = 0;
      const R = 4, half = contrast / 2 + Math.max(...back);
      for (let dy = -R; dy <= R; dy++) {
        for (let dx = -R; dx <= R; dx++) {
          if (dx * dx + dy * dy > R * R + 1) continue;
          const q = p0 + dy * w + dx, over = max[q] - half;
          if (over <= 0) continue;
          sr += Math.max(0, data[4 * q] - back[0]); sg += Math.max(0, data[4 * q + 1] - back[1]); sb += Math.max(0, data[4 * q + 2] - back[2]);
          sw += over; sx += over * dx; sy += over * dy;
        }
      }
      const sum = sr + sg + sb;
      if (sw <= 0 || sum <= 0) continue;
      const n = out.n++;
      out.x[n] = f.x + 0.5 + sx / sw; out.y[n] = f.y + 0.5 + sy / sw;
      out.rgb[3 * n] = sr / sum; out.rgb[3 * n + 1] = sg / sum; out.rgb[3 * n + 2] = sb / sum;
    }
    return out;
  }
}

const RING_AT = Array.from({ length: 16 }, (_, k) => [Math.round((RING - 1) * Math.cos((k * Math.PI) / 8)), Math.round((RING - 1) * Math.sin((k * Math.PI) / 8))]).flat();

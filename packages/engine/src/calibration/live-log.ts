// A recording of a walk, small enough to upload: per frame the time, the phone's "up" and the spots (not the pictures).
// scripts/replay-walk.ts runs the whole calibration on it again, so that a bad one can be studied without the tree.
import type { ColorBlobs } from "./live-blobs.ts";

export interface LoggedFrame { t: number; width: number; height: number; up?: number[]; blobs: ColorBlobs }

const HEAD = 26, SPOT = 7;

export function packFrame({ t, width, height, up, blobs: b }: LoggedFrame): Uint8Array {
  const out = new Uint8Array(HEAD + SPOT * b.n), d = new DataView(out.buffer);
  d.setFloat64(0, t);
  for (let c = 0; c < 3; c++) d.setFloat32(8 + 4 * c, up?.[c] ?? 0);
  d.setUint16(20, width); d.setUint16(22, height); d.setUint16(24, b.n);
  for (let k = 0, o = HEAD; k < b.n; k++, o += SPOT) {
    d.setUint16(o, Math.round(b.x[k] * 16)); d.setUint16(o + 2, Math.round(b.y[k] * 16));
    for (let c = 0; c < 3; c++) out[o + 4 + c] = Math.round(b.rgb[3 * k + c] * 255);
  }
  return out;
}

export function* unpackFrames(data: Uint8Array): Generator<LoggedFrame> {
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let o = 0; o + HEAD <= data.length;) {
    const up = [0, 1, 2].map((c) => d.getFloat32(o + 8 + 4 * c)), n = d.getUint16(o + 24);
    const blobs: ColorBlobs = { n, x: new Float32Array(n), y: new Float32Array(n), rgb: new Float32Array(3 * n) };
    const frame = { t: d.getFloat64(o), width: d.getUint16(o + 20), height: d.getUint16(o + 22), up: up.some((v) => v) ? up : undefined, blobs };
    o += HEAD;
    if (o + SPOT * n > data.length) return; // cut short
    for (let k = 0; k < n; k++, o += SPOT) {
      blobs.x[k] = d.getUint16(o) / 16; blobs.y[k] = d.getUint16(o + 2) / 16;
      for (let c = 0; c < 3; c++) blobs.rgb[3 * k + c] = data[o + 4 + c] / 255;
    }
    yield frame;
  }
}

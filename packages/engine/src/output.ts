// OWNER: T01
import type { OutputSettings } from "./types.ts";

const reinhard = (c: number) => c / (1 + c);
const aces = (x: number) => {
  const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return y < 0 ? 0 : y > 1 ? 1 : y;
};

/**
 * Temporal dithering turns a level between two bytes into flashes of the upper one. On separate LEDs that shows at the
 * bottom of the range, where a single step is a large change: 0 ↔ 1 looks like red, green and blue sparks in the dark.
 * So there is none below DITHER_FROM, and it reaches full strength at DITHER_FULL, where a step is a few percent.
 */
const DITHER_FROM = 10;
const DITHER_FULL = 30;
/** Without dithering a level keeps its byte until it is this far from it, so noise around a half doesn't flicker either. */
const HOLD = 0.7;

/**
 * Shared output stage: linear HDR → 8-bit PWM bytes.
 * Order: exposure → tone map → white balance → brightness → current limit (scale whole frame) → temporal dither (bright levels only) → quantize.
 * No gamma: WS2812B PWM is linear in light. Stateful (dither error accumulators, last bytes), one instance per LED count.
 */
export class OutputStage {
  private s: OutputSettings;
  private err: Float32Array;
  private last: Uint8Array;
  private tmp: Float32Array;
  constructor(count: number, settings: OutputSettings) {
    this.s = { ...settings };
    this.err = new Float32Array(count * 3);
    this.last = new Uint8Array(count * 3);
    this.tmp = new Float32Array(count * 3);
  }
  setSettings(s: Partial<OutputSettings>): void {
    this.s = { ...this.s, ...s };
  }
  /** linear: length 3N floats; out: length 3N bytes. */
  process(linear: Float32Array, out: Uint8Array): void {
    const { exposure, toneMap, whiteBalance, brightness, maxCurrentA, mAPerChannel, dither } = this.s;
    const n = this.tmp.length;
    const t = this.tmp;
    let sum = 0;
    for (let k = 0; k < n; k++) {
      let c = Math.max(0, linear[k]!) * exposure;
      if (toneMap === "reinhard") c = reinhard(c);
      else if (toneMap === "aces") c = aces(c);
      c = Math.min(1, c * whiteBalance[k % 3]! * brightness);
      t[k] = c;
      sum += c;
    }
    const amps = (sum * mAPerChannel) / 1000;
    const scale = amps > maxCurrentA ? maxCurrentA / amps : 1;
    for (let k = 0; k < n; k++) {
      const v = t[k]! * scale * 255;
      let q: number;
      if (v < DITHER_FROM) {
        q = this.last[k]!;
        if (Math.abs(v - q) >= HOLD) q = Math.round(v);
        else if (v < 1 - HOLD) q = 0; // black is black
        this.err[k] = 0;
      } else if (dither) {
        const want = v + this.err[k]! * Math.min(1, (v - DITHER_FROM) / (DITHER_FULL - DITHER_FROM));
        q = Math.min(255, Math.round(want));
        this.err[k] = want - q;
      } else q = Math.min(255, Math.round(v));
      this.last[k] = q;
      out[k] = q;
    }
  }
}

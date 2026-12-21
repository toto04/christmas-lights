// OWNER: T01
import type { OutputSettings } from "./types.ts";

const reinhard = (c: number) => c / (1 + c);
const aces = (x: number) => {
  const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return y < 0 ? 0 : y > 1 ? 1 : y;
};

/**
 * Shared output stage: linear HDR → 8-bit PWM bytes.
 * Order: exposure → tone map → white balance → brightness → current limit (scale whole frame) → temporal dither → quantize.
 * No gamma: WS2812B PWM is linear in light. Stateful (dither error accumulators), one instance per LED count.
 */
export class OutputStage {
  private s: OutputSettings;
  private err: Float32Array;
  private tmp: Float32Array;
  constructor(count: number, settings: OutputSettings) {
    this.s = { ...settings };
    this.err = new Float32Array(count * 3);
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
      let v = t[k]! * scale * 255;
      if (dither) v += this.err[k]!;
      const q = Math.max(0, Math.min(255, Math.round(v)));
      if (dither) this.err[k] = v - q;
      out[k] = q;
    }
  }
}

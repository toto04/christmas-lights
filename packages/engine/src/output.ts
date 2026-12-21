// OWNER: T01
import type { OutputSettings } from "./types.ts";

/**
 * Shared output stage: linear HDR → 8-bit PWM bytes.
 * Order: exposure → tone map → white balance → brightness → current limit (scale whole frame) → temporal dither → quantize.
 * No gamma: WS2812B PWM is linear in light. Stateful (dither error accumulators), one instance per LED count.
 */
export class OutputStage {
  constructor(count: number, settings: OutputSettings) { throw new Error("TODO(T01)"); }
  setSettings(s: Partial<OutputSettings>): void { throw new Error("TODO(T01)"); }
  /** linear: length 3N floats; out: length 3N bytes. */
  process(linear: Float32Array, out: Uint8Array): void { throw new Error("TODO(T01)"); }
}

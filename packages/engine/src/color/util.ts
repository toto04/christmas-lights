// OWNER: T01
import type { Rgb } from "../types.ts";

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
export function linearToSrgb(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}
/** "#rrggbb" → linear Rgb */
export function hexToLinear(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Invalid hex colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255)];
}
/** h in [0,1), s,v in [0,1] → linear Rgb (computed in sRGB space then linearized) */
export function hsvToLinear(h: number, s: number, v: number): Rgb {
  h = ((h % 1) + 1) % 1;
  const k = (n: number) => (n + h * 6) % 6;
  const f = (n: number) => v - v * s * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  return [srgbToLinear(f(5)), srgbToLinear(f(3)), srgbToLinear(f(1))];
}

/** Colour parameters as linear RGB, converted only when their hex changes. */
export class ColorParams {
  private hex: Record<string, unknown> = {};
  private rgb: Record<string, Rgb> = {};
  get(params: Record<string, unknown>, key: string): Rgb {
    if (params[key] !== this.hex[key]) {
      this.rgb[key] = hexToLinear(params[key] as string);
      this.hex[key] = params[key];
    }
    return this.rgb[key]!;
  }
}

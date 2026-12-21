// OWNER: T01
import type { Rgb } from "../types.ts";

export function srgbToLinear(c: number): number { throw new Error("TODO(T01)"); }
export function linearToSrgb(c: number): number { throw new Error("TODO(T01)"); }
/** "#rrggbb" → linear Rgb */
export function hexToLinear(hex: string): Rgb { throw new Error("TODO(T01)"); }
/** h in [0,1), s,v in [0,1] → linear Rgb (computed in sRGB space then linearized) */
export function hsvToLinear(h: number, s: number, v: number): Rgb { throw new Error("TODO(T01)"); }

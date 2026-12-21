// OWNER: T05b. Physically based light emission colours, as LUTs. All outputs are LINEAR sRGB.
import type { Rgb } from "../types.ts";

/** Planck radiance at T (K) through CIE 1931 2° CMFs → XYZ → linear sRGB. Normalised so luminance Y = 1 at 2000 K (intensity grows physically with T). Valid 500..4000 K, clamp outside. LUT-backed, fast. */
export function blackbodyRgb(T: number): Rgb { throw new Error("TODO(T05b)"); }
/** Same chromaticity, scaled so the max channel = 1. */
export function blackbodyChroma(T: number): Rgb { throw new Error("TODO(T05b)"); }
/** Chemiluminescence colours (max channel = 1): CH* ~431 nm (blue), C2* Swan ~516 nm (blue-green). */
export const CH_STAR_RGB: Rgb = [0, 0, 1]; // TODO(T05b): replace with computed value
export const C2_SWAN_RGB: Rgb = [0, 1, 0]; // TODO(T05b): replace with computed value

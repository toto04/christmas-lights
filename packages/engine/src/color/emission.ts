// OWNER: T05b. Physically based light emission colours, as LUTs. All outputs are LINEAR sRGB.
import type { Rgb } from "../types.ts";

// CIE 1931 2° colour matching functions, as the multi-lobe Gaussian fit of
// Wyman, Sloan & Shirley (2013, "Simple Analytic Approximations to the CIE XYZ
// Color Matching Functions"). Accurate to ~1% against the tabulated CMFs, and
// far more compact than embedding the 5 nm table.
const CMF_LAMBDA_MIN = 380;
const CMF_LAMBDA_MAX = 780;
const CMF_STEP = 5; // nm

/** Asymmetric Gaussian: σ1 below the mean, σ2 above. */
function lobe(lambda: number, mu: number, s1: number, s2: number): number {
  const t = (lambda - mu) / (lambda < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}
function cieX(l: number): number {
  return 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
}
function cieY(l: number): number {
  return 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
}
function cieZ(l: number): number {
  return 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
}

interface Xyz { x: number; y: number; z: number }

/** Integrate a spectral power function S(λ) (per nm) against the CMFs → XYZ. */
function spectrumToXyz(spectrum: (lambdaNm: number) => number): Xyz {
  let x = 0, y = 0, z = 0;
  for (let l = CMF_LAMBDA_MIN; l <= CMF_LAMBDA_MAX; l += CMF_STEP) {
    const s = spectrum(l);
    x += s * cieX(l);
    y += s * cieY(l);
    z += s * cieZ(l);
  }
  return { x: x * CMF_STEP, y: y * CMF_STEP, z: z * CMF_STEP };
}

/** XYZ → linear sRGB (D65), negative channels clamped to 0 (out of gamut). */
function xyzToLinearSrgb({ x, y, z }: Xyz): Rgb {
  const r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const g = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const b = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [Math.max(0, r), Math.max(0, g), Math.max(0, b)];
}

/** Planck spectral radiance B(λ, T), λ in nm. Units are irrelevant: everything is normalised later. */
function planck(lambdaNm: number, T: number): number {
  const c = 2.99792458e8, h = 6.62607015e-34, k = 1.380649e-23;
  const l = lambdaNm * 1e-9;
  return (2 * h * c * c) / Math.pow(l, 5) / (Math.exp((h * c) / (l * k * T)) - 1);
}

const LUT_T_MIN = 500;
const LUT_T_MAX = 6500;
const LUT_T_STEP = 10;
const LUT_SIZE = (LUT_T_MAX - LUT_T_MIN) / LUT_T_STEP + 1;

/** Linear sRGB of a blackbody at each LUT temperature, normalised so Y(2000 K) = 1. */
const BLACKBODY_LUT: Rgb[] = (() => {
  const raw: Rgb[] = [];
  for (let i = 0; i < LUT_SIZE; i++) {
    const T = LUT_T_MIN + i * LUT_T_STEP;
    raw.push(xyzToLinearSrgb(spectrumToXyz((l) => planck(l, T))));
  }
  // Luminance Y of linear sRGB is the middle row of the D65 matrix.
  const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const ref = (2000 - LUT_T_MIN) / LUT_T_STEP;
  const scale = 1 / luminance(raw[ref]!);
  return raw.map(([r, g, b]) => [r * scale, g * scale, b * scale] as Rgb);
})();

/** Planck radiance at T (K) through CIE 1931 2° CMFs → XYZ → linear sRGB. Normalised so luminance Y = 1 at 2000 K (intensity grows physically with T). Valid 500..6500 K (the LUT range; extended past the stub's 4000 K for the 6500 K white check), clamp outside. LUT-backed, fast. */
export function blackbodyRgb(T: number): Rgb {
  const t = Math.min(LUT_T_MAX, Math.max(LUT_T_MIN, T));
  const f = (t - LUT_T_MIN) / LUT_T_STEP;
  const i = Math.min(LUT_SIZE - 2, Math.floor(f));
  const u = f - i;
  const a = BLACKBODY_LUT[i]!, b = BLACKBODY_LUT[i + 1]!;
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/** Same chromaticity, scaled so the max channel = 1. */
export function blackbodyChroma(T: number): Rgb {
  const c = blackbodyRgb(T);
  const m = Math.max(c[0], c[1], c[2]);
  return m > 0 ? [c[0] / m, c[1] / m, c[2] / m] : [0, 0, 0];
}

/** Linear sRGB of a narrow Gaussian line at lambdaNm (σ = 5 nm), normalised to max channel = 1. */
function narrowLineRgb(lambdaNm: number): Rgb {
  const sigma = 5;
  const rgb = xyzToLinearSrgb(spectrumToXyz((l) => Math.exp(-0.5 * ((l - lambdaNm) / sigma) ** 2)));
  const m = Math.max(rgb[0], rgb[1], rgb[2]);
  return [rgb[0] / m, rgb[1] / m, rgb[2] / m];
}

/** Chemiluminescence colours (max channel = 1): CH* ~431 nm (blue), C2* Swan ~516 nm (blue-green). */
export const CH_STAR_RGB: Rgb = narrowLineRgb(431);
export const C2_SWAN_RGB: Rgb = narrowLineRgb(516);

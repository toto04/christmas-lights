// OWNER: S1. Free-viewpoint reconstruction: 2D detections from arbitrary camera spots → 3D Coords + camera poses.
import type { Coords, Vec3 } from "../types.ts";
import type { ViewDetections } from "./decode.ts";

export interface SolvedView {
  /** False if this view could not be placed (too few shared LEDs, inconsistent); it is then ignored. */
  registered: boolean;
  /** RMS reprojection error over inliers, in pixels. */
  rmsPx: number;
  /** Camera position in the same GIFT frame as `coords`. Only when registered. */
  position?: Vec3;
}

export interface SolveResult {
  coords: Coords;
  /** Same order as the input views. */
  views: SolvedView[];
  /** Number of LEDs triangulated from ≥ 2 views (the others are interpolated). */
  measured: number;
}

/**
 * Views can be taken from anywhere, in any order, at any distance, handheld, portrait or landscape.
 * Returns null when there is not enough to solve yet (fewer than 2 views, or no usable starting pair).
 */
export function solveViews(_views: ViewDetections[], _strands: number[]): SolveResult | null {
  throw new Error("TODO(S1)");
}

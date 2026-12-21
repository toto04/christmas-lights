// OWNER: T06b. 2D detections from views around the tree → 3D Coords.
import type { Coords } from "../types.ts";
import type { ViewDetections } from "./decode.ts";

/** angleDeg: where the camera stood, 0/90/180/270 walking counter-clockwise around the tree (seen from above). Camera roughly level, same distance. */
export interface ViewInput { angleDeg: number; det: ViewDetections }

/**
 * Orthographic-ish reconstruction (Matt Parker style), with per-view scale/offset alignment via shared z,
 * opposite-view averaging, interpolation of missing LEDs along the index within each strand, outlier fixing,
 * and GIFT normalisation (base centre at origin, x/y in [-1,1], z proportional).
 */
export function reconstruct(views: ViewInput[], strands: number[]): Coords { throw new Error("TODO(T06b)"); }

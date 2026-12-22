// OWNER: S1. Test helper: detections of a tree as a sloppy human with a phone would capture them.
import type { Coords } from "../types.ts";
import type { Detection, ViewDetections } from "./decode.ts";
import { seededRandom } from "./solve-math.ts";

export interface HandheldView {
  det: ViewDetections;
  /** Where the camera really was, in the frame of the tree. */
  camera: [number, number, number];
}

export interface HandheldOpts {
  seed: number;
  /** Azimuths in degrees; one view each. */
  azimuths: number[];
  /** Horizontal field of view across the longer image side, degrees. */
  fov?: number;
  /** Longer image side in pixels (default 1280; 16:9). */
  size?: number;
  noisePx?: number;
  wrongIds?: number;
  dropout?: number;
  /** Range of distances to the trunk, in tree radii. */
  distance?: [number, number];
  /** Max roll and pitch error, degrees. */
  tilt?: number;
  /** Trunk axis (x, y) at height z, for trees that are not centred. */
  axis?: (z: number) => [number, number];
}

/** Metres per coordinate unit: a 1.9 m tree, 1.5 m across. */
const METRES = 0.75;

export function handheldViews(tree: Coords, o: HandheldOpts): HandheldView[] {
  const rand = seededRandom(o.seed * 7919 + 13);
  const between = (a: number, b: number) => a + (b - a) * rand();
  const gauss = () => Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());
  const size = o.size ?? 1280, noise = o.noisePx ?? 1.5, tilt = ((o.tilt ?? 10) * Math.PI) / 180;
  const f = size / 2 / Math.tan((((o.fov ?? 65) / 2) * Math.PI) / 180);
  const mid = Math.max(...tree.leds.map((l) => l.z)) / 2;

  return o.azimuths.map((deg) => {
    const az = (deg * Math.PI) / 180, [dMin, dMax] = o.distance ?? [2, 4];
    const D = between(dMin, dMax), C = [D * Math.cos(az), D * Math.sin(az), between(0.8, 1.8) / METRES];
    // Landscape only from far enough for the tree to fit.
    const landscape = D > 3.3 && rand() < 0.5;
    const width = landscape ? size : Math.round((size * 9) / 16), height = landscape ? Math.round((size * 9) / 16) : size;
    // Aim near the middle of the trunk, then add pitch, yaw and roll errors.
    const yaw = az + Math.PI + between(-0.06, 0.06), pitch = Math.atan2(mid - C[2], D) + between(-tilt, tilt), roll = between(-tilt, tilt);
    const fwd = [Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch)];
    const right0 = [Math.sin(yaw), -Math.cos(yaw), 0];
    const down0 = [Math.cos(yaw) * Math.sin(pitch), Math.sin(yaw) * Math.sin(pitch), -Math.cos(pitch)];
    const right = right0.map((v, c) => v * Math.cos(roll) + down0[c] * Math.sin(roll));
    const down = right0.map((v, c) => -v * Math.sin(roll) + down0[c] * Math.cos(roll));

    const points: Detection[] = [];
    for (const l of tree.leds) {
      const d = [l.x - C[0], l.y - C[1], l.z - C[2]];
      const [ax, ay] = o.axis?.(l.z) ?? [0, 0];
      // Only the side of the tree facing the camera is visible.
      const nx = l.x - ax, ny = l.y - ay, r = Math.hypot(nx, ny) || 1;
      if (-(d[0] * nx + d[1] * ny) / r - 0.35 * d[2] < 0) continue;
      if (rand() < (o.dropout ?? 0.15)) continue;
      const depth = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2];
      const u = width / 2 + (f * (d[0] * right[0] + d[1] * right[1] + d[2] * right[2])) / depth + noise * gauss();
      const v = height / 2 + (f * (d[0] * down[0] + d[1] * down[1] + d[2] * down[2])) / depth + noise * gauss();
      if (u < 0 || v < 0 || u > width || v > height) continue;
      points.push({ i: l.i, u, v, weight: 1 });
    }
    // Wrong ids: a blob decoded as some other LED (which replaces that LED's own detection, if any).
    const byId = new Map(points.map((p) => [p.i, p]));
    for (const p of points) {
      if (rand() >= (o.wrongIds ?? 0.02)) continue;
      const i = Math.floor(rand() * tree.leds.length);
      byId.delete(p.i);
      byId.set(i, { ...p, i });
    }
    return { det: { width, height, points: [...byId.values()] }, camera: [C[0], C[1], C[2]] };
  });
}

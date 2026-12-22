// Where to stand next: coverage of the tree by camera spots, a hint for the user, and framing warnings.
// Azimuths are in degrees around the trunk, counter-clockwise seen from above. Facing the tree, "right" = increasing.
import type { ViewDetections } from "@xmas/engine/calibration/decode.ts";
import type { Vec3 } from "@xmas/engine/types.ts";

/** A spot the solver placed, or null if it could not (yet). In capture order. */
export type SpotAngle = number | null;

export const azimuth = (p: Vec3): number => (Math.atan2(p[1], p[0]) * 180) / Math.PI;
const mod = (a: number) => ((a % 360) + 360) % 360;
/** Signed difference a − b in (−180, 180]. */
const turn = (a: number, b: number) => 180 - mod(180 - (a - b));

/** For each of `sectors` equal directions, how many spots see it (are within 60° of it). */
export function coverage(azimuths: number[], sectors = 24): number[] {
  return Array.from({ length: sectors }, (_, k) => azimuths.filter((a) => Math.abs(turn(a, (k * 360) / sectors)) <= 60).length);
}

/** The widest stretch around the tree without a spot: it starts at `from` and runs counter-clockwise. */
export function largestGap(azimuths: number[]): { from: number; size: number } {
  const s = azimuths.map(mod).sort((a, b) => a - b);
  let best = { from: 0, size: s.length ? 0 : 360 };
  s.forEach((a, i) => {
    const size = i + 1 < s.length ? s[i + 1]! - a : 360 - a + s[0]!;
    if (size > best.size) best = { from: a, size };
  });
  return best;
}

/** Whether the spots are enough for a result worth keeping: at least 6 connected, all the way around. */
export function isFinal(angles: SpotAngle[]): boolean {
  const az = angles.filter((a): a is number => a !== null);
  return az.length >= 6 && largestGap(az).size <= 90;
}

function move(delta: number): string {
  const d = Math.abs(delta);
  const way = delta > 0 ? "right" : "left";
  if (d < 25) return `a few steps to your ${way}`;
  const how = d < 68 ? "an eighth" : d < 105 ? "a quarter" : d < 150 ? "a third" : "half";
  return `about ${how} of the way around to your ${way}`;
}

/** One short sentence about where to go. `angles` has one entry per spot taken. */
export function hint(angles: SpotAngle[]): string {
  const n = angles.length;
  if (n === 0) return "Stand back until the whole tree, base included, is inside the frame.";
  if (n === 1) return "Now a few steps to the side (about an eighth of the way around), facing the tree again.";
  const az = angles.filter((a): a is number => a !== null);
  if (!az.length) return "These spots don't connect yet. Take one about halfway between them.";
  if (angles[n - 1] === null) return `Spot ${n} doesn't connect yet (kept for later). Take one about halfway back towards the others.`;
  const last = az[az.length - 1]!;
  const gap = largestGap(az);
  if (gap.size > 65) {
    // Next to one of the two spots bordering the gap, close enough to connect; whichever is the shorter walk.
    const step = Math.min(45, gap.size / 2);
    const target = [gap.from + step, gap.from + gap.size - step].map((t) => turn(t, last)).sort((a, b) => Math.abs(a) - Math.abs(b))[0]!;
    return `Move ${move(target)}.`;
  }
  return n < 8 ? "All sides seen. One or two more, higher or lower, will sharpen it." : "All sides covered. Finish when you like.";
}

/** Sides of the picture that detections touch, which suggests part of the tree is outside it. */
export function edgesTouched(det: ViewDetections, margin = 0.02): ("top" | "bottom" | "side")[] {
  const m = margin * Math.max(det.width, det.height);
  const at = { bottom: 0, top: 0, side: 0 };
  for (const p of det.points) {
    if (p.v > det.height - m) at.bottom++;
    if (p.v < m) at.top++;
    if (p.u < m || p.u > det.width - m) at.side++;
  }
  return (["bottom", "top", "side"] as const).filter((e) => at[e] >= 2);
}

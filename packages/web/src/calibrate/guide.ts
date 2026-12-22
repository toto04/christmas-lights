// What to tell the person walking: where the LEDs are that the map still lacks.
import type { Coords, Vec3 } from "@xmas/engine/types.ts";
import { azimuth } from "./planner.ts";

const turn = (a: number, b: number) => ((((a - b) % 360) + 540) % 360) - 180;
export const SECTORS = 24;

/** Share of the LEDs measured in each direction around the trunk (NaN where there are none), sector k centred on k * 15°. */
export function sectorShare(c: Coords): number[] {
  const all = new Array<number>(SECTORS).fill(0), got = new Array<number>(SECTORS).fill(0);
  for (const l of c.leds) {
    const k = Math.round((azimuth([l.x, l.y, l.z]) * SECTORS) / 360);
    for (const q of [k - 1, k, k + 1]) { // smoothed over the neighbours
      const s = ((q % SECTORS) + SECTORS) % SECTORS;
      all[s]!++;
      if (!l.interpolated) got[s]!++;
    }
  }
  return all.map((n, k) => (n ? got[k]! / n : NaN));
}

/** Where to look next, seen from `position`. Facing the tree, "right" = increasing azimuth. */
export function nextPlace(c: Coords, position: Vec3): string {
  const missing = c.leds.filter((l) => l.interpolated);
  if (missing.length <= 0.05 * c.led_count) return "Nearly everything is in. Finish when you like.";
  const top = Math.max(...c.leds.map((l) => l.z)) || 1, me = azimuth(position);
  // The biggest cluster, with a preference for close ones.
  let best = { score: -1, delta: 0, third: 0 };
  for (let d = -180; d < 180; d += 30) {
    for (let third = 0; third < 3; third++) {
      const n = missing.filter((l) => Math.min(2, Math.floor((3 * l.z) / top)) === third && Math.abs(turn(azimuth([l.x, l.y, l.z]) - me, d)) <= 30).length;
      const score = n / (1 + Math.abs(d) / 120);
      if (score > best.score) best = { score, delta: d, third };
    }
  }
  const height = ["low down", "at middle height", "near the top"][best.third]!, d = Math.abs(best.delta);
  const side = best.delta > 0 ? "right" : "left";
  if (d < 30) return `Look ${height}, right here.`;
  if (d > 150) return `Most missing ones are on the other side, ${height}.`;
  return `Keep going to your ${side}, looking ${height}.`;
}

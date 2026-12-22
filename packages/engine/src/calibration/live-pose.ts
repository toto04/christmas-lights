// Where the phone is, from the LEDs it recognises and the map so far; and what else the map says should be in view.
import type { Coords } from "../types.ts";
import type { Detection } from "./decode.ts";
import { type Pose, cameraCentre, reprojError } from "./solve-ba.ts";
import { mulVec, seededRandom } from "./solve-math.ts";
import { absolutePose, refinePose } from "./solve-pose.ts";

export interface Projected { i: number; x: number; y: number }

export class LivePose {
  private X?: Float64Array;
  private measured?: Uint8Array;
  private f = 0.785;
  private pose: Pose | null = null;
  private rand = seededRandom(9);

  /** A new map: its frame may have moved a little, so the phone is located afresh. */
  setMap(coords: Coords, focal: number): void {
    this.X = Float64Array.from(coords.leds.flatMap((l) => [l.x, l.y, l.z]));
    this.measured = Uint8Array.from(coords.leds, (l) => (l.interpolated ? 0 : 1));
    this.f = focal;
    this.pose = null;
  }

  /** Locate the phone. False if it can't be told from these LEDs. */
  update(points: Detection[], width: number, height: number): boolean {
    const X = this.X;
    if (!X) return false;
    const long = Math.max(width, height), known = points.filter((p) => this.measured![p.i]);
    if (known.length < 8) { this.pose = null; return false; }
    const at = Float64Array.from(known.flatMap((p) => [X[3 * p.i], X[3 * p.i + 1], X[3 * p.i + 2]]));
    const uv = Float64Array.from(known.flatMap((p) => [(p.u - width / 2) / long, (p.v - height / 2) / long]));
    const gate = 0.008;
    const inliers = (p: Pose) => known.flatMap((_, k) => (reprojError(this.f, p, at[3 * k], at[3 * k + 1], at[3 * k + 2], uv[2 * k], uv[2 * k + 1]) < gate ? [k] : []));
    if (this.pose) {
      const next = refinePose(this.f, this.pose, at, uv, known.map((_, k) => k), 0.002).pose;
      if (inliers(next).length >= 0.6 * known.length) { this.pose = next; return true; }
    }
    const got = absolutePose(this.f, at, uv, gate, this.rand, 60);
    this.pose = got && got.inliers.length >= Math.max(7, 0.5 * known.length) ? got.pose : null;
    return this.pose !== null;
  }

  get centre(): number[] | null { return this.pose && cameraCentre(this.pose); }

  /** LEDs that should be in the picture, on the side of the tree facing the phone; measured ones or the guessed ones. */
  project(width: number, height: number, measured: boolean): Projected[] {
    const { X, pose, f } = this;
    if (!X || !pose) return [];
    const C = cameraCentre(pose), long = Math.max(width, height), out: Projected[] = [];
    for (let i = 0; i < X.length / 3; i++) {
      if (!!this.measured![i] !== measured) continue;
      const p = [X[3 * i], X[3 * i + 1], X[3 * i + 2]];
      if (p[0] * (C[0] - p[0]) + p[1] * (C[1] - p[1]) < -0.05) continue;
      const q = mulVec(pose.R, p).map((v, c) => v + pose.t[c]);
      if (q[2] < 0.05) continue;
      const x = width / 2 + (long * f * q[0]) / q[2], y = height / 2 + (long * f * q[1]) / q[2];
      if (x > 0 && y > 0 && x < width && y < height) out.push({ i, x, y });
    }
    return out;
  }
}

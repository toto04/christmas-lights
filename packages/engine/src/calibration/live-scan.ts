// One walk around the tree, frame by frame: spots → named LEDs → where the phone is → which frames are worth adding to the map.
import type { Coords } from "../types.ts";
import type { ViewDetections } from "./decode.ts";
import type { ColorBlobs } from "./live-blobs.ts";
import { LivePose, type Projected } from "./live-pose.ts";
import { LiveTracker } from "./live-track.ts";

export interface ScanFrame {
  width: number;
  height: number;
  /** Spots in the picture and the LED each one is (-1 = not known yet). */
  tracks: { x: number; y: number; id: number }[];
  /** LEDs still missing from the map: where they should roughly be. */
  missing: Projected[];
  /** Where the phone is, in the map's frame. */
  position: number[] | null;
  /** Moving too fast to read the picture. */
  fast: boolean;
  /** The colour code has been recognised. */
  locked: boolean;
  /** Set if this frame should be added to the map. */
  view?: ViewDetections;
}

const MIN_GAP_MS = 300;
/** Fewest named LEDs for a view to be worth having. */
const MIN_POINTS = 15;
/** Picture lengths per second. */
const FAST = 0.45;

export class LiveScan {
  private tracker: LiveTracker;
  private pose = new LivePose();
  private lastView = -Infinity;
  private previous = new Map<number, { u: number; v: number }>();

  constructor(ledCount: number) {
    this.tracker = new LiveTracker(ledCount);
  }

  setMap(coords: Coords, focal: number): void {
    this.pose.setMap(coords, focal);
  }

  /** `t` in ms; `up` = the phone's idea of up, in the camera's frame. */
  push(blobs: ColorBlobs, width: number, height: number, t: number, up?: number[]): ScanFrame {
    const long = Math.max(width, height);
    const f = this.tracker.push(blobs, width, height, t);
    const located = this.pose.update(f.points, width, height);
    if (located) this.tracker.suggest(this.pose.project(width, height, true), 0.008 * long);
    const fast = f.speed > FAST * long;
    const out: ScanFrame = {
      width, height, tracks: f.tracks, fast, locked: f.locked,
      missing: located ? this.pose.project(width, height, false) : [], position: located ? this.pose.centre : null,
    };
    if (!fast && f.points.length >= MIN_POINTS && t - this.lastView >= MIN_GAP_MS && this.isNew(f.points, long)) {
      this.lastView = t;
      this.previous = new Map(f.points.map((p) => [p.i, p]));
      out.view = { width, height, points: f.points, up };
    }
    return out;
  }

  /** Whether the picture differs enough from the last view kept: LEDs moved relative to each other, or others came in. */
  private isNew(points: ViewDetections["points"], long: number): boolean {
    const both = points.filter((p) => this.previous.has(p.i));
    if (both.length < 0.8 * points.length) return true;
    const moves = both.map((p) => Math.hypot(p.u - this.previous.get(p.i)!.u, p.v - this.previous.get(p.i)!.v)).sort((a, b) => a - b);
    return moves[moves.length >> 1] > 0.03 * long;
  }
}

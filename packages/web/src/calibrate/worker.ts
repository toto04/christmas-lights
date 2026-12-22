// Stabilise + decode one spot, and solve all spots, off the page's thread.
import { decodeView, type ViewDetections, type GrayImage } from "@xmas/engine/calibration/decode.ts";
import { solveViews, type SolveResult } from "@xmas/engine/calibration/solve.ts";
import { stabilize } from "@xmas/engine/calibration/stabilize.ts";

export type Job =
  | { type: "decode"; frames: GrayImage[]; ledCount: number }
  | { type: "solve"; views: ViewDetections[]; strands: number[] };
export interface Decoded {
  det: ViewDetections;
  /** The "on" frame, to show what was captured. */
  still: GrayImage;
  problem?: "moved" | "few-leds";
  maxShift: number;
}
export type Reply = { id: number; result?: Decoded | SolveResult | null; error?: string };

function run(job: Job): Decoded | SolveResult | null {
  if (job.type === "solve") return solveViews(job.views, job.strands);
  const s = stabilize(job.frames);
  return { det: decodeView(s.frames, job.ledCount), still: job.frames[1]!, problem: s.problem, maxShift: s.maxShift };
}

self.onmessage = (e: MessageEvent<Job & { id: number }>) => {
  let reply: Reply;
  try {
    reply = { id: e.data.id, result: run(e.data) };
  } catch (err) {
    reply = { id: e.data.id, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};

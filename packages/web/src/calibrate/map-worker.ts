// The growing map (LiveMap), in its own thread: an update takes longer than a frame.
import type { ViewDetections } from "@xmas/engine/calibration/decode.ts";
import { LiveMap } from "@xmas/engine/calibration/live-map.ts";
import type { SolveResult } from "@xmas/engine/calibration/solve.ts";

export type MapMsg = { type: "reset"; strands: number[] } | { type: "add"; views: ViewDetections[] } | { type: "finish" };
export interface MapReply { type: "add" | "finish"; result: SolveResult | null; error?: string }

let map: LiveMap | undefined;
self.onmessage = (e: MessageEvent<MapMsg>) => {
  const m = e.data;
  if (m.type === "reset") { map = new LiveMap(m.strands); return; }
  let reply: MapReply;
  try {
    reply = { type: m.type, result: (m.type === "add" ? map?.add(...m.views) : map?.finish()) ?? null };
  } catch (err) {
    reply = { type: m.type, result: null, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};

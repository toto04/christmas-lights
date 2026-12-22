// Per frame: find the spots, follow them, name them (LiveScan). Also keeps a recording of the walk.
import { BlobFinder } from "@xmas/engine/calibration/live-blobs.ts";
import { packFrame } from "@xmas/engine/calibration/live-log.ts";
import { LiveScan, type ScanFrame } from "@xmas/engine/calibration/live-scan.ts";
import type { Coords } from "@xmas/engine/types.ts";

export type ScanMsg =
  | { type: "reset"; ledCount: number }
  | { type: "map"; coords: Coords; focal: number }
  | { type: "frame"; width: number; height: number; data: ArrayBuffer; t: number; up?: number[] }
  | { type: "log" };
export type ScanReply = { type: "frame"; frame: ScanFrame } | { type: "log"; data: Blob } | { type: "error"; message: string };

const MAX_LOG = 30e6;
const finder = new BlobFinder();
let scan: LiveScan | undefined;
let log: Uint8Array[] = [];
let size = 0;

const reply = (m: ScanReply) => self.postMessage(m);
self.onmessage = (e: MessageEvent<ScanMsg>) => {
  const m = e.data;
  try {
    if (m.type === "reset") { scan = new LiveScan(m.ledCount); log = []; size = 0; }
    else if (m.type === "map") scan?.setMap(m.coords, m.focal);
    else if (m.type === "log") reply({ type: "log", data: new Blob(log as BlobPart[]) });
    else if (scan) {
      const { width, height, t, up } = m;
      const blobs = finder.find({ width, height, data: new Uint8ClampedArray(m.data) });
      if (size < MAX_LOG) { const p = packFrame({ t, width, height, up, blobs }); log.push(p); size += p.length; }
      reply({ type: "frame", frame: scan.push(blobs, width, height, t, up) });
    }
  } catch (err) {
    reply({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};

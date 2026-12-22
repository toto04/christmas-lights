// bun scripts/replay-walk.ts <recording.bin> [out-coords.json]: run a recorded calibration walk (data/cal-logs) again.
import { DEFAULT_STRANDS } from "../packages/engine/src/types.ts";
import { unpackFrames } from "../packages/engine/src/calibration/live-log.ts";
import { LiveMap } from "../packages/engine/src/calibration/live-map.ts";
import { LiveScan } from "../packages/engine/src/calibration/live-scan.ts";

const [file, out] = process.argv.slice(2);
if (!file) throw new Error("usage: bun scripts/replay-walk.ts <recording.bin> [out-coords.json]");
const scan = new LiveScan(DEFAULT_STRANDS.reduce((a, b) => a + b, 0)), map = new LiveMap(DEFAULT_STRANDS);
let start = NaN, report = 0, frames = 0, spots = 0, named = 0, locked = 0, fast = 0, views = 0;
for (const f of unpackFrames(await Bun.file(file).bytes())) {
  if (Number.isNaN(start)) start = f.t;
  const r = scan.push(f.blobs, f.width, f.height, f.t, f.up);
  frames++; spots += f.blobs.n; named += r.tracks.filter((k) => k.id >= 0).length; locked += +r.locked; fast += +r.fast;
  if (r.view) {
    views++;
    const got = map.add(r.view);
    if (got) scan.setMap(got.coords, got.focal);
    if (got && f.t - report > 5000) { report = f.t; console.log(`${((f.t - start) / 1000).toFixed(0)} s: ${got.measured} measured, ${got.views.filter((v) => v.registered).length}/${map.size} views placed`); }
  }
}
console.log({ frames, spots: spots / frames, named: named / frames, locked: locked / frames, fast: fast / frames, views });
const end = map.finish();
console.log(end ? `finished: ${end.measured} measured, focal ${end.focal.toFixed(3)}` : "no map");
if (end && out) await Bun.write(out, JSON.stringify(end.coords));

// Pictures of every scene for the portal's scene picker, rendered by the real engine on the sample tree.
// Run after adding a scene: bun scripts/thumbs.ts [scene id...]   (needs ffmpeg; writes packages/web/public/scenes/<id>.jpg)
// A scene without one gets a plain tile, so this is optional.
import { mkdirSync } from "node:fs";
import { Engine, coordsBounds, coordsToPositions, sampleTree, scenes } from "../packages/engine/src/index.ts";
import { Projection } from "../packages/engine/src/scenes/projection.ts";

const W = 144, H = 180, FROM = 12, TO = 72, EVERY = 1; // seconds of the scene to choose the picture from
const OUT = new URL("../packages/web/public/scenes/", import.meta.url).pathname;
const coords = sampleTree([400, 400, 400, 400]); // denser than the real one: the picture is tiny
const n = coords.leds.length;
const proj = new Projection({ positions: coordsToPositions(coords), count: n, bounds: coordsBounds(coords), strands: coords.strands }, W, H);
proj.update({ az: 45, el: 10, dist: 4.8, zoom: 1.2, lift: 0, far: 0.35 });

/** Lively and colourful beats dark, flat or blown out. */
function score(f: Uint8Array): number {
  let light = 0, colour = 0, sq = 0;
  for (let i = 0; i < f.length; i += 3) {
    const r = f[i]! / 255, g = f[i + 1]! / 255, b = f[i + 2]! / 255, y = Math.cbrt((r + g + b) / 3);
    light += y; sq += y * y; colour += Math.cbrt(Math.max(r, g, b)) - Math.cbrt(Math.min(r, g, b));
  }
  light /= n; colour /= n;
  const contrast = Math.sqrt(Math.max(0, sq / n - light * light));
  return Math.min(light, 0.6) + colour + 1.5 * contrast;
}

/** LEDs as soft dots with a halo, added up in linear light. */
async function draw(id: string, f: Uint8Array) {
  const img = new Float32Array(3 * W * H);
  for (let i = 0; i < n; i++) {
    const cx = proj.px[i]!, cy = proj.py[i]!, w = proj.weight[i]!;
    for (let y = Math.max(0, Math.floor(cy - 9)); y <= Math.min(H - 1, cy + 9); y++)
      for (let x = Math.max(0, Math.floor(cx - 9)); x <= Math.min(W - 1, cx + 9); x++) {
        const d2 = (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2;
        const a = w * (Math.exp(-d2 / 2.2) + 0.09 * Math.exp(-d2 / 18));
        for (let c = 0; c < 3; c++) img[3 * (y * W + x) + c]! += a * (f[3 * i + c]! / 255 + 0.004);
      }
  }
  const px = new Uint8Array(3 * W * H);
  const bg = [0x0b, 0x11, 0x0f];
  for (let i = 0; i < img.length; i++) px[i] = Math.min(255, bg[i % 3]! + 255 * (1 - Math.exp(-1.9 * img[i]!)) ** (1 / 2.2));
  const p = Bun.spawn(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${W}x${H}`, "-i", "-", "-q:v", "4", `${OUT}${id}.jpg`], { stdin: new Blob([px]) });
  if (await p.exited) throw new Error(`ffmpeg failed on ${id}`);
}

function best(id: string): Uint8Array {
  const e = new Engine({ coords, scenes, initialScene: id, output: { maxCurrentA: 1e6, dither: false } });
  let top = -1, frame = new Uint8Array(3 * n), next = FROM;
  for (let t = 0; t < TO; t += 1 / 30) {
    const f = e.tick(1 / 30);
    if (t < next) continue;
    next += EVERY;
    const s = score(f);
    if (s > top) { top = s; frame = f.slice(); }
  }
  return frame;
}

mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2), AUTO = "auto-show";
for (const s of scenes) if (s.id !== AUTO && (!only.length || only.includes(s.id))) { await draw(s.id, best(s.id)); console.log(s.id); }

// the auto show plays them all: one slanted band of the tree each
if (!only.length || only.includes(AUTO)) {
  const bands = ["aurora", "fire", "rainbow-sweep", "living-patterns", "candy-cane"].filter((id) => scenes.some((s) => s.id === id)).map(best);
  const f = new Uint8Array(3 * n);
  for (let i = 0; i < n; i++) {
    const k = Math.floor(((proj.py[i]! + 0.35 * proj.px[i]!) / (H + 0.35 * W)) * bands.length);
    f.set(bands[Math.max(0, Math.min(bands.length - 1, k))]!.subarray(3 * i, 3 * i + 3), 3 * i);
  }
  await draw(AUTO, f);
  console.log(AUTO);
}

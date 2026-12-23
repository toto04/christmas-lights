import { afterEach, expect, test } from "bun:test";
import { sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS } from "../../types.ts";
import { type ClipVideo, clipsScene, setClipOpener } from "./index.ts";

const coords = sampleTree(DEFAULT_STRANDS);
afterEach(() => setClipOpener(null));

/** 2 s at 10 fps: left half red, right half blue; the last second green. */
function fake(log: string[], audio?: string): ClipVideo {
  return {
    width: 64, height: 48, fps: 10, frames: 20, audio,
    read(k, out) {
      if (k < 0 || k >= 20) throw new Error(`frame ${k}`);
      for (let i = 0; i < 64 * 48; i++) out.set(k >= 10 ? [0, 255, 0] : i % 64 < 32 ? [255, 0, 0] : [0, 0, 255], 3 * i);
    },
    close() { log.push("close"); },
  };
}
const play = (eng: Engine, s: number) => { let b: Uint8Array = new Uint8Array(0); for (let k = 0; k < Math.round(s * 50); k++) b = eng.tick(1 / 50); return b; };
const mean = (b: Uint8Array, ch: number) => { let s = 0; for (let i = ch; i < b.length; i += 3) s += b[i]!; return (3 * s) / b.length; };

test("plays in colour, the right way round, loops after a gap, and closes what it opened", () => {
  const log: string[] = [];
  setClipOpener((id) => { log.push(id); return fake(log, "clip-a"); });
  const eng = new Engine({ coords, scenes: [clipsScene], simHz: 50 });
  eng.setScene("clips", { clip: "a", azimuth: 0 });
  let b = play(eng, 0.5);
  // from +x the viewer's left is -y
  let right = 0, wrong = 0; // LEDs above and below the picture stay dark
  for (const l of coords.leds) if (Math.abs(l.y) > 0.2) {
    const d = (b[3 * l.i]! - b[3 * l.i + 2]!) * -l.y;
    if (d > 0) right++; else if (d < 0) wrong++;
  }
  expect(wrong).toBe(0);
  expect(right).toBeGreaterThan(300);
  expect(eng.media()).toMatchObject({ audio: "clip-a", rate: 1, playing: true });
  expect(eng.media()!.time).toBeCloseTo(0.48, 1);
  b = play(eng, 1);
  expect(mean(b, 1)).toBeGreaterThan(50);
  expect(mean(b, 0)).toBe(0);
  b = play(eng, 1); // 2.5 s: in the gap
  expect(eng.media()!.playing).toBe(false);
  expect(b.every((v) => v === 0)).toBe(true);
  b = play(eng, 1); // 3.5 s: red and blue again
  expect(mean(b, 0)).toBeGreaterThan(20);
  eng.setParams({ clip: "b" });
  play(eng, 0.1);
  eng.setScene("clips");
  expect(log).toEqual(["a", "b", "close", "close"]); // the next one is open before the last one closes
});

test("without a clip there is a test card", () => {
  setClipOpener(() => null);
  const eng = new Engine({ coords, scenes: [clipsScene] });
  eng.setScene("clips", { clip: "gone" });
  const b = play(eng, 1);
  for (let ch = 0; ch < 3; ch++) expect(mean(b, ch)).toBeGreaterThan(10);
  expect(eng.media()).toBeNull();
});

import { afterEach, expect, test } from "bun:test";
import { sampleTree } from "../coords.ts";
import { Engine } from "../engine.ts";
import { decodePicture, encodePicture } from "../protocol.ts";
import { encodeClip, parseClip, setClipLoader } from "./bad-apple/clip.ts";
import { setClipOpener } from "./clips/index.ts";
import { scenes } from "./index.ts";

afterEach(() => { setClipLoader(null); setClipOpener(null); });
const coords = sampleTree();
const picture = (id: string, params = {}) => {
  const eng = new Engine({ coords, scenes });
  eng.setScene(id, params);
  for (let k = 0; k < 10; k++) eng.tick(1 / 50);
  return eng.picture();
};

test("pictures survive the trip, and preview frames aren't mistaken for them", () => {
  const p = { width: 3, height: 2, aspect: 1.25, rgb: Uint8Array.from({ length: 18 }, (_, i) => i * 14) };
  expect(decodePicture(encodePicture(p))).toEqual(p);
  expect(decodePicture(new Uint8Array(2400))).toBeNull();
  expect(decodePicture(encodePicture(p).subarray(0, 20))).toBeNull();
});

test("a clip's picture has the clip's own colours", () => {
  setClipOpener(() => ({
    width: 4, height: 2, fps: 10, frames: 20, close() {},
    read(_k, out) { for (let i = 0; i < 8; i++) out.set(i % 4 < 2 ? [200, 30, 5] : [0, 128, 255], 3 * i); },
  }));
  const p = picture("clips", { clip: "x" })!;
  expect([p.width, p.height, p.aspect]).toEqual([4, 2, 2]);
  for (const [at, want] of [[0, [200, 30, 5]], [9, [0, 128, 255]]] as const) {
    for (let ch = 0; ch < 3; ch++) expect(Math.abs(p.rgb[at + ch]! - want[ch]!)).toBeLessThanOrEqual(1);
  }
});

test("bad apple's picture is in the chosen colours", () => {
  setClipLoader(() => parseClip(encodeClip(4, 2, 30, Uint8Array.from({ length: 8 * 60 }, (_, i) => (i % 4 < 2 ? 255 : 0)))));
  const p = picture("bad-apple", { light_color: "#ff8000", dark_color: "#000040" })!;
  expect([...p.rgb.subarray(0, 3)]).toEqual([255, 128, 0]);
  expect([...p.rgb.subarray(9, 12)]).toEqual([0, 0, 64]);
});

test("exactly the projected scenes have the view parameters; the others have no picture", () => {
  for (const s of scenes) expect([s.id, !!s.projected]).toEqual([s.id, s.params.some((p) => p.key === "azimuth") && s.params.some((p) => p.key === "far_side")]);
  expect(picture("snow") ?? null).toBeNull();
});

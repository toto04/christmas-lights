import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleTree } from "../../coords.ts";
import { Engine } from "../../engine.ts";
import { DEFAULT_STRANDS } from "../../types.ts";
import { doomScene } from "./index.ts";
import { DOOM_HZ, Doom, setDoomLoader } from "./wasm.ts";

const coords = sampleTree(DEFAULT_STRANDS);
const data = join(import.meta.dir, "../../../../../data");
const wasm = join(data, "doom.wasm"), wad = join(data, "doom1.wad");
// the engine and the WAD aren't in the repo (scripts/doom/build.ts); without them only the fallback is tested
const installed = existsSync(wasm) && existsSync(wad);
const files = () => ({ wasm: readFileSync(wasm), wad: readFileSync(wad) });
const engine = () => new Engine({ coords, scenes: [doomScene], simHz: 60 });
const mean = (b: Uint8Array, ch: number) => { let s = 0; for (let i = ch; i < b.length; i += 3) s += b[i]!; return (3 * s) / b.length; };

afterEach(() => setDoomLoader(null));

describe("doom", () => {
  test("glows red until the game is installed", () => {
    const b = engine().tick(1 / 50);
    expect(mean(b, 0)).toBeGreaterThan(5);
    expect(mean(b, 1) + mean(b, 2)).toBe(0);
  });

  test.skipIf(!installed)("plays its demos by itself, in sync, one picture per tic", () => {
    let frames = 0;
    const doom = new Doom(files(), () => frames++);
    const maps = new Set<number>();
    let kills = 0, melts = 0;
    for (let k = 0; k < DOOM_HZ * 200; k++) {
      const before = frames;
      doom.tick();
      expect(frames).toBeGreaterThan(before);
      if (frames - before > 1) melts++;
      maps.add(doom.map);
      kills = Math.max(kills, doom.kills);
    }
    expect(maps.size).toBeGreaterThanOrEqual(2); // the title screen and a level at least
    expect(melts).toBeGreaterThanOrEqual(1);
    expect(kills).toBeGreaterThan(10); // a demo out of sync shoots at walls
  });

  test.skipIf(!installed)("fills the tree with a moving picture, the same after a restart", () => {
    setDoomLoader(files);
    const play = () => {
      const eng = engine();
      const seen: Uint8Array[] = [];
      for (let k = 0; k < 50 * 12; k++) {
        const b = eng.tick(1 / 50);
        if (k % 50 === 49) seen.push(Uint8Array.from(b));
      }
      return seen;
    };
    const a = play();
    for (const b of a) {
      let lit = 0;
      for (let i = 0; i < coords.led_count; i++) if (b[3 * i]! + b[3 * i + 1]! + b[3 * i + 2]! > 6) lit++;
      expect(lit / coords.led_count).toBeGreaterThan(0.6);
    }
    let diff = 0;
    for (let i = 0; i < a[1]!.length; i++) diff += Math.abs(a[1]![i]! - a[10]![i]!);
    expect(diff / a[1]!.length).toBeGreaterThan(5);
    expect(play()).toEqual(a);
  });

  test.skipIf(!installed)("a broken WAD says why", () => {
    expect(() => new Doom({ ...files(), wad: new Uint8Array(100) }, () => {})).toThrow(/Doom quit: .*IWAD/);
  });
});

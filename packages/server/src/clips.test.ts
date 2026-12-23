import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { DEFAULT_STRANDS, Engine, SceneMemory, type ClipInfo, sampleTree, scenes, setClipOpener } from "@xmas/engine";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { ClipLibrary } from "./clips.ts";

const hasFfmpeg = !!Bun.which("ffmpeg") && !!Bun.which("ffprobe");
const tmp = mkdtempSync(join(tmpdir(), "xmas-clips-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const make = (name: string, ...args: string[]) => {
  const out = join(tmp, name);
  const r = Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", ...args, out]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return new Uint8Array(readFileSync(out));
};
async function until(ok: () => boolean, ms = 20_000) {
  for (const t0 = Date.now(); !ok();) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await Bun.sleep(10);
  }
}
const add = async (lib: ClipLibrary, name: string, bytes: Uint8Array, piece = 100_000) => {
  const { id } = await lib.create(name, bytes.length);
  for (let at = 0; at < bytes.length; at += piece) await lib.append(id, at, bytes.subarray(at, at + piece));
  return id;
};
const done = async (lib: ClipLibrary, id: string): Promise<ClipInfo> => {
  const get = () => lib.list().find((c) => c.id === id)!;
  await until(() => ["ready", "failed"].includes(get().status));
  return get();
};
/** Mean colour of the picture's left and right halves in frame k. */
const halves = (lib: ClipLibrary, id: string, k: number) => {
  const c = lib.open(id)!, px = new Uint8Array(3 * c.width * c.height), sum = [[0, 0, 0], [0, 0, 0]];
  c.read(k, px); c.close();
  for (let i = 0; i < c.width * c.height; i++) for (let ch = 0; ch < 3; ch++) sum[(i % c.width) * 2 < c.width ? 0 : 1]![ch]! += px[3 * i + ch]!;
  return sum.map((s) => s.map((v) => (2 * v) / (c.width * c.height)));
};

// left red, right blue; a second in, all green. With a tone.
const picture = "color=red:s=320x180:r=25:d=1,drawbox=x=160:w=160:h=180:color=blue:t=fill[a];color=0x00ff00:s=320x180:r=25:d=1[b];[a][b]concat";
const h264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];

describe("uploads", () => {
  test("pieces in order, retries allowed, nothing out of bounds", async () => {
    const dir = join(tmp, "up"), lib = new ClipLibrary(dir);
    const { id } = await lib.create("x", 10);
    await lib.append(id, 0, new Uint8Array(4).fill(1));
    await lib.append(id, 0, new Uint8Array(4).fill(1)); // the reply got lost
    expect(lib.append(id, 6, new Uint8Array(2))).rejects.toThrow("out of order");
    expect(lib.append(id, 4, new Uint8Array(7))).rejects.toThrow("outside");
    expect(lib.append(id, NaN, new Uint8Array(1))).rejects.toThrow("outside");
    expect(lib.append("ffffffff", 0, new Uint8Array(1))).rejects.toThrow("no such clip");
    expect(lib.list()[0]).toMatchObject({ status: "uploading", progress: 0.4 });
    expect(lib.create("", 5)).rejects.toThrow("name");
    expect(lib.create("x", 0)).rejects.toThrow("empty");
    expect(lib.create("x", 1e15)).rejects.toThrow("disk space");
    expect(new ClipLibrary(dir).list()).toEqual([]); // half an upload doesn't survive a restart
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe.skipIf(!hasFfmpeg)("conversion", () => {
  const lib = hasFfmpeg ? new ClipLibrary(join(tmp, "lib")) : null!;
  let video: Uint8Array, id = "";
  beforeAll(async () => {
    video = make("v.mp4", "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", "sine=440:d=2", ...h264, "-c:a", "aac");
    id = await add(lib, "Red & blue", video);
  });

  test("keeps the shape, the rate, the colours and the sound; drops the original", async () => {
    const c = await done(lib, id);
    expect(c).toMatchObject({ name: "Red & blue", status: "ready", audio: true });
    expect(c.duration).toBeCloseTo(2, 1);
    const v = lib.open(id)!;
    expect([v.width, v.height, v.fps, v.audio]).toEqual([86, 48, 25, `clip-${id}`]);
    v.close();
    const [l, r] = halves(lib, id, 5);
    expect(l![0]).toBeGreaterThan(200); expect(l![2]).toBeLessThan(40);
    expect(r![2]).toBeGreaterThan(200); expect(r![0]).toBeLessThan(40);
    expect(halves(lib, id, 40)[0]![1]).toBeGreaterThan(200); // green in the second half: frames are where they should be
    expect(readdirSync(join(tmp, "lib", id)).sort()).toEqual(["audio.m4a", "meta.json", "video.ppm"]);
    const again = new ClipLibrary(join(tmp, "lib"));
    expect(again.list()).toEqual(lib.list());
  });

  test("portrait phone video: the rotation flag is honoured, 60 fps halved, no sound", async () => {
    const flat = join(tmp, "flat.mp4");
    make("flat.mp4", "-f", "lavfi", "-i", "color=red:s=320x180:r=60:d=1,drawbox=x=160:w=160:h=180:color=blue:t=fill", ...h264);
    const p = await add(lib, "p", make("rot.mp4", "-display_rotation", "90", "-i", flat, "-c", "copy"));
    expect(await done(lib, p)).toMatchObject({ status: "ready", audio: false });
    const v = lib.open(p)!;
    expect([v.width, v.height, v.fps, v.frames]).toEqual([28, 48, 30, 30]);
    v.close();
    expect(lib.audioPath(p)).toBeNull();
  });

  test("10-bit HDR, as iPhones record", async () => {
    const hdr = make("hdr.mp4", "-f", "lavfi", "-i", picture, ...h264.slice(0, -1), "yuv420p10le",
      "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc");
    const p = await add(lib, "hdr", hdr);
    expect(await done(lib, p)).toMatchObject({ status: "ready" });
    const [l, r] = halves(lib, p, 5);
    expect(l![0]).toBeGreaterThan(2 * l![2]!);
    expect(r![2]).toBeGreaterThan(2 * r![0]!);
  });

  test("files that aren't videos fail with a reason, and leave nothing big behind", async () => {
    const junk = await done(lib, await add(lib, "junk", new Uint8Array(5000).fill(7)));
    expect(junk.status).toBe("failed");
    expect(junk.error).toContain("not a video");
    expect(junk.error).not.toContain(tmp);
    const song = await done(lib, await add(lib, "song", make("s.m4a", "-f", "lavfi", "-i", "sine=440:d=1", "-c:a", "aac")));
    expect(song.error).toContain("no picture");
    expect(readdirSync(join(tmp, "lib", song.id))).toEqual([]);
    // playlists must not make ffmpeg read other files
    for (const text of [`#EXTM3U\n#EXTINF:2,\nfile://${join(tmp, "v.mp4")}\n#EXT-X-ENDLIST\n`, `ffconcat version 1.0\nfile meta.json\n`]) {
      expect((await done(lib, await add(lib, "list", new TextEncoder().encode(text)))).status).toBe("failed");
    }
  });

  test("deleting a clip while it converts stops the conversion", async () => {
    const long = make("long.mp4", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=20", ...h264);
    const p = await add(lib, "long", long, 5e6);
    await until(() => existsSync(join(tmp, "lib", p, "video.ppm"))); // ffmpeg is at it
    expect(lib.list()[0]!.status).toBe("converting");
    await lib.remove(p);
    expect(existsSync(join(tmp, "lib", p))).toBe(false);
    const next = await add(lib, "next", video); // and the queue goes on
    expect((await done(lib, next)).status).toBe("ready");
    expect(existsSync(join(tmp, "lib", p))).toBe(false);
  });

  test("over HTTP: upload, play with the view kept, sound, delete", async () => {
    const lib = new ClipLibrary(join(tmp, "http"));
    setClipOpener((id) => lib.open(id));
    const coords = sampleTree(DEFAULT_STRANDS);
    const engine = new Engine({ coords, scenes, initialScene: "clips" });
    const memory = new SceneMemory(scenes);
    const app = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: tmp, webDist: "/nonexistent", clips: lib, memory });
    const url = `http://localhost:${app.port}`;
    const ws = new WebSocket(`ws://localhost:${app.port}/ws`);
    ws.binaryType = "arraybuffer";
    let clips: ClipInfo[] = [], media: any = null, frame = new Uint8Array(0), sceneId = "", params: any = {};
    const seen = new Set<string>();
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") { frame = new Uint8Array(e.data as ArrayBuffer); return; }
      const m = JSON.parse(e.data);
      if (m.type === "clips") { clips = m.clips; for (const c of clips) seen.add(c.status); }
      if (m.type === "media") media = m.media;
      if (m.state) { sceneId = m.state.sceneId; params = m.state.params; }
    };
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    const mean = (ch: number) => { let s = 0; for (let i = ch; i < frame.length; i += 3) s += frame[i]!; return (3 * s) / frame.length; };
    try {
      await until(() => frame.length > 0 && mean(0) > 5); // the test card
      const upload = async (name: string) => {
        const { id } = (await (await fetch(`${url}/api/clips`, { method: "POST", body: JSON.stringify({ name, size: video.length }) })).json()) as ClipInfo;
        for (let at = 0; at < video.length; at += 5000) {
          expect((await fetch(`${url}/api/clips/${id}?offset=${at}`, { method: "PUT", body: video.slice(at, at + 5000) })).status).toBe(200);
        }
        await until(() => clips.some((c) => c.id === id && c.status === "ready"));
        return id;
      };
      const a = await upload("a");
      expect([...seen]).toContain("converting");
      await until(() => params.clip === a); // the first clip replaces the test card
      const b = await upload("b");
      send({ type: "setParams", params: { azimuth: 200 } });
      send({ type: "playClip", id: b });
      await until(() => params.clip === b);
      expect(params.azimuth).toBe(200);
      await until(() => media?.audio === `clip-${b}` && media.playing);
      const r = await fetch(`${url}/api/audio/clip-${b}`, { headers: { range: "bytes=4-7" } });
      expect([r.status, await r.text()]).toEqual([206, "ftyp"]);
      await until(() => media.playing && media.time > 1.2 && media.time < 1.9);
      expect(mean(1)).toBeGreaterThan(4 * (mean(0) + mean(2) + 1)); // the green half, through the whole pipeline

      send({ type: "setScene", id: "rainbow" === scenes[1]!.id ? scenes[2]!.id : scenes[1]!.id });
      await until(() => sceneId !== "clips");
      expect(memory.recall("clips")).toMatchObject({ clip: b, azimuth: 200 });
      send({ type: "setScene", id: "clips" });
      await until(() => sceneId === "clips");
      expect(params).toMatchObject({ clip: b, azimuth: 200 });

      expect((await fetch(`${url}/api/clips/${b}`, { method: "DELETE" })).status).toBe(200);
      await until(() => params.clip === a && clips.length === 1); // falls back to what's left
      expect((await fetch(`${url}/api/audio/clip-${b}`)).status).toBe(404);
      expect((await fetch(`${url}/api/clips/${b}`, { method: "DELETE" })).status).toBe(404);
      expect((await fetch(`${url}/api/clips/..%2f..%2f`, { method: "DELETE" })).status).toBe(404);
    } finally {
      ws.close(); app.stop(); setClipOpener(null);
    }
  }, 30_000);
});

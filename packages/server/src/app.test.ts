import { afterAll, expect, test } from "bun:test";
import { type Coords, decodePicture } from "@xmas/engine";
import { createApp } from "./app.ts";
import { startWledPoll } from "./wled.ts";

// Fake engine so this test is independent of the real Engine / calibration stubs.
const N = 4;
const coords: Coords = {
  version: 1, created: "x", led_count: N, convention: "gift-normalized", strands: [N],
  leds: Array.from({ length: N }, (_, i) => ({ i, x: 0, y: 0, z: i / N, confidence: 1, interpolated: false })),
};
let st = { sceneId: "a", params: {}, output: {} as any };
const engine: any = {
  scenes: [{ id: "a", name: "A", params: [], create() {} }],
  get state() { return st; },
  setScene(id: string) { st = { ...st, sceneId: id }; },
  setParams() {}, setOutput() {}, setCoords() {}, input() {},
  tick: () => new Uint8Array(3 * N),
  renderMask: () => new Uint8Array(3 * N),
};
const app = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent" });
afterAll(() => app.stop());

test("GET /api/state and /api/coords", async () => {
  const s = await (await fetch(`http://localhost:${app.port}/api/state`)).json();
  expect(s.sceneId).toBe("a");
  expect(s.mode).toBe("show");
  const c = await (await fetch(`http://localhost:${app.port}/api/coords`)).json();
  expect(c.led_count).toBe(N);
});

test("websocket hello", async () => {
  const ws = new WebSocket(`ws://localhost:${app.port}/ws`);
  const msg = await new Promise<any>((res) => (ws.onmessage = (e) => res(JSON.parse(String(e.data)))));
  expect(msg.type).toBe("hello");
  expect(msg.scenes[0].create).toBeUndefined();
  ws.close();
});

const mode = async () => (await (await fetch(`http://localhost:${app.port}/api/state`)).json()).mode;

test("calibration ends when the client driving it disconnects", async () => {
  const [phone, other] = [0, 1].map(() => new WebSocket(`ws://localhost:${app.port}/ws`));
  await Promise.all([phone!, other!].map((w) => new Promise((r) => (w.onopen = r))));
  phone!.send(JSON.stringify({ type: "cal.start", level: 50 }));
  await Bun.sleep(50);
  other!.close();
  await Bun.sleep(50);
  expect(await mode()).toBe("calibration");
  phone!.close();
  await Bun.sleep(50);
  expect(await mode()).toBe("show");
});

test("the colour code runs on its own until calibration stops", async () => {
  const frames: Uint8Array[] = [];
  const a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", ddp: { send: (f) => { frames.push(f.slice()); } } });
  try {
    const phone = new WebSocket(`ws://localhost:${a.port}/ws`);
    await new Promise((r) => (phone.onopen = r));
    phone.send(JSON.stringify({ type: "cal.run", level: 50 }));
    await Bun.sleep(700);
    const lit = frames.filter((f) => f.some((v) => v)), steps = lit.filter((f, k) => !k || f.join() !== lit[k - 1]!.join());
    expect(steps.length).toBeGreaterThanOrEqual(5);
    expect(steps.length).toBeLessThanOrEqual(8);
    phone.send(JSON.stringify({ type: "cal.stop" }));
    await Bun.sleep(100);
    frames.length = 0;
    await Bun.sleep(100);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((f) => f.every((v) => v === 0))).toBe(true); // the fake engine's frames
    phone.close();
  } finally {
    a.stop();
  }
});

test("unknown scene id is a 400", async () => {
  const r = await fetch(`http://localhost:${app.port}/api/scene`, { method: "POST", body: JSON.stringify({ id: "nope" }) });
  expect(r.status).toBe(400);
});

test("no frames are sent while WLED is off, even if a poll is lost", async () => {
  let sent = 0;
  const a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", ddp: { send: () => { sent++; } } });
  const wled = Bun.serve({ port: 0, fetch: () => Response.json({ on: false }) });
  const poll = startWledPoll(`localhost:${wled.port}`, a.setWled, 30);
  try {
    await Bun.sleep(100);
    await wled.stop(true);
    await Bun.sleep(100);
    expect(poll.status()).toEqual({ reachable: false, on: false });
    sent = 0;
    await Bun.sleep(100);
    expect(sent).toBe(0);
  } finally {
    poll.stop();
    a.stop();
  }
});

test("soundtrack: playhead goes out over the socket, the file is served with byte ranges", async () => {
  const dir = "/tmp/xmas-test-data-audio";
  await Bun.write(`${dir}/song.m4a`, new Uint8Array(1000).map((_, i) => i & 255));
  let time = 12.5;
  const a = createApp({ engine: { ...engine, media: () => ({ audio: "song", time, rate: 1, playing: true }) }, coords, httpPort: 0, fps: 50, dataDir: dir, webDist: "/nonexistent" });
  try {
    const ws = new WebSocket(`ws://localhost:${a.port}/ws`);
    const media: any[] = [];
    ws.onmessage = (e) => { if (typeof e.data !== "string") return; const m = JSON.parse(e.data); if (m.type === "media") media.push(m.media); };
    await Bun.sleep(700);
    time = 13;
    await Bun.sleep(600);
    expect(media[0]).toEqual({ audio: "song", time: 12.5, rate: 1, playing: true });
    expect(media.some((m) => m.time === 13)).toBe(true);
    ws.send(JSON.stringify({ type: "cal.start", level: 50 }));
    await Bun.sleep(50);
    expect(media.at(-1)).toBeNull(); // silent while calibrating
    ws.close();

    const url = `http://localhost:${a.port}/api/audio/song`;
    const whole = await fetch(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect((await whole.bytes()).length).toBe(1000);
    const part = await fetch(url, { headers: { range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 10-19/1000");
    expect([...(await part.bytes())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const tail = await fetch(url, { headers: { range: "bytes=-4" } });
    expect([...(await tail.bytes())]).toEqual([996 & 255, 997 & 255, 998 & 255, 999 & 255]);
    expect((await fetch(`http://localhost:${a.port}/api/audio/..%2Fsecret`)).status).toBe(404);
    expect((await fetch(`http://localhost:${a.port}/api/audio/missing`)).status).toBe(404);
  } finally {
    a.stop();
  }
});

test("restartScene recreates the active scene with its current params", async () => {
  const calls: unknown[][] = [];
  const e = { ...engine, get state() { return { sceneId: "a", params: { azimuth: 200 }, output: {} }; }, setScene: (...a: unknown[]) => { calls.push(a); } };
  const a = createApp({ engine: e, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent" });
  try {
    const ws = new WebSocket(`ws://localhost:${a.port}/ws`);
    await new Promise((r) => (ws.onopen = r));
    ws.send(JSON.stringify({ type: "restartScene" }));
    await Bun.sleep(50);
    expect(calls).toEqual([["a", { azimuth: 200 }]]);
    ws.close();
  } finally {
    a.stop();
  }
});

test("flat pictures go only to the clients that asked, and stop when they say so", async () => {
  const p = { width: 2, height: 1, aspect: 2, rgb: new Uint8Array([1, 2, 3, 4, 5, 6]) };
  const a = createApp({ engine: { ...engine, picture: () => p }, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent" });
  try {
    const got = [0, 0], [one, two] = [0, 1].map((k) => {
      const ws = new WebSocket(`ws://localhost:${a.port}/ws`);
      ws.binaryType = "arraybuffer";
      ws.onmessage = (e) => { if (typeof e.data !== "string" && decodePicture(new Uint8Array(e.data as ArrayBuffer))) got[k]!++; };
      return ws;
    });
    await Promise.all([one!, two!].map((w) => new Promise((r) => (w.onopen = r))));
    one!.send(JSON.stringify({ type: "picture", on: true }));
    await Bun.sleep(300);
    expect(got[0]).toBeGreaterThan(3);
    expect(got[1]).toBe(0);
    one!.send(JSON.stringify({ type: "picture", on: false }));
    await Bun.sleep(60);
    const before = got[0];
    await Bun.sleep(150);
    expect(got[0]).toBe(before!);
    one!.close(); two!.close();
  } finally {
    a.stop();
  }
});

import { afterAll, expect, test } from "bun:test";
import { type ClientMsg, type Coords, Engine, type ParamSpec, type Preset, SceneMemory, decodePicture, defaultId, sampleTree } from "@xmas/engine";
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
  a.setWled({ reachable: true, held: false });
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

test("frames go out while WLED answers: one lost poll doesn't matter, a WLED that is gone gets none", async () => {
  let sent = 0, lose = 0;
  const a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", ddp: { send: () => { sent++; } } });
  const reachable = async () => (await (await fetch(`http://localhost:${a.port}/api/state`)).json()).wled.reachable;
  const wled = Bun.serve({ port: 0, fetch: () => (lose-- > 0 ? new Response("", { status: 500 }) : Response.json({ on: false })) });
  await Bun.sleep(60);
  expect(sent).toBe(0); // not before it has answered
  const seen: boolean[] = [];
  const poll = startWledPoll(`localhost:${wled.port}`, (s) => { seen.push(s.reachable); a.setWled(s); }, 30);
  try {
    await Bun.sleep(100);
    expect(sent).toBeGreaterThan(0);
    lose = 2;
    await Bun.sleep(150);
    expect(seen).toEqual([true]);
    await wled.stop(true);
    await Bun.sleep(250);
    expect(await reachable()).toBe(false);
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

test("scenes keep their parameters, presets are saved, applied across scenes, updated and undone", async () => {
  const real = sampleTree([20]);
  const speed = (def: number): ParamSpec => ({ key: "speed", label: "Speed", type: "number", min: 0, max: 10, default: def });
  const scene = (id: string, def: number) => ({ id, name: id, params: [speed(def)], create: () => ({ step() {}, sample() {} }) });
  const e = new Engine({ coords: real, scenes: [scene("one", 1), scene("two", 2)] });
  const saved: Preset[][] = [];
  const a = createApp({ engine: e, coords: real, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", onPresets: (p) => { saved.push(p); } });
  try {
    let state: any, presets: Preset[] = [], favourites: string[] = [], error = "";
    const ws = new WebSocket(`ws://localhost:${a.port}/ws`);
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      const m = JSON.parse(ev.data);
      if (m.state) state = m.state;
      if (m.type === "presets") { presets = m.presets; favourites = m.favourites; }
      if (m.type === "error") error = m.message;
    };
    await new Promise((r) => (ws.onopen = r));
    const send = async (m: ClientMsg) => { ws.send(JSON.stringify(m)); await Bun.sleep(40); };
    const now = () => [state.sceneId, state.params.speed, state.preset];

    await send({ type: "setParams", params: { speed: 5, junk: 1 } });
    expect(state.params).toEqual({ speed: 5 });
    await send({ type: "setScene", id: "two" });
    expect(now()).toEqual(["two", 2, null]);
    await send({ type: "setScene", id: "one" });
    expect(now()).toEqual(["one", 5, null]);

    await send({ type: "savePreset", sceneId: "one", name: "Fast" });
    const id = presets[0]!.id;
    expect(presets).toEqual([{ id, sceneId: "one", name: "Fast", params: { speed: 5 } }]);
    expect(saved.at(-1)).toEqual(presets);
    expect(now()).toEqual(["one", 5, id]);
    await send({ type: "setParams", params: { speed: 6 } });
    expect(now()).toEqual(["one", 6, id]); // changed, but still based on it
    await send({ type: "applyPreset", id: null });
    expect(now()).toEqual(["one", 1, null]);
    await send({ type: "setParams", params: { speed: 6 }, preset: id }); // undo
    expect(now()).toEqual(["one", 6, id]);

    await send({ type: "setScene", id: "two" });
    await send({ type: "applyPreset", id });
    expect(now()).toEqual(["one", 5, id]);
    await send({ type: "savePreset", sceneId: "two", name: "Oops" });
    expect(error).toContain("no longer on");
    expect(presets).toHaveLength(1);

    await send({ type: "setFavourite", id, on: true });
    await send({ type: "setFavourite", id: defaultId("two"), on: true });
    expect(favourites).toEqual([id, "default/two"]);
    await send({ type: "deletePreset", id });
    expect([presets.length, state.preset, favourites]).toEqual([0, null, ["default/two"]]);
    await send({ type: "savePreset", sceneId: "one", name: "Fast", params: { speed: 5 }, favourite: true }); // undo
    expect(now()).toEqual(["one", 5, presets[0]!.id]);
    expect(favourites).toEqual([presets[0]!.id, "default/two"]);
    await send({ type: "applyPreset", id: "default/two" });
    expect(now()).toEqual(["two", 2, null]);
    ws.close();
  } finally {
    a.stop();
  }
});

test("a WLED that is switched on by itself is switched off underneath, with no frames in between, and the show goes on", async () => {
  let on = true, posting = false, during = 0, sent = 0;
  const posts: any[] = [];
  const box = Bun.serve({ port: 0, async fetch(req) {
    if (req.method === "POST") {
      posting = true;
      posts.push(await req.json());
      await Bun.sleep(60);
      on = posts.at(-1).on;
      posting = false;
    }
    return Response.json({ on });
  } });
  const a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent",
    ddp: { send: () => { sent++; if (posting) during++; } } });
  const poll = startWledPoll(`localhost:${box.port}`, a.setWled, 30);
  try {
    await Bun.sleep(300);
    expect(posts).toEqual([{ on: false, tt: 0, live: false }]);
    expect(sent).toBeGreaterThan(0);
    on = true; // while the show is running
    await Bun.sleep(300);
    expect([posts.length, on, during]).toEqual([2, false, 0]);
    sent = 0;
    await Bun.sleep(100);
    expect(sent).toBeGreaterThan(0);
  } finally {
    poll.stop(); a.stop(); await box.stop(true);
  }
});

test("the lights' switch: a last black frame, then nothing", async () => {
  const frames: Uint8Array[] = [];
  const a = createApp({ engine: { ...engine, tick: () => new Uint8Array(3 * N).fill(9) }, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", ddp: { send: (f) => { frames.push(f.slice()); } } });
  const power = async (on: boolean) => (await (await fetch(`http://localhost:${a.port}/api/power`, { method: "POST", body: JSON.stringify({ on }) })).json()).streaming;
  try {
    a.setWled({ reachable: true, held: false });
    await Bun.sleep(100);
    expect(await power(false)).toBe(false);
    const n = frames.length;
    expect([...frames.at(-1)!]).toEqual(Array(3 * N).fill(0));
    await Bun.sleep(100);
    expect(frames.length).toBe(n);
    expect(await power(true)).toBe(true);
    await Bun.sleep(100);
    expect(frames.length).toBeGreaterThan(n);
  } finally {
    a.stop();
  }
});

test("the plug's readings reach the portal without being saved", async () => {
  let saved = 0;
  const a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", onPersist: () => { saved++; } });
  try {
    a.controller.setPlug({ on: true, watts: 17.6 });
    expect((await (await fetch(`http://localhost:${a.port}/api/state`)).json()).plug).toEqual({ on: true, watts: 17.6 });
    expect(saved).toBe(0);
  } finally {
    a.stop();
  }
});

test("POST /api/scene can name a preset", async () => {
  const real = sampleTree([20]);
  const params: ParamSpec[] = [{ key: "speed", label: "Speed", type: "number", min: 0, max: 10, default: 1 }];
  const e = new Engine({ coords: real, scenes: ["one", "two"].map((id) => ({ id, name: id, params, create: () => ({ step() {}, sample() {} }) })) });
  const memory = new SceneMemory(e.scenes);
  memory.save("two", "Fast", { speed: 9 });
  const a = createApp({ engine: e, coords: real, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", memory });
  const post = async (b: unknown) => { const r = await fetch(`http://localhost:${a.port}/api/scene`, { method: "POST", body: JSON.stringify(b) }); const s = await r.json(); return [r.status, s.sceneId ?? s.error, s.params?.speed]; };
  try {
    expect(await post({ id: "two", preset: "nope" })).toEqual([400, "no such preset nope", undefined]);
    expect(e.state.sceneId).toBe("one"); // refused as a whole
    expect(await post({ id: "two", preset: "fast" })).toEqual([200, "two", 9]);
    expect(await post({ id: "two", preset: "Default" })).toEqual([200, "two", 1]);
  } finally {
    a.stop();
  }
});

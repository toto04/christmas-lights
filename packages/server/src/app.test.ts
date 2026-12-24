import { afterAll, expect, test } from "bun:test";
import { type ClientMsg, type Coords, Engine, type ParamSpec, type Preset, SceneMemory, decodePicture, sampleTree } from "@xmas/engine";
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

test("scenes keep their parameters, presets are saved, applied across scenes, updated and undone", async () => {
  const real = sampleTree([20]);
  const speed = (def: number): ParamSpec => ({ key: "speed", label: "Speed", type: "number", min: 0, max: 10, default: def });
  const scene = (id: string, def: number) => ({ id, name: id, params: [speed(def)], create: () => ({ step() {}, sample() {} }) });
  const e = new Engine({ coords: real, scenes: [scene("one", 1), scene("two", 2)] });
  const saved: Preset[][] = [];
  const a = createApp({ engine: e, coords: real, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", onPresets: (p) => { saved.push(p); } });
  try {
    let state: any, presets: Preset[] = [], error = "";
    const ws = new WebSocket(`ws://localhost:${a.port}/ws`);
    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      const m = JSON.parse(ev.data);
      if (m.state) state = m.state;
      if (m.type === "presets") presets = m.presets;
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

    await send({ type: "deletePreset", id });
    expect([presets.length, state.preset]).toEqual([0, null]);
    await send({ type: "savePreset", sceneId: "one", name: "Fast", params: { speed: 5 } }); // undo
    expect(now()).toEqual(["one", 5, presets[0]!.id]);
    ws.close();
  } finally {
    a.stop();
  }
});

test("the power switch: the stream stops before WLED goes off, stays off, and comes back with it", async () => {
  // like the real one: a frame that arrives while it is off lights it up
  let on = true, broken = false, relit = 0, sent = 0;
  const box = Bun.serve({ port: 0, async fetch(req) {
    if (broken) return new Response("no", { status: 500 });
    if (req.method === "POST") on = ((await req.json()) as { on: boolean }).on;
    return Response.json({ on });
  } });
  let a: ReturnType<typeof createApp>;
  const wled = startWledPoll(`localhost:${box.port}`, (s) => a.setWled(s), 30);
  a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", power: wled.setPower,
    ddp: { send: () => { sent++; if (!on) relit++; } } });
  const power = (v: boolean) => fetch(`http://localhost:${a.port}/api/power`, { method: "POST", body: JSON.stringify({ on: v }) });
  try {
    await Bun.sleep(150);
    expect(sent).toBeGreaterThan(0);
    expect((await (await power(false)).json()).wled).toEqual({ reachable: true, on: false });
    sent = 0;
    await Bun.sleep(200);
    expect([on, sent, relit]).toEqual([false, 0, 0]);
    expect((await (await power(true)).json()).wled.on).toBe(true);
    await Bun.sleep(100);
    expect(on && sent > 0).toBe(true);
    broken = true;
    const r = await power(false);
    expect([r.status, (await r.json()).error]).toEqual([400, "the lights didn't answer, try again"]);
    expect(wled.status().on).toBe(true); // still on, so the show goes on
  } finally {
    wled.stop(); a.stop(); await box.stop(true);
  }
});

test("a WLED that is off isn't lit by a server that starts", async () => {
  let sent = 0;
  const a = createApp({ engine, coords, httpPort: 0, fps: 50, dataDir: "/tmp/xmas-test-data", webDist: "/nonexistent", power: async () => {}, ddp: { send: () => { sent++; } } });
  try {
    await Bun.sleep(100);
    a.setWled({ reachable: true, on: false });
    await Bun.sleep(100);
    expect(sent).toBe(0);
    a.setWled({ reachable: true, on: true });
    await Bun.sleep(100);
    expect(sent).toBeGreaterThan(0);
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

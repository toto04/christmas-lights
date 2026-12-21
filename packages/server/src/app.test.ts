import { afterAll, expect, test } from "bun:test";
import type { Coords } from "@xmas/engine";
import { createApp } from "./app.ts";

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

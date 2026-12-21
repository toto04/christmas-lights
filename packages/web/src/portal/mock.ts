// ?mock mode: no server. A fake connection with a dummy scene schema and fake animated frames.
import type { ClientMsg, ServerMsg, ServerState } from "@xmas/engine/protocol.ts";
import type { SceneInfo } from "@xmas/engine/types.ts";
import { DEFAULT_OUTPUT } from "@xmas/engine/types.ts";
import { sampleTree } from "@xmas/engine/coords.ts";

const scenes: SceneInfo[] = [
  { id: "rainbow", name: "Rainbow (mock)", params: [
    { key: "speed", label: "Speed", type: "number", min: 0, max: 3, step: 0.01, default: 0.5, unit: "Hz" },
    { key: "scale", label: "Scale", type: "number", min: 0.1, max: 5, default: 1 },
    { key: "mirror", label: "Mirror", type: "boolean", default: false },
    { key: "tint", label: "Tint", type: "color", default: "#ff8800" },
    { key: "axis", label: "Axis", type: "select", options: ["z", "angle"], default: "z" },
    { key: "gamma", label: "Gamma", type: "number", min: 0.5, max: 3, default: 1, advanced: true },
  ] },
  { id: "solid", name: "Solid (mock)", params: [{ key: "color", label: "Colour", type: "color", default: "#ffffff" }] },
];

export function mockConnect(onMessage: (m: ServerMsg) => void, onFrame: (rgb: Uint8Array) => void) {
  const coords = sampleTree();
  const state: ServerState = {
    mode: "show", streaming: true, sceneId: "rainbow", output: { ...DEFAULT_OUTPUT },
    params: { speed: 0.5, scale: 1, mirror: false, tint: "#ff8800", axis: "z", gamma: 1 },
    wled: { reachable: true, on: true },
  };
  const push = () => onMessage({ type: "state", state: structuredClone(state) });
  setTimeout(() => onMessage({ type: "hello", coords, scenes, state: structuredClone(state) }), 0);

  const frame = new Uint8Array(coords.leds.length * 3);
  const hue = (h: number) => [0, 2, 4].map((o) => Math.max(0, Math.min(1, Math.abs(((h * 6 + o) % 6) - 3) - 1)));
  setInterval(() => {
    if (!state.streaming) return frame.fill(0), onFrame(frame);
    const t = performance.now() / 1000, p = state.params as Record<string, number | string | boolean>;
    for (const l of coords.leds) {
      const k = state.sceneId === "solid" ? 0 : Number(p.scale) * (p.axis === "angle" ? Math.atan2(l.y, l.x) / 6.28 : l.z);
      const c = state.sceneId === "solid" ? [1, 1, 1] : hue(k + t * Number(p.speed));
      for (let j = 0; j < 3; j++) frame[l.i * 3 + j] = Math.round(255 * c[j] ** 2.2 * state.output.brightness);
    }
    onFrame(frame);
  }, 50);

  return {
    send(m: ClientMsg) {
      if (m.type === "setScene") { state.sceneId = m.id; state.params = {}; }
      else if (m.type === "setParams") Object.assign(state.params, m.params);
      else if (m.type === "setStreaming") state.streaming = m.on;
      else if (m.type === "setOutput") Object.assign(state.output, m.output);
      else return;
      push();
    },
    close() {},
  };
}

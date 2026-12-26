import { expect, test } from "bun:test";
import type { ServerState } from "@xmas/engine";
import type { Controller } from "./controller.ts";
import { createHaBridge, discoveryMessages, haTopics, handleCommand, stateMessages, type HaMqttClient } from "./ha.ts";

const scenes = [
  { id: "rainbow", name: "Rainbow" },
  { id: "fire", name: "Fire" },
];

function fakeController(state?: Partial<ServerState>) {
  const calls: string[] = [];
  let listener: ((s: ServerState) => void) | null = null, presetListener: (() => void) | null = null;
  const presets: { id: string; sceneId: string; name: string }[] = [{ id: "p1", sceneId: "fire", name: "Cosy" }];
  const s: ServerState = {
    mode: "show", streaming: true, sceneId: "rainbow", params: {}, preset: null,
    output: { brightness: 0.6, exposure: 1, toneMap: "reinhard", whiteBalance: [1, 1, 1], maxCurrentA: 15, mAPerChannel: 20, dither: true },
    wled: { reachable: true }, ...state,
  };
  const ctrl: Controller = {
    getState: () => s,
    listScenes: () => scenes,
    setScene: (id) => calls.push(`scene:${id}`),
    listFavourites: () => presets,
    applyPreset: (id) => calls.push(`preset:${id}`),
    onPresets: (cb) => { presetListener = cb; return () => { presetListener = null; }; },
    setStreaming: (on) => calls.push(`streaming:${on}`),
    setPlug: (p) => calls.push(`plug:${JSON.stringify(p)}`),
    setOutput: (o) => calls.push(`output:${JSON.stringify(o)}`),
    onState: (cb) => { listener = cb; return () => { listener = null; }; },
  };
  return { ctrl, calls, presets, emitPresets: () => presetListener?.(), hasPresetListener: () => presetListener !== null, emit: (st: ServerState) => listener?.(st), hasListener: () => listener !== null };
}

function fakeClient() {
  const handlers: Record<string, ((...a: any[]) => void)[]> = {};
  const published: { topic: string; payload: string; retain?: boolean }[] = [];
  const subscribed: string[] = [];
  let ended = false;
  const client: HaMqttClient = {
    on: (ev, cb) => { (handlers[ev] ??= []).push(cb); return client; },
    subscribe: (t) => { subscribed.push(...(Array.isArray(t) ? t : [t])); },
    publish: (topic, payload, opts) => { published.push({ topic, payload, retain: opts?.retain }); },
    end: () => { ended = true; },
  };
  return {
    client, published, subscribed,
    isEnded: () => ended,
    emit: (ev: string, ...args: any[]) => handlers[ev]?.forEach((cb) => cb(...args)),
  };
}

test("discovery: retained configs with the right component, topics and options", () => {
  const t = haTopics();
  const msgs = discoveryMessages("homeassistant", scenes, t);
  const byTopic = Object.fromEntries(msgs.map((m) => [m.topic, JSON.parse(m.payload)]));
  expect(Object.keys(byTopic).sort()).toEqual([
    "homeassistant/binary_sensor/xmas_tree_3d/controller/config",
    "homeassistant/number/xmas_tree_3d/brightness/config",
    "homeassistant/select/xmas_tree_3d/preset/config",
    "homeassistant/select/xmas_tree_3d/scene/config",
    "homeassistant/switch/xmas_tree_3d/show/config",
  ]);
  const scene = byTopic["homeassistant/select/xmas_tree_3d/scene/config"];
  expect(scene.options).toEqual(["Rainbow", "Fire"]);
  expect(scene.command_topic).toBe(t.sceneSet);
  expect(scene.state_topic).toBe(t.sceneState);
  expect(scene.availability_topic).toBe(t.availability);
  expect(scene.device.identifiers).toEqual(["xmas_tree_3d"]);
  expect(scene.device.name).toBe("Xmas Tree 3D");
  const show = byTopic["homeassistant/switch/xmas_tree_3d/show/config"];
  expect(show.name).toBe("Lights");
  expect(show.payload_on).toBe("ON");
  expect(show.command_topic).toBe(t.showSet);
  const bri = byTopic["homeassistant/number/xmas_tree_3d/brightness/config"];
  expect([bri.min, bri.max, bri.unit_of_measurement]).toEqual([0, 100, "%"]);
  expect(bri.command_topic).toBe(t.brightnessSet);
});

test("state messages map scene id to name, streaming and WLED to ON/OFF, brightness to 0..100", () => {
  const { ctrl } = fakeController({ streaming: false, sceneId: "fire" });
  const msgs = stateMessages(ctrl.getState(), scenes);
  const get = (topic: string) => msgs.find((m) => m.topic === topic)?.payload;
  expect(get(haTopics().showState)).toBe("OFF");
  expect(get(haTopics().controllerState)).toBe("ON");
  expect(stateMessages({ ...ctrl.getState(), wled: { reachable: false } }, scenes)).toContainEqual({ topic: haTopics().controllerState, payload: "OFF" });
  expect(get(haTopics().sceneState)).toBe("Fire");
  expect(get(haTopics().brightnessState)).toBe("60");
});

test("state message for unknown scene id is omitted", () => {
  const msgs = stateMessages(fakeController({ sceneId: "nope" }).ctrl.getState(), scenes);
  expect(msgs.some((m) => m.topic === haTopics().sceneState)).toBe(false);
});

test("commands call the controller", () => {
  const { ctrl, calls } = fakeController();
  const t = haTopics();
  expect(handleCommand(ctrl, scenes, t.sceneSet, "Fire")).toBe(true);
  expect(handleCommand(ctrl, scenes, t.showSet, "OFF")).toBe(true);
  expect(handleCommand(ctrl, scenes, t.showSet, "on")).toBe(true);
  expect(handleCommand(ctrl, scenes, t.brightnessSet, "35")).toBe(true);
  expect(handleCommand(ctrl, scenes, t.brightnessSet, "250")).toBe(true);
  expect(calls).toEqual([
    "scene:fire",
    "streaming:false",
    "streaming:true",
    `output:${JSON.stringify({ brightness: 0.35 })}`,
    `output:${JSON.stringify({ brightness: 1 })}`,
  ]);
});

test("invalid or foreign commands are rejected without touching the controller", () => {
  const { ctrl, calls } = fakeController();
  const t = haTopics();
  expect(handleCommand(ctrl, scenes, t.sceneSet, "Unknown")).toBe(false);
  expect(handleCommand(ctrl, scenes, t.showSet, "MAYBE")).toBe(false);
  expect(handleCommand(ctrl, scenes, t.brightnessSet, "bright")).toBe(false);
  expect(handleCommand(ctrl, scenes, "other/topic", "ON")).toBe(false);
  expect(calls).toEqual([]);
});

test("bridge: on connect publishes availability, discovery, state and subscribes to commands", () => {
  const { ctrl } = fakeController();
  const fc = fakeClient();
  createHaBridge(ctrl, fc.client);
  fc.emit("connect");
  const t = haTopics();
  expect(fc.published[0]).toEqual({ topic: t.availability, payload: "online", retain: true });
  expect(fc.published.filter((p) => p.topic.startsWith("homeassistant/")).length).toBe(5);
  expect(fc.published.every((p) => p.retain === true)).toBe(true);
  expect(fc.published.find((p) => p.topic === t.sceneState)?.payload).toBe("Rainbow");
  expect(fc.subscribed).toEqual([t.sceneSet, t.presetSet, t.showSet, t.brightnessSet, t.plug]);
});

test("bridge: incoming MQTT messages are routed to the controller; bad ones don't throw", () => {
  const { ctrl, calls } = fakeController();
  const fc = fakeClient();
  createHaBridge(ctrl, fc.client);
  const enc = (s: string) => new TextEncoder().encode(s);
  fc.emit("message", haTopics().sceneSet, enc("Fire"));
  fc.emit("message", haTopics().showSet, enc("OFF"));
  fc.emit("message", haTopics().sceneSet, enc("Nope"));
  expect(calls).toEqual(["scene:fire", "streaming:false"]);
});

test("bridge: state changes are republished; stop unsubscribes and sends offline", () => {
  const { ctrl, emit, hasListener } = fakeController();
  const fc = fakeClient();
  const bridge = createHaBridge(ctrl, fc.client);
  const before = fc.published.length;
  expect(hasListener()).toBe(true);
  emit(fakeController({ streaming: false }).ctrl.getState());
  expect(fc.published.slice(before).find((p) => p.topic === haTopics().showState)?.payload).toBe("OFF");
  bridge.stop();
  expect(hasListener()).toBe(false);
  expect(fc.published.at(-1)).toEqual({ topic: haTopics().availability, payload: "offline", retain: true });
  expect(fc.isEnded()).toBe(true);
});

test("bridge: client errors are logged, not thrown", () => {
  const { ctrl } = fakeController();
  const fc = fakeClient();
  createHaBridge(ctrl, fc.client);
  const orig = console.error;
  const logged: unknown[] = [];
  console.error = (...a: unknown[]) => { logged.push(a); };
  try {
    expect(() => fc.emit("error", new Error("ECONNREFUSED"))).not.toThrow();
  } finally {
    console.error = orig;
  }
  expect(logged.length).toBe(1);
});

test("the plug: on or off and its watts, anything else is refused", () => {
  const { ctrl, calls } = fakeController();
  const plug = (s: string) => handleCommand(ctrl, scenes, haTopics().plug, s);
  expect(['{"on":true,"watts":17.6}', '{"on":false,"watts":null}', '{"watts":3}', "on"].map(plug)).toEqual([true, true, false, false]);
  expect(calls).toEqual(['plug:{"on":true,"watts":17.6}', 'plug:{"on":false,"watts":null}']);
});

test("presets: options are the favourites of all scenes, state, commands, and a repeat of the state once new options are known", async () => {
  const { ctrl, calls, presets, emitPresets, hasPresetListener } = fakeController({ sceneId: "fire", preset: "p1" });
  const t = haTopics(), fc = fakeClient();
  const bridge = createHaBridge(ctrl, fc.client, { settleMs: 20 });
  const options = () => JSON.parse(fc.published.filter((p) => p.topic.endsWith("/preset/config")).at(-1)!.payload).options;
  const states = () => fc.published.filter((p) => p.topic === t.presetState).map((p) => p.payload);
  fc.emit("connect");
  expect(options()).toEqual(["Fire: Cosy"]);
  expect(states()).toEqual(["Fire: Cosy"]);
  for (const s of ["Fire: Cosy", "Default", "Fire: Gone"]) fc.emit("message", t.presetSet, new TextEncoder().encode(s));
  expect(calls).toEqual(["preset:p1"]);

  presets.push({ id: "default/rainbow", sceneId: "rainbow", name: "Default" });
  emitPresets();
  expect(options()).toEqual(["Fire: Cosy", "Rainbow: Default"]);
  expect(states()).toHaveLength(1);
  await Bun.sleep(50);
  expect(states()).toHaveLength(2);
  const shown = (sceneId: string, preset: string | null) => stateMessages({ ...ctrl.getState(), sceneId, preset }, scenes, t, presets).find((m) => m.topic === t.presetState)?.payload;
  expect([shown("rainbow", null), shown("fire", null), shown("fire", "gone")]).toEqual(["Rainbow: Default", "None", "None"]); // None: nothing selected
  bridge.stop();
  expect(hasPresetListener()).toBe(false);
});

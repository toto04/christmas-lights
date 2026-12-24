// OWNER: T08. Home Assistant bridge over MQTT discovery.
// Device "Xmas Tree 3D" with: scene select, preset select (of all scenes: picking one also switches scene), 3D show switch (= streaming), brightness number.
import mqtt from "mqtt";
import type { ServerState } from "@xmas/engine";
import type { Controller } from "./controller.ts";

export interface HaOpts { url: string; username?: string; password?: string; discoveryPrefix?: string }

/** The subset of an MQTT client that the bridge uses (mqtt.js MqttClient satisfies it). */
export interface HaMqttClient {
  on(event: string, cb: (...args: any[]) => void): unknown;
  subscribe(topic: string | string[], cb?: (err?: Error | null) => void): unknown;
  publish(topic: string, payload: string, opts?: { retain?: boolean }, cb?: (err?: Error) => void): unknown;
  end(force?: boolean, opts?: object, cb?: () => void): unknown;
}

export interface HaTopics {
  availability: string;
  sceneState: string; sceneSet: string;
  presetState: string; presetSet: string;
  showState: string; showSet: string;
  brightnessState: string; brightnessSet: string;
}

export const DEVICE_ID = "xmas_tree_3d";
export const DEVICE_NAME = "Xmas Tree 3D";

/** All topics for a given discovery prefix. State/command topics live under `xmas-tree/`. */
export function haTopics(): HaTopics {
  const base = "xmas-tree";
  return {
    availability: `${base}/availability`,
    sceneState: `${base}/scene/state`, sceneSet: `${base}/scene/set`,
    presetState: `${base}/preset/state`, presetSet: `${base}/preset/set`,
    showState: `${base}/show/state`, showSet: `${base}/show/set`,
    brightnessState: `${base}/brightness/state`, brightnessSet: `${base}/brightness/set`,
  };
}

export interface DiscoveryMsg { topic: string; payload: string }

type Scenes = { id: string; name: string }[];
type Presets = ReturnType<Controller["listPresets"]>;
export const DEFAULT_PRESET = "Default"; // the defaults of the scene that is on

/** What a preset is called in Home Assistant, e.g. "Fire: Cosy". */
export const presetLabel = (p: Presets[number], scenes: Scenes) => `${scenes.find((s) => s.id === p.sceneId)?.name ?? p.sceneId}: ${p.name}`;

/** Retained MQTT discovery configs for the four entities. */
export function discoveryMessages(prefix: string, scenes: Scenes, t: HaTopics = haTopics(), presets: Presets = []): DiscoveryMsg[] {
  const device = { identifiers: [DEVICE_ID], name: DEVICE_NAME, manufacturer: "christmas-lights" };
  const common = { availability_topic: t.availability, device };
  const cfg = (component: string, object: string, body: object): DiscoveryMsg => ({
    topic: `${prefix}/${component}/${DEVICE_ID}/${object}/config`,
    payload: JSON.stringify({ ...common, unique_id: `${DEVICE_ID}_${object}`, object_id: `${DEVICE_ID}_${object}`, ...body }),
  });
  return [
    cfg("select", "scene", {
      name: "Scene", state_topic: t.sceneState, command_topic: t.sceneSet,
      options: scenes.map((s) => s.name),
    }),
    cfg("select", "preset", {
      name: "Preset", state_topic: t.presetState, command_topic: t.presetSet, icon: "mdi:palette",
      options: [DEFAULT_PRESET, ...presets.map((p) => presetLabel(p, scenes))],
    }),
    cfg("switch", "show", {
      name: "3D show", state_topic: t.showState, command_topic: t.showSet,
      payload_on: "ON", payload_off: "OFF", state_on: "ON", state_off: "OFF", icon: "mdi:pine-tree",
    }),
    cfg("number", "brightness", {
      name: "Show brightness", state_topic: t.brightnessState, command_topic: t.brightnessSet,
      min: 0, max: 100, step: 1, unit_of_measurement: "%", mode: "slider",
    }),
  ];
}

/** State topic payloads for the current server state. Scene is skipped if its id is unknown. */
export function stateMessages(s: ServerState, scenes: Scenes, t: HaTopics = haTopics(), presets: Presets = []): DiscoveryMsg[] {
  const out: DiscoveryMsg[] = [
    { topic: t.showState, payload: s.streaming ? "ON" : "OFF" },
    { topic: t.brightnessState, payload: String(Math.round(s.output.brightness * 100)) },
  ];
  const preset = presets.find((p) => p.id === s.preset);
  out.push({ topic: t.presetState, payload: preset ? presetLabel(preset, scenes) : DEFAULT_PRESET });
  const scene = scenes.find((x) => x.id === s.sceneId);
  if (scene) out.push({ topic: t.sceneState, payload: scene.name });
  return out;
}

/**
 * Applies a command received on one of the `set` topics. Returns false if the topic is not ours
 * or the payload is invalid. Pure apart from calling the controller.
 */
export function handleCommand(ctrl: Controller, scenes: Scenes, topic: string, payload: string, t: HaTopics = haTopics()): boolean {
  switch (topic) {
    case t.sceneSet: {
      const scene = scenes.find((s) => s.name === payload);
      if (!scene) return false;
      ctrl.setScene(scene.id);
      return true;
    }
    case t.presetSet: {
      const preset = ctrl.listPresets().find((p) => presetLabel(p, scenes) === payload);
      if (!preset && payload !== DEFAULT_PRESET) return false;
      ctrl.applyPreset(preset?.id ?? null);
      return true;
    }
    case t.showSet: {
      const p = payload.trim().toUpperCase();
      if (p !== "ON" && p !== "OFF") return false;
      ctrl.setStreaming(p === "ON");
      return true;
    }
    case t.brightnessSet: {
      const v = Number(payload);
      if (!Number.isFinite(v)) return false;
      ctrl.setOutput({ brightness: Math.min(100, Math.max(0, v)) / 100 });
      return true;
    }
    default:
      return false;
  }
}

/**
 * Wires a controller to an MQTT client: discovery on connect, state on every change, commands in.
 * Pure wiring around `discoveryMessages`, `stateMessages` and `handleCommand`; tests use a fake client.
 */
export function createHaBridge(ctrl: Controller, client: HaMqttClient, opts: { discoveryPrefix?: string; settleMs?: number } = {}): { stop(): void } {
  const prefix = opts.discoveryPrefix ?? "homeassistant";
  const t = haTopics();
  const scenes = ctrl.listScenes();
  const pub = (m: DiscoveryMsg, retain = true) => client.publish(m.topic, m.payload, { retain }, (err) => {
    if (err) console.error("HA publish failed:", m.topic, err.message);
  });
  const publishState = (s: ServerState) => { for (const m of stateMessages(s, scenes, t, ctrl.listPresets())) pub(m); };
  const publishDiscovery = () => { for (const m of discoveryMessages(prefix, scenes, t, ctrl.listPresets())) pub(m); };

  client.on("connect", () => {
    pub({ topic: t.availability, payload: "online" });
    publishDiscovery();
    publishState(ctrl.getState());
    client.subscribe([t.sceneSet, t.presetSet, t.showSet, t.brightnessSet]);
  });
  client.on("error", (err) => console.error("HA MQTT error:", err.message));
  client.on("message", (topic, raw) => {
    const payload = new TextDecoder().decode(raw);
    try {
      if (!handleCommand(ctrl, scenes, topic, payload, t)) console.warn("HA: ignored", topic, payload);
    } catch (e) {
      console.error("HA command failed:", topic, e);
    }
  });
  const unsub = ctrl.onState(publishState);
  // Home Assistant refuses a state that isn't an option yet, and takes a moment to learn new options: say it again.
  let again: ReturnType<typeof setTimeout> | undefined;
  const unsubPresets = ctrl.onPresets(() => {
    publishDiscovery();
    clearTimeout(again);
    again = setTimeout(() => publishState(ctrl.getState()), opts.settleMs ?? 1500);
  });

  return {
    stop() {
      unsub();
      unsubPresets();
      clearTimeout(again);
      pub({ topic: t.availability, payload: "offline" });
      client.end(false);
    },
  };
}

/** Connects to the broker (reconnects forever) and starts the bridge. Throws only on a malformed URL. */
export function startHaBridge(ctrl: Controller, opts: HaOpts): { stop(): void } {
  const t = haTopics();
  const client = mqtt.connect(opts.url, {
    username: opts.username || undefined,
    password: opts.password || undefined,
    clientId: `xmas-tree-${Math.random().toString(16).slice(2, 10)}`,
    reconnectPeriod: 2000,
    will: { topic: t.availability, payload: "offline", qos: 0, retain: true },
  });
  const bridge = createHaBridge(ctrl, client as unknown as HaMqttClient, { discoveryPrefix: opts.discoveryPrefix });
  return bridge;
}

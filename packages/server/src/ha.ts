// OWNER: T08. Home Assistant bridge over MQTT discovery.
// Device "Xmas Tree 3D" with: scene select, preset select (the favourites of all scenes: picking one also switches scene), lights switch (= streaming), brightness number, and whether WLED answers.
// The other way round, Home Assistant tells about the smart plug of the LED supply (docs/home-assistant.md).
import mqtt from "mqtt";
import { type PlugState, type ServerState, defaultId } from "@xmas/engine";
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
  controllerState: string;
  plug: string;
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
    controllerState: `${base}/controller/state`,
    plug: `${base}/plug`,
  };
}

export interface DiscoveryMsg { topic: string; payload: string }

type Scenes = { id: string; name: string }[];
type Presets = ReturnType<Controller["listFavourites"]>;
export const NO_PRESET = "None"; // Home Assistant's word for "nothing selected": what is on isn't a favourite

/** What a preset is called in Home Assistant, e.g. "Fire: Cosy". */
export const presetLabel = (p: Presets[number], scenes: Scenes) => `${scenes.find((s) => s.id === p.sceneId)?.name ?? p.sceneId}: ${p.name}`;

/** Retained MQTT discovery configs for the entities. */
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
      options: presets.map((p) => presetLabel(p, scenes)),
    }),
    cfg("switch", "show", {
      name: "Lights", state_topic: t.showState, command_topic: t.showSet,
      payload_on: "ON", payload_off: "OFF", state_on: "ON", state_off: "OFF", icon: "mdi:pine-tree",
    }),
    cfg("number", "brightness", {
      name: "Show brightness", state_topic: t.brightnessState, command_topic: t.brightnessSet,
      min: 0, max: 100, step: 1, unit_of_measurement: "%", mode: "slider",
    }),
    cfg("binary_sensor", "controller", { // off while the lights are on: Home Assistant restarts it at the plug
      name: "LED controller", state_topic: t.controllerState, payload_on: "ON", payload_off: "OFF",
      device_class: "connectivity", entity_category: "diagnostic",
    }),
  ];
}

/** State topic payloads for the current server state. Scene is skipped if its id is unknown. */
export function stateMessages(s: ServerState, scenes: Scenes, t: HaTopics = haTopics(), presets: Presets = []): DiscoveryMsg[] {
  const out: DiscoveryMsg[] = [
    { topic: t.showState, payload: s.streaming ? "ON" : "OFF" },
    { topic: t.controllerState, payload: s.wled.reachable ? "ON" : "OFF" },
    { topic: t.brightnessState, payload: String(Math.round(s.output.brightness * 100)) },
  ];
  const preset = presets.find((p) => p.id === (s.preset ?? defaultId(s.sceneId)));
  out.push({ topic: t.presetState, payload: preset ? presetLabel(preset, scenes) : NO_PRESET });
  const scene = scenes.find((x) => x.id === s.sceneId);
  if (scene) out.push({ topic: t.sceneState, payload: scene.name });
  return out;
}

/** {"on": true, "watts": 17.6}; watts is null while the plug doesn't say. */
function parsePlug(payload: string): PlugState | null {
  try {
    const p = JSON.parse(payload);
    return typeof p?.on === "boolean" ? { on: p.on, watts: Number.isFinite(p.watts) ? p.watts : null } : null;
  } catch {
    return null;
  }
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
      const preset = ctrl.listFavourites().find((p) => presetLabel(p, scenes) === payload);
      if (!preset) return false;
      ctrl.applyPreset(preset.id);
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
    case t.plug: {
      const plug = parsePlug(payload);
      if (!plug) return false;
      ctrl.setPlug(plug);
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
  const publishState = (s: ServerState) => { for (const m of stateMessages(s, scenes, t, ctrl.listFavourites())) pub(m); };
  const publishDiscovery = () => { for (const m of discoveryMessages(prefix, scenes, t, ctrl.listFavourites())) pub(m); };

  client.on("connect", () => {
    pub({ topic: t.availability, payload: "online" });
    publishDiscovery();
    publishState(ctrl.getState());
    client.subscribe([t.sceneSet, t.presetSet, t.showSet, t.brightnessSet, t.plug]);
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

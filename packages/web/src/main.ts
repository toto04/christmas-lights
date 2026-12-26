// OWNER: T04. Portal: 3D preview, scene picker, presets and auto-generated param UI, clips, output settings.
import { type ClientMsg, type ServerMsg, type ServerState, decodePicture } from "@xmas/engine/protocol.ts";
import { viewOf } from "@xmas/engine/scenes/projection.ts";
import type { SceneInfo } from "@xmas/engine/types.ts";
import { connect } from "./lib/ws.ts";
import { Clips } from "./portal/clips.ts";
import { Looks } from "./portal/looks.ts";
import { mockConnect } from "./portal/mock.ts";
import { Outbox } from "./portal/outbox.ts";
import { Panel } from "./portal/panel.ts";
import { PictureBox } from "./portal/picture.ts";
import { Preview } from "./portal/preview.ts";
import { SceneStrip } from "./portal/scenes.ts";
import { Sheet } from "./portal/sheet.ts";
import { Sound } from "./portal/sound.ts";
import { Toast } from "./portal/toast.ts";

const at = (id: string) => document.getElementById(id)!;
const app = at("app"), view = at("view");

let conn: { send(m: ClientMsg): void };
const out = new Outbox((m) => conn.send(m));
const send = (m: ClientMsg) => out.send(m);

const preview = new Preview(view);
const toast = new Toast(view);
const sound = new Sound();
const picture = new PictureBox(view, send);
const clips = new Clips(send);
const looks = new Looks(send, toast);
const panel = new Panel(at("bar"), at("panel"), out, looks, clips.root, sound.button);
const sheet = new Sheet(app, at("bar"));
const strip = new SceneStrip(at("scenes"), (id, already) => { if (already) sheet.open(); else send({ type: "setScene", id }); });

let scenes: SceneInfo[] = [], sceneId = "";
function setState(s: ServerState) {
  if (sceneId && s.sceneId !== sceneId) toast.hide(); // its undo belongs to the scene that has gone
  sceneId = s.sceneId;
  strip.show(s.sceneId);
  panel.setState(s);
  clips.setState(s);
  picture.setState(s);
  preview.setView(scenes.find((x) => x.id === s.sceneId)?.projected ? viewOf(s.params) : null);
}

const onMessage = (m: ServerMsg) => {
  if (m.type === "hello") {
    scenes = m.scenes;
    preview.setCoords(m.coords);
    strip.set(m.scenes);
    panel.setScenes(m.scenes);
    picture.hello(m.coords, m.scenes, m.state);
    setState(m.state);
  } else if (m.type === "state") setState(m.state);
  else if (m.type === "coords") { preview.setCoords(m.coords); picture.setCoords(m.coords); }
  else if (m.type === "clips") clips.set(m.clips);
  else if (m.type === "presets") looks.set(m.presets, m.favourites);
  else if (m.type === "media") sound.set(m.media);
  else if (m.type === "error") toast.error(m.message);
};
const onFrame = (bytes: Uint8Array) => {
  const p = decodePicture(bytes);
  if (p) picture.show(p); else preview.setFrame(bytes);
};
const onStatus = (up: boolean) => {
  app.classList.toggle("offline", !up);
  at("panel").inert = at("scenes").inert = !up; // changes would be lost
  panel.setOnline(up);
};

conn = new URLSearchParams(location.search).has("mock") ? mockConnect(onMessage, onFrame) : connect(onMessage, onFrame, onStatus);

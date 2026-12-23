// OWNER: T04. Portal: 3D preview + scene picker + auto-generated param UI + output settings + streaming toggle.
import { connect } from "./lib/ws.ts";
import { Clips } from "./portal/clips.ts";
import { Panel } from "./portal/panel.ts";
import { PictureBox } from "./portal/picture.ts";
import { Preview } from "./portal/preview.ts";
import { mockConnect } from "./portal/mock.ts";
import { Sound } from "./portal/sound.ts";
import { type ClientMsg, type ServerMsg, decodePicture } from "@xmas/engine/protocol.ts";

const preview = new Preview(document.getElementById("view")!);
const sound = new Sound(document.getElementById("app")!);
let conn: { send(m: ClientMsg): void };
const picture = new PictureBox(document.getElementById("app")!, (m) => conn.send(m));
const clips = new Clips((m) => conn.send(m));
const panel = new Panel(document.getElementById("panel")!, (m) => conn.send(m), clips.root);

const onMessage = (m: ServerMsg) => {
  if (m.type === "hello") { preview.setCoords(m.coords); panel.setScenes(m.scenes); panel.setState(m.state); clips.setState(m.state); picture.hello(m.coords, m.scenes, m.state); }
  else if (m.type === "state") { panel.setState(m.state); clips.setState(m.state); picture.setState(m.state); }
  else if (m.type === "coords") { preview.setCoords(m.coords); picture.setCoords(m.coords); }
  else if (m.type === "clips") clips.set(m.clips);
  else if (m.type === "media") sound.set(m.media);
  else if (m.type === "error") console.error(m.message);
};
const onFrame = (bytes: Uint8Array) => {
  const p = decodePicture(bytes);
  if (p) picture.show(p); else preview.setFrame(bytes);
};

conn = new URLSearchParams(location.search).has("mock") ? mockConnect(onMessage, onFrame) : connect(onMessage, onFrame);

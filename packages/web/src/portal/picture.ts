// The flat picture behind a projected scene (Doom, clips, Bad Apple), small, to compare the tree with.
// "LEDs" dims it except where there is an LED: the part of the picture the tree gets.
import { coordsBounds, coordsToPositions } from "@xmas/engine/coords.ts";
import type { ClientMsg, ServerState } from "@xmas/engine/protocol.ts";
import { Projection, viewOf } from "@xmas/engine/scenes/projection.ts";
import type { Coords, SceneInfo, ScenePicture } from "@xmas/engine/types.ts";
import { el } from "./dom.ts";

const KEY = "xmas.picture"; // "closed" | "open" | "leds"

export class PictureBox {
  private canvas = el("canvas", { width: 1, height: 1 });
  private leds = el("canvas", { className: "leds", width: 1, height: 1 });
  private check = el("input", { type: "checkbox" });
  private title = el("button");
  private root = el("div", { id: "picture", hidden: true });
  private open = true;
  private coords?: Coords;
  private scenes: SceneInfo[] = [];
  private state?: ServerState;
  private sceneId = "";
  private aspect = 0;
  private proj?: Projection;
  private image?: ImageData;

  constructor(parent: HTMLElement, private send: (m: ClientMsg) => void) {
    let saved: string | null = null;
    try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
    this.open = saved !== "closed";
    this.check.checked = saved === "leds";
    this.title.onclick = () => { this.open = !this.open; this.changed(); };
    this.check.onchange = () => this.changed();
    this.root.append(
      el("div", { className: "bar" }, this.title, el("label", { title: "Show only what lands on an LED" }, this.check, " LEDs")),
      el("div", { className: "screen" }, this.canvas, this.leds));
    parent.append(this.root);
    document.addEventListener("visibilitychange", () => this.ask());
    this.layout();
  }

  /** Also after a reconnection: the server has forgotten what this page wanted. */
  hello(c: Coords, scenes: SceneInfo[], s: ServerState) {
    this.scenes = scenes;
    this.setCoords(c);
    this.setState(s);
    this.ask();
  }

  setCoords(c: Coords) { this.coords = c; this.proj = undefined; this.drawLeds(); }

  setState(s: ServerState) {
    this.state = s;
    this.root.hidden = s.mode !== "show" || !this.scenes.find((x) => x.id === s.sceneId)?.projected;
    if (s.sceneId !== this.sceneId) {
      this.sceneId = s.sceneId;
      this.canvas.getContext("2d")!.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.drawLeds();
  }

  show(p: ScenePicture) {
    if (this.image?.width !== p.width || this.image.height !== p.height || this.aspect !== p.aspect) {
      this.canvas.width = p.width;
      this.canvas.height = p.height;
      this.canvas.style.aspectRatio = String(p.aspect);
      this.image = new ImageData(p.width, p.height);
      this.aspect = p.aspect;
      this.proj = undefined;
      this.drawLeds();
    }
    const d = this.image.data;
    for (let i = 0, k = 0; k < d.length; i += 3, k += 4) { d[k] = p.rgb[i]!; d[k + 1] = p.rgb[i + 1]!; d[k + 2] = p.rgb[i + 2]!; d[k + 3] = 255; }
    this.canvas.getContext("2d")!.putImageData(this.image, 0, 0);
  }

  private changed() {
    try { localStorage.setItem(KEY, !this.open ? "closed" : this.check.checked ? "leds" : "open"); } catch { /* ignore */ }
    this.layout();
    this.ask();
    this.drawLeds();
  }

  private layout() {
    this.root.classList.toggle("closed", !this.open);
    this.title.textContent = `${this.open ? "▾" : "▸"} Picture`;
  }

  /** Pictures only travel while they can be seen. The server sends none for scenes without. */
  private ask() { this.send({ type: "picture", on: this.open && !document.hidden }); }

  private drawLeds() {
    const c = this.leds, on = this.open && this.check.checked && !this.root.hidden;
    c.hidden = !on;
    if (!on || !this.coords || !this.state || !this.aspect) return;
    const H = 400, W = Math.round(H * this.aspect);
    this.proj ??= new Projection({
      positions: coordsToPositions(this.coords), count: this.coords.leds.length, bounds: coordsBounds(this.coords), strands: this.coords.strands,
    }, W, H);
    this.proj.update(viewOf(this.state.params));
    c.width = W; c.height = H; // clears it
    const g = c.getContext("2d")!, { px, py, weight, n } = this.proj;
    g.fillStyle = "rgba(0,0,0,.8)";
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = "destination-out"; // punch a hole per LED
    for (let i = 0; i < n; i++) {
      if (weight[i]! < 0.05) continue; // dimmed by "Far side"
      g.beginPath();
      g.arc(px[i]!, py[i]!, 7, 0, 7);
      g.fill();
    }
  }
}

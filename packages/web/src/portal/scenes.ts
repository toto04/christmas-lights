// The scene picker: a strip of tiles with a picture of each scene on a tree (scripts/thumbs.ts makes them).
import type { SceneInfo } from "@xmas/engine/types.ts";
import { el } from "./dom.ts";

export class SceneStrip {
  private tiles = new Map<string, HTMLButtonElement>();
  private on = "";

  constructor(private root: HTMLElement, private pick: (id: string, already: boolean) => void) {
    // a mouse wheel only goes up and down
    root.addEventListener("wheel", (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { root.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  }

  set(scenes: SceneInfo[]) {
    this.tiles = new Map(scenes.map((s) => {
      const img = el("img", { src: `/scenes/${s.id}.jpg`, alt: "", draggable: false });
      img.onerror = () => img.remove(); // no picture: a plain tile
      const b = el("button", { type: "button", className: "tile", title: s.description ?? s.name, onclick: () => this.pick(s.id, s.id === this.on) },
        el("div", { className: "pic" }, img), el("span", { textContent: s.name }));
      return [s.id, b];
    }));
    this.root.replaceChildren(...this.tiles.values());
    const on = this.on;
    this.on = "";
    this.show(on, "instant");
  }

  show(id: string, behavior: ScrollBehavior = "smooth") {
    if (id === this.on) return;
    this.on = id;
    for (const [k, b] of this.tiles) b.setAttribute("aria-pressed", String(k === id));
    const b = this.tiles.get(id);
    if (b) this.root.scrollTo({ left: b.offsetLeft - this.root.offsetLeft - (this.root.clientWidth - b.offsetWidth) / 2, behavior });
  }
}

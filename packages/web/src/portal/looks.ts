// Presets of the scene on show: its defaults, the saved ones, and what to do with changes.
import { PRESET_NAME_MAX, type Preset, defaultId, lookOf, sameLook } from "@xmas/engine/presets.ts";
import type { ClientMsg, ServerState } from "@xmas/engine/protocol.ts";
import type { SceneInfo } from "@xmas/engine/types.ts";
import { el, iconButton } from "./dom.ts";
import type { Toast } from "./toast.ts";

export class Looks {
  readonly root = el("section", { id: "looks" });
  private chips = el("div", { className: "chips" });
  private saveAs = el("button", { type: "button", textContent: "Save as…", onclick: () => this.ask() });
  private update = el("button", { type: "button", textContent: "Update" });
  private revert = el("button", { type: "button" });
  private edit = iconButton("pencil", "Rename or delete this preset", () => this.ask(this.base));
  private star = iconButton("star", "", () => {
    const id = this.current();
    if (id) this.send({ type: "setFavourite", id, on: !this.favourites.has(id) });
  }, "star");
  private presets: Preset[] = [];
  private favourites = new Set<string>();
  private scene?: SceneInfo;
  private state?: ServerState;
  private base?: Preset;
  private drawn = "";
  private dialog = el("dialog");

  constructor(private send: (m: ClientMsg) => void, private toast: Toast) {
    this.chips.setAttribute("role", "group");
    this.chips.setAttribute("aria-label", "Presets");
    this.update.onclick = () => {
      if (!this.base) return;
      const { id, sceneId, name, params } = this.base;
      this.send({ type: "savePreset", sceneId, name });
      this.toast.show(`Updated ${name}`, { label: "Undo", run: () => { if (this.presets.some((p) => p.id === id)) this.send({ type: "savePreset", sceneId, name, params }); } });
    };
    this.revert.onclick = () => this.apply(this.base ?? null);
    this.root.append(el("h2", { textContent: "Presets" }), this.chips, el("div", { className: "acts" }, this.saveAs, this.update, this.revert, el("span", { className: "gap" }), this.star, this.edit), this.dialog);
    this.dialog.onclick = (e) => { if (e.target === this.dialog) this.dialog.close(); }; // the backdrop
  }

  set(presets: Preset[], favourites: string[]) {
    this.presets = presets;
    this.favourites = new Set(favourites);
    this.render();
  }

  /** The preset that is on, or the scene's defaults. */
  private current() { return this.base?.id ?? (this.scene && defaultId(this.scene.id)); }

  setState(s: ServerState, scene?: SceneInfo) {
    if (s.sceneId !== this.state?.sceneId) this.dialog.close();
    this.state = s;
    this.scene = scene;
    this.render();
  }

  private edited(): boolean {
    return !!this.scene && !!this.state && !sameLook(this.scene.params, this.state.params, this.base?.params);
  }

  /** null: the defaults. Changes that would be lost can be brought back. */
  private apply(p: Preset | null) {
    const s = this.state, scene = this.scene;
    if (!s || !scene) return;
    if (this.edited()) {
      const params = lookOf(scene.params, s.params), preset = s.preset;
      this.toast.show(`${scene.name}: ${p ? p.name : "back to the defaults"}`, { label: "Undo", run: () => this.send({ type: "setParams", params, preset }) });
    }
    this.send({ type: "applyPreset", id: p?.id ?? null });
  }

  private render() {
    const s = this.state, scene = this.scene;
    this.root.hidden = !s || !scene || !scene.params.some((p) => p.type !== "clip");
    if (this.root.hidden || !s || !scene) return;
    const mine = this.presets.filter((p) => p.sceneId === scene.id);
    this.base = mine.find((p) => p.id === s.preset);
    const edited = this.edited(), starred = (p: Preset | null) => this.favourites.has(p?.id ?? defaultId(scene.id));
    // redrawn only when something shows: this runs on every slider move
    const key = JSON.stringify([scene.id, mine.map((p) => [p.id, p.name, starred(p)]), starred(null), s.preset, edited]);
    if (key === this.drawn) return;
    this.drawn = key;
    this.chips.replaceChildren(...[null, ...mine].map((p) => {
      const on = (p?.id ?? null) === (this.base?.id ?? null);
      const name = p?.name ?? "Default", fav = starred(p);
      const b = el("button", { type: "button", textContent: name, className: `${on && edited ? "edited" : ""} ${fav ? "fav" : ""}`, onclick: () => this.apply(p && this.presets.find((x) => x.id === p.id) || null) });
      b.setAttribute("aria-pressed", String(on && !edited));
      if (fav) b.ariaLabel = `${name}, favourite`;
      if (on && edited) b.title = b.ariaLabel = `${name}${fav ? ", favourite" : ""}, changed since`;
      return b;
    }));
    const fav = starred(this.base ?? null);
    this.star.setAttribute("aria-pressed", String(fav));
    this.star.ariaLabel = `Favourite: ${this.base?.name ?? "Default"}`;
    this.star.title = fav ? "Remove from the favourites, the presets in Home Assistant" : "Add to the favourites, the presets in Home Assistant";
    this.update.hidden = this.edit.hidden = !this.base || !!this.base.builtin; // built-in ones stay as they are: Save as… makes your own
    this.update.disabled = this.revert.disabled = !edited;
    this.revert.textContent = this.base ? "Revert" : "Reset";
  }

  /** Name a new preset, or rename or delete an existing one. */
  private ask(p?: Preset) {
    const scene = this.scene;
    if (!scene) return;
    const name = el("input", { type: "text", value: p?.name ?? "", maxLength: PRESET_NAME_MAX, placeholder: "e.g. Cosy evening", ariaLabel: "Name", autocomplete: "off" });
    const note = el("p", { className: "note" });
    const ok = el("button", { type: "submit", className: "primary" });
    const check = () => {
      const n = name.value.replace(/\s+/g, " ").trim();
      const twin = this.presets.find((x) => x.sceneId === scene.id && x.id !== p?.id && x.name.toLowerCase() === n.toLowerCase());
      ok.textContent = p ? "Rename" : twin && !twin.builtin ? "Replace" : "Save";
      ok.disabled = !n || (!!twin && (!!p || !!twin.builtin));
      note.textContent = twin?.builtin ? `${twin.name} is a built-in preset, pick another name.` : twin ? (p ? `${scene.name} already has a preset called ${twin.name}.` : `This replaces ${twin.name}.`) : "";
      return n;
    };
    name.oninput = check;
    const form = el("form", {},
      el("h2", { textContent: p ? `Edit ${p.name}` : `Save this ${scene.name} look` }), name, note,
      el("div", { className: "btns" },
        ...(p ? [el("button", { type: "button", className: "danger", textContent: "Delete", onclick: () => { this.dialog.close(); this.remove(p); } })] : []),
        el("span", { className: "gap" }),
        el("button", { type: "button", textContent: "Cancel", onclick: () => this.dialog.close() }), ok));
    form.onsubmit = (e) => {
      e.preventDefault();
      const n = check();
      if (ok.disabled) return;
      this.dialog.close();
      this.send(p ? { type: "renamePreset", id: p.id, name: n } : { type: "savePreset", sceneId: scene.id, name: n });
    };
    this.dialog.replaceChildren(form);
    check();
    this.dialog.showModal();
    name.focus();
    name.select();
  }

  private remove(p: Preset) {
    const favourite = this.favourites.has(p.id);
    this.send({ type: "deletePreset", id: p.id });
    this.toast.show(`Deleted ${p.name}`, { label: "Undo", run: () => this.send({ type: "savePreset", sceneId: p.sceneId, name: p.name, params: p.params, favourite }) });
  }
}

// One control per ParamSpec: slider with an editable value, switch, colour or options. Each marks its default and can go back to it.
import { sameValue } from "@xmas/engine/presets.ts";
import type { ParamSpec, ParamValue } from "@xmas/engine/types.ts";
import { el, iconButton } from "./dom.ts";

export interface Control {
  root: HTMLElement;
  /** Show the server's value. While the user is at it that waits, or the echo of a moment ago would pull the slider back. */
  set(v: ParamValue): void;
  /** Differs from the default. */
  changed(): boolean;
}

const SETTLE = 500; // ms after the last touch
let ids = 0;

const decimals = (step: number) => Math.min(3, (String(step).split(".")[1] ?? "").length);
const nice = (s: string) => (s === "aces" ? "ACES" : s.charAt(0).toUpperCase() + s.slice(1));

export function control(spec: ParamSpec, onInput: (v: ParamValue) => void): Control {
  const id = `c${ids++}`;
  const undo = iconButton("undo", `Reset ${spec.label}`, () => user(spec.default), "undo");
  const label = spec.type === "select" ? el("span", { className: "lab", id, textContent: spec.label }) : el("label", { htmlFor: id, textContent: spec.label });
  const top = el("div", { className: "top" }, label, undo);
  const root = el("div", { className: "ctl" }, top);
  let value = spec.default, draw: (v: ParamValue) => void;

  if (spec.type === "number") {
    const { min, max } = spec, step = spec.step ?? (max - min) / 200, digits = decimals(step);
    const r = el("input", { type: "range", id, min: String(min), max: String(max), step: String(step) });
    const text = el("input", { type: "text", inputMode: min < 0 ? "text" : "decimal", ariaLabel: `${spec.label}, exact value`, autocomplete: "off" });
    const track = el("div", { className: "track" }, r);
    const at = (v: number) => String((v - min) / (max - min));
    track.style.setProperty("--def", at(spec.default));
    r.oninput = () => user(Number(r.value));
    text.onfocus = () => text.select();
    text.onkeydown = (e) => { if (e.key === "Enter") text.blur(); };
    text.onchange = () => {
      const v = text.value.trim() ? Number(text.value.replace(",", ".")) : NaN;
      if (Number.isFinite(v)) user(Math.min(max, Math.max(min, v))); else draw(value);
    };
    top.append(el("span", { className: spec.unit ? "val" : "val bare" }, text, ...(spec.unit ? [spec.unit === "°" || spec.unit === "%" ? spec.unit : ` ${spec.unit}`] : [])));
    root.append(track);
    draw = (v) => {
      const n = Number(v);
      r.value = String(n);
      track.style.setProperty("--at", at(n));
      text.value = n.toFixed(digits);
    };
  } else if (spec.type === "boolean") {
    const c = el("input", { type: "checkbox", id, className: "switch" });
    c.setAttribute("role", "switch");
    c.onchange = () => user(c.checked);
    top.append(c);
    draw = (v) => { c.checked = Boolean(v); };
  } else if (spec.type === "color") {
    const c = el("input", { type: "color", id });
    c.oninput = () => user(c.value);
    top.append(c);
    draw = (v) => { c.value = String(v); };
  } else {
    const options = spec.type === "select" ? spec.options : [];
    const buttons = options.map((o) => el("button", { type: "button", textContent: nice(o), onclick: () => user(o) }));
    const box = el("div", { className: "options" }, ...buttons);
    box.setAttribute("role", "group");
    box.setAttribute("aria-labelledby", id);
    root.append(box);
    draw = (v) => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i] === v)));
  }

  let held = false, touched = -SETTLE, waiting: ReturnType<typeof setTimeout> | undefined;
  root.addEventListener("pointerdown", () => {
    held = true;
    const up = () => { held = false; removeEventListener("pointerup", up); removeEventListener("pointercancel", up); };
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  });

  const changed = () => !sameValue(spec, value, spec.default);
  const show = (v: ParamValue) => { value = v; draw(v); root.classList.toggle("changed", changed()); };
  const user = (v: ParamValue) => { touched = performance.now(); clearTimeout(waiting); show(v); onInput(v); };
  const set = (v: ParamValue) => {
    clearTimeout(waiting);
    if (held || performance.now() - touched < SETTLE) waiting = setTimeout(() => set(v), SETTLE);
    else if (!root.contains(document.activeElement) || (document.activeElement as HTMLInputElement).type !== "text") show(v); // not under the user's typing
  };
  show(spec.default);
  return { root, set, changed };
}

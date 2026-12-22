// Side panel: streaming toggle, scene picker, param UI generated from ParamSpec, output settings, WLED badge.
import type { ClientMsg, ServerState } from "@xmas/engine/protocol.ts";
import type { OutputSettings, ParamSpec, ParamValue, SceneInfo } from "@xmas/engine/types.ts";

type Send = (m: ClientMsg) => void;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

/** Wraps fn so it fires at most every `ms`, always delivering the last call. */
function throttle<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let last = 0, timer: ReturnType<typeof setTimeout> | undefined, pending: A;
  return (...a: A) => {
    pending = a;
    const wait = last + ms - performance.now();
    if (wait <= 0) { last = performance.now(); fn(...pending); }
    else if (!timer) timer = setTimeout(() => { timer = undefined; last = performance.now(); fn(...pending); }, wait);
  };
}

export class Panel {
  private scenes: SceneInfo[] = [];
  private state?: ServerState;
  private renderedScene = "";
  private showAdvanced = false;
  private root: HTMLElement;
  private body = el("div", { className: "body" });
  private badge = el("span", { className: "badge" });
  private stream = el("input", { type: "checkbox" });
  private sceneSel = el("select");
  private paramBox = el("div");
  private outBox = el("div");
  private sendParams: (p: Record<string, ParamValue>) => void;
  private sendOutput: (o: Partial<OutputSettings>) => void;

  constructor(root: HTMLElement, private send: Send) {
    this.root = root;
    this.sendParams = throttle((params: Record<string, ParamValue>) => send({ type: "setParams", params }), 50);
    this.sendOutput = throttle((output: Partial<OutputSettings>) => send({ type: "setOutput", output }), 50);

    const toggle = el("button", { textContent: "▾" });
    toggle.onclick = () => { root.classList.toggle("collapsed"); toggle.textContent = root.classList.contains("collapsed") ? "▴" : "▾"; };
    if (matchMedia("(max-width: 600px)").matches) { root.classList.add("collapsed"); toggle.textContent = "▴"; }
    root.append(el("header", {}, el("h1", { textContent: "🎄 Xmas tree" }), this.badge, toggle), this.body);

    this.stream.onchange = () => send({ type: "setStreaming", on: this.stream.checked });
    this.sceneSel.onchange = () => send({ type: "setScene", id: this.sceneSel.value });
    this.sceneSel.style.gridColumn = "2 / 3";
    const restart = el("button", { textContent: "↻", title: "Restart the scene from the beginning, keeping its parameters" });
    restart.onclick = () => send({ type: "restartScene" });
    const advBtn = el("label", {}, el("input", { type: "checkbox", onchange: (e: Event) => { this.showAdvanced = (e.target as HTMLInputElement).checked; this.renderParams(); } }), " advanced");
    this.body.append(
      el("div", { className: "row" }, el("label", { textContent: "Streaming" }), this.stream),
      el("div", { className: "row" }, el("label", { textContent: "Scene" }), this.sceneSel, restart),
      el("h2", { textContent: "Parameters" }), this.paramBox, advBtn,
      el("h2", { textContent: "Output" }), this.outBox,
      el("p", {}, el("a", { href: "/calibrate.html", textContent: "Calibrate →" }), " · ", el("a", { href: "/touchup.html", textContent: "Touch up →" })),
    );
    this.renderOutput();
  }

  setScenes(s: SceneInfo[]) {
    this.scenes = s;
    this.sceneSel.replaceChildren(...s.map((x) => el("option", { value: x.id, textContent: x.name })));
  }

  setState(st: ServerState) {
    this.state = st;
    const w = st.wled;
    this.badge.className = "badge " + (w.reachable ? "ok" : "bad");
    this.badge.textContent = w.reachable ? `WLED ${w.on === null ? "?" : w.on ? "on" : "off"}` : "WLED offline";
    this.stream.checked = st.streaming;
    this.sceneSel.value = st.sceneId;
    if (st.sceneId !== this.renderedScene) this.renderParams();
    else this.syncParams();
    this.syncOutput();
  }

  private spec(): ParamSpec[] {
    return this.scenes.find((s) => s.id === this.state?.sceneId)?.params ?? [];
  }

  private inputs = new Map<string, { input: HTMLInputElement | HTMLSelectElement; val?: HTMLElement; spec: ParamSpec }>();

  private renderParams() {
    if (!this.state) return;
    this.renderedScene = this.state.sceneId;
    this.inputs.clear();
    this.paramBox.replaceChildren();
    for (const p of this.spec()) {
      if (p.advanced && !this.showAdvanced) continue;
      const row = el("div", { className: "row" }, el("label", { textContent: p.label, title: p.key }));
      const emit = (v: ParamValue) => this.sendParams({ [p.key]: v });
      let input: HTMLInputElement | HTMLSelectElement, val: HTMLElement | undefined;
      if (p.type === "number") {
        const r = el("input", { type: "range", min: String(p.min), max: String(p.max), step: String(p.step ?? (p.max - p.min) / 200) });
        val = el("span", { className: "val" });
        r.oninput = () => { this.showVal(r, val!, p); emit(Number(r.value)); };
        input = r; row.append(r, val);
      } else if (p.type === "boolean") {
        const c = el("input", { type: "checkbox" });
        c.onchange = () => emit(c.checked);
        input = c; row.append(c);
      } else if (p.type === "color") {
        const c = el("input", { type: "color" });
        c.oninput = () => emit(c.value);
        input = c; row.append(c);
      } else {
        const s = el("select", {}, ...p.options.map((o) => el("option", { value: o, textContent: o })));
        s.onchange = () => emit(s.value);
        input = s; row.append(s);
      }
      this.inputs.set(p.key, { input, val, spec: p });
      this.paramBox.append(row);
    }
    this.syncParams();
  }

  private showVal(r: HTMLInputElement, val: HTMLElement, p: ParamSpec) {
    if (p.type !== "number") return;
    const v = Number(r.value);
    val.textContent = `${Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)}${p.unit ? " " + p.unit : ""}`;
  }

  /** Push server values into the inputs, without fighting the user's active drag. */
  private syncParams() {
    const params = this.state?.params ?? {};
    for (const [key, { input, val, spec }] of this.inputs) {
      if (input === document.activeElement) continue;
      const v = params[key] ?? spec.default;
      if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = Boolean(v);
      else input.value = String(v);
      if (val) this.showVal(input as HTMLInputElement, val, spec);
    }
  }

  private outInputs = new Map<string, HTMLInputElement | HTMLSelectElement>();

  private renderOutput() {
    const slider = (key: "brightness" | "exposure", label: string, min: number, max: number) => {
      const val = el("span", { className: "val" });
      const r = el("input", { type: "range", min: String(min), max: String(max), step: "0.01" });
      r.oninput = () => { val.textContent = Number(r.value).toFixed(2); this.sendOutput({ [key]: Number(r.value) }); };
      this.outInputs.set(key, r);
      this.outBox.append(el("div", { className: "row" }, el("label", { textContent: label }), r, val));
    };
    slider("brightness", "Brightness", 0, 1);
    slider("exposure", "Exposure", 0.1, 4);
    const tm = el("select", {}, ...["none", "reinhard", "aces"].map((o) => el("option", { value: o, textContent: o })));
    tm.onchange = () => this.sendOutput({ toneMap: tm.value as OutputSettings["toneMap"] });
    this.outInputs.set("toneMap", tm);
    this.outBox.append(el("div", { className: "row" }, el("label", { textContent: "Tone map" }), tm));
  }

  private syncOutput() {
    const out = this.state?.output;
    if (!out) return;
    for (const [key, input] of this.outInputs) {
      if (input === document.activeElement) continue;
      input.value = String(out[key as keyof OutputSettings]);
      const val = input.parentElement?.querySelector(".val");
      if (val) val.textContent = Number(input.value).toFixed(2);
    }
  }
}

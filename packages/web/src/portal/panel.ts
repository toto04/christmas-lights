// Everything about the scene on show and the tree: what's on, its presets and parameters (generated from ParamSpec), output, clips, setup.
import type { ServerState } from "@xmas/engine/protocol.ts";
import { DEFAULT_OUTPUT, type OutputSettings, type ParamSpec, type SceneInfo } from "@xmas/engine/types.ts";
import { type Control, control } from "./controls.ts";
import { el, iconButton } from "./dom.ts";
import type { Looks } from "./looks.ts";
import type { Outbox } from "./outbox.ts";

const BRIGHTNESS: ParamSpec = { key: "brightness", label: "Tree brightness", type: "number", min: 0, max: 100, step: 1, default: 100 * DEFAULT_OUTPUT.brightness, unit: "%" };
/** From the switch to the first frame, when the plug was off: the ESP32 has to boot and join the Wi-Fi. */
const WAKE_MS = 20_000;
const OUTPUT: ParamSpec[] = [
  { key: "exposure", label: "Exposure", type: "number", min: 0.1, max: 4, step: 0.05, default: DEFAULT_OUTPUT.exposure },
  { key: "toneMap", label: "Tone mapping", type: "select", options: ["none", "reinhard", "aces"], default: DEFAULT_OUTPUT.toneMap },
];

export class Panel {
  private scenes: SceneInfo[] = [];
  private state?: ServerState;
  private rendered = "";
  private online = true;
  private title = el("h1", { textContent: "Christmas tree" });
  private status = el("span", { role: "status" });
  private watts = el("span");
  private statusLine = el("p", { id: "status" }, this.status, this.watts);
  private wokenAt = -Infinity; // when the lights were switched on
  private wake?: ReturnType<typeof setTimeout>;
  private power = el("input", { type: "checkbox", className: "switch", title: "Lights", ariaLabel: "Lights" });
  private about = el("p", { className: "muted" });
  private params = el("section", { id: "params" });
  private spot = el("section", { id: "spot" });
  private more = el("details");
  private moreCount = el("span", { className: "count" });
  private controls = new Map<string, Control>();
  private brightness: Control;
  private output: Map<string, Control>;

  constructor(bar: HTMLElement, private root: HTMLElement, private out: Outbox, private looks: Looks, private clips: HTMLDetailsElement, sound: HTMLElement) {
    this.power.setAttribute("role", "switch");
    this.power.onchange = () => { this.power.disabled = true; out.send({ type: "setStreaming", on: this.power.checked }); }; // until the answer
    const restart = iconButton("restart", "Restart the scene from the beginning", () => out.send({ type: "restartScene" }));
    bar.append(el("div", { className: "now" }, this.title, this.statusLine), sound, restart, this.power);

    this.brightness = control(BRIGHTNESS, (v) => out.setOutput({ brightness: Number(v) / 100 }));
    this.output = new Map(OUTPUT.map((s) => [s.key, control(s, (v) => out.setOutput({ [s.key]: v } as Partial<OutputSettings>))]));
    this.more.append(el("summary", {}, "Advanced", this.moreCount));
    root.append(
      el("section", {}, this.about, this.brightness.root),
      looks.root, this.params, this.spot, clips,
      el("details", {}, el("summary", { textContent: "Output" }),
        ...[...this.output.values()].map((c) => c.root)),
      el("nav", { className: "links", ariaLabel: "Set up the tree" },
        el("a", { href: "/calibrate.html" }, "Calibrate", el("span", { textContent: "Find where every LED is, with a phone camera" })),
        el("a", { href: "/touchup.html" }, "Touch up", el("span", { textContent: "Fix single LEDs that ended up in the wrong place" }))),
    );
  }

  setScenes(s: SceneInfo[]) { this.scenes = s; this.rendered = ""; }

  setOnline(on: boolean) { this.online = on; this.showStatus(); }

  setState(st: ServerState) {
    if (st.streaming && this.state && !this.state.streaming) {
      this.wokenAt = performance.now();
      clearTimeout(this.wake);
      this.wake = setTimeout(() => this.showStatus(), WAKE_MS + 100);
    }
    this.state = st;
    this.power.checked = st.streaming;
    this.power.disabled = false;
    this.showStatus();
    const scene = this.scenes.find((s) => s.id === st.sceneId);
    if (st.sceneId !== this.rendered) this.renderScene(scene);
    for (const s of scene?.params ?? []) this.controls.get(s.key)?.set(st.params[s.key] ?? s.default);
    this.count();
    this.looks.setState(st, scene);
    this.brightness.set(st.output.brightness * 100);
    for (const [k, c] of this.output) c.set(st.output[k as "exposure" | "toneMap"]);
  }

  private showStatus() {
    const s = this.state;
    const [text, kind] = !this.online ? ["Reconnecting to the server…", "bad"]
      : !s ? ["Connecting…", ""]
      : s.mode === "calibration" ? ["Paused for calibration", ""]
      : !s.streaming ? ["Lights off", ""]
      : !s.wled.reachable && performance.now() - this.wokenAt < WAKE_MS ? ["Waking the lights up…", ""]
      : !s.wled.reachable ? [s.plug?.on === false ? "The plug is off" : "Can't reach the lights", "bad"]
      : ["On the tree", "good"];
    if (this.status.textContent !== text) this.status.textContent = text!; // announced only when it changes
    this.statusLine.className = kind!;
    const plug = this.online ? s?.plug : undefined; // outside the live region: it changes all the time
    this.watts.textContent = plug?.on && plug.watts !== null ? `${plug.watts.toFixed(plug.watts < 10 ? 1 : 0)} W` : "";
    this.watts.title = "What the whole tree draws from the mains";
  }

  private renderScene(scene?: SceneInfo) {
    this.rendered = this.state!.sceneId;
    this.title.textContent = scene?.name ?? this.rendered;
    this.about.textContent = scene?.description ?? "";
    this.about.hidden = !scene?.description;
    this.controls.clear();
    const make = (specs: ParamSpec[]) => specs.map((p) => {
      const c = control(p, (v) => { this.out.param(p.key, v); this.count(); });
      this.controls.set(p.key, c);
      return c.root;
    });
    const all = (scene?.params ?? []).filter((p) => p.type !== "clip" && !p.shared), advanced = all.filter((p) => p.advanced);
    this.more.replaceChildren(this.more.firstElementChild!, ...make(advanced));
    this.more.hidden = !advanced.length;
    this.params.replaceChildren(...make(all.filter((p) => !p.advanced)), this.more);
    this.params.hidden = !all.length;
    const shared = (scene?.params ?? []).filter((p) => p.shared);
    const others = this.scenes.filter((s) => s.id !== scene?.id && s.params.some((p) => p.shared)).map((s) => s.name);
    this.spot.hidden = !shared.length;
    this.spot.replaceChildren(el("h2", { textContent: "Where you're watching from" }),
      el("p", { className: "note", textContent: others.length ? `Also used by ${others.join(" and ")}. Presets leave it alone.` : "" }), ...make(shared));
    // the library comes first when it's what's on
    const on = !!scene?.params.some((p) => p.type === "clip");
    if (on) this.looks.root.before(this.clips); else this.spot.after(this.clips);
    this.clips.open = on;
    this.root.scrollTop = 0;
  }

  /** Changes hidden in the closed "Advanced" still show. */
  private count() {
    const n = (this.scenes.find((s) => s.id === this.rendered)?.params ?? []).filter((p) => p.advanced && this.controls.get(p.key)?.changed()).length;
    this.moreCount.textContent = n ? `${n} changed` : "";
  }
}

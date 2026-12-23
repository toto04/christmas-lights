// Phones: the settings are a sheet under the bar. Drag the bar, or tap the handle or the title.
import { el } from "./dom.ts";

const STOPS = [0, 0.44, 0.7]; // of the window's height

export class Sheet {
  private at = 0;
  private handle = el("button", { type: "button", className: "handle" });

  constructor(private app: HTMLElement, bar: HTMLElement) {
    bar.prepend(this.handle);
    let from: { y: number; h: number; t: number } | null = null, moved = false;
    bar.addEventListener("pointerdown", (e) => {
      if ((e.target as Element).closest("button:not(.handle), input")) return;
      from = { y: e.clientY, h: STOPS[this.at]! * innerHeight, t: e.timeStamp };
      moved = false;
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener("pointermove", (e) => {
      if (!from) return;
      const up = from.y - e.clientY;
      if (!moved && Math.abs(up) < 6) return;
      moved = true;
      app.classList.add("dragging", "open");
      this.height(Math.max(0, Math.min(STOPS.at(-1)! * innerHeight, from.h + up)));
    });
    const end = (e: PointerEvent) => {
      if (!from) return;
      const up = from.y - e.clientY, h = (from.h + up) / innerHeight, speed = up / Math.max(1, e.timeStamp - from.t);
      from = null;
      app.classList.remove("dragging");
      if (!moved) { if (e.type === "pointerup") this.toggle(); return; }
      let near = 0;
      STOPS.forEach((s, i) => { if (Math.abs(s - h) < Math.abs(STOPS[near]! - h)) near = i; });
      // a flick goes on to the next stop
      if (near === this.at && Math.abs(speed) > 0.4) near = Math.max(0, Math.min(STOPS.length - 1, near + Math.sign(speed)));
      this.go(near);
    };
    bar.addEventListener("pointerup", end);
    bar.addEventListener("pointercancel", end);
    this.handle.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.toggle(); } };
    addEventListener("resize", () => this.go(this.at));
    this.go(0);
  }

  open() { if (!this.at) this.go(1); }

  private toggle() { this.go(this.at ? 0 : 1); }

  private height(px: number) { this.app.style.setProperty("--sheet", `${Math.round(px)}px`); }

  private go(i: number) {
    this.at = i;
    this.app.classList.toggle("open", i > 0);
    this.handle.ariaLabel = i ? "Hide the settings" : "Show the settings";
    this.height(STOPS[i]! * innerHeight);
  }
}

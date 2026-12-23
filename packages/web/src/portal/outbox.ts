// Slider moves are sent at most every 50 ms, merged. Anything else first sends what is waiting, so that a last
// nudge can't land on the scene that was picked right after it.
import type { ClientMsg } from "@xmas/engine/protocol.ts";
import type { OutputSettings, ParamValue, ParamValues } from "@xmas/engine/types.ts";

const EVERY = 50;

export class Outbox {
  private params: ParamValues = {};
  private output: Partial<OutputSettings> = {};
  private last = -EVERY;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private raw: (m: ClientMsg) => void) {}

  param(key: string, v: ParamValue) { this.params[key] = v; this.soon(); }
  setOutput(o: Partial<OutputSettings>) { Object.assign(this.output, o); this.soon(); }
  send(m: ClientMsg) { this.flush(); this.raw(m); }

  private soon() {
    if (this.timer) return;
    const wait = this.last + EVERY - performance.now();
    if (wait <= 0) this.flush();
    else this.timer = setTimeout(() => this.flush(), wait);
  }

  private flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { params, output } = this;
    if (Object.keys(params).length) { this.params = {}; this.last = performance.now(); this.raw({ type: "setParams", params }); }
    if (Object.keys(output).length) { this.output = {}; this.last = performance.now(); this.raw({ type: "setOutput", output }); }
  }
}

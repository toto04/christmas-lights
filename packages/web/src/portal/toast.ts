// One message at a time over the tree, optionally with an undo.
import { el } from "./dom.ts";

export class Toast {
  private root = el("div", { id: "toast", hidden: true, role: "status" });
  private timer?: ReturnType<typeof setTimeout>;

  constructor(parent: HTMLElement) { parent.append(this.root); }

  show(text: string, action?: { label: string; run: () => void }) { this.put(text, "", action); }

  error(text: string) { this.put(text.charAt(0).toUpperCase() + text.slice(1), "bad"); }

  hide() { clearTimeout(this.timer); this.root.hidden = true; }

  private put(text: string, className: string, action?: { label: string; run: () => void }) {
    this.root.className = className;
    this.root.replaceChildren(text);
    if (action) this.root.append(el("button", { type: "button", textContent: action.label, onclick: () => { this.hide(); action.run(); } }));
    this.root.hidden = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), action ? 9000 : 5000);
  }
}

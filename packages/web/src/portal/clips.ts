// Clip library in the side panel: upload videos, watch them convert, play and delete them.
import type { ClientMsg, ClipInfo, ServerState } from "@xmas/engine/protocol.ts";
import { el, icon, iconButton } from "./dom.ts";

const CHUNK = 4 << 20; // small enough for whatever proxy sits in front of the server
const RETRIES = 4;

async function call(method: string, path: string, body?: BodyInit): Promise<Response> {
  const r = await fetch(path, { method, body });
  if (r.ok) return r;
  const e = (await r.json().catch(() => null)) as { error?: string } | null;
  // 4xx/5xx with a reason: the server understood and refused, so retrying is pointless
  throw Object.assign(new Error(e?.error ?? `HTTP ${r.status}`), { final: !!e?.error });
}

const time = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

export class Clips {
  readonly root = el("details", { id: "clips" });
  private count = el("span", { className: "count" });
  private list = el("div");
  private error = el("p", { className: "err", hidden: true });
  private clips: ClipInfo[] = [];
  private playing = "";
  /** Uploads running from this page. */
  private mine = new Set<string>();

  constructor(private send: (m: ClientMsg) => void) {
    const file = el("input", { type: "file", accept: "video/*,.mkv,.webm,.gif", multiple: true, hidden: true });
    file.onchange = async () => {
      const files = [...(file.files ?? [])];
      file.value = "";
      this.error.hidden = true;
      for (const f of files) await this.upload(f);
    };
    const add = el("button", { type: "button", className: "add" }, icon("plus"), "Upload videos");
    add.onclick = () => file.click();
    this.root.append(el("summary", {}, "Your clips", this.count), this.list, this.error, add, file);
    addEventListener("beforeunload", (e) => { if (this.mine.size) e.preventDefault(); });
  }

  set(clips: ClipInfo[]) { this.clips = clips; this.render(); }

  setState(s: ServerState) {
    const now = s.sceneId === "clips" ? String(s.params.clip ?? "") : "";
    if (now !== this.playing) { this.playing = now; this.render(); }
  }

  private fail(what: string, e: unknown) {
    this.error.hidden = false;
    this.error.textContent = `${what}: ${e instanceof Error ? e.message : e}`;
  }

  private async upload(f: File) {
    let id = "";
    try {
      const body = JSON.stringify({ name: f.name.replace(/\.[^.]+$/, "") || "clip", size: f.size });
      id = ((await (await call("POST", "/api/clips", body)).json()) as ClipInfo).id;
      this.mine.add(id);
      for (let at = 0; at < f.size; at += CHUNK) {
        const piece = f.slice(at, at + CHUNK);
        for (let tries = 0; ; tries++) {
          try { await call("PUT", `/api/clips/${id}?offset=${at}`, piece); break; } catch (e) {
            if ((e as { final?: boolean }).final || tries >= RETRIES) throw e;
            await new Promise((r) => setTimeout(r, 1000 * 2 ** tries)); // Wi-Fi hiccup
          }
        }
      }
    } catch (e) {
      // deleted from the list while uploading: not an error
      if (!id || this.clips.some((c) => c.id === id)) {
        this.fail(f.name, e);
        if (id) call("DELETE", `/api/clips/${id}`).catch(() => {});
      }
    } finally {
      this.mine.delete(id);
    }
  }

  private render() {
    this.count.textContent = this.clips.length ? String(this.clips.length) : "";
    this.list.replaceChildren(...this.clips.map((c) => {
      const on = c.id === this.playing;
      const play = iconButton(on ? "restart" : "play", `Play ${c.name}${on ? " from the start" : ""}`, () => this.send({ type: "playClip", id: c.id }));
      play.disabled = c.status !== "ready";
      const busy = c.status === "uploading" || c.status === "converting";
      const info = c.status === "ready" ? `${time(c.duration ?? 0)} · ${size(c.bytes ?? 0)}${c.audio ? "" : " · no sound"}`
        : c.status === "failed" ? c.error ?? "failed"
        : c.status === "queued" ? "waiting to convert" : `${c.status} ${Math.floor(c.progress * 100)}%`;
      const cancel = busy || c.status === "queued";
      const del = iconButton(cancel ? "close" : "bin", `${cancel ? "Cancel" : "Delete"} ${c.name}`, () => {
        if (c.status === "ready" && !confirm(`Delete "${c.name}" from the server?`)) return;
        call("DELETE", `/api/clips/${c.id}`).catch((e) => this.fail(c.name, e));
      }, "del");
      return el("div", { className: `clip ${c.status}${on ? " on" : ""}` }, play,
        el("div", { className: "what" },
          el("div", { className: "name", textContent: c.name, title: c.name }),
          el("div", { className: "info", textContent: info }),
          ...(busy ? [el("progress", { max: 1, value: c.progress })] : [])),
        del);
    }));
  }
}

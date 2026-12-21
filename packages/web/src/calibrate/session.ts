// WebSocket session for calibration: tracks drops and waits for cal.shown with a timeout (never hangs silently).
import type { ClientMsg, ServerMsg, ServerState } from "@xmas/engine/protocol.ts";
import type { Coords } from "@xmas/engine/types.ts";

export class CalSession {
  private ws?: WebSocket;
  private waiters = new Set<{ frame: number; ok: () => void; fail: (e: Error) => void }>();
  coords?: Coords;
  state?: ServerState;
  /** Set when the socket dropped after connecting; cleared by connect(). */
  dropped = false;
  onCoords?: (c: Coords) => void;

  connect(timeoutMs = 5000): Promise<Coords> {
    this.ws?.close();
    this.dropped = false;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      this.ws = ws;
      const timer = setTimeout(() => { ws.close(); reject(new Error("Could not reach the server (timeout).")); }, timeoutMs);
      let hello = false;
      ws.onmessage = (e) => {
        if (typeof e.data !== "string") return;
        const m = JSON.parse(e.data) as ServerMsg;
        if (m.type === "hello") { hello = true; clearTimeout(timer); this.coords = m.coords; this.state = m.state; resolve(m.coords); }
        else if (m.type === "state") this.state = m.state;
        else if (m.type === "coords") { this.coords = m.coords; this.onCoords?.(m.coords); }
        else if (m.type === "cal.shown") { for (const w of [...this.waiters]) if (w.frame === m.frame) { this.waiters.delete(w); w.ok(); } }
        else if (m.type === "error") this.failAll(new Error(`Server error: ${m.message}`));
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (this.ws !== ws) return;
        if (!hello) reject(new Error("Could not connect to the server."));
        this.dropped = true;
        this.failAll(new Error("Connection to the server was lost."));
      };
    });
  }

  private failAll(e: Error) {
    for (const w of [...this.waiters]) { this.waiters.delete(w); w.fail(e); }
  }

  send(m: ClientMsg) {
    if (this.ws?.readyState !== WebSocket.OPEN) throw new Error("Connection to the server was lost.");
    this.ws.send(JSON.stringify(m));
  }

  /** Best effort, never throws. */
  stop() {
    try { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "cal.stop" } satisfies ClientMsg)); } catch { /* ignore */ }
  }

  /** Show a calibration frame and resolve when the server says it's on the tree. */
  show(frame: number, timeoutMs = 4000): Promise<void> {
    return new Promise((ok, fail) => {
      const w = { frame, ok: () => { clearTimeout(t); ok(); }, fail: (e: Error) => { clearTimeout(t); fail(e); } };
      const t = setTimeout(() => { this.waiters.delete(w); fail(new Error(`The server did not confirm calibration frame ${frame} (timeout).`)); }, timeoutMs);
      this.waiters.add(w);
      try { this.send({ type: "cal.show", frame }); } catch (e) { this.waiters.delete(w); w.fail(e as Error); }
    });
  }

  close() { this.stop(); const ws = this.ws; this.ws = undefined; ws?.close(); }
}

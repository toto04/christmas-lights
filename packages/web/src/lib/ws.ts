// Shared WebSocket client. Auto-reconnects.
import type { ClientMsg, ServerMsg } from "@xmas/engine/protocol.ts";

export interface Conn { send(m: ClientMsg): void; close(): void }

export function connect(onMessage: (m: ServerMsg) => void, onFrame?: (rgb: Uint8Array) => void, onStatus?: (up: boolean) => void): Conn {
  let ws: WebSocket;
  let closed = false;
  const open = () => {
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    ws.onmessage = (e) => {
      if (typeof e.data === "string") onMessage(JSON.parse(e.data));
      else onFrame?.(new Uint8Array(e.data));
    };
    ws.onopen = () => onStatus?.(true);
    ws.onclose = () => { onStatus?.(false); if (!closed) setTimeout(open, 1000); };
  };
  open();
  return {
    send: (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); },
    close: () => { closed = true; ws.close(); },
  };
}

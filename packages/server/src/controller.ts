// SHARED CONTRACT between server core (T03) and the HA bridge (T08).
import type { OutputSettings, ServerState } from "@xmas/engine";

export interface Controller {
  getState(): ServerState;
  listScenes(): { id: string; name: string }[];
  setScene(id: string): void;
  setStreaming(on: boolean): void;
  setOutput(o: Partial<OutputSettings>): void;
  /** Called on every state change. Returns an unsubscribe function. */
  onState(cb: (s: ServerState) => void): () => void;
}

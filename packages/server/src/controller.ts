// SHARED CONTRACT between server core (T03) and the HA bridge (T08).
import type { OutputSettings, ServerState } from "@xmas/engine";

export interface Controller {
  getState(): ServerState;
  listScenes(): { id: string; name: string }[];
  setScene(id: string): void;
  listPresets(): { id: string; sceneId: string; name: string }[];
  /** Switches to its scene too. null = the defaults of the scene that is on. */
  applyPreset(id: string | null): void;
  setStreaming(on: boolean): void;
  setOutput(o: Partial<OutputSettings>): void;
  /** Called on every state change. Returns an unsubscribe function. */
  onState(cb: (s: ServerState) => void): () => void;
  /** Called when a preset is added, renamed or removed. Returns an unsubscribe function. */
  onPresets(cb: () => void): () => void;
}

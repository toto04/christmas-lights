// SHARED CONTRACT between server core (T03) and the HA bridge (T08).
import type { OutputSettings, PlugState, ServerState } from "@xmas/engine";

export interface Controller {
  getState(): ServerState;
  listScenes(): { id: string; name: string }[];
  setScene(id: string): void;
  /** Presets, and defaults of scenes under defaultId(). */
  listFavourites(): { id: string; sceneId: string; name: string }[];
  /** Switches to its scene too. */
  applyPreset(id: string): void;
  setStreaming(on: boolean): void;
  setOutput(o: Partial<OutputSettings>): void;
  /** What Home Assistant says about the plug of the LED supply. */
  setPlug(p: PlugState): void;
  /** Called on every state change. Returns an unsubscribe function. */
  onState(cb: (s: ServerState) => void): () => void;
  /** Called when a preset or a favourite is added, renamed or removed. Returns an unsubscribe function. */
  onPresets(cb: () => void): () => void;
}

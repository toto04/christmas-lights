// OWNER: T08. Home Assistant bridge over MQTT discovery.
import type { Controller } from "./controller.ts";

export function startHaBridge(ctrl: Controller, opts: { url: string; username?: string; password?: string; discoveryPrefix?: string }): { stop(): void } {
  throw new Error("TODO(T08)");
}

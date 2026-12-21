// Polls WLED's JSON API so we can stop streaming when the lights are switched off (e.g. from Home Assistant).
export interface WledStatus { reachable: boolean; on: boolean | null }

export function startWledPoll(host: string, onChange: (s: WledStatus) => void, intervalMs = 2000): { stop(): void; status(): WledStatus } {
  let cur: WledStatus = { reachable: false, on: null };
  const poll = async () => {
    let next: WledStatus;
    try {
      const r = await fetch(`http://${host}/json/state`, { signal: AbortSignal.timeout(1500) });
      const j = (await r.json()) as { on?: boolean };
      next = { reachable: true, on: typeof j.on === "boolean" ? j.on : null };
    } catch {
      // Keep the last known on/off: one lost poll must not restart the stream (DDP lights up a WLED that is off).
      next = { reachable: false, on: cur.on };
    }
    if (next.reachable !== cur.reachable || next.on !== cur.on) {
      cur = next;
      onChange(cur);
    }
  };
  poll();
  const t = setInterval(poll, intervalMs);
  return { stop: () => clearInterval(t), status: () => cur };
}

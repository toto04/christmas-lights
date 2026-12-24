// WLED's JSON API: is it on, so we can stop streaming when the lights are switched off (e.g. from Home Assistant), and switching it.
export interface WledStatus { reachable: boolean; on: boolean | null }

export interface Wled {
  stop(): void;
  status(): WledStatus;
  /** Rejects if WLED didn't take it. */
  setPower(on: boolean): Promise<void>;
}

/** Frames already on their way light up a WLED that has just gone off: let them land first. */
const DRAIN_MS = 60;

export function startWledPoll(host: string, onChange: (s: WledStatus) => void, intervalMs = 2000): Wled {
  let cur: WledStatus = { reachable: false, on: null };
  let switches = 0, switching = 0;
  const update = (next: WledStatus) => {
    if (next.reachable === cur.reachable && next.on === cur.on) return;
    cur = next;
    onChange(cur);
  };
  const poll = async () => {
    const before = switches;
    let next: WledStatus;
    try {
      const r = await fetch(`http://${host}/json/state`, { signal: AbortSignal.timeout(1500) });
      const j = (await r.json()) as { on?: boolean };
      next = { reachable: true, on: typeof j.on === "boolean" ? j.on : null };
    } catch {
      // Keep the last known on/off: one lost poll must not restart the stream (DDP lights up a WLED that is off).
      next = { reachable: false, on: cur.on };
    }
    if (!switching && before === switches) update(next); // else the answer may be from before the switch
  };
  poll();
  const t = setInterval(poll, intervalMs);
  return {
    stop: () => clearInterval(t),
    status: () => cur,
    async setPower(on) {
      const was = cur;
      switches++;
      switching++;
      try {
        if (!on) { update({ ...cur, on: false }); await Bun.sleep(DRAIN_MS); } // the stream stops first
        const r = await fetch(`http://${host}/json/state`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }), signal: AbortSignal.timeout(3000),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        update({ reachable: true, on });
      } catch (e) {
        console.error("WLED power:", e);
        update(was);
        throw new Error("the lights didn't answer, try again");
      } finally {
        switching--;
      }
    },
  };
}

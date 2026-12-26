// WLED's JSON API: is it there, and is it off underneath. WLED must never light the tree by itself, so its own state is
// "off", at boot (its config) and after: our frames light it up while they come, and it goes dark 2.5 s after the last one.
export interface WledStatus {
  reachable: boolean;
  /** No frames now: it is being switched off underneath, which goes wrong with frames arriving. */
  held: boolean;
}

/** Frames already on their way: let them land first. */
const DRAIN_MS = 60;
/** One lost poll must not stop the show. */
const MISSES = 3;

export function startWledPoll(host: string, onChange: (s: WledStatus) => void, intervalMs = 2000): { stop(): void } {
  let cur: WledStatus = { reachable: false, held: false };
  let misses = 0, stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = (next: Partial<WledStatus>) => {
    const s = { ...cur, ...next };
    if (stopped || (s.reachable === cur.reachable && s.held === cur.held)) return;
    onChange((cur = s));
  };
  const state = async (body?: object) => {
    const r = await fetch(`http://${host}/json/state`, {
      signal: AbortSignal.timeout(1500),
      ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<{ on?: boolean }>;
  };
  /** Somebody switched WLED itself on (its app, its button, Home Assistant): it would shine on without us. */
  const switchOff = async () => {
    console.log("WLED was on by itself: switching it off underneath");
    update({ held: true });
    try {
      await Bun.sleep(DRAIN_MS);
      await state({ on: false, tt: 0, live: false }); // no fade, and out of realtime mode: the next frame lights it up again
    } finally {
      update({ held: false });
    }
  };
  const poll = async () => {
    try {
      const { on } = await state();
      misses = 0;
      if (on) await switchOff();
      update({ reachable: true });
    } catch {
      if (++misses >= MISSES) update({ reachable: false });
    }
    if (!stopped) timer = setTimeout(poll, intervalMs);
  };
  poll();
  return { stop() { stopped = true; clearTimeout(timer); } };
}

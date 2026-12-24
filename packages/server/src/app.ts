// Server wiring: engine + render loop + HTTP/WS. Dependencies are injected so it can be tested with a fake engine.
import { coordsToGiftCsv, parseCoords } from "@xmas/engine";
import { CLIPS_ID, SceneMemory, calFrameMask, calSequence, cleanParams, encodePicture, sameLook } from "@xmas/engine";
import type { ClientMsg, Coords, Engine, Preset, ServerMsg, ServerState } from "@xmas/engine";
import { STEP_MS, liveFrame } from "@xmas/engine/calibration/live-code.ts";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import { ClipError, type ClipLibrary, MAX_CHUNK } from "./clips.ts";
import type { Controller } from "./controller.ts";
import type { DdpSender } from "./ddp.ts";
import type { WledStatus } from "./wled.ts";

export interface AppOpts {
  engine: Pick<Engine, "scenes" | "state" | "setScene" | "setParams" | "setOutput" | "setCoords" | "input" | "tick" | "renderMask"> &
    Partial<Pick<Engine, "media" | "picture">>;
  coords: Coords;
  httpPort: number;
  fps: number;
  dataDir: string;
  webDist: string;
  ddp?: Pick<DdpSender, "send"> | null;
  streaming?: boolean;
  /** Switches the lights themselves (WLED). With it, nothing is streamed until WLED has said that it is on. */
  power?: (on: boolean) => Promise<void>;
  clips?: ClipLibrary;
  /** What every scene was last set to, and the presets. */
  memory?: SceneMemory;
  onPersist?: (s: ServerState) => void;
  onPresets?: (saved: Preset[]) => void;
}

export function createApp(opts: AppOpts) {
  const { engine, ddp, clips } = opts;
  let coords = opts.coords;
  const memory = opts.memory ?? new SceneMemory(engine.scenes);
  let mode: ServerState["mode"] = "show";
  let streaming = opts.streaming ?? true;
  let wled: WledStatus = { reachable: false, on: null };
  let calLevel = 128;
  let calMask: Uint8Array | null = null;
  let calRun: ReturnType<typeof setTimeout> | null = null; // shows the next step of the colour code
  let calStep = 0;
  let calClient: unknown = null; // socket driving the calibration
  const viewers = new Set<Bun.ServerWebSocket<undefined>>(); // looking at the flat picture
  const listeners = new Set<(s: ServerState) => void>();
  const presetListeners = new Set<() => void>();
  const sceneInfos = () => engine.scenes.map(({ create, presets, ...info }) => info);

  const specs = (sceneId: string) => engine.scenes.find((s) => s.id === sceneId)!.params;

  const getState = (): ServerState => {
    const e = engine.state;
    return { mode, streaming, sceneId: e.sceneId, params: e.params, preset: memory.base(e.sceneId), output: e.output, wled };
  };
  const server: Bun.Server<undefined> = Bun.serve<undefined>({
    port: opts.httpPort,
    fetch: (req, srv): Promise<Response | undefined> => handleHttp(req, srv),
    websocket: {
      open(ws) {
        ws.subscribe("all");
        ws.send(JSON.stringify({ type: "hello", coords, scenes: sceneInfos(), state: getState() } satisfies ServerMsg));
        ws.send(JSON.stringify({ type: "media", media: media() } satisfies ServerMsg));
        ws.send(JSON.stringify({ type: "presets", presets: memory.presets() } satisfies ServerMsg));
        if (clips) ws.send(JSON.stringify({ type: "clips", clips: clips.list() } satisfies ServerMsg));
      },
      message(ws, raw) {
        try {
          const m = JSON.parse(String(raw)) as ClientMsg;
          if (m.type === "picture") {
            if (m.on) viewers.add(ws); else viewers.delete(ws);
            return;
          }
          if (m.type === "setPower") {
            setPower(!!m.on).catch((e) => ws.send(JSON.stringify({ type: "error", message: e.message } satisfies ServerMsg)));
            return;
          }
          handleMsg(m);
          if (m.type.startsWith("cal.")) calClient = ws;
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: String(e instanceof Error ? e.message : e) } satisfies ServerMsg));
        }
      },
      close(ws) {
        viewers.delete(ws);
        // Don't leave the tree stuck in calibration when the phone goes away. A reconnecting client's next cal.show re-enters it.
        if (ws !== calClient) return;
        calClient = null;
        if (mode === "calibration") handleMsg({ type: "cal.stop" });
      },
    },
  });
  const broadcast = (m: ServerMsg) => server.publish("all", JSON.stringify(m));
  /** The soundtrack is silent during calibration. */
  const media = () => (mode === "show" ? engine.media?.() ?? null : null);
  let mediaOn = false;
  const sendMedia = () => {
    const m = media();
    if (m || mediaOn) broadcast({ type: "media", media: m });
    mediaOn = !!m;
  };
  const changed = () => {
    const s = getState();
    memory.remember(s.sceneId, s.params);
    broadcast({ type: "state", state: s });
    sendMedia();
    for (const cb of listeners) cb(s);
    opts.onPersist?.(s);
  };

  function presetsChanged() {
    broadcast({ type: "presets", presets: memory.presets() });
    opts.onPresets?.(memory.savedPresets());
    for (const cb of presetListeners) cb();
  }

  /** A scene as it was last seen. */
  function show(id: string) {
    if (!engine.scenes.some((s) => s.id === id)) throw new Error(`no such scene ${id}`);
    if (id === CLIPS_ID) showClips();
    else engine.setScene(id, memory.recall(id));
  }

  /** The clips scene, with the clip asked for, else the last one, else the newest. */
  function showClips(id?: string) {
    const last = memory.recall(CLIPS_ID);
    const clip = [id, last.clip].find((c) => clips?.isReady(c)) ?? clips?.list().find((c) => c.status === "ready")?.id ?? "";
    engine.setScene(CLIPS_ID, { ...last, clip });
  }
  if (clips) {
    clips.onChange = () => {
      broadcast({ type: "clips", clips: clips.list() });
      // the clip on show was deleted, or the test card can make way for the first upload
      const s = engine.state;
      if (s.sceneId === CLIPS_ID && !clips.isReady(s.params.clip) && (s.params.clip || clips.list().some((c) => c.status === "ready"))) {
        showClips();
        changed();
      }
    };
  }

  function wledOff() {
    return wled.on === false || (!!opts.power && wled.on === null); // last known value, also while WLED is unreachable
  }
  async function setPower(on: boolean) {
    if (!opts.power) throw new Error("there is no WLED to switch");
    if (!on) output(new Uint8Array(3 * coords.led_count)); // dark at once: WLED holds the last frame for a while
    try {
      await opts.power(on);
    } finally {
      changed(); // also after a failure, for the switch that was tapped
    }
  }
  function output(frame: Uint8Array) {
    if (ddp && streaming && !wledOff()) ddp.send(frame);
  }

  /** The colour code follows the clock rather than the render loop, so that every step lasts equally long. */
  function runCode() {
    const now = performance.now();
    calStep = Math.round(now / STEP_MS);
    output(liveFrame(calStep, coords.led_count, calLevel));
    calRun = setTimeout(runCode, (calStep + 1) * STEP_MS - now);
  }

  function handleMsg(m: ClientMsg) {
    const n = coords.led_count;
    let mask: Uint8Array;
    if (calRun && m.type.startsWith("cal.")) { clearTimeout(calRun); calRun = null; }
    switch (m.type) {
      case "setScene": show(m.id); break;
      case "playClip":
        if (!clips?.isReady(m.id)) throw new Error(`no such clip ${m.id}`);
        showClips(m.id);
        break;
      case "restartScene": {
        const s = engine.state;
        engine.setScene(s.sceneId, s.params);
        break;
      }
      case "setParams": {
        const { sceneId } = engine.state;
        engine.setParams(cleanParams(specs(sceneId), m.params));
        if (m.preset !== undefined) memory.setBase(sceneId, m.preset);
        break;
      }
      case "applyPreset": {
        const p = m.id === null ? null : memory.find(m.id);
        if (p && p.sceneId !== engine.state.sceneId) show(p.sceneId);
        const { sceneId } = engine.state;
        engine.setParams(memory.look(sceneId, m.id));
        memory.setBase(sceneId, m.id);
        break;
      }
      case "savePreset": {
        const s = engine.state;
        // somebody else may have just switched scene
        if (!m.params && s.sceneId !== m.sceneId) throw new Error("that scene is no longer on: nothing was saved");
        const p = memory.save(m.sceneId, m.name, m.params ?? s.params);
        if (s.sceneId === p.sceneId && sameLook(specs(p.sceneId), s.params, p.params)) memory.setBase(p.sceneId, p.id);
        presetsChanged();
        break;
      }
      case "renamePreset": memory.rename(m.id, m.name); presetsChanged(); break;
      case "deletePreset": memory.remove(m.id); presetsChanged(); break;
      case "setStreaming": streaming = m.on; break;
      case "setOutput": engine.setOutput(m.output); break;
      case "input": engine.input(m); return; // high rate, no state change
      case "cal.start":
        mode = "calibration";
        calLevel = m.level;
        mask = calMask = new Uint8Array(n);
        output(engine.renderMask(mask, calLevel));
        break;
      case "cal.show": {
        const seq = calSequence(n);
        const f = seq[m.frame];
        if (!f) throw new Error(`no such calibration frame ${m.frame}`);
        mode = "calibration";
        mask = calMask = calFrameMask(f, n);
        output(engine.renderMask(mask, calLevel)); // UDP send is synchronous: packets are out when this returns
        broadcast({ type: "cal.shown", frame: m.frame });
        return;
      }
      case "cal.run":
        mode = "calibration";
        calLevel = m.level;
        calMask = null;
        runCode();
        break;
      case "cal.light":
        mode = "calibration";
        mask = calMask = new Uint8Array(n);
        for (const i of m.leds) if (i >= 0 && i < n) mask[i] = 1;
        output(engine.renderMask(mask, calLevel));
        break;
      case "cal.stop": mode = "show"; calMask = null; break;
    }
    changed();
  }

  async function handleHttp(req: Request, srv: Bun.Server<undefined>): Promise<Response | undefined> {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === "/ws") return srv.upgrade(req) ? undefined : new Response("upgrade failed", { status: 400 });
      if (p === "/api/state") return Response.json(getState());
      if (p === "/api/coords" && req.method === "GET") return Response.json(coords);
      if (p === "/api/coords.csv") return new Response(coordsToGiftCsv(coords), { headers: { "content-type": "text/csv" } });
      if (p === "/api/coords" && req.method === "PUT") {
        const c = parseCoords(await req.json());
        await mkdir(join(opts.dataDir, "coords-history"), { recursive: true });
        const text = JSON.stringify(c);
        await writeFile(join(opts.dataDir, "coords.json"), text);
        await writeFile(join(opts.dataDir, "coords-history", `${new Date().toISOString().replace(/:/g, "-")}.json`), text);
        coords = c;
        engine.setCoords(c);
        broadcast({ type: "coords", coords: c });
        changed();
        return Response.json({ ok: true });
      }
      if (p === "/api/cal-log" && req.method === "POST") {
        const data = await req.bytes(), dir = join(opts.dataDir, "cal-logs");
        if (data.length > 40e6) return new Response("too large", { status: 413 });
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, `${new Date().toISOString().replace(/:/g, "-")}.bin`), data);
        for (const old of (await readdir(dir)).sort().slice(0, -10)) await rm(join(dir, old));
        return Response.json({ ok: true });
      }
      if (p === "/api/scene" && req.method === "POST") {
        const { id, preset } = (await req.json()) as { id: string; preset?: string };
        if (!engine.scenes.some((s) => s.id === id)) throw new Error(`no such scene ${id}`);
        const isDefault = typeof preset === "string" && preset.toLowerCase() === "default";
        const p = typeof preset === "string" ? memory.named(id, preset) : undefined;
        if (preset !== undefined && !p && !isDefault) throw new Error(`no such preset ${preset}`);
        handleMsg({ type: "setScene", id });
        if (p || isDefault) handleMsg({ type: "applyPreset", id: p?.id ?? null });
        return Response.json(getState());
      }
      if (p === "/api/streaming" && req.method === "POST") {
        handleMsg({ type: "setStreaming", on: !!((await req.json()) as { on: boolean }).on });
        return Response.json(getState());
      }
      if (p === "/api/power" && req.method === "POST") {
        await setPower(!!((await req.json()) as { on: boolean }).on);
        return Response.json(getState());
      }
      if (p.startsWith("/api/audio/")) return await serveAudio(req, p.slice("/api/audio/".length));
      if (clips && p === "/api/clips" && req.method === "GET") return Response.json(clips.list());
      if (clips && p === "/api/clips" && req.method === "POST") {
        const { name, size } = (await req.json()) as { name: unknown; size: unknown };
        return Response.json(await clips.create(name, size));
      }
      const clipId = /^\/api\/clips\/([0-9a-f]{8})$/.exec(p)?.[1];
      if (clips && clipId && req.method === "PUT") {
        if (Number(req.headers.get("content-length") ?? 0) > MAX_CHUNK) return new Response("too large", { status: 413 });
        await clips.append(clipId, Number(url.searchParams.get("offset") ?? NaN), await req.bytes());
        return Response.json({ ok: true });
      }
      if (clips && clipId && req.method === "DELETE") {
        await clips.remove(clipId);
        return Response.json({ ok: true });
      }
      if (p.startsWith("/api/")) return new Response("not found", { status: 404 });
    } catch (e) {
      return Response.json({ error: String(e instanceof Error ? e.message : e) }, { status: e instanceof ClipError ? e.status : 400 });
    }
    return serveStatic(p);
  }

  /** data/<name>.m4a, or clip-<id> from the library. With byte ranges: Safari won't play media from a server that ignores them. */
  async function serveAudio(req: Request, name: string): Promise<Response> {
    const clip = /^clip-([0-9a-f]{8})$/.exec(name)?.[1];
    const file = Bun.file((clip && clips?.audioPath(clip)) || join(opts.dataDir, `${name}.m4a`));
    if (!/^[a-z0-9-]+$/.test(name) || !(await file.exists())) return new Response("not found", { status: 404 });
    const size = file.size;
    const headers = { "content-type": "audio/mp4", "accept-ranges": "bytes", "cache-control": "max-age=3600" };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
    if (!m || (!m[1] && !m[2])) return new Response(file, { headers });
    let start = m[1] ? Number(m[1]) : size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    start = Math.max(0, start); end = Math.min(size - 1, end);
    if (start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(file.slice(start, end + 1), {
      status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }

  async function serveStatic(p: string): Promise<Response> {
    const rel = normalize(decodeURIComponent(p)).replace(/^(\.\.[/\\])+/, "");
    const file = Bun.file(join(opts.webDist, rel));
    if (rel !== "/" && (await file.exists()) && !rel.includes("..")) return new Response(file);
    const index = Bun.file(join(opts.webDist, "index.html"));
    if (await index.exists()) return new Response(index);
    return new Response("web UI not built (run the web build)", { status: 404 });
  }

  // ---- render loop ----
  let last = performance.now();
  let lastPreview = 0;
  let lastMedia = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;
    let frame: Uint8Array;
    try {
      frame = calRun ? liveFrame(calStep, coords.led_count, calLevel)
        : mode === "calibration" && calMask ? engine.renderMask(calMask, calLevel) : engine.tick(dt);
    } catch (e) {
      console.error("render error", e);
      return;
    }
    output(frame);
    if (now - lastMedia >= 500) {
      lastMedia = now;
      sendMedia();
    }
    if (now - lastPreview >= 40) {
      lastPreview = now;
      server.publish("all", frame);
      const picture = viewers.size && mode === "show" ? engine.picture?.() : null;
      if (picture) {
        const bytes = encodePicture(picture);
        // a phone on slow Wi-Fi skips pictures instead of falling behind
        for (const ws of viewers) if (ws.getBufferedAmount() < bytes.length) ws.send(bytes);
      }
    }
  }, 1000 / opts.fps);

  const controller: Controller = {
    getState,
    listScenes: () => engine.scenes.map((s) => ({ id: s.id, name: s.name })),
    setScene: (id) => handleMsg({ type: "setScene", id }),
    listPresets: () => memory.presets().filter((p) => engine.scenes.some((s) => s.id === p.sceneId)),
    applyPreset: (id) => handleMsg({ type: "applyPreset", id }),
    setStreaming: (on) => handleMsg({ type: "setStreaming", on }),
    setOutput: (o) => handleMsg({ type: "setOutput", output: o }),
    onState(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onPresets(cb) {
      presetListeners.add(cb);
      return () => presetListeners.delete(cb);
    },
  };

  return {
    controller,
    port: server.port,
    setWled(s: WledStatus) {
      wled = s;
      changed();
    },
    stop() {
      clearInterval(timer);
      if (calRun) clearTimeout(calRun);
      clips?.stop();
      server.stop(true);
    },
  };
}

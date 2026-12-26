// Calibrate by walking: the tree shows a colour code all the time, and every LED is placed as soon as it was seen from two sides.
import type { ScanFrame } from "@xmas/engine/calibration/live-scan.ts";
import { SynthWalk } from "@xmas/engine/calibration/live-synth.ts";
import type { ViewDetections } from "@xmas/engine/calibration/decode.ts";
import type { SolveResult } from "@xmas/engine/calibration/solve.ts";
import type { Coords, Vec3 } from "@xmas/engine/types.ts";
import { Preview } from "../portal/preview.ts";
import { Camera } from "./camera.ts";
import { SECTORS, nextPlace, sectorShare } from "./guide.ts";
import type { MapMsg, MapReply } from "./map-worker.ts";
import { Motion } from "./motion.ts";
import type { ScanMsg, ScanReply } from "./scan-worker.ts";
import { CalSession } from "./session.ts";

const params = new URLSearchParams(location.search);
/** `?synth`: a pretend phone walking around the current tree, for trying the page without camera or lights. */
const synth = params.has("synth");
const LONG_SIDE = 960;

document.body.classList.add("live");
document.getElementById("app")!.innerHTML = `
  <div id=stage><video id=video playsinline muted></video><canvas id=overlay></canvas><div id=pv class=hidden></div></div>
  <div id=hud><div id=count class=hidden></div><div id=map></div></div>
  <div id=ui></div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $<HTMLCanvasElement>("overlay"), ui = $("ui");

const session = new CalSession(), camera = new Camera(), motion = new Motion();
let scanner: Worker, mapper: Worker;
let coords: Coords;
let level = 90;
let map: SolveResult | null = null;
let preview: Preview | undefined;
let walking = false;
let stopFrames: (() => void) | undefined;
let wake: { release(): Promise<void> } | undefined;

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function sheet(html: string, actions: Record<string, () => void> = {}) {
  ui.innerHTML = `<div class=sheet>${html}</div>`;
  for (const [id, run] of Object.entries(actions)) $(id).onclick = run;
}

function showError(e: unknown, retry: () => void, label = "Retry") {
  pause();
  sheet(`<div class=err>${esc(message(e))}</div><button class=primary id=retry>${label}</button>`, { retry });
}

// ---------- Workers ----------

/** Frames wait for the scanner and views for the mapper; neither queue grows: frames are skipped, views are sent together. */
let scanning = false, mapping = false;
let queue: ViewDetections[] = [];
let onFinished: ((r: SolveResult | null) => void) | undefined;
let onLog: ((b: Blob) => void) | undefined;

const toScanner = (m: ScanMsg, transfer: Transferable[] = []) => scanner.postMessage(m, transfer);
const toMapper = (m: MapMsg) => mapper.postMessage(m);

function startWorkers() {
  scanner?.terminate();
  mapper?.terminate();
  scanner = new Worker(new URL("./scan-worker.ts", import.meta.url), { type: "module" });
  mapper = new Worker(new URL("./map-worker.ts", import.meta.url), { type: "module" });
  scanning = mapping = false;
  queue = [];
  map = null;
  toScanner({ type: "reset", ledCount: coords.led_count });
  toMapper({ type: "reset", strands: coords.strands });
  scanner.onmessage = (e: MessageEvent<ScanReply>) => {
    const m = e.data;
    if (m.type === "log") return onLog?.(m.data);
    scanning = false;
    if (m.type === "error") return showError(new Error(m.message), begin);
    if (!walking) return;
    if (m.frame.view) { queue.push(m.frame.view); feedMapper(); }
    show(m.frame);
  };
  mapper.onmessage = (e: MessageEvent<MapReply>) => {
    const { type, result, error } = e.data;
    mapping = false;
    if (error) console.warn("map:", error);
    if (result) {
      map = result;
      toScanner({ type: "map", coords: result.coords, focal: result.focal });
      hud();
    }
    if (type === "finish") { onFinished?.(result ?? map); onFinished = undefined; }
    feedMapper();
  };
  scanner.onerror = mapper.onerror = (e) => showError(new Error(`Processing failed: ${e.message || "a worker crashed"}`), restart, "Start over");
}

function feedMapper() {
  if (mapping) return;
  if (queue.length) { mapping = true; toMapper({ type: "add", views: queue }); queue = []; }
  else if (onFinished) { mapping = true; toMapper({ type: "finish" }); }
}

// ---------- Screen ----------

let position: Vec3 | null = null;

function hud() {
  const count = $("count");
  count.classList.toggle("hidden", !coords);
  count.innerHTML = `<b>${map?.measured ?? 0}/${coords.led_count}</b><span>LEDs placed</span>`;
  $("map").innerHTML = map ? mapSvg(map.coords) : "";
  if (map && preview && !$("pv").classList.contains("hidden")) showMap(map.coords);
}

/** From above: how much of the tree is placed in each direction, and where the phone is. It turns with the phone, which stays at the bottom. */
function mapSvg(c: Coords): string {
  const me = position ? Math.atan2(position[1], position[0]) : 0;
  const at = (a: number, r: number) => `${(50 + r * Math.sin(a - me)).toFixed(1)} ${(50 + r * Math.cos(a - me)).toFixed(1)}`;
  const ring = sectorShare(c).map((v, k) => {
    const a = (k * 2 * Math.PI) / SECTORS, w = Math.PI / SECTORS - 0.02;
    return `<path d="M ${at(a - w, 26)} A 26 26 0 0 0 ${at(a + w, 26)}" stroke="${v >= 0.8 ? "#3ddc84" : v >= 0.4 ? "#e0a030" : "#555"}" stroke-width=8 fill=none />`;
  }).join("");
  const phone = position ? `<rect x=46 y=81 width=8 height=13 rx=2 fill="#fff"/>` : "";
  return `<svg viewBox="0 0 100 100"><circle cx=50 cy=50 r=49 fill="rgba(0,0,0,.6)"/>${ring}<path d="M50 38 L60 60 L40 60 Z" fill="#2e7d32"/>${phone}</svg>`;
}

function showMap(c: Coords) {
  preview ??= new Preview($("pv"));
  preview.setCoords(c);
  // Measured LEDs white, guessed ones orange.
  preview.setFrame(Uint8Array.from(c.leds.flatMap((l) => (l.interpolated ? [110, 40, 0] : [120, 160, 140]))));
}

function showPreview(on: boolean) {
  $("pv").classList.toggle("hidden", !on);
  overlay.classList.toggle("hidden", on);
  $("video").classList.toggle("hidden", on || synth);
  if (on && map) showMap(map.coords);
}

let hintAt = 0, hintText = "", started = 0, lastLocked = 0, lastFast = 0;

function show(f: ScanFrame) {
  const now = performance.now();
  if (f.locked) lastLocked = now;
  if (f.fast) lastFast = now;
  if (f.position) position = f.position as Vec3;
  drawOverlay(f);
  if (now - hintAt < 700) return;
  hintAt = now;
  const text = hint(f, now), at = document.getElementById("msg");
  if (at && text !== hintText) at.textContent = hintText = text;
  if (map && f.position) $("map").innerHTML = mapSvg(map.coords);
}

function hint(f: ScanFrame, now: number): string {
  if (now - lastFast < 700) return "Slower, please.";
  if (f.tracks.length < 15) return "Point the phone at the lights, about 1–2 m away.";
  if (!f.locked) return now - Math.max(started, lastLocked) < 5000 ? "Reading the lights…" : "Can't read the lights. Hold steadier, or change brightness (Pause).";
  if (!map) return "Now step slowly sideways, facing the tree.";
  if (!f.position) return "Lost the place: go back to a part you already filmed.";
  return nextPlace(map.coords, f.position as Vec3);
}

let picture: ImageData | undefined;

function drawOverlay(f: ScanFrame) {
  if (overlay.width !== f.width || overlay.height !== f.height) { overlay.width = f.width; overlay.height = f.height; }
  const g = overlay.getContext("2d")!;
  if (picture) g.putImageData(picture, 0, 0); else g.clearRect(0, 0, f.width, f.height);
  const dots = (color: string, r: number, list: { x: number; y: number }[]) => {
    g.fillStyle = color;
    g.beginPath();
    for (const p of list) { g.moveTo(p.x + r, p.y); g.arc(p.x, p.y, r, 0, 7); }
    g.fill();
  };
  const leds = map?.coords.leds, placed = (i: number) => i >= 0 && !!leds && !leds[i]!.interpolated;
  dots("rgba(255,255,255,.55)", 2.5, f.tracks.filter((k) => k.id < 0));
  dots("#ffd23e", 5, f.tracks.filter((k) => k.id >= 0 && !placed(k.id)));
  dots("#3ddc84", 5, f.tracks.filter((k) => placed(k.id)));
  // Missing LEDs show up where their neighbours on the strip say they are, once there is enough of a map to go by.
  if (map && map.measured > 0.2 * coords.led_count) {
    const seen = new Set(f.tracks.map((k) => k.id));
    g.strokeStyle = "#ff8a3d";
    g.lineWidth = 2;
    g.beginPath();
    for (const p of f.missing) if (!seen.has(p.i)) { g.moveTo(p.x + 11, p.y); g.arc(p.x, p.y, 11, 0, 7); }
    g.stroke();
  }
}

// ---------- Flow ----------

async function setup() {
  sheet(`<p class=muted>Connecting…</p>`);
  try {
    coords = await session.connect();
    startWorkers();
    welcome();
  } catch (e) {
    showError(e, setup);
  }
}

function welcome() {
  hud();
  sheet(
    `<h1>Calibrate the tree${synth ? " <span class=muted>(pretend camera)</span>" : ""}</h1>
    <ul>
      <li>Dim the room, but <b>leave a small light on</b>.</li>
      <li>Walk slowly around the tree, 1–2 m away, phone pointed at the lights. The tree <b>doesn't have to fit</b> in the picture.</li>
      <li>Move sideways and up and down, not just turning on the spot. Go as far around as you can, then back.</li>
      <li><span style="color:#3ddc84">Green</span> = placed, <span style="color:#ffd23e">yellow</span> = recognised, <span style="color:#ff8a3d">orange ring</span> = missing, should be about here.</li>
    </ul>
    ${brightness()}
    <button class=primary id=go>Start</button> <a href="?spots">Stand still at a few spots instead</a>`,
    { go: () => void begin() },
  );
  wireBrightness();
}

const brightness = () => `<div class=row><label for=lvl>LED brightness</label><input id=lvl type=range min=10 max=255 value=${level}><span id=lvlv>${level}</span></div>`;
function wireBrightness() {
  $<HTMLInputElement>("lvl").oninput = (e) => {
    level = +(e.target as HTMLInputElement).value;
    $("lvlv").textContent = String(level);
  };
}

/** Start or continue filming. Called from a tap, which iPhones insist on for the sensors. */
async function begin() {
  const allowed = synth ? undefined : motion.start();
  sheet(`<p class=muted>Starting…</p>`);
  try {
    await allowed;
    if (session.dropped) await session.connect();
    if (!synth) {
      if (!camera.running) {
        await camera.start(false);
        camera.video.id = "video";
        $("video").replaceWith(camera.video);
      }
      if (session.state?.wled.reachable === false) throw new Error("The lights don't answer. Switch them on in the portal, wait until they shine and retry.");
      if (!session.state?.streaming) session.send({ type: "setStreaming", on: true });
    }
    session.send({ type: "cal.run", level });
    wake = await (navigator as { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen").catch(() => undefined);
  } catch (e) {
    return showError(e, () => void begin());
  }
  walking = true;
  started = performance.now();
  hintText = "";
  showPreview(false);
  sheet(
    `<p class=hint id=msg>Point the phone at the lights.</p>
    <div class=bar><button id=hold>Pause</button><button id=look>3D</button><button class=primary id=done>Finish</button></div>`,
    { hold: held, look: () => showPreview($("pv").classList.contains("hidden")), done: () => void finish() },
  );
  stopFrames = synth ? pretend() : camera.onFrame((t) => {
    if (scanning || !camera.video.videoWidth) return;
    scanning = true;
    const p = camera.grabColor(LONG_SIDE);
    toScanner({ type: "frame", width: p.width, height: p.height, data: p.data.buffer as ArrayBuffer, t, up: motion.up() }, [p.data.buffer]);
  });
}

let walk: SynthWalk | undefined, walked = 0;

/** Frames from the pretend phone, as fast as they can be drawn, 1/30 s apart on its own clock. */
function pretend(): () => void {
  walk ??= new SynthWalk(coords, { arc: Number(params.get("arc") ?? 360), seconds: Number(params.get("seconds") ?? 60) });
  const timer = setInterval(() => {
    if (scanning) return;
    scanning = true;
    walked += 1000 / 30;
    const f = walk!.frame(walked), data = f.data.slice().buffer;
    picture = new ImageData(f.data as Uint8ClampedArray<ArrayBuffer>, f.width, f.height);
    toScanner({ type: "frame", width: f.width, height: f.height, data, t: walked, up: walk!.up(walked) }, [data]);
  }, 1);
  return () => clearInterval(timer);
}

/** Stop filming, keep what was gathered, give the tree back to the show. */
function pause() {
  walking = false;
  stopFrames?.();
  stopFrames = undefined;
  session.stop();
  void wake?.release().catch(() => {});
  wake = undefined;
}

function held() {
  pause();
  sheet(
    `<h1>Paused</h1>${brightness()}
    <p class=muted>If the lights look like big white blobs on the screen, lower it. If they look faint, raise it or dim the room.</p>
    <button class=primary id=go>Continue</button><button id=over>Start over</button><button id=send>Send recording</button><span id=st></span>`,
    { go: () => void begin(), over: restart, send: () => void sendLog().then(() => ($("st").textContent = "Sent ✓"), (e) => ($("st").textContent = message(e))) },
  );
  wireBrightness();
}

function restart() {
  pause();
  startWorkers();
  position = null;
  showPreview(false);
  welcome();
}

async function finish() {
  pause();
  sheet(`<p class=hint>Putting it all together…</p>`);
  const result = await new Promise<SolveResult | null>((done) => { onFinished = done; feedMapper(); });
  // Kept on the server, so that a strange result can be looked into afterwards.
  if (!synth) void sendLog().catch(() => {});
  if (!result) {
    return sheet(`<div class=err>Not enough to go by yet. Film the tree for a little longer, moving sideways.</div><button class=primary id=go>Continue</button>`, { go: () => void begin() });
  }
  showPreview(true);
  hud();
  const guessed = coords.led_count - result.measured, share = result.measured / coords.led_count;
  sheet(
    `<h1>${result.measured} LEDs placed, ${guessed} guessed</h1>
    ${share < 0.6 ? `<div class=warn>A large part is guesswork. Walking a bit more will help.</div>` : ""}
    <p class=muted>Drag to rotate. White: placed. Orange: guessed from their neighbours on the strip. It should look like your tree.</p>
    <button class=primary id=save>Save</button><button id=more>Keep walking</button><button id=over>Start over</button><span id=st></span>`,
    { save: () => void save(result.coords), more: () => void begin(), over: restart },
  );
}

async function save(result: Coords) {
  $<HTMLButtonElement>("save").disabled = true;
  $("st").textContent = "Saving…";
  try {
    const res = await fetch("/api/coords", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(result), signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Save failed: ${res.status} ${await res.text()}`);
    camera.stop();
    motion.stop();
    document.title = "Calibrate tree: saved";
    sheet(`<h1>Saved ✓</h1><p>The new coordinates are live. <a href="/touchup.html">Touch up single LEDs</a> · <a href="/">Back to the portal</a></p>`);
  } catch (e) {
    showError(e, () => void finish(), "Back");
  }
}

async function sendLog() {
  const data = await new Promise<Blob>((ok) => { onLog = ok; toScanner({ type: "log" }); });
  const res = await fetch("/api/cal-log", { method: "POST", body: data, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Could not send the recording: ${res.status}`);
}

// A dropped connection stops the code on the tree: bring both back without bothering the person walking.
setInterval(() => {
  if (!walking || !session.dropped) return;
  session.connect().then(() => { if (walking) session.send({ type: "cal.run", level }); }).catch(() => { session.dropped = true; });
}, 2000);
addEventListener("pagehide", () => { pause(); camera.stop(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && walking) held(); });
void setup();

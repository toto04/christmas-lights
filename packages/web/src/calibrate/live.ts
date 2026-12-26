// OWNER: S2. Handheld live capture: stand anywhere, tap, hold still; the tree is solved again after every spot.
import { calSequence } from "@xmas/engine/calibration/patterns.ts";
import type { GrayImage, ViewDetections } from "@xmas/engine/calibration/decode.ts";
import type { SolveResult } from "@xmas/engine/calibration/solve.ts";
import type { Coords } from "@xmas/engine/types.ts";
import { Preview } from "../portal/preview.ts";
import { Camera } from "./camera.ts";
import { CalSession } from "./session.ts";
import { Jobs } from "./jobs.ts";
import { SynthCamera } from "./synth-camera.ts";
import { azimuth, coverage, edgesTouched, hint, isFinal, type SpotAngle } from "./planner.ts";

interface Spot {
  /** Stable number shown to the user. */
  n: number;
  det: ViewDetections;
}

const params = new URLSearchParams(location.search);
const synth = params.has("synth");
/** Time for the camera to show a new pattern before grabbing it. The pretend camera has no lag. */
const SETTLE_MS = synth ? 30 : 250;
const MIN_LEDS = 30;

document.body.classList.add("live");
const app = document.getElementById("app")!;
app.innerHTML = `
  <div id=stage><video id=video playsinline muted></video><canvas id=overlay></canvas><div id=pv class=hidden></div></div>
  <div id=hud><div id=count class=hidden></div><div id=map></div></div>
  <div id=ui></div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $<HTMLCanvasElement>("overlay");
const ui = $("ui");

const session = new CalSession();
const camera = new Camera();
const jobs = new Jobs();
let pretend: SynthCamera | undefined;
let coords: Coords;
let level = 60;
let spots: Spot[] = [];
let spotNumber = 0;
let solved: SolveResult | null = null;
let preview: Preview | undefined;
/** Bumped to abandon the capture in progress. */
let generation = 0;
let abortReason = "";
/** The overlay shows only the framing guide over the live picture. */
let guiding = false;

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Put a panel at the bottom of the screen and wire its buttons. */
function sheet(html: string, actions: Record<string, () => void> = {}) {
  ui.innerHTML = `<div class=sheet>${html}</div>`;
  for (const [id, run] of Object.entries(actions)) $(id).onclick = run;
}

function showError(e: unknown, retry: () => void, label = "Retry") {
  session.stop();
  sheet(`<div class=err>${esc(message(e))}</div><button class=primary id=retry>${label}</button>`, { retry });
}

async function ensureConnected() {
  if (!session.dropped && session.coords) return;
  const c = await session.connect();
  if (coords && c.led_count !== coords.led_count) reset();
  coords = c;
}

function reset() {
  spots = [];
  spotNumber = 0;
  solved = null;
}

// ---------- Screen ----------

function showPreview(on: boolean) {
  $("pv").classList.toggle("hidden", !on);
  overlay.classList.toggle("hidden", on);
  $("video").classList.toggle("hidden", on || synth);
}

/** A still with detections, or (without one) just the framing guide over the live picture. */
function draw(still?: GrayImage, det?: ViewDetections, guide = false) {
  guiding = guide && !still;
  const w = still?.width ?? (camera.video.videoWidth || 720), h = still?.height ?? (camera.video.videoHeight || 1280);
  overlay.width = w;
  overlay.height = h;
  const g = overlay.getContext("2d")!;
  if (still) {
    const img = g.createImageData(w, h);
    for (let p = 0; p < still.data.length; p++) {
      const v = Math.min(255, still.data[p]! * 1.3);
      img.data.set([v, v, v, 255], p * 4);
    }
    g.putImageData(img, 0, 0);
  }
  const long = Math.max(w, h);
  if (det) {
    g.fillStyle = "#8dffbd";
    g.shadowColor = "#3ddc84";
    g.shadowBlur = long / 100;
    for (const p of det.points) { g.beginPath(); g.arc(p.u, p.v, long / 320, 0, 7); g.fill(); }
    g.shadowBlur = 0;
  }
  if (guide) {
    g.strokeStyle = "rgba(255,255,255,.55)";
    g.lineWidth = long / 400;
    g.setLineDash([long / 50, long / 70]);
    g.strokeRect(w * 0.06, h * 0.05, w * 0.88, h * 0.9);
  }
}

function spotAngles(): SpotAngle[] {
  return spots.map((_, k) => {
    const p = solved?.views[k]?.position;
    return p ? azimuth(p) : null;
  });
}

/** LEDs detected from at least one spot. */
function seenCount(): number {
  return new Set(spots.flatMap((s) => s.det.points.map((p) => p.i))).size;
}

function hud() {
  const count = $("count");
  count.classList.toggle("hidden", !coords);
  count.innerHTML = `<b>${seenCount()}/${coords.led_count}</b><span>${solved ? `${solved.measured} measured` : "LEDs seen"}</span>`;
  $("map").innerHTML = spots.length ? mapSvg() : "";
}

/** Top-down map, the first placed spot at the bottom; counter-clockwise as seen from above. */
function mapSvg(): string {
  const angles = spotAngles();
  const at = (deg: number, r: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(50 + r * Math.sin(a)).toFixed(1)} ${(50 + r * Math.cos(a)).toFixed(1)}`;
  };
  const far = Math.max(1, ...(solved?.views ?? []).map((v) => (v.position ? Math.hypot(v.position[0], v.position[1]) : 0)));
  const cover = coverage(angles.filter((a): a is number => a !== null));
  const ring = cover
    .map((c, k) => {
      const a = (k * 360) / cover.length;
      return `<path d="M ${at(a - 7, 22)} A 22 22 0 0 0 ${at(a + 7, 22)}" stroke="${c >= 2 ? "#3ddc84" : c === 1 ? "#e0a030" : "#555"}" stroke-width=5 fill=none />`;
    })
    .join("");
  const cams = spots
    .map((s, k) => {
      const p = solved?.views[k]?.position;
      if (!p) return "";
      const r = 27 + 17 * (Math.hypot(p[0], p[1]) / far);
      const [x, y] = at(angles[k]!, r).split(" ");
      return `<circle cx=${x} cy=${y} r=6 fill="${k === spots.length - 1 ? "#fff" : "#9ab"}"/><text x=${x} y=${+y! + 3} font-size=8 text-anchor=middle fill="#000">${s.n}</text>`;
    })
    .join("");
  return `<svg viewBox="0 0 100 100"><circle cx=50 cy=50 r=49 fill="rgba(0,0,0,.6)"/>${ring}<path d="M50 38 L60 60 L40 60 Z" fill="#2e7d32"/>${cams}</svg>`;
}

// ---------- Setup ----------

async function setup() {
  sheet(`<p class=muted>Connecting…</p>`);
  try {
    coords = await session.connect();
    if (synth) {
      pretend = new SynthCamera(coords, Number(params.get("shake") ?? 1));
      $("video").classList.add("hidden");
    } else {
      await camera.start();
      camera.video.id = "video";
      // Turning the phone changes the picture's shape: the framing guide must follow.
      camera.video.onresize = () => { if (guiding) draw(undefined, undefined, true); };
      $("video").replaceWith(camera.video);
    }
    welcome();
  } catch (e) {
    showError(e, setup);
  }
}

/** What the live view shows between captures. The pretend camera has no video, so draw what it sees. */
function liveView() {
  showPreview(false);
  if (pretend) {
    pretend.goTo(spotNumber);
    draw(pretend.grab({ kind: "on" }), undefined, true);
  } else draw(undefined, undefined, true);
}

function welcome() {
  liveView();
  hud();
  sheet(
    `${camera.warning ? `<div class=warn>${esc(camera.warning)}</div>` : ""}
    <h1>Calibrate the tree${synth ? " <span class=muted>(pretend camera)</span>" : ""}</h1>
    <ul>
      <li>Darken the room.</li>
      <li>The <b>whole tree, base included</b>, must be in the frame from every spot. Stand well back.</li>
      <li>Don't zoom or switch lens. Portrait or landscape are both fine.</li>
      <li>Take about <b>8 spots</b> all around, about 45° apart (never more than 60°). Higher or lower is welcome.</li>
      <li>At each spot, tap and hold still for about 8 seconds.</li>
    </ul>
    <div class=row><label for=lvl>LED brightness</label><input id=lvl type=range min=5 max=255 value=${level}><span id=lvlv>${level}</span></div>
    <button class=primary id=go>Start</button> <a href="?classic${synth ? "&synth" : ""}">Use the 4-spot tripod flow</a>`,
    { go: ready },
  );
  $<HTMLInputElement>("lvl").oninput = (e) => {
    level = +(e.target as HTMLInputElement).value;
    $("lvlv").textContent = String(level);
  };
}

// ---------- Between captures ----------

function ready() {
  liveView();
  hud();
  const lost = spots.length - (solved?.views.filter((v) => v.registered).length ?? 0);
  sheet(
    `<p class=hint>${esc(hint(spotAngles()))}</p>
    <div class=bar>
      <button id=list ${spots.length ? "" : "disabled"}>${plural(spots.length, "spot")}${solved && lost ? ` (${lost} ✗)` : ""}</button>
      <button id=shoot class=shutter aria-label="Capture spot"></button>
      <button id=finish ${solved ? "" : "disabled"}>Finish</button>
    </div>`,
    { shoot: capture, list: spotList, finish },
  );
}

function spotList() {
  const rows = spots
    .map((s, k) => {
      const v = solved?.views[k];
      const state = !solved ? "waiting for more spots" : v?.registered ? `placed, ±${v.rmsPx.toFixed(1)} px` : "not connected yet";
      return `<div class=spot><span>Spot ${s.n}: ${s.det.points.length} LEDs, ${state}</span><button id=drop${k}>Drop</button></div>`;
    })
    .join("");
  const actions: Record<string, () => void> = { back: ready };
  spots.forEach((_, k) => (actions[`drop${k}`] = () => void drop(k, spotList)));
  sheet(`<div class=scroll>${rows || "<p>No spots yet.</p>"}</div><button class=primary id=back>Back</button>`, actions);
}

async function drop(k: number, then: () => void) {
  spots.splice(k, 1);
  sheet(`<p>Working…</p>`);
  try {
    await solve();
    hud();
    then();
  } catch (e) {
    showError(e, ready, "Back");
  }
}

async function solve() {
  solved = null;
  if (spots.length >= 2) solved = await jobs.solve(spots.map((s) => s.det), coords.strands);
}

// ---------- One spot ----------

function abort(reason: string) {
  abortReason = reason;
  generation++;
  session.stop();
}

async function capture() {
  const mine = ++generation;
  const check = () => {
    if (mine !== generation) throw new Error(abortReason);
  };
  const seq = calSequence(coords.led_count);
  const C = 2 * Math.PI * 34;
  sheet(
    `<p class=hint id=msg>Hold still…</p>
    <div class=bar><span></span>
      <svg class=ring viewBox="0 0 80 80"><circle cx=40 cy=40 r=34 stroke="#333"/><circle id=arc cx=40 cy=40 r=34 stroke="#3ddc84" stroke-dasharray="${C}" stroke-dashoffset="${C}" transform="rotate(-90 40 40)"/></svg>
      <button id=cancel>Cancel</button></div>`,
    { cancel: () => { abort("cancelled"); ready(); } },
  );
  showPreview(false);
  draw(undefined, undefined, !synth);
  let wake: { release(): Promise<void> } | undefined;
  try {
    wake = await (navigator as { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen").catch(() => undefined);
    await ensureConnected();
    check();
    if (!synth && !camera.running) await camera.start();
    // The server acks frames even when nothing reaches the LEDs, so make sure they can light up first.
    if (!synth && session.state?.wled.reachable === false) throw new Error("The lights don't answer. Switch them on in the portal, wait until they shine and retry.");
    if (!session.state?.streaming) session.send({ type: "setStreaming", on: true });
    pretend?.goTo(spotNumber);
    session.send({ type: "cal.start", level });
    await new Promise((r) => setTimeout(r, SETTLE_MS * 2));
    const frames: GrayImage[] = [];
    for (let f = 0; f < seq.length; f++) {
      check();
      await session.show(f);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      check();
      const frame = pretend ? pretend.grab(seq[f]!) : await camera.grabLong();
      check();
      frames.push(frame);
      if (pretend && f % 4 === 1) draw(frame);
      $("arc").setAttribute("stroke-dashoffset", String(C * (1 - (f + 1) / seq.length)));
    }
    session.send({ type: "cal.stop" });
    $("msg").textContent = "Done, you can move. Finding LEDs…";
    $("cancel").remove();
    const got = await jobs.decode(frames, coords.led_count);
    check();
    if (got.det.points.length < MIN_LEDS) return rejected(got.still, got.det, got.problem === "moved");
    const spot: Spot = { n: spotNumber + 1, det: got.det };
    spots.push(spot);
    spotNumber++;
    $("msg").textContent = "Placing the spots…";
    await solve().catch((e) => {
      spots.pop();
      spotNumber--;
      throw e;
    });
    check();
    review(spot, got.still, got.problem === "moved");
  } catch (e) {
    // A cancel has already moved on to another screen.
    if (mine === generation) showError(e, capture);
    else if (abortReason !== "cancelled") showError(new Error(abortReason), ready, "OK");
  } finally {
    void wake?.release().catch(() => {});
  }
}

function rejected(still: GrayImage, det: ViewDetections, moved: boolean) {
  draw(still, det);
  sheet(
    `<div class=err>Only ${det.points.length} LEDs found. ${moved ? "The phone seems to have moved too much. " : ""}Check that the room is dark, the tree is in the frame and the LEDs are not blown-out blobs.</div>
    <button class=primary id=again>Redo</button>`,
    { again: ready },
  );
}

function review(spot: Spot, still: GrayImage, moved: boolean) {
  draw(still, spot.det);
  hud();
  const k = spots.indexOf(spot);
  const warnings: string[] = [];
  const edges = edgesTouched(spot.det);
  if (edges.includes("bottom")) warnings.push("LEDs touch the <b>bottom</b> of the picture: the base may be cut off, which spoils accuracy. Step back and redo.");
  if (edges.includes("top") || edges.includes("side")) warnings.push("LEDs touch the edge of the picture: part of the tree may be outside it. Step back and redo.");
  if (moved) warnings.push("The phone moved too much for part of the capture. A redo is better.");
  if (solved && !solved.views[k]?.registered) warnings.push(`Spot ${spot.n} doesn't connect to the others yet. Keep it: a spot in between may link it.`);
  if (!solved && spots.length >= 2) warnings.push("These spots don't connect yet. Take one in between.");
  sheet(
    `<h1>Spot ${spot.n}: ${spot.det.points.length} LEDs found</h1>
    ${warnings.map((w) => `<div class=warn>${w}</div>`).join("")}
    <p class=hint>${esc(hint(spotAngles()))}</p>
    <button class=primary id=next>${warnings.length ? "Keep and continue" : "Next spot"}</button>
    <button id=redo>Redo</button>`,
    {
      next: ready,
      redo: () => {
        spotNumber--;
        void drop(spots.indexOf(spot), ready);
      },
    },
  );
}

// ---------- Finish ----------

function finish() {
  const result = solved;
  if (!result) return ready();
  try {
    showPreview(true);
    preview ??= new Preview($("pv"));
    preview.setCoords(result.coords);
    // Measured LEDs white, guessed ones orange.
    preview.setFrame(Uint8Array.from(result.coords.leds.flatMap((l) => (l.interpolated ? [140, 50, 0] : [120, 160, 140]))));
  } catch (e) {
    return showError(e, ready, "Back");
  }
  hud();
  const final = isFinal(spotAngles());
  const placed = result.views.filter((v) => v.registered).length;
  const interpolated = result.coords.led_count - result.measured;
  sheet(
    `<h1>${final ? "Result" : "Rough preview"}: ${result.measured} measured, ${interpolated} interpolated</h1>
    ${final ? "" : `<div class=warn>Only ${plural(placed, "connected spot")}, not yet all the way around. Positions are unreliable and the tree may even be mirrored. Aim for 8 spots, at least 6.</div>`}
    ${placed < spots.length ? `<div class=warn>${plural(spots.length - placed, "spot")} could not be connected and ${spots.length - placed === 1 ? "is" : "are"} not used.</div>` : ""}
    <p class=muted>Drag to rotate. White: measured. Orange: guessed. It should look like your tree.</p>
    <button ${final ? "class=primary" : ""} id=save>${final ? "Save" : "Save anyway"}</button>
    <button ${final ? "" : "class=primary"} id=more>Add spots</button>
    <button id=over>Start over</button><span id=st></span>`,
    { save: () => void save(result.coords, final), more: ready, over: () => { reset(); ready(); } },
  );
}

let confirmed = false;
async function save(result: Coords, final: boolean) {
  const button = $<HTMLButtonElement>("save");
  if (!final && !confirmed) {
    confirmed = true;
    button.textContent = "Tap again to save the rough result";
    setTimeout(() => (confirmed = false), 4000);
    return;
  }
  confirmed = false;
  button.disabled = true;
  $("st").textContent = "Saving…";
  try {
    const res = await fetch("/api/coords", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(result), signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Save failed: ${res.status} ${await res.text()}`);
    session.stop();
    camera.stop();
    document.title = "Calibrate tree: saved";
    sheet(`<h1>Saved ✓</h1><p>The new coordinates are live. <a href="/touchup.html">Touch up single LEDs</a> · <a href="/">Back to the portal</a></p>`);
  } catch (e) {
    showError(e, finish);
  }
}

addEventListener("pagehide", () => { abort("The page was closed."); camera.stop(); });
document.addEventListener("visibilitychange", () => {
  // The camera and timers stop in the background: whatever was being captured is no good.
  if (document.hidden && document.getElementById("cancel")) abort("The capture was interrupted (the page went to the background).");
  else if (!document.hidden && camera.running) void camera.video.play().catch(() => {});
});
void setup();

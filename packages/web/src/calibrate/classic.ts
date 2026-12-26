// OWNER: S2 (was T07). The fixed four-spot capture flow, reachable with `?classic`: phone steady at 0/90/180/270°.
// Steps: setup → for each of 4 views (capture → review/retake) → reconstruct + preview → save.
// `?synth` feeds synthetic frames of the server's current coords instead of the camera (still drives cal.start/show/shown).
import { calSequence } from "@xmas/engine/calibration/patterns.ts";
import { decodeView, type GrayImage, type ViewDetections } from "@xmas/engine/calibration/decode.ts";
import { reconstruct, type ViewInput } from "@xmas/engine/calibration/reconstruct.ts";
import { synthView, type SynthView } from "@xmas/engine/calibration/synth.ts";
import type { Coords } from "@xmas/engine/types.ts";
import { Preview } from "../portal/preview.ts";
import { Camera } from "./camera.ts";
import { CalSession } from "./session.ts";

const ANGLES = [0, 90, 180, 270];
const SETTLE_MS = 250;
const synth = new URLSearchParams(location.search).has("synth");

const app = document.getElementById("app")!;
app.innerHTML = `
  <h1>Calibrate tree (4 spots)${synth ? " <span class=muted>(synthetic camera)</span>" : ""}</h1>
  <div id=stage><video id=live playsinline muted></video><canvas id=still class=hidden></canvas><div id=pv class=hidden></div></div>
  <div id=ui></div>`;
const stage = document.getElementById("stage")!;
const still = document.getElementById("still") as HTMLCanvasElement;
const pvEl = document.getElementById("pv")!;
const ui = document.getElementById("ui")!;
let liveEl = document.getElementById("live") as HTMLVideoElement;

const session = new CalSession();
const camera = new Camera();
let coords: Coords;
let level = 60;
let synthViews: Map<number, SynthView> | undefined;
let preview: Preview | undefined;
const results: (ViewDetections | undefined)[] = [undefined, undefined, undefined, undefined];
const stills: (GrayImage | undefined)[] = [undefined, undefined, undefined, undefined];

const show = (which: "live" | "still" | "pv") => {
  liveEl.classList.toggle("hidden", which !== "live");
  still.classList.toggle("hidden", which !== "still");
  pvEl.classList.toggle("hidden", which !== "pv");
};
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/** Page with a message, optional retry action. Every failure ends up here. */
function showError(e: unknown, retry: () => void, label = "Retry") {
  session.stop();
  ui.innerHTML = `<div class=err>${esc(e instanceof Error ? e.message : String(e))}</div><button class=primary id=retry>${label}</button>`;
  document.getElementById("retry")!.onclick = retry;
}

async function ensureConnected() {
  if (!session.dropped && session.coords) return;
  coords = await session.connect();
}

// ---------- Setup ----------

async function setup() {
  ui.innerHTML = `<p class=muted>Connecting…</p>`;
  try {
    coords = await session.connect();
    session.onCoords = (c) => (coords = c);
    let info = "synthetic frames";
    if (!synth) {
      info = await camera.start();
      liveEl.replaceWith(camera.video);
      camera.video.id = "live";
      liveEl = camera.video;
    }
    show(synth ? "still" : "live");
    if (synth) drawText("Synthetic camera");
    renderSetup(info);
  } catch (e) {
    showError(e, setup);
  }
}

function drawText(t: string) {
  still.width = 640; still.height = 480;
  const g = still.getContext("2d")!;
  g.fillStyle = "#000"; g.fillRect(0, 0, 640, 480);
  g.fillStyle = "#888"; g.font = "28px system-ui"; g.textAlign = "center"; g.fillText(t, 320, 240);
}

function renderSetup(info: string) {
  ui.innerHTML = `
    <p class=muted>Camera: ${esc(info)} · ${coords.led_count} LEDs</p>
    <div class=row><label for=lvl>LED brightness</label><input id=lvl type=range min=5 max=255 value=${level}><span id=lvlv>${level}</span></div>
    <ul>
      <li>Dark room: lights off, curtains closed.</li>
      <li>Put the phone on something steady (tripod, shelf), landscape or portrait, at about half the tree's height.</li>
      <li>The <b>whole tree</b> must be in frame, with some margin. Don't zoom or move between views.</li>
      <li>Lower the brightness if the LEDs look like blown-out white blobs.</li>
      <li>You'll do 4 views, 90° apart. Keep the same distance for all.</li>
    </ul>
    <button class=primary id=go>Start</button>`;
  const lvl = document.getElementById("lvl") as HTMLInputElement;
  lvl.oninput = () => { level = +lvl.value; document.getElementById("lvlv")!.textContent = String(level); };
  document.getElementById("go")!.onclick = () => viewStep(0);
}

// ---------- Per view ----------

/** Top-down map: tree in the middle; the operator at `k` faces it. Views go counter-clockwise seen from above = to the operator's right. */
function diagram(k: number): string {
  const pts = ANGLES.map((_, i) => {
    const a = (ANGLES[i]! * Math.PI) / 180;
    return { x: 60 + 42 * Math.sin(a), y: 60 + 42 * Math.cos(a) }; // view 0 at the bottom, then to the right, top, left
  });
  const dots = pts.map((p, i) => `<circle cx=${p.x} cy=${p.y} r=${i === k ? 9 : 6} fill="${i === k ? "#3ddc84" : i < k ? "#456" : "#333"}"/>
    <text x=${p.x} y=${p.y + 4} font-size=10 text-anchor=middle fill="#000">${i + 1}</text>`).join("");
  const next = pts[(k + 1) % 4]!, cur = pts[k]!;
  return `<svg width=120 height=120 viewBox="0 0 120 120"><circle cx=60 cy=60 r=42 fill=none stroke="#333" stroke-dasharray="3 3"/>
    <circle cx=60 cy=60 r=8 fill="#2e7d32"/><text x=60 y=63 font-size=8 text-anchor=middle fill="#fff">tree</text>${dots}
    ${k < 3 ? `<line x1=${cur.x} y1=${cur.y} x2=${next.x} y2=${next.y} stroke="#3ddc84" stroke-width=1 marker-end="none" stroke-dasharray="2 2"/>` : ""}
    <text x=60 y=116 font-size=9 text-anchor=middle fill="#888">seen from above</text></svg>`;
}

function whereToStand(k: number): string {
  if (k === 0) return "Stand anywhere facing the tree. This is position 1 (the diagram is seen from above).";
  return `Walk a quarter of the way around the tree to your <b>right</b> (counter-clockwise seen from above) and face the tree again. Keep the same distance and height. This is position ${k + 1} of 4.`;
}

function viewStep(k: number) {
  show(synth ? "still" : "live");
  ui.innerHTML = `${diagram(k)}<h1>View ${k + 1} of 4</h1><p>${whereToStand(k)}</p>
    <button class=primary id=cap>Capture</button>${k > 0 ? `<button id=back>Back</button>` : ""}`;
  document.getElementById("cap")!.onclick = () => capture(k);
  if (k > 0) document.getElementById("back")!.onclick = () => review(k - 1);
}

async function capture(k: number) {
  const seq = calSequence(coords.led_count);
  ui.innerHTML = `<p id=msg>Capturing view ${k + 1}…</p><progress id=prog max=${seq.length} value=0></progress><p class=muted>Hold still.</p>`;
  const prog = document.getElementById("prog") as HTMLProgressElement;
  const frames: GrayImage[] = [];
  try {
    await ensureConnected();
    if (synth) {
      synthViews ??= new Map();
      drawText("Rendering synthetic view…");
      await new Promise((r) => setTimeout(r, 30));
      synthViews.set(k, synthView(coords, ANGLES[k]!, { width: 800, height: 600, noise: 2, occlusion: 0.05 }));
    }
    // The server acks frames even when nothing reaches the LEDs, so make sure they can light up first.
    if (!synth && session.state?.wled.reachable === false) throw new Error("The lights don't answer. Switch them on in the portal, wait until they shine and retry.");
    if (!session.state?.streaming) session.send({ type: "setStreaming", on: true });
    session.send({ type: "cal.start", level });
    await new Promise((r) => setTimeout(r, SETTLE_MS * 2));
    for (let f = 0; f < seq.length; f++) {
      await session.show(f);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      frames.push(synth ? synthViews!.get(k)!.frames[f]! : await camera.grab());
      prog.value = f + 1;
    }
    session.send({ type: "cal.stop" });
    results[k] = decodeView(frames, coords.led_count);
    stills[k] = frames[1]; // "on" frame
    review(k);
  } catch (e) {
    showError(e, () => capture(k));
  }
}

function drawStill(g: GrayImage, det: ViewDetections) {
  still.width = g.width; still.height = g.height;
  const ctx = still.getContext("2d")!;
  const img = ctx.createImageData(g.width, g.height);
  for (let p = 0; p < g.data.length; p++) {
    const v = Math.min(255, g.data[p]! * 1.5);
    img.data.set([v, v, v, 255], p * 4);
  }
  ctx.putImageData(img, 0, 0);
  ctx.strokeStyle = "#3ddc84"; ctx.lineWidth = Math.max(1, g.width / 480);
  const r = Math.max(4, g.width / 160);
  for (const p of det.points) { ctx.beginPath(); ctx.arc(p.u, p.v, r, 0, 7); ctx.stroke(); }
}

function review(k: number) {
  const det = results[k]!;
  show("still");
  drawStill(stills[k]!, det);
  const found = det.points.length, total = coords.led_count;
  const ok = found >= total * 0.3;
  ui.innerHTML = `<h1>View ${k + 1}: ${found}/${total} LEDs found</h1>
    ${ok ? "" : `<div class=err>Few LEDs were found. Check that the whole tree is in frame, the room is dark and the brightness is not saturated, then retake.</div>`}
    <button id=retake>Retake</button>
    <button class=primary id=next>${k < 3 ? `Next view (${k + 2} of 4)` : "Finish"}</button>`;
  document.getElementById("retake")!.onclick = () => viewStep(k);
  document.getElementById("next")!.onclick = () => (k < 3 ? viewStep(k + 1) : finish());
}

// ---------- Finish ----------

function finish() {
  let result: Coords;
  try {
    const views: ViewInput[] = ANGLES.map((a, k) => ({ angleDeg: a, det: results[k]! }));
    result = reconstruct(views, coords.strands);
  } catch (e) {
    return showError(e, () => viewStep(0), "Start over");
  }
  show("pv");
  preview ??= new Preview(pvEl);
  preview.setCoords(result);
  const interp = result.leds.filter((l) => l.interpolated).length;
  ui.innerHTML = `<h1>Result: ${result.led_count - interp} measured, ${interp} interpolated</h1>
    <p class=muted>Drag to rotate. Check that the tree looks like a tree (and not mirrored).</p>
    <button class=primary id=save>Save</button><button id=redo>Start over</button><span id=st></span>`;
  document.getElementById("redo")!.onclick = () => { results.fill(undefined); stills.fill(undefined); show(synth ? "still" : "live"); viewStep(0); };
  document.getElementById("save")!.onclick = async () => {
    const st = document.getElementById("st")!;
    st.textContent = "Saving…";
    try {
      const res = await fetch("/api/coords", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(result) });
      if (!res.ok) throw new Error(`Save failed: ${res.status} ${await res.text()}`);
      session.stop();
      ui.innerHTML = `<h1>Saved ✓</h1><p>The new coordinates are live. <a href="/">Back to the portal</a></p>`;
      document.title = "Calibrate tree: saved";
    } catch (e) {
      showError(e, finish);
    }
  };
}

addEventListener("pagehide", () => { session.stop(); camera.stop(); });
setup();

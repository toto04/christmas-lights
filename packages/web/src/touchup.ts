// OWNER: S3. Touch up a calibration: find the doubtful LEDs, light them on the real tree, move them, save.
import { parseCoords } from "@xmas/engine/coords.ts";
import type { Coords, Led } from "@xmas/engine/types.ts";
import { CalSession } from "./calibrate/session.ts";
import { between, confirmed, Editor, nextSuspicious, signature, strandRange, suspicious, translated } from "./touchup/model.ts";
import { View } from "./touchup/view.ts";

const LIGHT_LEVEL = 128;

const app = document.getElementById("app")!;
app.innerHTML = `
  <div id=view>
    <a id=back href="/">← Portal</a>
    <div id=tools><button id=centre>Centre</button><button id=whole>Whole tree</button></div>
  </div>
  <div id=panel>
    <div id=notes></div>
    <div id=conflict class="note err hidden">Another device saved new coordinates.
      <div class=row><button id=theirs>Load theirs</button><button id=mine>Keep mine</button></div></div>
    <div id=info>Connecting…</div>
    <div class=row><button id=prev aria-label="Previous LED">◀</button><input id=from type=number inputmode=numeric min=0 aria-label="LED index">
      <span id=dash>–</span><input id=to type=number inputmode=numeric min=0 aria-label="Last LED of the range"><button id=next aria-label="Next LED">▶</button>
      <button id=sus class=grow>Next suspicious</button></div>
    <div class=row><button id=between class=grow>Between neighbours</button><button id=ok class=grow>Looks right</button><button id=undo>Undo</button></div>
    <div class=row><button id=range>Range</button><button id=light>Light on tree</button><button id=save class="primary grow">Save</button></div>
  </div>`;
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(id) as T;
const from = $<HTMLInputElement>("from");
const to = $<HTMLInputElement>("to");

const session = new CalSession();
let editor: Editor | undefined;
/** Selected LED; in range mode `end` is the other end of the range. */
let anchor: number | null = null;
let end: number | null = null;
let rangeMode = false;
let lightOn = true;
/** We sent cal.start and no cal.stop since. */
let lighting = false;
let drag: Led[] | null = null;
/** Signatures: a version another device saved that the user chose to overwrite, and what we are sending ourselves. */
let overwrite: string | null = null;
let sending: string | null = null;
let theirs: Coords | null = null;
let saving = false;
let status = "";
let statusError = false;
let connecting = false;

const view = new View($<HTMLElement>("view"), {
  tap: (i) => select(i, false),
  isSelected: (i) => { const s = selection(); return !!s && i >= s[0] && i <= s[1]; },
  dragStart: () => { const s = selection(); drag = s && editor!.range(...s); },
  drag: (delta) => { if (drag) { editor!.preview(translated(drag, delta)); redraw(); } },
  dragEnd: (commit) => {
    if (!drag) return;
    if (commit) editor!.apply(editor!.range(drag[0]!.i, drag.at(-1)!.i), drag);
    else editor!.preview(drag);
    drag = null;
    render();
  },
});

function selection(): [number, number] | null {
  if (anchor === null) return null;
  const b = rangeMode && end !== null ? end : anchor;
  return [Math.min(anchor, b), Math.max(anchor, b)];
}

/** Select LED i (in range mode: set the far end, within the strand of the first). */
function select(i: number, face = true) {
  if (!editor || drag || !Number.isFinite(i)) return render();
  i = Math.max(0, Math.min(editor.coords.led_count - 1, Math.round(i)));
  status = "";
  if (rangeMode && anchor !== null) {
    const { lo, hi } = strandRange(editor.coords.strands, anchor);
    if (i < lo || i >= hi) status = "A range stays within one strand.";
    end = Math.max(lo, Math.min(hi - 1, i));
  } else {
    anchor = i;
    end = null;
  }
  statusError = false;
  render();
  if (face) view.face(rangeMode && end !== null ? end : anchor!);
  void light();
}

// ---------- Screen ----------

function redraw(sus = suspicious(editor!.coords, editor!.reviewed)) {
  view.update(editor!.coords, { suspicious: sus, reviewed: editor!.reviewed, selection: selection() });
  return sus;
}

function render() {
  const notes: string[] = [];
  if (session.dropped || !session.coords) notes.push("Not connected to the server.");
  else if (lightOn && session.state?.streaming === false) notes.push("The lights are switched off, so nothing lights up. You can still edit.");
  else if (lightOn && session.state && !session.state.wled.reachable) notes.push("The server can't reach WLED, so the LED may not light. You can still edit.");
  const html = notes.map((n) => `<div class="note warn">${n}</div>`).join("") + (status ? `<div class="note ${statusError ? "err" : "warn"}" id=status></div>` : "");
  const box = $("notes");
  if (box.dataset.shown !== html + status) {
    box.innerHTML = html;
    const s = document.getElementById("status");
    if (s) s.textContent = status;
    box.dataset.shown = html + status;
  }
  $("conflict").classList.toggle("hidden", !theirs);
  if (!editor) return;

  const sus = redraw();
  const sel = selection();
  const c = editor.coords;
  let info = "Tap an LED, type its number, or go to the next suspicious one. Drag the selected LED to move it.";
  if (sel) {
    const [a, b] = sel;
    const { strand, lo } = strandRange(c.strands, a);
    if (a === b) {
      const l = c.leds[a]!;
      const why = sus.get(a)?.join(", ");
      info = `<b>LED ${a}</b> · strand ${strand + 1}, #${a - lo + 1} · ${why ? `<span style="color:#fa3">${why}</span>` : "looks fine"}<br>` +
        `x ${l.x.toFixed(2)} y ${l.y.toFixed(2)} z ${l.z.toFixed(2)} · confidence ${l.confidence.toFixed(2)}`;
    } else info = `<b>LEDs ${a}–${b}</b> (${b - a + 1}) · strand ${strand + 1}`;
    if (rangeMode) info += "<br>Tap the other end of the range.";
  }
  $("info").innerHTML = info;
  if (document.activeElement !== from) from.value = String((rangeMode ? anchor : sel?.[0]) ?? "");
  if (document.activeElement !== to) to.value = String(end ?? anchor ?? "");
  to.classList.toggle("hidden", !rangeMode);
  $("dash").classList.toggle("hidden", !rangeMode);
  // Two number fields leave little room in range mode.
  $("sus").textContent = !sus.size ? "Nothing suspicious" : rangeMode ? `⚠ ${sus.size}` : `Next suspicious (${sus.size})`;
  $("sus").disabled = !sus.size;
  $("between").disabled = !sel || !between(c, ...sel);
  $("ok").disabled = !sel;
  $("undo").disabled = !editor.canUndo;
  $("range").classList.toggle("on", rangeMode);
  $("range").disabled = anchor === null;
  $("light").classList.toggle("on", lightOn);
  const n = editor.changed;
  $("save").disabled = saving || !!theirs || (!n && !overwrite);
  $("save").textContent = saving ? "Saving…" : overwrite ? "Overwrite & save" : n ? `Save (${n})` : "Saved";
}

function say(text: string, error = false) {
  status = text;
  statusError = error;
  render();
}

// ---------- Server ----------

/** The server has (or had) these coords: adopt them, unless that would lose edits. */
function incoming(c: Coords) {
  if (!editor) {
    editor = new Editor(c);
    from.max = to.max = String(c.led_count - 1);
    return render();
  }
  const sig = signature(c);
  if (sig === signature(editor.base) || sig === sending || sig === overwrite) return;
  if (editor.changed || drag) {
    theirs = c;
    overwrite = null;
    return render();
  }
  load(c);
  say("Updated: another device saved new coordinates.");
}

function load(c: Coords) {
  editor!.load(c);
  theirs = overwrite = null;
  drag = null;
  from.max = to.max = String(c.led_count - 1);
  if (anchor !== null && anchor >= c.led_count) anchor = null;
  end = null;
  rangeMode = false;
  render();
  void light();
}

session.onCoords = incoming;

async function connect() {
  if (connecting) return;
  connecting = true;
  try {
    const c = await session.connect();
    lighting = false;
    if (statusError) status = ""; // an old connection or save error
    incoming(c);
    void light();
  } catch (e) {
    say(e instanceof Error ? e.message : String(e), true);
  } finally {
    connecting = false;
    render();
  }
}

/** Show the selection on the real tree. Editing works without it, so failures only warn. */
async function light() {
  const sel = selection();
  if (!lightOn || !sel || document.hidden || session.dropped || !session.coords) return;
  try {
    if (!session.state?.streaming) session.send({ type: "setStreaming", on: true });
    if (!lighting || session.state?.mode !== "calibration") session.send({ type: "cal.start", level: LIGHT_LEVEL });
    lighting = true;
    session.send({ type: "cal.light", leds: Array.from({ length: sel[1] - sel[0] + 1 }, (_, k) => sel[0] + k) });
  } catch {
    lighting = false; // the connection just dropped; the timer reconnects and lights again
  }
}

/** Back to the show, if we took the tree over. */
function unlight() {
  if (lighting) session.stop();
  lighting = false;
}

async function save() {
  if (!editor || saving || theirs) return;
  saving = true;
  status = "";
  render();
  try {
    // Another device may have saved while we weren't listening.
    const res = await fetch("/api/coords", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`could not read the current coordinates (${res.status})`);
    const now = parseCoords(await res.json());
    const sig = signature(now);
    if (sig !== signature(editor.base) && sig !== overwrite) {
      incoming(now);
      return;
    }
    const out: Coords = { ...structuredClone(editor.coords), created: new Date().toISOString() };
    sending = signature(out);
    const put = await fetch("/api/coords", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(out), signal: AbortSignal.timeout(10_000),
    });
    if (!put.ok) throw new Error(`${put.status} ${await put.text()}`);
    // Edits made while the request was in flight stay unsaved.
    const later = editor.coords.leds.map((l) => ({ ...l }));
    editor.saved(out);
    editor.preview(later);
    overwrite = null;
    say("Saved ✓ The new coordinates are live.");
  } catch (e) {
    say(`Save failed: ${e instanceof Error ? e.message : e}`, true);
  } finally {
    saving = false;
    sending = null;
    render();
  }
}

// ---------- Controls ----------

const step = (d: number) => select(((rangeMode ? end : null) ?? anchor ?? (d > 0 ? -1 : 1)) + d);
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
from.onchange = () => {
  if (from.value === "") return render();
  rangeMode = false;
  select(Number(from.value));
  from.blur();
};
to.onchange = () => {
  if (to.value !== "") select(Number(to.value));
  to.blur();
  render();
};
$("sus").onclick = () => {
  if (!editor) return;
  const i = nextSuspicious(suspicious(editor.coords, editor.reviewed).keys(), selection()?.[1] ?? -1);
  rangeMode = false;
  if (i !== null) select(i);
};
$("range").onclick = () => {
  rangeMode = !rangeMode;
  end = null;
  status = "";
  render();
  void light();
};
function edit(leds: Led[] | null) {
  if (!leds || drag) return;
  editor!.apply(leds);
  say("");
}
$("between").onclick = () => { const s = selection(); if (s) edit(between(editor!.coords, ...s)); };
$("ok").onclick = () => { const s = selection(); if (s) edit(confirmed(editor!.range(...s))); };
$("undo").onclick = () => {
  if (drag) return;
  const restored = editor?.undo();
  if (!restored?.length) return;
  // Show what was undone.
  anchor = restored[0]!;
  rangeMode = restored.length > 1;
  end = rangeMode ? restored.at(-1)! : null;
  say("");
  view.face(anchor);
  void light();
};
$("light").onclick = () => {
  lightOn = !lightOn;
  if (lightOn) void light();
  else unlight();
  render();
};
$("centre").onclick = () => { const s = selection(); if (s) view.face(s[0]); };
$("whole").onclick = () => view.whole();
$("save").onclick = () => void save();
$("theirs").onclick = () => { if (theirs) { load(theirs); say("Loaded the other version."); } };
$("mine").onclick = () => {
  if (!theirs) return;
  overwrite = signature(theirs);
  theirs = null;
  say("Saving will replace the other version (the server keeps it in coords-history).");
};
$("back").onclick = (e) => {
  if (editor?.changed && !confirm("Leave without saving your changes?")) e.preventDefault();
  else removeEventListener("beforeunload", unsaved);
};

function unsaved(e: BeforeUnloadEvent) {
  if (editor?.changed) e.preventDefault();
}
addEventListener("beforeunload", unsaved);
addEventListener("pagehide", () => { unlight(); session.close(); });
addEventListener("pageshow", (e) => {
  if (!(e as PageTransitionEvent).persisted) return;
  addEventListener("beforeunload", unsaved);
  void connect();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) unlight();
  else if (session.dropped) void connect();
  else void light();
});
// CalSession has no state callback: poll for WLED changes and dropped connections.
let ticks = 0;
let seen = "";
setInterval(() => {
  if (++ticks % 3 === 0 && !document.hidden && (session.dropped || !session.coords)) void connect();
  const now = JSON.stringify([session.dropped, session.state?.wled, session.state?.streaming]);
  if (now !== seen && !drag) { seen = now; render(); }
}, 1000);

void connect();

// Plays a scene's soundtrack (SceneMedia) in step with the tree. The server sends the playhead every 0.5 s;
// small drift is absorbed by nudging the playback rate, big jumps (start, loop, scene switch) by seeking.
// Browsers only start audio after a tap, so the button doubles as the "allow sound" gesture.
import type { SceneMedia } from "@xmas/engine/types.ts";

const SEEK_OVER = 0.3; // s of drift fixed by seeking instead of rate nudging
const NUDGE = 0.5; // rate correction per second of drift
const NUDGE_MAX = 0.04;
const KEY = "xmas.sound";

export class Sound {
  private audio = new Audio();
  private btn = document.createElement("button");
  private media: SceneMedia | null = null;
  private at = 0; // performance.now() when media arrived
  private enabled = true;
  private blocked = false;

  constructor(parent: HTMLElement) {
    try { this.enabled = localStorage.getItem(KEY) !== "off"; } catch { /* private mode */ }
    this.audio.preload = "auto";
    this.btn.id = "sound";
    this.btn.hidden = true;
    this.btn.onclick = () => {
      // a tap while blocked means "yes, play": don't treat it as a mute
      if (this.enabled && !this.blocked) this.enabled = false;
      else { this.enabled = true; this.blocked = false; }
      try { localStorage.setItem(KEY, this.enabled ? "on" : "off"); } catch { /* ignore */ }
      this.sync(); // inside the tap, so iOS lets play() through
    };
    // any tap on the page also counts as permission, if sound is wanted
    addEventListener("pointerdown", () => { if (this.blocked && this.enabled) { this.blocked = false; this.sync(); } });
    parent.append(this.btn);
    setInterval(() => this.sync(), 250);
  }

  set(m: SceneMedia | null) {
    this.media = m;
    this.at = performance.now();
    this.sync();
  }

  private sync() {
    const m = this.media, a = this.audio;
    this.btn.hidden = !m;
    this.btn.textContent = !this.enabled ? "🔇 Sound off" : this.blocked ? "🔈 Tap for sound" : "🔊 Sound on";
    if (!m || !this.enabled || !m.playing || this.blocked) {
      if (!a.paused) a.pause();
      return;
    }
    const src = new URL(`/api/audio/${m.audio}`, location.href).href;
    if (a.src !== src) a.src = src;
    const target = m.time + ((performance.now() - this.at) / 1000) * m.rate;
    if (Number.isFinite(a.duration) && target >= a.duration) { a.pause(); return; }
    // let a seek finish buffering before judging drift, or it would keep re-seeking and never play
    if (!a.paused && (a.seeking || a.readyState < 3)) return;
    const drift = target - a.currentTime;
    if (a.paused || Math.abs(drift) > SEEK_OVER) {
      a.currentTime = target;
      a.playbackRate = m.rate;
    } else {
      a.playbackRate = m.rate * (1 + Math.max(-NUDGE_MAX, Math.min(NUDGE_MAX, drift * NUDGE)));
    }
    if (a.paused) {
      a.play().catch((e: DOMException) => {
        if (e.name === "NotAllowedError") { this.blocked = true; this.btn.textContent = "🔈 Tap for sound"; }
      });
    }
  }
}

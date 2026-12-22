// Follow the LEDs through a moving picture and read their IDs from the colour code (live-code.ts).
//
//   blobs → tracks:   the whole picture's shift is voted for (stabilize.ts), then each spot continues the nearest track
//   tracks → steps:   many spots change colour at once when the tree shows the next step; that gives the phase
//   steps → IDs:      only one alignment of the code gives valid words for most tracks; each track then votes for its LED
import type { ColorBlobs } from "./live-blobs.ts";
import { CODE_LENGTH as L, STEP_MS, liveWords } from "./live-code.ts";
import type { Detection } from "./decode.ts";
import { makeGrid, near, register } from "./stabilize.ts";

/** Steps remembered per track. */
const MEMORY = 2 * L;
/** A track survives this long without its spot being seen (blue is dim, needles get in the way). */
const LOST_MS = 220;
const NONE = -1;

export interface Track {
  x: number;
  y: number;
  /** Pixels per ms. */
  vx: number;
  vy: number;
  /** When it was last seen, and when x, y were last updated. */
  seen: number;
  moved: number;
  /** Colour of the last frame. */
  rgb: [number, number, number];
  /** Colour gathered during the current step's clean middle. */
  sum: [number, number, number];
  frames: number;
  /** Symbol per step (step % MEMORY), NONE if unreadable. */
  symbols: Int8Array;
  /** LED index, or NONE. */
  id: number;
  /** How many steps back the id. */
  support: number;
}

export interface FrameResult {
  /** Every spot being followed in this frame. */
  tracks: { x: number; y: number; id: number }[];
  /** Those with a known LED, each LED at most once. */
  points: Detection[];
  /** Median speed of the spots, px per second. */
  speed: number;
  /** Whether the code has been recognised at all. */
  locked: boolean;
}

export class LiveTracker {
  private words: Uint8Array[];
  private lookup = new Map<number, number>();
  private tracks: Track[] = [];
  private last = NaN;
  /** Colour changes as a phasor over the step period. */
  private re = 0;
  private im = 0;
  private energy = 0;
  private phase = 0;
  private step = NaN;
  private votes = new Float64Array(L);
  /** Position in the code of step 0, or NONE. */
  private offset = NONE;
  private lo = [0.1, 0.1, 0.1];
  private hi = [0.7, 0.7, 0.7];
  private vx = 0;
  private vy = 0;

  constructor(readonly ledCount: number, private period = STEP_MS) {
    this.words = liveWords(ledCount);
    this.words.forEach((w, i) => this.lookup.set(w.reduce((k, s) => 3 * k + s, 0), i));
  }

  /** `t` in ms, on any steady clock. */
  push(blobs: ColorBlobs, width: number, height: number, t: number): FrameResult {
    const dt = t - this.last;
    if (!(dt > 0 && dt < 400)) { this.tracks = []; this.vx = this.vy = 0; } // first frame, or the camera was interrupted
    this.last = t;
    const changed = this.follow(blobs, width, height, t, dt);
    this.readSteps(t, dt, changed);

    const alive = this.tracks.filter((k) => k.seen === t);
    const best = new Map<number, Track | null>();
    for (const k of alive) {
      if (k.id < 0) continue;
      const other = best.get(k.id);
      if (other === undefined) best.set(k.id, k);
      // The same LED twice: one is a reflection, or a track that jumped. Without a clear winner trust neither.
      else if (other && k.support >= other.support + 4) best.set(k.id, k);
      else if (!other || other.support < k.support + 4) best.set(k.id, null);
    }
    const points = [...best].flatMap(([i, k]) => (k ? [{ i, u: k.x, v: k.y, weight: 1 }] : []));
    return {
      tracks: alive.map((k) => ({ x: k.x, y: k.y, id: best.get(k.id) === k ? k.id : NONE })),
      points, speed: 1000 * Math.hypot(this.vx, this.vy), locked: this.offset >= 0,
    };
  }

  /**
   * Name spots early: where the map expects an LED, a few steps of matching colours are enough instead of a whole word.
   * `expected` = where measured LEDs should be in the current frame.
   */
  suggest(expected: { i: number; x: number; y: number }[], reach: number): void {
    const s = this.step - 1;
    if (this.offset < 0 || Number.isNaN(s) || !expected.length) return;
    const taken = new Set(this.tracks.map((k) => k.id));
    for (const k of this.tracks) {
      if (k.id >= 0 || k.seen !== this.last) continue;
      let hit = NONE, support = 0;
      for (const e of expected) {
        if (Math.abs(e.x - k.x) > reach || Math.abs(e.y - k.y) > reach || taken.has(e.i)) continue;
        let agree = 0, miss = 0;
        for (let q = s; q > s - MEMORY; q--) {
          const v = k.symbols[((q % MEMORY) + MEMORY) % MEMORY];
          if (v !== NONE) { if (this.words[e.i][(((q + this.offset) % L) + L) % L] === v) agree++; else miss++; }
        }
        if (miss || agree < 4) continue;
        if (hit >= 0) { hit = NONE; break; } // two candidates: wait for more steps
        hit = e.i;
        support = agree;
      }
      if (hit >= 0) { k.id = hit; k.support = support; }
    }
  }

  /** Continue the tracks with this frame's spots. Returns the share that changed colour, or NaN if there is nothing to compare. */
  private follow(blobs: ColorBlobs, width: number, height: number, t: number, dt: number): number {
    const { n } = blobs, T = this.tracks;
    const taken = new Uint8Array(n);
    let changes = 0, matched = 0;
    if (T.length && n) {
      const grid = makeGrid({ x: Array.from(blobs.x.subarray(0, n)), y: Array.from(blobs.y.subarray(0, n)) }, width, height, 16);
      const px = T.map((k) => k.x + k.vx * dt), py = T.map((k) => k.y + k.vy * dt);
      const fresh = T.flatMap((k, i) => (t - k.seen <= 1.5 * dt ? [i] : []));
      const zero = { dx: 0, dy: 0, angle: 0, scale: 1, ok: true };
      const m = register({ x: fresh.map((i) => px[i]), y: fresh.map((i) => py[i]) }, grid, width, height, zero, 0.05 * Math.max(width, height));
      const cos = m.ok ? Math.cos(m.angle) * m.scale : 1, sin = m.ok ? Math.sin(m.angle) * m.scale : 0;
      const dx = m.ok ? m.dx : 0, dy = m.ok ? m.dy : 0, cx = width / 2, cy = height / 2;
      // Closest pairs first, each spot and each track once.
      const pairs: { i: number; j: number; d: number }[] = [];
      for (let i = 0; i < T.length; i++) {
        const x = cos * (px[i] - cx) - sin * (py[i] - cy) + cx + dx, y = sin * (px[i] - cx) + cos * (py[i] - cy) + cy + dy;
        px[i] = x; py[i] = y;
        const gate = 5;
        near(grid, x, y, gate, (j) => {
          const d = Math.hypot(blobs.x[j] - x, blobs.y[j] - y);
          if (d < gate) pairs.push({ i, j, d });
        });
      }
      pairs.sort((a, b) => a.d - b.d);
      const done = new Uint8Array(T.length), vxs: number[] = [], vys: number[] = [];
      for (const { i, j } of pairs) {
        if (done[i] || taken[j]) continue;
        done[i] = taken[j] = 1;
        const k = T[i], since = t - k.moved;
        const c: Track["rgb"] = [blobs.rgb[3 * j], blobs.rgb[3 * j + 1], blobs.rgb[3 * j + 2]];
        if (t - k.seen <= 1.5 * dt) {
          matched++;
          if (Math.abs(c[0] - k.rgb[0]) + Math.abs(c[1] - k.rgb[1]) + Math.abs(c[2] - k.rgb[2]) > 0.25) changes++;
        }
        const vx = (blobs.x[j] - k.x) / since, vy = (blobs.y[j] - k.y) / since;
        vxs.push(vx); vys.push(vy);
        k.vx += 0.6 * (vx - k.vx); k.vy += 0.6 * (vy - k.vy);
        k.x = blobs.x[j]; k.y = blobs.y[j];
        k.rgb = c;
        k.seen = k.moved = t;
      }
      if (vxs.length) { this.vx = middle(vxs); this.vy = middle(vys); }
      // The unseen ones move along with the rest.
      for (let i = 0; i < T.length; i++) if (!done[i]) { T[i].x = px[i]; T[i].y = py[i]; T[i].moved = t; }
      this.tracks = T.filter((k) => t - k.seen <= LOST_MS);
    }
    for (let j = 0; j < n; j++) {
      if (taken[j]) continue;
      this.tracks.push({
        x: blobs.x[j], y: blobs.y[j], vx: this.vx, vy: this.vy, seen: t, moved: t, rgb: [blobs.rgb[3 * j], blobs.rgb[3 * j + 1], blobs.rgb[3 * j + 2]],
        sum: [0, 0, 0], frames: 0, symbols: new Int8Array(MEMORY).fill(NONE), id: NONE, support: 0,
      });
    }
    return matched >= 10 ? changes / matched : NaN;
  }

  private readSteps(t: number, dt: number, changed: number): void {
    const P = this.period;
    if (changed > 0.15) {
      const a = (2 * Math.PI * (t - dt / 2)) / P, fade = 0.93;
      this.re = fade * this.re + changed * Math.cos(a);
      this.im = fade * this.im + changed * Math.sin(a);
      this.energy = fade * this.energy + changed;
      const now = (Math.atan2(this.im, this.re) / (2 * Math.PI)) * P;
      this.phase += now - this.phase - P * Math.round((now - this.phase) / P); // unwrapped, so that steps keep their numbers
    }
    if (this.energy < 2 || Math.hypot(this.re, this.im) < 0.4 * this.energy) { this.step = NaN; return; }

    const s = Math.floor((t - this.phase) / P), within = (t - this.phase) / P - s;
    if (!Number.isNaN(this.step) && s > this.step) this.closeStep(this.step, s);
    if (Number.isNaN(this.step) || s > this.step) this.step = s;
    if (s === this.step && within > 0.22 && within < 0.84) {
      for (const k of this.tracks) {
        if (k.seen !== t) continue;
        for (let c = 0; c < 3; c++) k.sum[c] += k.rgb[c];
        k.frames++;
      }
    }
  }

  /** Step `s` is over: turn the colours into symbols and the symbols into IDs. */
  private closeStep(s: number, next: number): void {
    const read = this.tracks.filter((k) => k.frames);
    if (read.length >= 15) {
      // A third of the LEDs show each colour, so the spread over all of them tells what "lit" and "unlit" look like.
      for (let c = 0; c < 3; c++) {
        const v = read.map((k) => k.sum[c] / k.frames).sort((a, b) => a - b);
        this.lo[c] += 0.3 * (v[Math.floor(0.25 * v.length)] - this.lo[c]);
        this.hi[c] += 0.3 * (v[Math.floor(0.85 * v.length)] - this.hi[c]);
      }
    }
    const slot = (q: number) => ((q % MEMORY) + MEMORY) % MEMORY;
    for (const k of this.tracks) {
      let symbol = NONE;
      if (k.frames) {
        const v = [0, 1, 2].map((c) => (k.sum[c] / k.frames - this.lo[c]) / Math.max(0.05, this.hi[c] - this.lo[c]));
        const top = v[0] > v[1] ? (v[0] > v[2] ? 0 : 2) : v[1] > v[2] ? 1 : 2;
        if (v[top] - Math.max(v[(top + 1) % 3], v[(top + 2) % 3]) > 0.25) symbol = top;
      }
      k.symbols[slot(s)] = symbol;
      for (let q = s + 1; q < next && q <= s + MEMORY; q++) k.symbols[slot(q)] = NONE; // steps without a single frame
      k.sum = [0, 0, 0];
      k.frames = 0;
    }

    // Which step is the first of the word? Only the right answer turns most tracks into valid words.
    for (let o = 0; o < L; o++) this.votes[o] *= 0.9;
    for (const k of this.tracks) {
      const run = Array.from({ length: L }, (_, q) => k.symbols[slot(s - q)]);
      if (run.includes(NONE)) continue;
      for (let o = 0; o < L; o++) {
        let key = 0;
        // symbol p of the word was shown at the latest step q <= s with (q + o) % L = p
        for (let p = 0; p < L; p++) key = 3 * key + run[(((s + o - p) % L) + L) % L];
        if (this.lookup.has(key)) this.votes[o]++;
      }
    }
    const order = Array.from(this.votes.keys()).sort((a, b) => this.votes[b] - this.votes[a]);
    if (this.votes[order[0]] > 8 && this.votes[order[0]] > 3 * this.votes[order[1]]) this.offset = order[0];
    if (this.offset < 0) return;

    for (const k of this.tracks) this.identify(k, s, slot);
  }

  private identify(k: Track, s: number, slot: (q: number) => number): void {
    // The newest cycle and up to one more; a track that jumped to another LED stops agreeing with its past.
    const at: number[] = [], symbol: number[] = [];
    for (let q = s; q > s - MEMORY; q--) {
      const v = k.symbols[slot(q)];
      if (v === NONE) continue;
      at.push((((q + this.offset) % L) + L) % L);
      symbol.push(v);
    }
    const n = at.length;
    if (n < 7) { if (k.id >= 0 && n < 4) k.id = NONE; return; }
    let best = -1, first = Infinity, second = Infinity;
    for (let i = 0; i < this.words.length; i++) {
      const w = this.words[i];
      let miss = 0;
      for (let q = 0; q < n && miss < second; q++) if (w[at[q]] !== symbol[q]) miss++;
      if (miss < first) { second = first; first = miss; best = i; } else if (miss < second) second = miss;
    }
    // Room for a misread step now and then, and a clear lead over the runner-up.
    const sure = first <= (n >= 14 ? Math.floor(n / 8) : n >= L - 2 ? 0 : -1) && second - first >= 2;
    if (sure) { k.id = best; k.support = n - 2 * first; }
    else if (k.id >= 0) {
      let miss = 0;
      for (let q = 0; q < Math.min(n, L); q++) if (this.words[k.id][at[q]] !== symbol[q]) miss++;
      if (miss > 2) { k.id = NONE; k.symbols.fill(NONE); }
    }
  }
}

function middle(v: number[]): number {
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

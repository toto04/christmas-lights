// Pure logic of the touch-up page: which LEDs look wrong, picking, editing with undo. No DOM, no Three.js.
import type { Coords, Led, Vec3 } from "@xmas/engine/types.ts";

/** A step is "a jump" when it is this many times the strand's median step (and longer than the floor). */
const JUMP_FACTOR = 2.5;
const JUMP_FLOOR = 0.08;

/** [first, end) index range of the strand holding LED i. */
export function strandRange(strands: number[], i: number): { strand: number; lo: number; hi: number } {
  let lo = 0;
  for (let s = 0; s < strands.length; s++) {
    const hi = lo + strands[s]!;
    if (i < hi) return { strand: s, lo, hi };
    lo = hi;
  }
  throw new Error(`no LED ${i}`);
}

const median = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1]! : 0);
const distance = (a: Led, b: Led) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** LEDs at a suspiciously long step along their strand. A single stray LED is blamed, not its neighbours. */
export function jumps(c: Coords): Set<number> {
  const out = new Set<number>();
  let lo = 0;
  for (const n of c.strands) {
    const steps = Array.from({ length: Math.max(0, n - 1) }, (_, k) => distance(c.leds[lo + k]!, c.leds[lo + k + 1]!));
    const limit = Math.max(JUMP_FLOOR, JUMP_FACTOR * median(steps));
    const long = (k: number) => (steps[k] ?? 0) > limit;
    // Long on both sides: this LED is the stray one.
    const stray = (j: number) => long(j - 1) && long(j);
    steps.forEach((_, k) => {
      if (!long(k)) return;
      const a = stray(k), b = stray(k + 1);
      if (a || !b) out.add(lo + k);
      if (b || !a) out.add(lo + k + 1);
    });
    lo += n;
  }
  return out;
}

/**
 * Why each suspicious LED is suspicious. The confidence threshold follows the median, because a whole calibration
 * with few viewpoints has low confidence everywhere. `reviewed` LEDs were dealt with by the user.
 */
export function suspicious(c: Coords, reviewed: ReadonlySet<number> = new Set()): Map<number, string[]> {
  const low = Math.min(0.5, 0.5 * median(c.leds.map((l) => l.confidence)));
  const jumpy = jumps(c);
  const out = new Map<number, string[]>();
  for (const l of c.leds) {
    if (reviewed.has(l.i)) continue;
    const why: string[] = [];
    if (l.interpolated) why.push("interpolated");
    else if (l.confidence < low) why.push("low confidence");
    if (jumpy.has(l.i)) why.push("long jump");
    if (why.length) out.set(l.i, why);
  }
  return out;
}

/** Next suspicious index after `from`, wrapping around. */
export function nextSuspicious(list: Iterable<number>, from: number): number | null {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.find((i) => i > from) ?? sorted[0] ?? null;
}

/**
 * The LED a tap means. `screen` holds x px, y px, distance from the camera per LED. Among the dots within `radius`,
 * closeness on screen wins, with a penalty of up to `depthPx` pixels for those `depthSpan` or more behind the frontmost.
 */
export function pick(screen: Float32Array, x: number, y: number, radius = 26, depthSpan = 1.5, depthPx = 14): number | null {
  const near: { i: number; d: number; depth: number }[] = [];
  for (let i = 0; 3 * i < screen.length; i++) {
    const d = Math.hypot(screen[3 * i]! - x, screen[3 * i + 1]! - y);
    if (d <= radius) near.push({ i, d, depth: screen[3 * i + 2]! });
  }
  const front = Math.min(...near.map((n) => n.depth));
  let best: number | null = null, score = Infinity;
  for (const n of near) {
    const s = n.d + depthPx * Math.min(1, (n.depth - front) / depthSpan);
    if (s < score) { score = s; best = n.i; }
  }
  return best;
}

const clamp = (v: number) => Math.max(-1, Math.min(1, v));
const place = (l: Led, p: Vec3, interpolated: boolean, confidence: number): Led =>
  ({ i: l.i, x: clamp(p[0]), y: clamp(p[1]), z: Math.max(0, p[2]), interpolated, confidence });

/** Moved by hand: `from` (the LEDs before the drag) shifted by `delta`. */
export function translated(from: Led[], delta: Vec3): Led[] {
  return from.map((l) => place(l, [l.x + delta[0], l.y + delta[1], l.z + delta[2]], false, 1));
}

/** Confirmed where it is. */
export const confirmed = (from: Led[]): Led[] => from.map((l) => ({ ...l, interpolated: false, confidence: 1 }));

/** LEDs a..b evenly between a-1 and b+1, or null if the range isn't inside one strand with a neighbour at both ends. */
export function between(c: Coords, a: number, b: number): Led[] | null {
  const { lo, hi } = strandRange(c.strands, a);
  if (a <= lo || b >= hi - 1 || b < a) return null;
  const p = c.leds[a - 1]!, q = c.leds[b + 1]!;
  return c.leds.slice(a, b + 1).map((l, k) => {
    const t = (k + 1) / (b - a + 2);
    return place(l, [p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t, p.z + (q.z - p.z) * t], true, 0.5);
  });
}

/** Identity of a coords file, independent of key order. */
export function signature(c: Coords): string {
  return JSON.stringify([c.created, c.strands, c.leds.map((l) => [l.i, l.x, l.y, l.z, l.confidence, l.interpolated])]);
}

const same = (a: Led, b: Led) =>
  a.x === b.x && a.y === b.y && a.z === b.z && a.confidence === b.confidence && a.interpolated === b.interpolated;

/** The coords being edited, the saved version they came from, and the undo history. */
export class Editor {
  coords!: Coords;
  base!: Coords;
  readonly reviewed = new Set<number>();
  private history: { leds: Led[]; added: number[] }[] = [];

  constructor(c: Coords) { this.load(c); }

  load(c: Coords) {
    this.base = c;
    this.coords = structuredClone(c);
    this.history = [];
    this.reviewed.clear();
  }

  /** The current coords are now what the server has; undo still works. */
  saved(c: Coords) {
    this.base = c;
    this.coords = structuredClone(c);
  }

  get canUndo() { return this.history.length > 0; }

  /** Number of LEDs that differ from the saved version. */
  get changed() { return this.coords.leds.filter((l, i) => !same(l, this.base.leds[i]!)).length; }

  /** Current copies of LEDs a..b. */
  range(a: number, b: number): Led[] {
    return this.coords.leds.slice(a, b + 1).map((l) => ({ ...l }));
  }

  /** Overwrite LEDs without an undo step (live dragging). */
  preview(leds: Led[]) {
    for (const l of leds) this.coords.leds[l.i] = l;
  }

  /** Apply an edit as one undo step. `before` defaults to the current LEDs. */
  apply(after: Led[], before: Led[] = after.map((l) => ({ ...this.coords.leds[l.i]! }))) {
    const added = after.map((l) => l.i).filter((i) => !this.reviewed.has(i));
    for (const i of added) this.reviewed.add(i);
    this.history.push({ leds: before, added });
    this.preview(after);
  }

  /** Returns the indices restored. */
  undo(): number[] {
    const step = this.history.pop();
    if (!step) return [];
    this.preview(step.leds.map((l) => ({ ...l })));
    for (const i of step.added) this.reviewed.delete(i);
    return step.leds.map((l) => l.i);
  }
}

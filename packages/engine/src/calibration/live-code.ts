// Colour code for calibrating on the move. Every LED is always lit, so it can be followed from frame to frame while the
// phone moves and the exposure stays put; its ID is spelled by its colour (red, green or blue), one symbol per step.
// The code repeats for ever and carries no clock: the phone works out the steps and their phase from the picture (live-track.ts).
import { seededRandom } from "./solve-math.ts";

export const CODE_LENGTH = 10;
/** How long each step stays on the tree. */
export const STEP_MS = 120;
/** Any two LEDs differ in at least this many steps. */
const MIN_DISTANCE = 3;

const cache = new Map<number, Uint8Array[]>();

/** One word per LED: CODE_LENGTH symbols 0..2 (r, g, b). The same on the server and the phone. */
export function liveWords(ledCount: number): Uint8Array[] {
  const known = cache.get(ledCount);
  if (known) return known;
  const rand = seededRandom(7), size = 3 ** CODE_LENGTH, words: Uint8Array[] = [];
  for (let tries = 0; words.length < ledCount; tries++) {
    if (tries > 400_000) throw new Error(`No live calibration code for ${ledCount} LEDs`);
    const w = new Uint8Array(CODE_LENGTH), uses = [0, 0, 0];
    for (let k = 0, x = Math.floor(rand() * size); k < CODE_LENGTH; k++, x = Math.floor(x / 3)) uses[w[k] = x % 3]++;
    // Colourful words only, so that a lamp or a reflection of one can't pass for an LED.
    if (Math.min(...uses) < 2 || w.reduce((c, s, k) => c + (s !== w[(k + 1) % CODE_LENGTH] ? 1 : 0), 0) < 5) continue;
    if (words.every((o) => o.reduce((c, s, k) => c + (s !== w[k] ? 1 : 0), 0) >= MIN_DISTANCE)) words.push(w);
  }
  cache.set(ledCount, words);
  return words;
}

/** RGB bytes for the whole strip at a step (any integer; it wraps). */
export function liveFrame(step: number, ledCount: number, level: number): Uint8Array {
  const k = ((step % CODE_LENGTH) + CODE_LENGTH) % CODE_LENGTH, out = new Uint8Array(3 * ledCount);
  liveWords(ledCount).forEach((w, i) => { out[3 * i + w[k]] = Math.max(0, Math.min(255, Math.round(level))); });
  return out;
}

// OWNER: T06a. Coded light patterns for calibration.
// Sequence per view: "off", "on", then for each bit b of (id = index + 1, with an extra even-parity bit): bit b, then its inverse.
// index+1 so that id 0 (never lit) can't be confused with background.

export type CalFrame = { kind: "off" } | { kind: "on" } | { kind: "bit"; bit: number; inverted: boolean };

/** Number of data bits needed to encode ids 1..ledCount. */
export function calDataBits(ledCount: number): number {
  let n = 1;
  while (1 << n <= ledCount) n++;
  return n;
}

/** Total coded bits: data bits + 1 parity (the parity bit is the highest one). */
export function calBits(ledCount: number): number {
  return calDataBits(ledCount) + 1;
}

function popParity(x: number): number {
  let p = 0;
  for (; x; x &= x - 1) p ^= 1;
  return p;
}

/** The codeword for an LED index: id = index + 1 in the low bits, even-parity bit above them. */
export function calWord(index: number, ledCount: number): number {
  const id = index + 1;
  return id | (popParity(id) << calDataBits(ledCount));
}

export function calSequence(ledCount: number): CalFrame[] {
  const seq: CalFrame[] = [{ kind: "off" }, { kind: "on" }];
  for (let bit = 0; bit < calBits(ledCount); bit++) {
    seq.push({ kind: "bit", bit, inverted: false }, { kind: "bit", bit, inverted: true });
  }
  return seq;
}

/** 1 = lit for each LED index. */
export function calFrameMask(frame: CalFrame, ledCount: number): Uint8Array {
  const mask = new Uint8Array(ledCount);
  if (frame.kind === "off") return mask;
  if (frame.kind === "on") return mask.fill(1);
  const inv = frame.inverted ? 1 : 0;
  for (let i = 0; i < ledCount; i++) mask[i] = ((calWord(i, ledCount) >> frame.bit) & 1) ^ inv;
  return mask;
}

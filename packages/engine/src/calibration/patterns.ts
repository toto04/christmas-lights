// OWNER: T06a. Coded light patterns for calibration.
// Sequence per view: "off", "on", then for each bit b of (id = index + 1, with an extra even-parity bit): bit b, then its inverse.
// index+1 so that id 0 (never lit) can't be confused with background.

export type CalFrame = { kind: "off" } | { kind: "on" } | { kind: "bit"; bit: number; inverted: boolean };

export function calBits(ledCount: number): number { throw new Error("TODO(T06a)"); } // data bits + 1 parity
export function calSequence(ledCount: number): CalFrame[] { throw new Error("TODO(T06a)"); }
/** 1 = lit for each LED index. */
export function calFrameMask(frame: CalFrame, ledCount: number): Uint8Array { throw new Error("TODO(T06a)"); }

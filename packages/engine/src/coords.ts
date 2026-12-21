// OWNER: T01
import type { Coords, Vec3 } from "./types.ts";

/** Validate unknown JSON into Coords (throw with a clear message if invalid). Fill defaults for missing confidence/interpolated. */
export function parseCoords(json: unknown): Coords { throw new Error("TODO(T01)"); }

/** Synthetic tree for dev/tests: each strand is a cone spiral wound bottom→top (alternate strands offset in angle), slight jitter. Deterministic (seeded). */
export function sampleTree(strands: number[] = [200, 200, 200, 200]): Coords { throw new Error("TODO(T01)"); }

/** Interleaved xyz Float32Array (length 3N). */
export function coordsToPositions(c: Coords): Float32Array { throw new Error("TODO(T01)"); }

export function coordsBounds(c: Coords): { min: Vec3; max: Vec3 } { throw new Error("TODO(T01)"); }

/** GIFT CSV: one "x,y,z" line per LED, index order. */
export function coordsToGiftCsv(c: Coords): string { throw new Error("TODO(T01)"); }

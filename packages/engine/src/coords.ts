// OWNER: T01
import type { Coords, Led, Vec3 } from "./types.ts";

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Invalid coords: ${what} must be a finite number`);
  return v;
}

/** Validate unknown JSON into Coords (throw with a clear message if invalid). Fill defaults for missing confidence/interpolated. */
export function parseCoords(json: unknown): Coords {
  if (typeof json !== "object" || json === null) throw new Error("Invalid coords: not an object");
  const o = json as Record<string, unknown>;
  if (o.version !== 1) throw new Error("Invalid coords: version must be 1");
  if (!Array.isArray(o.leds)) throw new Error("Invalid coords: leds must be an array");
  const leds: Led[] = o.leds.map((raw, idx) => {
    if (typeof raw !== "object" || raw === null) throw new Error(`Invalid coords: leds[${idx}] is not an object`);
    const l = raw as Record<string, unknown>;
    return {
      i: num(l.i, `leds[${idx}].i`),
      x: num(l.x, `leds[${idx}].x`),
      y: num(l.y, `leds[${idx}].y`),
      z: num(l.z, `leds[${idx}].z`),
      confidence: l.confidence === undefined ? 1 : num(l.confidence, `leds[${idx}].confidence`),
      interpolated: l.interpolated === undefined ? false : Boolean(l.interpolated),
    };
  });
  leds.sort((a, b) => a.i - b.i);
  leds.forEach((l, idx) => {
    if (l.i !== idx) throw new Error(`Invalid coords: LED indices must be 0..N-1 without gaps (found ${l.i} at position ${idx})`);
  });
  const led_count = o.led_count === undefined ? leds.length : num(o.led_count, "led_count");
  if (led_count !== leds.length) throw new Error(`Invalid coords: led_count ${led_count} != leds.length ${leds.length}`);
  const strands = o.strands === undefined ? [leds.length] : (o.strands as unknown[]).map((s, k) => num(s, `strands[${k}]`));
  if (!Array.isArray(strands) || strands.reduce((a, b) => a + b, 0) !== leds.length) {
    throw new Error("Invalid coords: strands must sum to led_count");
  }
  return {
    version: 1,
    created: typeof o.created === "string" ? o.created : new Date(0).toISOString(),
    led_count,
    convention: "gift-normalized",
    strands,
    leds,
  };
}

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Synthetic tree for dev/tests: each strand is a cone spiral wound bottom→top (alternate strands offset in angle), slight jitter. Deterministic (seeded). */
export function sampleTree(strands: number[] = [200, 200, 200, 200]): Coords {
  const rand = rng(1234);
  const height = 2.5;
  const turns = 6;
  const leds: Led[] = [];
  strands.forEach((n, s) => {
    for (let j = 0; j < n; j++) {
      const t = n > 1 ? j / (n - 1) : 0;
      const r = 0.95 * (1 - t) + 0.02;
      const a = 2 * Math.PI * turns * t + (s * Math.PI) / 2;
      const jit = () => (rand() - 0.5) * 0.04;
      const clamp = (v: number) => Math.max(-1, Math.min(1, v));
      leds.push({
        i: leds.length,
        x: clamp(r * Math.cos(a) + jit()),
        y: clamp(r * Math.sin(a) + jit()),
        z: Math.max(0, height * t + jit()),
        confidence: 1,
        interpolated: false,
      });
    }
  });
  return {
    version: 1,
    created: new Date(0).toISOString(),
    led_count: leds.length,
    convention: "gift-normalized",
    strands: [...strands],
    leds,
  };
}

/** Interleaved xyz Float32Array (length 3N). */
export function coordsToPositions(c: Coords): Float32Array {
  const p = new Float32Array(c.leds.length * 3);
  c.leds.forEach((l, k) => {
    p[3 * k] = l.x;
    p[3 * k + 1] = l.y;
    p[3 * k + 2] = l.z;
  });
  return p;
}

export function coordsBounds(c: Coords): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const l of c.leds) {
    const v = [l.x, l.y, l.z];
    for (let k = 0; k < 3; k++) {
      if (v[k]! < min[k]!) min[k] = v[k]!;
      if (v[k]! > max[k]!) max[k] = v[k]!;
    }
  }
  if (!c.leds.length) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

/** GIFT CSV: one "x,y,z" line per LED, index order. */
export function coordsToGiftCsv(c: Coords): string {
  return c.leds.map((l) => `${l.x},${l.y},${l.z}`).join("\n") + "\n";
}

// OWNER: T02. Tiny deterministic hashes and 3D value noise (no dependencies).

/** Integer lattice hash → [0, 1). */
export function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Hash of a float position (quantised to 1 mm-ish) plus a salt: stable per LED, independent per salt. */
export function hashAt(x: number, y: number, z: number, salt: number): number {
  return hash3(Math.floor(x * 1000) + salt * 7919, Math.floor(y * 1000), Math.floor(z * 1000));
}

/** Smooth 3D value noise in [0, 1]. */
export function valueNoise(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy), w = fz * fz * (3 - 2 * fz);
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz);
  const x00 = lerp(c(0, 0, 0), c(1, 0, 0), u);
  const x10 = lerp(c(0, 1, 0), c(1, 1, 0), u);
  const x01 = lerp(c(0, 0, 1), c(1, 0, 1), u);
  const x11 = lerp(c(0, 1, 1), c(1, 1, 1), u);
  return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
}

/** Three octaves of value noise, normalised to about [0, 1]. */
export function fbm(x: number, y: number, z: number): number {
  return (valueNoise(x, y, z) + 0.5 * valueNoise(2 * x, 2 * y, 2 * z) + 0.25 * valueNoise(4 * x, 4 * y, 4 * z)) / 1.75;
}

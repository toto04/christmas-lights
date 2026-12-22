// OWNER: S1. Small dense linear algebra for the free-viewpoint solver. 3x3 matrices are row-major number arrays.

export type Num = ArrayLike<number> & { [k: number]: number };

/** Deterministic PRNG (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** k distinct integers in [0, n), written to out. */
export function sampleDistinct(rand: () => number, n: number, k: number, out: number[]): void {
  for (let a = 0; a < k; a++) {
    let v: number;
    do v = Math.floor(rand() * n); while (out.indexOf(v) >= 0 && out.indexOf(v) < a);
    out[a] = v;
  }
}

export function median(v: number[]): number {
  if (!v.length) return 0;
  const s = Float64Array.from(v).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const dot = (a: Num, b: Num) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Num, b: Num): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function normalize(a: Num): number[] {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
export const mulVec = (m: Num, v: Num): number[] => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
/** mᵀ v */
export const mulTVec = (m: Num, v: Num): number[] => [
  m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
  m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
  m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
];
export function mulMat(a: Num, b: Num): number[] {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[3 * r + c] = a[3 * r] * b[c] + a[3 * r + 1] * b[3 + c] + a[3 * r + 2] * b[6 + c];
  return o;
}
export const transpose = (m: Num): number[] => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** Rotation matrix exp([w]x). */
export function expSO3(wx: number, wy: number, wz: number): number[] {
  const th = Math.hypot(wx, wy, wz);
  const a = th < 1e-8 ? 1 : Math.sin(th) / th;
  const b = th < 1e-8 ? 0.5 : (1 - Math.cos(th)) / (th * th);
  return [
    1 - b * (wy * wy + wz * wz), b * wx * wy - a * wz, b * wx * wz + a * wy,
    b * wx * wy + a * wz, 1 - b * (wx * wx + wz * wz), b * wy * wz - a * wx,
    b * wx * wz - a * wy, b * wy * wz + a * wx, 1 - b * (wx * wx + wy * wy),
  ];
}

/** Solve A x = b for symmetric positive definite A (n x n row-major, lower triangle used and overwritten; b becomes x). False if not PD. */
export function solveSPD(A: Num, b: Num, n: number): boolean {
  for (let j = 0; j < n; j++) {
    const rj = j * n;
    let d = A[rj + j];
    for (let k = 0; k < j; k++) d -= A[rj + k] * A[rj + k];
    if (!(d > 1e-300)) return false;
    d = Math.sqrt(d);
    A[rj + j] = d;
    for (let i = j + 1; i < n; i++) {
      const ri = i * n;
      let s = A[ri + j];
      for (let k = 0; k < j; k++) s -= A[ri + k] * A[rj + k];
      A[ri + j] = s / d;
    }
  }
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= A[i * n + k] * b[k];
    b[i] = s / A[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= A[k * n + i] * b[k];
    b[i] = s / A[i * n + i];
  }
  return true;
}

/** Eigenvector of the smallest eigenvalue of a symmetric PSD matrix (inverse iteration). */
export function smallestEigenvector(M: Num, n: number): number[] | null {
  let tr = 0;
  for (let i = 0; i < n; i++) tr += M[i * n + i];
  if (!(tr > 0)) return null;
  let x = Array.from({ length: n }, (_, i) => 1 + 0.37 * ((i * 7) % 5));
  for (let it = 0; it < 4; it++) {
    const A = Float64Array.from(M);
    for (let i = 0; i < n; i++) A[i * n + i] += 1e-13 * tr;
    if (!solveSPD(A, x, n)) return null;
    const l = Math.sqrt(x.reduce((s, v) => s + v * v, 0));
    x = x.map((v) => v / l);
  }
  return x;
}

/** Real roots of a quartic c4 x^4 + ... + c0 (Durand-Kerner, then Newton polish). */
export function quarticRoots(c4: number, c3: number, c2: number, c1: number, c0: number): number[] {
  if (Math.abs(c4) < 1e-14) return [];
  const a = c3 / c4, b = c2 / c4, c = c1 / c4, d = c0 / c4;
  const radius = 1 + Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  const re = [0, 0, 0, 0], im = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    re[k] = Math.min(radius, 2) * Math.cos(0.4 + (k * Math.PI) / 2);
    im[k] = Math.min(radius, 2) * Math.sin(0.4 + (k * Math.PI) / 2);
  }
  for (let it = 0; it < 40; it++) {
    let change = 0;
    for (let k = 0; k < 4; k++) {
      const x = re[k], y = im[k];
      // p(z) by Horner
      let pr = 1, pi = 0;
      for (const co of [a, b, c, d]) { const t = pr * x - pi * y + co; pi = pr * y + pi * x; pr = t; }
      let qr = 1, qi = 0;
      for (let j = 0; j < 4; j++) {
        if (j === k) continue;
        const dx = x - re[j], dy = y - im[j];
        const t = qr * dx - qi * dy;
        qi = qr * dy + qi * dx;
        qr = t;
      }
      const q2 = qr * qr + qi * qi || 1e-300;
      const sx = (pr * qr + pi * qi) / q2, sy = (pi * qr - pr * qi) / q2;
      re[k] -= sx;
      im[k] -= sy;
      change = Math.max(change, Math.abs(sx) + Math.abs(sy));
    }
    if (change < 1e-10) break;
  }
  const out: number[] = [];
  for (let k = 0; k < 4; k++) {
    if (Math.abs(im[k]) > 1e-4 * (1 + Math.abs(re[k]))) continue;
    let x = re[k];
    for (let it = 0; it < 2; it++) {
      const p = (((x + a) * x + b) * x + c) * x + d, dp = ((4 * x + 3 * a) * x + 2 * b) * x + c;
      if (Math.abs(dp) > 1e-12) x -= p / dp;
    }
    out.push(x);
  }
  return out;
}

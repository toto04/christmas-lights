// OWNER: S8. The glass vessel: a smooth surface of revolution (around a possibly leaning axis) fitted to the LEDs.
import type { SceneContext } from "../../types.ts";

const M = 256; // radius table resolution

export class Hull {
  readonly z0: number; // floor
  readonly z1: number; // lid, above the topmost LED
  readonly maxR: number;
  /** Axis: x = ax + bx z, y = ay + by z. */
  readonly ax: number; readonly bx: number; readonly ay: number; readonly by: number;
  private readonly r = new Float64Array(M + 1);
  private readonly vol = new Float64Array(M + 1); // volume below each node
  private readonly inv: number;

  constructor(ctx: Pick<SceneContext, "positions" | "count" | "bounds">, minRadius = 0.17) {
    const p = ctx.positions, n = ctx.count;
    const zmin = ctx.bounds.min[2], H = Math.max(0.5, ctx.bounds.max[2] - zmin);
    this.z0 = zmin - 0.03;
    this.z1 = zmin + H + 0.2;
    this.inv = M / (this.z1 - this.z0);

    // axis: least squares line through the LEDs (lean limited, in case the LEDs are few or very uneven)
    let mx = 0, my = 0, mz = 0, szz = 0, sxz = 0, syz = 0;
    for (let i = 0; i < n; i++) { mx += p[3 * i]! / n; my += p[3 * i + 1]! / n; mz += p[3 * i + 2]! / n; }
    for (let i = 0; i < n; i++) {
      const dz = p[3 * i + 2]! - mz;
      szz += dz * dz; sxz += dz * (p[3 * i]! - mx); syz += dz * (p[3 * i + 1]! - my);
    }
    const lean = (s: number) => (szz > 1e-6 ? Math.max(-0.2, Math.min(0.2, s / szz)) : 0);
    this.bx = lean(sxz); this.by = lean(syz);
    this.ax = mx - this.bx * mz; this.ay = my - this.by * mz;

    // radius: high percentile of the LED distances in a sliding window, smoothed
    const K = 40;
    const node = new Float64Array(K + 1).fill(-1);
    for (let k = 0; k <= K; k++) {
      const z = zmin + (H * k) / K, win = 0.05 * H, ds: number[] = [];
      for (let i = 0; i < n; i++) {
        const lz = p[3 * i + 2]!;
        if (Math.abs(lz - z) <= win) ds.push(Math.hypot(p[3 * i]! - this.ax - this.bx * lz, p[3 * i + 1]! - this.ay - this.by * lz));
      }
      if (ds.length >= 3) { ds.sort((a, b) => a - b); node[k] = ds[Math.floor(0.85 * (ds.length - 1))]!; }
    }
    // fill gaps from the nearest slice that has LEDs
    const filled = node.map((v, k) => {
      if (v >= 0) return v;
      for (let d = 1; d <= K; d++) {
        const a = node[k - d], b = node[k + d];
        if (a !== undefined && a >= 0) return a;
        if (b !== undefined && b >= 0) return b;
      }
      return 0.5;
    });
    for (let it = 0; it < 6; it++) {
      const c = filled.slice();
      for (let k = 0; k <= K; k++) filled[k] = 0.25 * c[Math.max(0, k - 1)]! + 0.5 * c[k]! + 0.25 * c[Math.min(K, k + 1)]!;
    }
    let maxR = 0;
    for (let m = 0; m <= M; m++) {
      const z = this.z0 + m / this.inv;
      const f = Math.max(0, Math.min(K - 1e-6, ((z - zmin) / H) * K)), k = Math.floor(f);
      this.r[m] = Math.max(minRadius, filled[k]! + (f - k) * (filled[k + 1]! - filled[k]!) + 0.03);
      maxR = Math.max(maxR, this.r[m]!);
      if (m) this.vol[m] = this.vol[m - 1]! + (Math.PI * (this.r[m]! ** 2 + this.r[m - 1]! ** 2)) / 2 / this.inv;
    }
    this.maxR = maxR;
  }

  cx(z: number): number { return this.ax + this.bx * z; }
  cy(z: number): number { return this.ay + this.by * z; }

  radius(z: number): number {
    const f = Math.max(0, Math.min(M - 1e-6, (z - this.z0) * this.inv)), k = f | 0;
    return this.r[k]! + (f - k) * (this.r[k + 1]! - this.r[k]!);
  }
  slope(z: number): number {
    const k = Math.max(0, Math.min(M - 1, ((z - this.z0) * this.inv) | 0));
    return (this.r[k + 1]! - this.r[k]!) * this.inv;
  }
  inside(x: number, y: number, z: number): boolean {
    if (z < this.z0 || z > this.z1) return false;
    const dx = x - this.cx(z), dy = y - this.cy(z), r = this.radius(z);
    return dx * dx + dy * dy < r * r;
  }
  /** Volume of the vessel below height z. */
  volumeBelow(z: number): number {
    const f = Math.max(0, Math.min(M - 1e-6, (z - this.z0) * this.inv)), k = Math.floor(f);
    return this.vol[k]! + (f - k) * (this.vol[k + 1]! - this.vol[k]!);
  }
}

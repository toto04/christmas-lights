// OWNER: S9. Gray–Scott reaction–diffusion on a periodic 3D grid.
export const NX = 32, NY = 32, NZ = 40;
const DU = 0.16, DV = 0.08; // diffusion per iteration (dt = 1); stable while 6 * DU < 1
const SY = NX + 2, SZ = SY * (NY + 2), SIZE = SZ * (NZ + 2); // one ghost cell on each side

export class GrayScott {
  private u = new Float32Array(SIZE).fill(1);
  private v = new Float32Array(SIZE);
  private u2 = new Float32Array(SIZE);
  private v2 = new Float32Array(SIZE);

  /**
   * One iteration. `waveK` adds a travelling wave to the kill rate, so that some regions are always
   * dividing while others dissolve: without it every regime ends up frozen.
   */
  iterate(feed: number, kill: number, waveK: number, phase: number): void {
    const u = this.u, v = this.v, u2 = this.u2, v2 = this.v2;
    wrap(u);
    wrap(v);
    for (let z = 1; z <= NZ; z++) {
      for (let y = 1; y <= NY; y++) {
        const k = feed + kill + waveK * Math.sin((2 * Math.PI * (y - 1)) / NY + (4 * Math.PI * (z - 1)) / NZ - phase);
        let i = z * SZ + y * SY + 1;
        for (const end = i + NX; i < end; i++) {
          const a = u[i]!, b = v[i]!, r = a * b * b;
          u2[i] = a + DU * (u[i - 1]! + u[i + 1]! + u[i - SY]! + u[i + SY]! + u[i - SZ]! + u[i + SZ]! - 6 * a) - r + feed * (1 - a);
          v2[i] = b + DV * (v[i - 1]! + v[i + 1]! + v[i - SY]! + v[i + SY]! + v[i - SZ]! + v[i + SZ]! - 6 * b) + r - k * b;
        }
      }
    }
    this.u = u2;
    this.v = v2;
    this.u2 = u;
    this.v2 = v;
  }

  /**
   * An already developed looking start: many colonies in half-used food, which within a hundred
   * iterations become real patterns. (From fresh food they would all bloom and collapse together.)
   */
  preseed(rand: () => number): void {
    this.u.fill(0.8);
    this.v.fill(0);
    for (let k = 0; k < 150; k++) this.drop(rand() * NX, rand() * NY, rand() * NZ, 2.5, true);
  }

  /** A sphere of catalyst (grows into a new colony) or a wiped hole (grows back), centre in cells, wrapping. */
  drop(cx: number, cy: number, cz: number, radius: number, seed: boolean): void {
    const r = Math.ceil(radius);
    for (let z = -r; z <= r; z++) {
      for (let y = -r; y <= r; y++) {
        for (let x = -r; x <= r; x++) {
          if (x * x + y * y + z * z > radius * radius) continue;
          const i =
            (wrapIndex(Math.round(cz) + z, NZ) + 1) * SZ +
            (wrapIndex(Math.round(cy) + y, NY) + 1) * SY +
            wrapIndex(Math.round(cx) + x, NX) + 1;
          this.u[i] = seed ? 0.4 : 1;
          this.v[i] = seed ? 0.35 : 0;
        }
      }
    }
  }

  /** Share of (every fifth) cell holding pattern. */
  fill(): number {
    const v = this.v;
    let n = 0, total = 0;
    for (let z = 1; z <= NZ; z++) {
      for (let y = 1; y <= NY; y++) {
        for (let x = 1 + ((y + z) % 5); x <= NX; x += 5) {
          if (v[z * SZ + y * SY + x]! > 0.15) n++;
          total++;
        }
      }
    }
    return n / total;
  }

  /** Trilinear v at a point in cell units, wrapping. */
  at(x: number, y: number, z: number): number {
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const fx = x - x0, fy = y - y0, fz = z - z0;
    const ax = wrapIndex(x0, NX) + 1, bx = wrapIndex(x0 + 1, NX) + 1;
    const ay = (wrapIndex(y0, NY) + 1) * SY, by = (wrapIndex(y0 + 1, NY) + 1) * SY;
    const az = (wrapIndex(z0, NZ) + 1) * SZ, bz = (wrapIndex(z0 + 1, NZ) + 1) * SZ;
    const v = this.v;
    const c00 = v[az + ay + ax]! * (1 - fx) + v[az + ay + bx]! * fx;
    const c10 = v[az + by + ax]! * (1 - fx) + v[az + by + bx]! * fx;
    const c01 = v[bz + ay + ax]! * (1 - fx) + v[bz + ay + bx]! * fx;
    const c11 = v[bz + by + ax]! * (1 - fx) + v[bz + by + bx]! * fx;
    return (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
  }
}

const wrapIndex = (i: number, n: number) => ((i % n) + n) % n;

/** Copy the opposite faces into the ghost cells (periodic boundary). */
function wrap(a: Float32Array): void {
  for (let z = 1; z <= NZ; z++) {
    for (let y = 1; y <= NY; y++) {
      const r = z * SZ + y * SY;
      a[r] = a[r + NX]!;
      a[r + NX + 1] = a[r + 1]!;
    }
    const p = z * SZ;
    a.copyWithin(p, p + NY * SY, p + NY * SY + SY);
    a.copyWithin(p + (NY + 1) * SY, p + SY, p + 2 * SY);
  }
  a.copyWithin(0, NZ * SZ, (NZ + 1) * SZ);
  a.copyWithin((NZ + 1) * SZ, SZ, 2 * SZ);
}

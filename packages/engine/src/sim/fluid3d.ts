// OWNER: T05a. Stam-style stable fluids on a collocated (cell-centred) 3D grid. z is up. Units: metres, seconds.

function sampleArr(d: Float32Array, nx: number, ny: number, nz: number, x: number, y: number, z: number): number {
  // Cell centres sit at integer+0.5, so shift by 0.5 into index space, then clamp.
  x -= 0.5; y -= 0.5; z -= 0.5;
  x = x < 0 ? 0 : x > nx - 1 ? nx - 1 : x;
  y = y < 0 ? 0 : y > ny - 1 ? ny - 1 : y;
  z = z < 0 ? 0 : z > nz - 1 ? nz - 1 : z;
  let i = x | 0, j = y | 0, k = z | 0;
  if (i > nx - 2) i = Math.max(nx - 2, 0);
  if (j > ny - 2) j = Math.max(ny - 2, 0);
  if (k > nz - 2) k = Math.max(nz - 2, 0);
  const fx = x - i, fy = y - j, fz = z - k;
  const di = nx > 1 ? 1 : 0, dj = nx * (ny > 1 ? 1 : 0), dk = nx * ny * (nz > 1 ? 1 : 0);
  const b = i + nx * (j + ny * k);
  const c00 = d[b]! * (1 - fx) + d[b + di]! * fx;
  const c10 = d[b + dj]! * (1 - fx) + d[b + dj + di]! * fx;
  const c01 = d[b + dk]! * (1 - fx) + d[b + dk + di]! * fx;
  const c11 = d[b + dj + dk]! * (1 - fx) + d[b + dj + dk + di]! * fx;
  return (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
}

/** Scalar field nx*ny*nz, index = i + nx*(j + ny*k). Grid coords: cell (i,j,k) has its centre at (i+0.5, j+0.5, k+0.5); the domain is [0,nx]x[0,ny]x[0,nz]. */
export class Field3 {
  readonly data: Float32Array;
  constructor(readonly nx: number, readonly ny: number, readonly nz: number) {
    this.data = new Float32Array(nx * ny * nz);
  }
  idx(i: number, j: number, k: number): number { return i + this.nx * (j + this.ny * k); }
  /** Trilinear sample at continuous grid coords (cell centres at integer+0.5), clamped to the domain. */
  sample(x: number, y: number, z: number): number {
    return sampleArr(this.data, this.nx, this.ny, this.nz, x, y, z);
  }
  fill(v: number): void { this.data.fill(v); }
}

export interface FluidOptions { nx: number; ny: number; nz: number; cellSize: number; pressureIterations?: number }

/**
 * Building blocks; the scene chooses the order each step. Typical step:
 *   (scene adds forces/sources into u,v,w and scalars)
 *   addVorticityConfinement(eps, dt) → project() → advectVelocity(dt) → project() → advect(each scalar, dt)
 * Boundaries: solid floor (except where the scene injects inflow), open (zero-gradient) top and sides.
 */
export class FluidSolver {
  readonly u: Field3; readonly v: Field3; readonly w: Field3;
  private readonly scalars = new Map<string, Field3>();
  private readonly p: Float32Array; private readonly p2: Float32Array; private readonly div: Float32Array;
  private readonly t0: Float32Array; private readonly t1: Float32Array; private readonly t2: Float32Array; private readonly t3: Float32Array;
  private readonly ox: Float32Array; private readonly oy: Float32Array; private readonly oz: Float32Array; private readonly om: Float32Array;
  private domainMin: [number, number, number] = [0, 0, 0];

  constructor(readonly opts: FluidOptions) {
    const { nx, ny, nz } = opts;
    const n = nx * ny * nz;
    this.u = new Field3(nx, ny, nz); this.v = new Field3(nx, ny, nz); this.w = new Field3(nx, ny, nz);
    const a = () => new Float32Array(n);
    const pn = (nx + 4) * (ny + 4) * (nz + 4);
    this.p = new Float32Array(pn); this.p2 = new Float32Array(pn); this.div = a();
    this.t0 = a(); this.t1 = a(); this.t2 = a(); this.t3 = a();
    this.ox = a(); this.oy = a(); this.oz = a(); this.om = a();
  }

  /** Create (or get) a named advected scalar. */
  scalar(name: string): Field3 {
    let f = this.scalars.get(name);
    if (!f) { f = new Field3(this.opts.nx, this.opts.ny, this.opts.nz); this.scalars.set(name, f); }
    return f;
  }

  private advectArr(dst: Float32Array, src: Float32Array, dt: number, u: Float32Array, v: Float32Array, w: Float32Array): void {
    const { nx, ny, nz, cellSize } = this.opts;
    const s = dt / cellSize;
    let n = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
      dst[n] = sampleArr(src, nx, ny, nz, i + 0.5 - s * u[n]!, j + 0.5 - s * v[n]!, k + 0.5 - s * w[n]!);
    }
  }

  advectVelocity(dt: number): void {
    const { u, v, w } = this;
    this.t0.set(u.data); this.t1.set(v.data); this.t2.set(w.data);
    this.advectArr(u.data, this.t0, dt, this.t0, this.t1, this.t2);
    this.advectArr(v.data, this.t1, dt, this.t0, this.t1, this.t2);
    this.advectArr(w.data, this.t2, dt, this.t0, this.t1, this.t2);
  }

  /** Semi-Lagrangian advection of a scalar by the current velocity. */
  advect(f: Field3, dt: number): void {
    this.t3.set(f.data);
    this.advectArr(f.data, this.t3, dt, this.u.data, this.v.data, this.w.data);
  }

  addVorticityConfinement(eps: number, dt: number): void {
    if (eps <= 0) return;
    const { nx, ny, nz, cellSize: h } = this.opts;
    const u = this.u.data, v = this.v.data, w = this.w.data;
    const { ox, oy, oz, om } = this;
    const sx = 1, sy = nx, sz = nx * ny;
    let n = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
      const xm = i > 0 ? n - sx : n, xp = i < nx - 1 ? n + sx : n;
      const ym = j > 0 ? n - sy : n, yp = j < ny - 1 ? n + sy : n;
      const zm = k > 0 ? n - sz : n, zp = k < nz - 1 ? n + sz : n;
      const ix = 1 / ((xp - xm) / sx * h || 1), iy = 1 / ((yp - ym) / sy * h || 1), iz = 1 / ((zp - zm) / sz * h || 1);
      const wx = (w[yp]! - w[ym]!) * iy - (v[zp]! - v[zm]!) * iz;
      const wy = (u[zp]! - u[zm]!) * iz - (w[xp]! - w[xm]!) * ix;
      const wz = (v[xp]! - v[xm]!) * ix - (u[yp]! - u[ym]!) * iy;
      ox[n] = wx; oy[n] = wy; oz[n] = wz;
      om[n] = Math.sqrt(wx * wx + wy * wy + wz * wz);
    }
    n = 0;
    const k0 = eps * h * dt;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
      const xm = i > 0 ? n - sx : n, xp = i < nx - 1 ? n + sx : n;
      const ym = j > 0 ? n - sy : n, yp = j < ny - 1 ? n + sy : n;
      const zm = k > 0 ? n - sz : n, zp = k < nz - 1 ? n + sz : n;
      let gx = om[xp]! - om[xm]!, gy = om[yp]! - om[ym]!, gz = om[zp]! - om[zm]!;
      const gl = Math.sqrt(gx * gx + gy * gy + gz * gz) + 1e-9;
      gx /= gl; gy /= gl; gz /= gl;
      // force = eps*h*(N x omega)
      u[n] = u[n]! + k0 * (gy * oz[n]! - gz * oy[n]!);
      v[n] = v[n]! + k0 * (gz * ox[n]! - gx * oz[n]!);
      w[n] = w[n]! + k0 * (gx * oy[n]! - gy * ox[n]!);
    }
  }

  /**
   * Make velocity divergence-free (Jacobi). Floor is solid (mirrored p and w); top and sides are open (p = 0 outside).
   * Collocated grid: divergence and gradient use central differences, so the matching Laplacian is the wide stencil
   * (neighbours at +-2 cells, spacing 2h). Pressure is stored with a 2-cell ghost border to avoid branches.
   */
  project(): void {
    const { nx, ny, nz, cellSize: h } = this.opts;
    const iters = this.opts.pressureIterations ?? 20;
    const u = this.u.data, v = this.v.data, w = this.w.data;
    const div = this.div;
    const px = nx + 4, py = ny + 4;
    const sy = px, sz = px * py;
    let p = this.p, q = this.p2;
    p.fill(0); q.fill(0);
    const gy = nx, gz = nx * ny; // strides of the unpadded fields
    let n = 0;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
      const dwm = k > 0 ? w[n - gz]! : -w[n]!;
      const dwp = k < nz - 1 ? w[n + gz]! : w[n]!;
      const dum = i > 0 ? u[n - 1]! : u[n]!, dup = i < nx - 1 ? u[n + 1]! : u[n]!;
      const dvm = j > 0 ? v[n - gy]! : v[n]!, dvp = j < ny - 1 ? v[n + gy]! : v[n]!;
      div[n] = 0.5 * ((dup - dum) + (dvp - dvm) + (dwp - dwm)) / h;
    }
    const c = 4 * h * h;
    for (let it = 0; it < iters; it++) {
      // floor ghost layers: p[-1] = p[0], p[-2] = p[1]
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const b = (i + 2) + sy * (j + 2) + sz * 2;
        p[b - sz] = p[b]!; p[b - 2 * sz] = p[b + sz]!;
      }
      n = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
        let m = 2 + sy * (j + 2) + sz * (k + 2);
        for (let i = 0; i < nx; i++, n++, m++) {
          q[m] = (p[m - 2]! + p[m + 2]! + p[m - 2 * sy]! + p[m + 2 * sy]! + p[m - 2 * sz]! + p[m + 2 * sz]! - c * div[n]!) / 6;
        }
      }
      const t = p; p = q; q = t;
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const b = (i + 2) + sy * (j + 2) + sz * 2;
      p[b - sz] = p[b]!;
    }
    n = 0;
    const ih = 0.5 / h;
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
      let m = 2 + sy * (j + 2) + sz * (k + 2);
      for (let i = 0; i < nx; i++, n++, m++) {
        u[n] = u[n]! - ih * (p[m + 1]! - p[m - 1]!);
        v[n] = v[n]! - ih * (p[m + sy]! - p[m - sy]!);
        w[n] = w[n]! - ih * (p[m + sz]! - p[m - sz]!);
      }
    }
  }

  /** Set the world-space position of the grid's minimum corner (the grid spans nx*cellSize etc. from there). `max` is accepted for API symmetry and ignored. */
  setDomain(min: [number, number, number], _max: [number, number, number]): void {
    this.domainMin = [min[0], min[1], min[2]];
  }

  /** Map a tree-space point (GIFT coords) to continuous grid coords (cell centres at integer+0.5). */
  worldToGrid(x: number, y: number, z: number): [number, number, number] {
    const c = this.opts.cellSize, m = this.domainMin;
    return [(x - m[0]) / c, (y - m[1]) / c, (z - m[2]) / c];
  }

  /** Max |central-difference divergence| over interior cells (for tests). */
  maxDivergence(): number {
    const { nx, ny, nz, cellSize: h } = this.opts;
    const u = this.u.data, v = this.v.data, w = this.w.data;
    let m = 0;
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const n = i + nx * (j + ny * k);
      const d = 0.5 * (u[n + 1]! - u[n - 1]! + v[n + nx]! - v[n - nx]! + w[n + nx * ny]! - w[n - nx * ny]!) / h;
      m = Math.max(m, Math.abs(d));
    }
    return m;
  }
}

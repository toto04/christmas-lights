// OWNER: S8. 3D FLIP/PIC liquid with a free surface inside a Hull. Staggered grid, cut-cell walls (faces are weighted
// by their open area, so the round wall is not a staircase), conjugate-gradient pressure solve on the liquid cells.
import type { Hull } from "./hull.ts";

const MAX_SPEED = 5; // units/s
const FOAM_LIFE = 1.1; // s
const DRIFT_GAIN = 0.4; // how fast crowded (or thinned out) cells are pushed back to the rest density, per step
const REST = 0.94; // particles pack a little denser than the regular seeding of rho0; aiming lower keeps the visible volume right

/** Trilinear lookup of `count` points in a cell-centred field: 8 cells and weights each. */
export interface Probe { idx: Int32Array; w: Float32Array }

export class FlipSim {
  readonly h: number; // cell size
  readonly nx: number; readonly ny: number; readonly nz: number;
  readonly ox: number; readonly oy: number; readonly oz: number;
  /** Volume one particle stands for. */
  readonly pVol: number;
  readonly max: number;
  n = 0;
  readonly px: Float32Array; readonly py: Float32Array; readonly pz: Float32Array;
  readonly vx: Float32Array; readonly vy: Float32Array; readonly vz: Float32Array;
  readonly foam: Float32Array;
  private readonly cu: Float32Array; private readonly cv: Float32Array; private readonly cw: Float32Array; // grid velocity at the particles
  /** Splatted particle density, the same for a completely full vessel, and foam (cell-centred). */
  readonly rho: Float32Array; readonly rho0: Float32Array; readonly foamRho: Float32Array;

  iterations = 0;

  private readonly wx: Float32Array; private readonly wy: Float32Array; private readonly wz: Float32Array; // open area of lower faces
  private readonly frac: Float32Array; // open volume of cells
  private readonly u: Float32Array; private readonly v: Float32Array; private readonly w: Float32Array;
  private readonly u0: Float32Array; private readonly v0: Float32Array; private readonly w0: Float32Array;
  private readonly mu: Float32Array; private readonly mv: Float32Array; private readonly mw: Float32Array; // splat weights, then validity
  private readonly slot: Int32Array; // cell -> liquid cell number, -1 elsewhere
  private cells: Int32Array; private nc = 0;
  private readonly press: Float32Array;
  // solver, by liquid cell number; the last entry is a dummy neighbour that stays 0
  private readonly diag: Float32Array; private readonly rhs: Float32Array; private readonly q: Float32Array;
  private readonly dir: Float32Array; private readonly ad: Float32Array; private readonly nb: Int32Array; private readonly nw: Float32Array;

  constructor(readonly hull: Hull, targetCells = 2100) {
    const total = hull.volumeBelow(hull.z1);
    const h = (this.h = Math.cbrt(total / targetCells));
    const lean = Math.max(Math.abs(hull.bx), Math.abs(hull.by)) * (hull.z1 - hull.z0) / 2;
    const half = hull.maxR + lean, zm = (hull.z0 + hull.z1) / 2;
    this.nx = this.ny = Math.ceil((2 * half) / h) + 3;
    this.nz = Math.ceil((hull.z1 - hull.z0) / h) + 3;
    this.ox = hull.cx(zm) - (this.nx * h) / 2;
    this.oy = hull.cy(zm) - (this.ny * h) / 2;
    this.oz = hull.z0 - 1.25 * h; // deliberately off the grid lines, any offset works
    const N = this.nx * this.ny * this.nz;
    const f32 = () => new Float32Array(N);
    this.wx = f32(); this.wy = f32(); this.wz = f32(); this.frac = f32();
    this.u = f32(); this.v = f32(); this.w = f32(); this.u0 = f32(); this.v0 = f32(); this.w0 = f32();
    this.mu = f32(); this.mv = f32(); this.mw = f32();
    this.rho = f32(); this.rho0 = f32(); this.foamRho = f32(); this.press = f32();
    this.slot = new Int32Array(N).fill(-1);
    this.cells = new Int32Array(N);
    const s = () => new Float32Array(N + 1);
    this.diag = s(); this.rhs = s(); this.q = s(); this.dir = s(); this.ad = s();
    this.nb = new Int32Array(6 * N); this.nw = new Float32Array(6 * N);
    this.pVol = h ** 3 / 8;
    this.max = Math.ceil((total / this.pVol) * 1.02);
    const p = () => new Float32Array(this.max);
    this.px = p(); this.py = p(); this.pz = p(); this.vx = p(); this.vy = p(); this.vz = p(); this.foam = p();
    this.cu = p(); this.cv = p(); this.cw = p();
    this.buildWalls();
  }

  private buildWalls() {
    const { nx, ny, nz, h, hull } = this, S = 4;
    const at = (i: number, j: number, k: number) => hull.inside(this.ox + i * h, this.oy + j * h, this.oz + k * h);
    const node = new Uint8Array(nx * ny * nz);
    for (let k = 0, c = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, c++) node[c] = at(i, j, k) ? 1 : 0;
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const c = i + nx * (j + ny * k);
      // only cells the glass cuts through need the fine sampling
      let corners = 0;
      for (let q = 0; q < 8; q++) corners += node[c + (q & 1) + nx * ((q >> 1) & 1) + nx * ny * (q >> 2)]!;
      if (corners === 0) continue;
      if (corners === 8) { this.wx[c] = this.wy[c] = this.wz[c] = this.frac[c] = 1; continue; }
      let a = 0, b = 0, d = 0, f = 0;
      for (let s = 0; s < S; s++) for (let t = 0; t < S; t++) {
        const p = (s + 0.5) / S, q = (t + 0.5) / S;
        if (at(i, j + p, k + q)) a++;
        if (at(i + p, j, k + q)) b++;
        if (at(i + p, j + q, k)) d++;
        for (let r = 0; r < S; r++) if (at(i + p, j + q, k + (r + 0.5) / S)) f++;
      }
      this.wx[c] = a / S ** 2; this.wy[c] = b / S ** 2; this.wz[c] = d / S ** 2; this.frac[c] = f / S ** 3;
    }
    // rest density: the splat of a full vessel, 8 particles per cell
    for (let k = 0; k < 2 * nz; k++) for (let j = 0; j < 2 * ny; j++) for (let i = 0; i < 2 * nx; i++) {
      const x = (i + 0.5) / 2, y = (j + 0.5) / 2, z = (k + 0.5) / 2;
      if (at(x, y, z)) this.splatOne(this.rho0, x, y, z);
    }
  }

  private splatOne(a: Float32Array, gx: number, gy: number, gz: number) {
    const x = gx - 0.5, y = gy - 0.5, z = gz - 0.5;
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), tx = x - i, ty = y - j, tz = z - k;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = c >> 2;
      a[i + di + this.nx * (j + dj + this.ny * (k + dk))]! += (di ? tx : 1 - tx) * (dj ? ty : 1 - ty) * (dk ? tz : 1 - tz);
    }
  }

  /** Fixed probe points (world xyz). Weights are pre-divided by the rest density, so a full vessel reads exactly 1 even at the wall. */
  makeProbe(pts: ArrayLike<number>): Probe {
    const n = pts.length / 3, idx = new Int32Array(8 * n), w = new Float32Array(8 * n);
    const cl = (v: number, hi: number) => Math.max(0, Math.min(hi - 1.001, v));
    for (let p = 0; p < n; p++) {
      const x = cl((pts[3 * p]! - this.ox) / this.h - 0.5, this.nx), y = cl((pts[3 * p + 1]! - this.oy) / this.h - 0.5, this.ny);
      const z = cl((pts[3 * p + 2]! - this.oz) / this.h - 0.5, this.nz);
      const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), tx = x - i, ty = y - j, tz = z - k;
      let sum = 0;
      for (let c = 0; c < 8; c++) {
        const di = c & 1, dj = (c >> 1) & 1, dk = c >> 2, o = i + di + this.nx * (j + dj + this.ny * (k + dk));
        const ww = (di ? tx : 1 - tx) * (dj ? ty : 1 - ty) * (dk ? tz : 1 - tz);
        idx[8 * p + c] = o; w[8 * p + c] = ww;
        sum += ww * this.rho0[o]!;
      }
      for (let c = 0; c < 8; c++) w[8 * p + c]! *= sum > 1e-3 ? 1 / sum : 0;
    }
    return { idx, w };
  }
  read(a: Float32Array, pr: Probe, p: number): number {
    const o = 8 * p, { idx, w } = pr;
    return a[idx[o]!]! * w[o]! + a[idx[o + 1]!]! * w[o + 1]! + a[idx[o + 2]!]! * w[o + 2]! + a[idx[o + 3]!]! * w[o + 3]!
      + a[idx[o + 4]!]! * w[o + 4]! + a[idx[o + 5]!]! * w[o + 5]! + a[idx[o + 6]!]! * w[o + 6]! + a[idx[o + 7]!]! * w[o + 7]!;
  }

  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, foam: number): boolean {
    if (this.n >= this.max) return false;
    const p = this.n++;
    this.px[p] = x; this.py[p] = y; this.pz[p] = z; this.vx[p] = vx; this.vy[p] = vy; this.vz[p] = vz; this.foam[p] = foam;
    this.collide(p);
    return true;
  }
  remove(p: number): void {
    const l = --this.n;
    for (const a of [this.px, this.py, this.pz, this.vx, this.vy, this.vz, this.foam]) a[p] = a[l]!;
  }

  /** Volume of the space the liquid visibly occupies (cells at least half full count by how full they are). */
  occupiedVolume(): number {
    let s = 0;
    for (let c = 0; c < this.rho.length; c++) {
      if (this.frac[c]! > 0) s += this.frac[c]! * Math.max(0, Math.min(1, 2 * (this.rho[c]! / this.rho0[c]!) - 0.5));
    }
    return s * this.h ** 3;
  }

  /**
   * One step. (ax, ay, az): body acceleration. swirl: angular acceleration around the axis.
   * cling: acceleration of loose liquid (stream, splashes) towards the glass. flip: 0 = PIC (syrup) … 1 = FLIP (water).
   */
  step(dt: number, ax: number, ay: number, az: number, swirl: number, cling: number, flip: number, drag: number): void {
    this.splat();
    this.u0.set(this.u); this.v0.set(this.v); this.w0.set(this.w);
    this.markCells();
    const { u, v, w, mu, mv, mw } = this, N = u.length, keep = Math.exp(-drag * dt);
    for (let c = 0; c < N; c++) {
      if (mu[c]! > 0) u[c] = (u[c]! + ax * dt) * keep;
      if (mv[c]! > 0) v[c] = (v[c]! + ay * dt) * keep;
      if (mw[c]! > 0) w[c] = (w[c]! + az * dt) * keep;
    }
    this.project(dt);
    this.gather(dt, swirl, cling, flip);
  }

  private splat() {
    const { nx, ny, h, n, px, py, pz, rho, foamRho, foam } = this, nxy = nx * ny, inv = 1 / h;
    this.splatFace(this.u, this.mu, this.vx, 0, 0.5, 0.5);
    this.splatFace(this.v, this.mv, this.vy, 0.5, 0, 0.5);
    this.splatFace(this.w, this.mw, this.vz, 0.5, 0.5, 0);
    rho.fill(0); foamRho.fill(0);
    for (let p = 0; p < n; p++) {
      const x = (px[p]! - this.ox) * inv - 0.5, y = (py[p]! - this.oy) * inv - 0.5, z = (pz[p]! - this.oz) * inv - 0.5;
      const i = x | 0, j = y | 0, k = z | 0, tx = x - i, ty = y - j, tz = z - k, sx = 1 - tx, sy = 1 - ty, sz = 1 - tz;
      const o = i + nx * j + nxy * k, f = foam[p]!;
      const a = sx * sy * sz, b = tx * sy * sz, c = sx * ty * sz, d = tx * ty * sz, e = sx * sy * tz, g = tx * sy * tz, q = sx * ty * tz, r = tx * ty * tz;
      rho[o]! += a; rho[o + 1]! += b; rho[o + nx]! += c; rho[o + nx + 1]! += d;
      rho[o + nxy]! += e; rho[o + nxy + 1]! += g; rho[o + nxy + nx]! += q; rho[o + nxy + nx + 1]! += r;
      if (f > 0.01) {
        foamRho[o]! += a * f; foamRho[o + 1]! += b * f; foamRho[o + nx]! += c * f; foamRho[o + nx + 1]! += d * f;
        foamRho[o + nxy]! += e * f; foamRho[o + nxy + 1]! += g * f; foamRho[o + nxy + nx]! += q * f; foamRho[o + nxy + nx + 1]! += r * f;
      }
    }
  }

  private splatFace(a: Float32Array, m: Float32Array, vel: Float32Array, dx: number, dy: number, dz: number) {
    const { nx, n, px, py, pz } = this, nxy = nx * this.ny, inv = 1 / this.h;
    const ox = this.ox * inv + dx, oy = this.oy * inv + dy, oz = this.oz * inv + dz;
    a.fill(0); m.fill(0);
    for (let p = 0; p < n; p++) {
      const x = px[p]! * inv - ox, y = py[p]! * inv - oy, z = pz[p]! * inv - oz;
      const i = x | 0, j = y | 0, k = z | 0, tx = x - i, ty = y - j, tz = z - k, sx = 1 - tx, sy = 1 - ty, sz = 1 - tz;
      const o = i + nx * j + nxy * k, s = vel[p]!;
      let t = sx * sy * sz; m[o]! += t; a[o]! += t * s;
      t = tx * sy * sz; m[o + 1]! += t; a[o + 1]! += t * s;
      t = sx * ty * sz; m[o + nx]! += t; a[o + nx]! += t * s;
      t = tx * ty * sz; m[o + nx + 1]! += t; a[o + nx + 1]! += t * s;
      t = sx * sy * tz; m[o + nxy]! += t; a[o + nxy]! += t * s;
      t = tx * sy * tz; m[o + nxy + 1]! += t; a[o + nxy + 1]! += t * s;
      t = sx * ty * tz; m[o + nxy + nx]! += t; a[o + nxy + nx]! += t * s;
      t = tx * ty * tz; m[o + nxy + nx + 1]! += t; a[o + nxy + nx + 1]! += t * s;
    }
    for (let c = 0; c < a.length; c++) if (m[c]! > 0) a[c]! /= m[c]!;
  }

  /** Liquid cells = cells that hold a particle. Afterwards mu/mv/mw are 1 on faces the solver controls, 0 elsewhere. */
  private markCells() {
    const { nx, n, px, py, pz, slot, cells, wx, wy, wz, mu, mv, mw } = this, nxy = nx * this.ny, inv = 1 / this.h;
    for (let c = 0; c < this.nc; c++) slot[cells[c]!] = -1;
    let nc = 0;
    for (let p = 0; p < n; p++) {
      const o = (((px[p]! - this.ox) * inv) | 0) + nx * (((py[p]! - this.oy) * inv) | 0) + nxy * (((pz[p]! - this.oz) * inv) | 0);
      if (slot[o]! < 0) { slot[o] = nc; cells[nc++] = o; }
    }
    // grid order: better cache use in the solver
    const sorted = cells.subarray(0, nc).sort();
    for (let c = 0; c < nc; c++) slot[sorted[c]!] = c;
    this.nc = nc;
    mu.fill(0); mv.fill(0); mw.fill(0);
    for (let c = 0; c < nc; c++) {
      const o = cells[c]!;
      if (wx[o]! > 0) mu[o] = 1;
      if (wx[o + 1]! > 0) mu[o + 1] = 1;
      if (wy[o]! > 0) mv[o] = 1;
      if (wy[o + nx]! > 0) mv[o + nx] = 1;
      if (wz[o]! > 0) mw[o] = 1;
      if (wz[o + nxy]! > 0) mw[o + nxy] = 1;
    }
  }

  private project(dt: number) {
    const { nx, nc, cells, slot, wx, wy, wz, u, v, w, diag, rhs, q, dir, ad, nb, nw, frac, rho, rho0, press, h } = this, nxy = nx * this.ny;
    const face = [-1, 1, -nx, nx, -nxy, nxy];
    const area = [wx, wx, wy, wy, wz, wz], areaAt = [0, 1, 0, nx, 0, nxy];
    const gain = Math.min(0.8, DRIFT_GAIN * dt * 60);
    let bb = 0;
    for (let c = 0; c < nc; c++) {
      const o = cells[c]!;
      let d = 0, inner = true;
      for (let f = 0; f < 6; f++) {
        const a = area[f]![o + areaAt[f]!]!;
        const s = a > 0 ? slot[o + face[f]!]! : -1;
        d += a;
        if (a > 0 && s < 0) inner = false;
        nb[6 * c + f] = s < 0 ? nc : s;
        nw[6 * c + f] = s < 0 ? 0 : a;
      }
      const div = wx[o + 1]! * u[o + 1]! - wx[o]! * u[o]! + wy[o + nx]! * v[o + nx]! - wy[o]! * v[o]! + wz[o + nxy]! * w[o + nxy]! - wz[o]! * w[o]!;
      // crowded cells expand, thinned-out cells inside the liquid contract: keeps the volume
      const over = rho[o]! / (REST * Math.max(rho0[o]!, 0.5)) - 1;
      const src = over > 0 ? Math.min(over, 2) : inner ? Math.max(over, -0.4) : 0;
      diag[c] = d > 1e-4 ? d : 1;
      rhs[c] = d > 1e-4 ? -div + (gain * src * h * frac[o]!) / dt : 0;
      bb += rhs[c]! ** 2 / diag[c]!;
      q[c] = d > 1e-4 ? press[o]! : 0; // warm start
    }
    q[nc] = 0; dir[nc] = 0;
    // Jacobi-preconditioned conjugate gradients; rhs becomes the residual
    let rz = 0;
    for (let c = 0; c < nc; c++) {
      const m = 6 * c;
      rhs[c]! -= diag[c]! * q[c]! - (nw[m]! * q[nb[m]!]! + nw[m + 1]! * q[nb[m + 1]!]! + nw[m + 2]! * q[nb[m + 2]!]!
        + nw[m + 3]! * q[nb[m + 3]!]! + nw[m + 4]! * q[nb[m + 4]!]! + nw[m + 5]! * q[nb[m + 5]!]!);
      const z = rhs[c]! / diag[c]!;
      dir[c] = z; rz += z * rhs[c]!;
    }
    const tol = Math.max(1e-4 * bb, 1e-9 * nc);
    let it = 0;
    for (; it < 60 && rz > tol; it++) {
      let dAd = 0;
      for (let c = 0; c < nc; c++) {
        const m = 6 * c;
        const a = diag[c]! * dir[c]! - (nw[m]! * dir[nb[m]!]! + nw[m + 1]! * dir[nb[m + 1]!]! + nw[m + 2]! * dir[nb[m + 2]!]!
          + nw[m + 3]! * dir[nb[m + 3]!]! + nw[m + 4]! * dir[nb[m + 4]!]! + nw[m + 5]! * dir[nb[m + 5]!]!);
        ad[c] = a; dAd += a * dir[c]!;
      }
      if (!(dAd > 0)) break;
      const alpha = rz / dAd;
      let rz2 = 0;
      for (let c = 0; c < nc; c++) {
        q[c]! += alpha * dir[c]!;
        const r = (rhs[c]! -= alpha * ad[c]!);
        rz2 += (r * r) / diag[c]!;
      }
      const beta = rz2 / rz;
      rz = rz2;
      for (let c = 0; c < nc; c++) dir[c] = rhs[c]! / diag[c]! + beta * dir[c]!;
    }
    this.iterations = it;
    press.fill(0);
    for (let c = 0; c < nc; c++) {
      const o = cells[c]!, p = q[c]!;
      press[o] = p;
      u[o]! -= p; u[o + 1]! += p; v[o]! -= p; v[o + nx]! += p; w[o]! -= p; w[o + nxy]! += p;
    }
  }

  private gather(dt: number, swirl: number, cling: number, flip: number) {
    const { nx, n, px, py, pz, vx, vy, vz, foam, hull, rho, rho0, cu, cv, cw } = this, inv = 1 / this.h, nxy = nx * this.ny;
    this.gatherFace(this.u, this.u0, this.mu, vx, cu, flip, 0, 0.5, 0.5);
    this.gatherFace(this.v, this.v0, this.mv, vy, cv, flip, 0.5, 0, 0.5);
    this.gatherFace(this.w, this.w0, this.mw, vz, cw, flip, 0.5, 0.5, 0);
    const fade = Math.exp(-dt / FOAM_LIFE), k0 = cling / 0.6;
    for (let p = 0; p < n; p++) {
      const o = (((px[p]! - this.ox) * inv) | 0) + nx * (((py[p]! - this.oy) * inv) | 0) + nxy * (((pz[p]! - this.oz) * inv) | 0);
      const full = rho[o]! / Math.max(rho0[o]!, 0.5);
      const rx = px[p]! - hull.ax - hull.bx * pz[p]!, ry = py[p]! - hull.ay - hull.by * pz[p]!;
      let a = vx[p]! - swirl * ry * dt, b = vy[p]! + swirl * rx * dt, c = vz[p]!;
      if (full < 0.6) {
        const k = (k0 * dt * (0.6 - full)) / (Math.sqrt(rx * rx + ry * ry) + 1e-6);
        a += k * rx; b += k * ry;
      }
      const sp2 = a * a + b * b + c * c;
      if (sp2 > MAX_SPEED * MAX_SPEED) { const l = MAX_SPEED / Math.sqrt(sp2); a *= l; b *= l; c *= l; }
      vx[p] = a; vy[p] = b; vz[p] = c;
      // foam is whipped up where the surface moves fast
      let f = foam[p]! * fade;
      if (full < 0.8 && sp2 > 2) f += Math.min(1, (sp2 - 2) * 0.4) * (0.8 - full) * 6 * dt;
      foam[p] = f > 1 ? 1 : f;
      // loose drops fly on their own velocity, the bulk follows the (divergence-free) grid
      if (full < 0.3) { px[p]! += dt * a; py[p]! += dt * b; pz[p]! += dt * c; }
      else { px[p]! += dt * cu[p]!; py[p]! += dt * cv[p]!; pz[p]! += dt * cw[p]!; }
      this.collide(p);
    }
  }

  /** Grid to particles for one component, using only the faces the solver controls: grid velocity into `pic`, PIC/FLIP blend into `vel`. */
  private gatherFace(a: Float32Array, a0: Float32Array, m: Float32Array, vel: Float32Array, pic: Float32Array, flip: number, dx: number, dy: number, dz: number) {
    const { nx, n, px, py, pz } = this, nxy = nx * this.ny, inv = 1 / this.h;
    const ox = this.ox * inv + dx, oy = this.oy * inv + dy, oz = this.oz * inv + dz;
    for (let p = 0; p < n; p++) {
      const x = px[p]! * inv - ox, y = py[p]! * inv - oy, z = pz[p]! * inv - oz;
      const i = x | 0, j = y | 0, k = z | 0, tx = x - i, ty = y - j, tz = z - k, sx = 1 - tx, sy = 1 - ty, sz = 1 - tz;
      const o = i + nx * j + nxy * k;
      const w0 = sx * sy * sz * m[o]!, w1 = tx * sy * sz * m[o + 1]!, w2 = sx * ty * sz * m[o + nx]!, w3 = tx * ty * sz * m[o + nx + 1]!;
      const w4 = sx * sy * tz * m[o + nxy]!, w5 = tx * sy * tz * m[o + nxy + 1]!, w6 = sx * ty * tz * m[o + nxy + nx]!, w7 = tx * ty * tz * m[o + nxy + nx + 1]!;
      const s = w0 + w1 + w2 + w3 + w4 + w5 + w6 + w7;
      if (s < 1e-5) { pic[p] = vel[p]!; continue; }
      const now = (w0 * a[o]! + w1 * a[o + 1]! + w2 * a[o + nx]! + w3 * a[o + nx + 1]! + w4 * a[o + nxy]! + w5 * a[o + nxy + 1]! + w6 * a[o + nxy + nx]! + w7 * a[o + nxy + nx + 1]!) / s;
      const old = (w0 * a0[o]! + w1 * a0[o + 1]! + w2 * a0[o + nx]! + w3 * a0[o + nx + 1]! + w4 * a0[o + nxy]! + w5 * a0[o + nxy + 1]! + w6 * a0[o + nxy + nx]! + w7 * a0[o + nxy + nx + 1]!) / s;
      pic[p] = now;
      vel[p] = now + flip * (vel[p]! - old);
    }
  }

  /** Keep a particle inside the glass; it slides along the wall. */
  private collide(p: number) {
    const { px, py, pz, vx, vy, vz, hull } = this, m = 0.12 * this.h;
    let z = pz[p]!;
    if (!(z > hull.z0 + m)) { z = hull.z0 + m; if (!(vz[p]! > 0)) vz[p] = 0; }
    else if (z > hull.z1 - m) { z = hull.z1 - m; if (vz[p]! > 0) vz[p] = 0; }
    let R = hull.radius(z) - m;
    let dx = px[p]! - hull.cx(z), dy = py[p]! - hull.cy(z);
    const r = Math.sqrt(dx * dx + dy * dy);
    if (r > R) {
      const s = hull.slope(z), l = 1 / Math.sqrt(1 + s * s), ex = dx / r, ey = dy / r;
      const vn = (vx[p]! * ex + vy[p]! * ey - vz[p]! * s) * l;
      if (vn > 0) { vx[p]! -= vn * ex * l; vy[p]! -= vn * ey * l; vz[p]! += vn * s * l; }
      z = Math.max(hull.z0 + m, Math.min(hull.z1 - m, z + (r - R) * s * l * l)); // along the wall normal
      R = Math.min(hull.radius(z) - m, r);
      dx = ex * R; dy = ey * R;
      px[p] = hull.cx(z) + dx; py[p] = hull.cy(z) + dy;
    }
    pz[p] = z;
  }
}

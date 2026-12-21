// OWNER: T05a. Stam-style stable fluids on a collocated (cell-centred) 3D grid. z is up. Units: metres, seconds.

/** Scalar field nx*ny*nz, index = i + nx*(j + ny*k). */
export class Field3 {
  readonly data: Float32Array;
  constructor(readonly nx: number, readonly ny: number, readonly nz: number) { throw new Error("TODO(T05a)"); }
  idx(i: number, j: number, k: number): number { throw new Error("TODO(T05a)"); }
  /** Trilinear sample at continuous grid coords (cell centres at integer+0.5... choose and document), clamped to the domain. */
  sample(x: number, y: number, z: number): number { throw new Error("TODO(T05a)"); }
  fill(v: number): void { throw new Error("TODO(T05a)"); }
}

export interface FluidOptions { nx: number; ny: number; nz: number; cellSize: number; pressureIterations?: number }

/**
 * Building blocks; the scene chooses the order each step. Typical step:
 *   (scene adds forces/sources into u,v,w and scalars)
 *   addVorticityConfinement(eps, dt) → project() → advectVelocity(dt) → project() → advect(each scalar, dt)
 * Boundaries: solid floor (except where the scene injects inflow), open (zero-gradient) top and sides.
 */
export class FluidSolver {
  readonly u!: Field3; readonly v!: Field3; readonly w!: Field3;
  constructor(readonly opts: FluidOptions) { throw new Error("TODO(T05a)"); }
  /** Create (or get) a named advected scalar. */
  scalar(name: string): Field3 { throw new Error("TODO(T05a)"); }
  advectVelocity(dt: number): void { throw new Error("TODO(T05a)"); }
  /** Semi-Lagrangian advection of a scalar by the current velocity. */
  advect(f: Field3, dt: number): void { throw new Error("TODO(T05a)"); }
  addVorticityConfinement(eps: number, dt: number): void { throw new Error("TODO(T05a)"); }
  /** Make velocity divergence-free (Jacobi). */
  project(): void { throw new Error("TODO(T05a)"); }
  /** Map a tree-space point (GIFT coords) to continuous grid coords, given the domain bounds set via setDomain. */
  setDomain(min: [number, number, number], max: [number, number, number]): void { throw new Error("TODO(T05a)"); }
  worldToGrid(x: number, y: number, z: number): [number, number, number] { throw new Error("TODO(T05a)"); }
}

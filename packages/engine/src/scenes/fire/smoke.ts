// OWNER: T05a. Debug scene that proves the fluid solver: buoyant hot smoke from a burner at the base, shown as grey/orange.
import type { SceneDef } from "../../types.ts";
import { FluidSolver } from "../../sim/fluid3d.ts";

const NX = 24, NY = 24, NZ = 48;

export const smokeScene: SceneDef = {
  id: "smoke", name: "Smoke (solver test)",
  description: "Buoyant hot smoke from a burner at the base; exercises the fluid solver.",
  params: [
    { key: "inflow", label: "Inflow", type: "number", min: 0, max: 2, step: 0.05, default: 0.6, unit: "m/s" },
    { key: "buoyancy", label: "Buoyancy", type: "number", min: 0, max: 20, step: 0.5, default: 6 },
    { key: "vorticity", label: "Vorticity", type: "number", min: 0, max: 1, step: 0.05, default: 0.3 },
    { key: "wind", label: "Wind (x)", type: "number", min: -2, max: 2, step: 0.1, default: 0, unit: "m/s" },
  ],
  create(ctx) {
    const { min, max } = ctx.bounds;
    const pad = 0.1;
    const ex = (max[0] - min[0]) * (1 + 2 * pad), ey = (max[1] - min[1]) * (1 + 2 * pad), ez = (max[2] - min[2]) * (1 + 2 * pad);
    const cellSize = Math.max(ex / NX, ey / NY, ez / NZ, 1e-3);
    const fluid = new FluidSolver({ nx: NX, ny: NY, nz: NZ, cellSize, pressureIterations: 20 });
    const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
    const dmin: [number, number, number] = [cx - NX * cellSize / 2, cy - NY * cellSize / 2, min[2] - (max[2] - min[2]) * pad];
    fluid.setDomain(dmin, [dmin[0] + NX * cellSize, dmin[1] + NY * cellSize, dmin[2] + NZ * cellSize]);
    const temp = fluid.scalar("temperature");
    const dens = fluid.scalar("density");
    const radius = 0.15 * Math.max(ex, ey) / 2 + cellSize;

    return {
      step(dt, params) {
        const inflow = params.inflow as number, buoy = params.buoyancy as number;
        const vort = params.vorticity as number, wind = params.wind as number;
        const u = fluid.u.data, w = fluid.w.data, T = temp.data, D = dens.data;
        const r2 = radius * radius;
        let n = 0;
        for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++, n++) {
          if (k < 2) {
            const dx = (i + 0.5 - NX / 2) * cellSize, dy = (j + 0.5 - NY / 2) * cellSize;
            if (dx * dx + dy * dy < r2) { w[n] = inflow; T[n] = 1; D[n] = 1; }
          }
          w[n] = w[n]! + dt * buoy * T[n]!;
          u[n] = u[n]! + dt * (wind - u[n]!);
        }
        fluid.addVorticityConfinement(vort * 3, dt);
        fluid.project();
        fluid.advectVelocity(dt);
        fluid.project();
        fluid.advect(temp, dt);
        fluid.advect(dens, dt);
        const kt = Math.exp(-0.8 * dt), kd = Math.exp(-0.3 * dt);
        for (let m = 0; m < T.length; m++) { T[m] = T[m]! * kt; D[m] = D[m]! * kd; }
      },
      sample(out) {
        const p = ctx.positions;
        for (let l = 0; l < ctx.count; l++) {
          const [gx, gy, gz] = fluid.worldToGrid(p[3 * l]!, p[3 * l + 1]!, p[3 * l + 2]!);
          const d = Math.min(dens.sample(gx, gy, gz), 1);
          const t = Math.min(Math.max(temp.sample(gx, gy, gz), 0), 1);
          const g = 0.15 * d;
          out[3 * l] = g + 1.2 * d * t;
          out[3 * l + 1] = g + 0.45 * d * t;
          out[3 * l + 2] = g + 0.05 * d * t;
        }
      },
    };
  },
};

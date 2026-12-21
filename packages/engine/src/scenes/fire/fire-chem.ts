// OWNER: T05c. Per-cell combustion chemistry for the fire scene (see docs/fire-simulation.md, layer 2).
// Units: oxygen is normalised so ambient air = 1; fuel is measured in "stoichiometric oxygen units", so 1 unit of
// fuel consumes exactly 1 unit of oxygen. Temperatures in kelvin.

export const T_AMBIENT = 300;
export const T_MAX = 2400;

export interface ChemParams {
  ignition: number; // K, no reaction below this
  rate: number; // pre-exponential factor, 1/s at T_REF
  heat: number; // K of temperature rise per unit fuel burnt (adiabatic rise at stoichiometry)
  cooling: number; // radiative cooling scale
  mixing: number; // 1/s: relaxation of O2 to ambient and of T to ambient (turbulent mixing / entrainment)
  sootYield: number; // 1/s soot formation rate in hot, fuel-rich gas
  sootBurn: number; // 1/s soot oxidation rate (at T_REF, ample O2)
}

const T_REF = 1500;
const EA = 6000; // activation temperature Ea/R, K
const REF_ARR = Math.exp(-EA / T_REF);

const smooth = (a: number, b: number, x: number) => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};

/**
 * Advance every cell's chemistry by dt. `omega` receives the reaction rate (fuel burnt per second) for the
 * chemiluminescence term. Nothing here looks at phi: lean/rich behaviour follows from the fuel/oxygen fields.
 */
export function reactCells(
  fuel: Float32Array, oxy: Float32Array, temp: Float32Array, soot: Float32Array, omega: Float32Array,
  dt: number, p: ChemParams,
): void {
  const mixO = 1 - Math.exp(-p.mixing * dt);
  const mixT = 1 - Math.exp(-0.15 * p.mixing * dt);
  const inv = 1 / dt;
  for (let n = 0; n < fuel.length; n++) {
    let F = fuel[n]!, O = oxy[n]!, T = temp[n]!, S = soot[n]!;
    // Turbulent mixing: oxygen is re-supplied from the surrounding air, heat is lost to it.
    O += (1 - O) * mixO;
    T -= (T - T_AMBIENT) * mixT;
    let w = 0;
    if (T > p.ignition && F > 1e-4 && O > 1e-4) {
      const arr = Math.exp(-EA / T) / REF_ARR;
      let burnt = p.rate * arr * F * O * dt;
      const lim = Math.min(F, O);
      if (burnt > lim) burnt = lim;
      F -= burnt; O -= burnt; T += p.heat * burnt;
      w = burnt * inv;
    }
    // Soot forms where the gas is fuel-rich and hot; it burns away where it meets oxygen at high T.
    if (F > 1e-4) {
      const rich = smooth(0.5, 0.9, F / (F + O + 1e-4));
      const hot = smooth(900, 1400, T);
      const s = Math.min(F * 0.5, p.sootYield * F * rich * hot * dt);
      F -= s; S += s;
    }
    if (S > 1e-5 && T > 1200) {
      const b = Math.min(S, p.sootBurn * S * O * smooth(1200, 1800, T) * dt);
      S -= b; O -= 0.3 * b; if (O < 0) O = 0;
    }
    // Radiative cooling ~ T^4 (soot radiates far better than clear gas).
    const r = T / T_REF;
    T -= p.cooling * 500 * (0.3 + 3 * Math.min(S, 1)) * r * r * r * r * dt;
    if (T < T_AMBIENT) T = T_AMBIENT; else if (T > T_MAX) T = T_MAX;
    fuel[n] = F; oxy[n] = O; temp[n] = T; soot[n] = S; omega[n] = w;
  }
}

# Flagship scene: physically-inspired fire

Target: a live fire filling the tree volume, with runtime controls such as **fuel/oxygen ratio**, **air flow**, **wind** and **turbulence**. Colours should emerge from the physics (blue lean flame ↔ yellow sooty flame) rather than from hand-picked palettes.

Main graphics reference: Nguyen, Fedkiw & Jensen, *Physically Based Modeling and Animation of Fire* (SIGGRAPH 2002). Fluid solver reference: Jos Stam, *Stable Fluids* (SIGGRAPH 1999), and his *Real-Time Fluid Dynamics for Games* (2003).

## Layer 1: the fluid

An Eulerian grid over the tree's bounding box (start with ~32×32×64).

- **Velocity field** `u`, advected semi-Lagrangian (unconditionally stable, so large dt is fine).
- **Pressure projection**, so the flow is incompressible. Use Jacobi iterations (~20–40) or multigrid.
- **Buoyancy**: an upward force ∝ (T − T_ambient).
- **Vorticity confinement** re-injects the small vortices that numerical diffusion kills on a coarse grid. This is the **turbulence** knob (ε). Curl-noise injection can be added on top.
- **Boundaries**: a burner inflow at the base, where the inflow velocity is the **air flow** knob. Wind is a lateral body force or inflow on one side. Use open (outflow) boundaries at the top and sides.

## Layer 2: combustion (simplified but honest)

Advected scalars: fuel mass fraction `Y_F`, oxygen `Y_O`, temperature `T`, soot density `S`. Optionally use a mixture-fraction formulation instead.

- One-step global reaction, e.g. CH₄ + 2 O₂ → CO₂ + 2 H₂O.
- Arrhenius-type rate: `ω = A · Y_F · Y_O · exp(−Ea / (R·T))`, active only above an ignition temperature.
- Consumption in the stoichiometric mass ratio (≈ 4 kg O₂ per kg CH₄). Heat release `Q·ω` raises T.
- Cooling: radiative loss ∝ T⁴ plus mixing with ambient air.
- **Equivalence ratio φ** of the burner inflow is the **fuel/oxygen** knob:
  - φ < 1, lean premixed: fast, compact burning near the nozzle, little soot. Bunsen-burner look.
  - φ ≫ 1, or pure-fuel inflow (a diffusion flame, with oxygen from the ambient air): a long flame with lots of soot. Candle or campfire look.
- Soot model: a production term where the mix is rich and hot, and an oxidation term where soot meets O₂ at high T.

The Bunsen↔candle transition should **emerge** from these rules, not be scripted.

## Layer 3: light emission

Two physically distinct sources, summed in linear RGB:

1. **Soot blackbody.** Planck's law at T, integrated against the CIE 1931 colour matching functions, gives XYZ and then linear RGB. Precompute a LUT over roughly 500–3000 K. Intensity ∝ soot density. This gives deep red (~1000 K), orange, and yellow-white (2000 K+).
2. **Chemiluminescence** in the reaction zone: CH* (~431 nm) and C₂* Swan bands (~516 nm) give a blue/blue-green emission ∝ reaction rate ω, independent of T.

Each LED displays the **local emission** at its position. LEDs are point sources inside the volume and the viewer is outside, so line-of-sight integration isn't meaningful. A small spatial blur or glow is optional.

## Layer 4: to the LEDs

Handled by the shared output stage ([scenes-and-rendering.md](scenes-and-rendering.md)): exposure/tone mapping, the LED primaries matrix, no double gamma, and temporal dithering for dim embers.

## Honest scale note

5 cm voxels cannot resolve real flame fronts, which are sub-millimetre. This is effectively a ~2 m bonfire rendered at tree scale. The equations are right, but the coefficients (A, Ea, Q, buoyancy, cooling) must be **tuned by eye** to look right at this scale. Expose them as advanced parameters.

## Performance budget

65k cells × ~30 pressure iterations × 60 steps/s is ~100–200 M cell-updates/s. That is fine for multi-threaded Rust on a modern CPU and comfortable on any GPU. Run it as WGSL compute via `wgpu` so it also runs in the browser for preview.

## Parameters (initial schema)

| Param | Range (indicative) | Meaning |
|---|---|---|
| `phi` | 0.5 – 4.0 | equivalence ratio at the burner |
| `inflow_speed` | 0 – 2 m/s | air/fuel flow from the burner |
| `wind` | vec2, 0 – 3 m/s | lateral wind |
| `turbulence` | 0 – 1 | vorticity confinement strength (+ noise) |
| `buoyancy` | advanced | buoyancy coefficient |
| `cooling` | advanced | radiative/mixing cooling rate |
| `exposure` | auto / manual | tone-mapping exposure |

## Interactive hooks

- **Blow into the phone mic** (Web Audio RMS level) to send a wind gust.
- **Tap the 3D preview** to drop an ember or heat source, or to add a fuel puff at that point.
- **Tilt the phone** to change the direction of "up" for buoyancy (the flame leans).

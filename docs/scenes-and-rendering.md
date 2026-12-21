# Scenes and rendering

## Core idea: simulate a world, sample it at the LEDs

Don't write animations as "compute a colour for LED i". Instead, a **scene** maintains some state that lives in 3D space, independent of the LEDs:

- a **regular voxel grid** over the tree's bounding box (e.g. 32×32×64) for fluids, reaction–diffusion and similar;
- a **particle system** (snow, sparks, boids);
- an analytic field / SDF (rotating shapes, planes, noise);
- the **LED neighbour graph** (k-nearest neighbours of the real LED positions) for physics that travels along the actual branches.

Each output frame, the engine **samples** the scene at the ~500 LED positions (trilinear interpolation on grids, kernels for particles) to get colours.

Benefits:

- Most real-time graphics and simulation literature (built for grids) applies directly.
- Scenes are tree-agnostic. A new calibration just means new sample points.
- Grid resolution rule of thumb: voxel size ≈ half the typical spacing between neighbouring LEDs. Finer is invisible.

A pure procedural `f(x, y, z, t) → colour` pattern is just the trivial case: a stateless scene whose `sample` evaluates a function. The Pixelblaze `render3D(index, x, y, z)` model is a good reference and a big source of portable 3D patterns.

## Scene interface (sketch)

```rust
trait Scene {
    /// Declarative parameter schema; the portal generates UI from it.
    fn params(&self) -> ParamSchema;           // name, type, range, unit, default, smoothing
    /// Advance the simulation by a fixed dt.
    fn step(&mut self, dt: f32, params: &Params, inputs: &Inputs);
    /// Evaluate the scene at LED positions. Output is LINEAR RGB, may be HDR (> 1.0).
    fn sample(&self, leds: &[Vec3], out: &mut [LinearRgb]);
}
```

- `Inputs` carries interactive events: touches/raycast hits in tree space, phone tilt (gravity vector), mic level, per-user cursors for multiplayer, and so on.
- Parameters are **smoothed** inside the engine, so slider changes never cause discontinuities.
- Preferred implementation: WGSL compute shaders via `wgpu`, so the identical code runs on the server (native) and in the browser (WebGPU) for preview and development. A CPU path (Rust + rayon, also compilable to WASM) is acceptable for simple scenes.
- Baked playback (CSV frames, e.g. the GIFT/Harvard format: one row per frame of `R_0,G_0,B_0,…`) is just another scene type, `CsvPlayback`. This is nice for compatibility with community animations. It is not the main path.

## Shared output stage

All scenes go through the same pipeline before DDP:

1. **Exposure + tone mapping.** Physical scenes produce HDR radiance. Use a fixed or auto exposure, then Reinhard/ACES-style compression.
2. **LED colour correction.** WS2812B primaries are not sRGB. Apply a 3×3 matrix and white balance, tuned by eye.
3. **No double gamma.** WS2812B PWM is linear in emitted light. Linear-light scene output maps almost directly to PWM. Only apply a gamma/transfer curve for content authored in sRGB, such as hand-picked palette colours. Keep the engine linear.
4. **Global brightness and current limiting.** Cap the total current estimate, or rely on WLED's limiter.
5. **Temporal dithering.** At 8 bits, dark gradients (embers!) band visibly. Dither on the server side at the output frame rate.
6. **Quantise to 8-bit** and send via DDP.

## Preview

The server sends the final per-LED colours (and optionally a 2D slice of a scene's field for debugging) to connected browsers over WebSocket. The portal renders the point cloud with additive glow sprites. In dev mode the browser can instead run the scene itself via WebGPU against a virtual tree.

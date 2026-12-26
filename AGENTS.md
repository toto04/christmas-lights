# AGENTS.md: context for coding agents

Read this first, then [docs/plan.md](docs/plan.md) (the **current sprint plan, which overrides the table below where they differ**), then your task card in [tasks/](tasks/).

## The project in one paragraph

A real Christmas tree is wrapped in WS2812B LED strips driven by an ESP32. The 3D position of each LED is recovered by a calibration flow: the strip shows coded light patterns while a phone camera films the tree from several viewpoints. A server on the home LAN, running in Docker with no resource constraints, owns the "brains". It handles calibration processing, the animation engine (procedural patterns and live physics simulations), a web portal, and Home Assistant integration. It streams frames to the ESP32 over UDP (DDP).

## Owner preferences (important)

- The owner **enjoys complexity for its own sake**. Rust, WebAssembly, WebGPU and real physics are welcome. Do not "simplify away" the interesting parts.
- **Ease of the mapping process** is the top UX priority. Calibration should be a smooth, integrated web flow, not a pile of scripts.
- **Animations should be able to be arbitrarily complex and interactive.** Live simulations with runtime parameters are the core vision, not an afterthought.
- **No Blender.** The owner does not want to learn it for this. Exporting the coordinates so that external tools *could* bake animations is fine as a side feature.
- Home Assistant control is a small but required feature.

## Decisions so far

Some are firm, some are recommendations. Treat the recommendations as the default unless told otherwise.

| Topic | Status | Decision |
|---|---|---|
| LEDs | firm | 800 WS2812B in 4 strands × 200, ESP32-S3 with 4 WLED outputs |
| Where animations are computed | recommended | On the server. The ESP32 is a thin receiver. |
| ESP32 firmware | recommended | Stock **WLED**: DDP receiver, and nothing else: it **never lights the tree by itself**, it goes dark when the stream stops (firm, owner's wish). A custom firmware is a possible later upgrade. |
| Transport | recommended | **DDP** over UDP (port 4048). Always send the latest frame, with no buffering. |
| Calibration capture | recommended | Web page in Safari on iPhone (`getUserMedia`, HTTPS required) with a closed loop to the server. Fallback: upload a native camera video. |
| Calibration math | recommended | Binary/Manchester-coded LED IDs, so correspondences come for free. Then multi-view reconstruction (SfM / bundle adjustment). No phone IMU needed. |
| Scene model | recommended | Simulate on a regular 3D grid (or particles/graph), then **sample at LED positions** |
| Sim implementation | firm (2026 sprint) | TypeScript on CPU, in the shared `@xmas/engine` package. Rust/wgpu is a possible later upgrade. |
| Server stack | firm (2026 sprint) | TypeScript: Bun server, Vite + Three.js web, Bun workspaces. Calibration math in TS, run in the browser. |
| Coordinate convention | recommended | GIFT-like: x and y normalised to [-1, 1], z up from 0 at the base, scaled proportionally |

## Engineering principles

- **One scene engine, two hosts.** Scenes should run both on the server (live, driving the tree) and in the browser (preview against a virtual tree). Design for that from the start.
- **Scenes are declarative about their parameters.** Each scene exposes a parameter schema (name, type, range, unit, default). The portal generates its UI from the schema. There is no per-scene UI code.
- **Fixed-timestep simulation, decoupled output.** The simulation steps at a fixed dt. The output loop samples the latest state at 40–60 fps.
- **Linear-light colour pipeline.** Scenes output linear RGB (possibly HDR). Tone mapping, the LED primaries matrix, white balance, brightness limiting and dithering happen in one shared output stage. See [docs/scenes-and-rendering.md](docs/scenes-and-rendering.md).
- **Everything works without hardware.** A virtual tree (a coordinates file plus the 3D preview) must be enough to develop scenes. Ship a sample coordinates file (e.g. a synthetic cone spiral) for tests.
- **Calibration output is a plain, documented file** (CSV/JSON of LED index → x, y, z, with confidence and an interpolated flag). It is exportable.

## Glossary

- **GIFT**: "Geographic Information For Trees", the coordinate convention from Matt Parker's tree (see prior art).
- **DDP**: Distributed Display Protocol, a lightweight UDP protocol for LED pixel data that WLED supports natively.
- **Scene**: a live animation. A stateful object that steps in time and can be sampled at LED positions.
- **Probe / sampling**: reading a scene's field at the 3D position of each LED.
- **φ (phi)**: equivalence ratio (fuel/oxidiser relative to stoichiometric), a parameter of the fire scene.

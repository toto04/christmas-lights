# Roadmap (suggested)

> Superseded for the 2026 Christmas sprint by [plan.md](plan.md). Kept as the long-term wishlist.

Milestones are ordered so that something visibly works early, and every later piece can be developed against a **virtual tree** without hardware.

## M0: foundations

- Repo layout (e.g. Cargo workspace: `engine/`, `server/`, `web/`, `calibration/`, plus `docs/`).
- Coordinates file format and a **synthetic sample tree** (a cone spiral of ~500 points) for tests.
- 3D preview page: point cloud with per-LED colours from a WebSocket.

## M1: pixels on the tree

- WLED on the ESP32, LEDs wired and powered.
- Server sends DDP frames. Test pattern: index sweep, solid colours.
- Shared output stage: brightness cap, LED colour matrix, dithering.

## M2: procedural scenes + portal

- `Scene` trait, parameter schema → auto-generated UI, live params over WebSocket.
- A handful of procedural scenes (planes, spheres, spirals, noise), running on the synthetic tree.
- Scene selection and presets.

## M3: calibration v1 (simple)

- Binary/Manchester-coded pattern sequence driven by the server.
- Capture from a fixed camera at 4 orthogonal views (web page or uploaded video).
- Decode → orthographic reconstruction → interpolation and outlier fixing → coordinates file.

## M4: calibration v2 (free viewpoint, polished UX)

- HTTPS on the LAN. Closed-loop capture page in Safari, with live detection overlay and coverage hints.
- SfM: pose estimation from correspondences, triangulation, bundle adjustment.
- Optional: decoding/reconstruction in Rust→WASM on the phone.
- Manual touch-up UI (click an LED in 3D → it lights on the real tree).

## M5: simulation engine + fire

- GPU (wgpu/WGSL) grid-simulation infrastructure, running both on the server and in the browser.
- Stable Fluids + combustion + emission → the fire scene with live parameters.
- Interactive inputs: mic gust, tap-to-ignite, tilt.

## M6: Home Assistant

- WLED integration for power and brightness.
- MQTT discovery entities: show on/off, scene select, maybe key parameters.
- Pause streaming when the light is turned off from HA.

## Later / nice to have

- More simulations (liquid, snow accumulation, graph physics, lightning, reaction–diffusion).
- Multiplayer interactions, 3D Snake.
- `CsvPlayback` scene + GIFT export for community compatibility.
- Custom ESP32 firmware with on-device fallback scenes.

## Open questions

- Server language: all-Rust vs. Rust engine + Python calibration?
- GPU availability on the server (if none: lavapipe vs. a CPU-native path)?
- Exact LED count, strip pitch, power supply, number of data outputs.
- HTTPS approach on the LAN: real domain + DNS-01 vs. a private CA on the phone.
- How WLED behaves in realtime mode when switched off from HA (needs testing).
- Exposure control actually available from Safari's `getUserMedia` on current iOS (needs testing).

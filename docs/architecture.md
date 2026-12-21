# Architecture

## Overview

```
 ┌──────────────┐   HTTPS + WebSocket   ┌──────────────────────────────┐   DDP/UDP :4048   ┌──────────────┐
 │ Phone /      │ ◄───────────────────► │ Server (Docker, home LAN)    │ ────────────────► │ ESP32 + WLED │──► WS2812B
 │ browser      │  portal, calibration, │  • web portal + API          │                   │              │
 │ (Safari/iOS) │  live params, preview │  • calibration pipeline      │ ◄──── JSON API ── │              │
 └──────────────┘                       │  • scene engine + DDP sender │                   └──────┬───────┘
                                        │  • MQTT (HA discovery)       │                          │
                                        └──────────────┬───────────────┘                          │
                                                       │ MQTT                                     │ native WLED integration
                                                       ▼                                          ▼
                                                 ┌─────────────────────────────────────────────────────┐
                                                 │ Home Assistant                                      │
                                                 └─────────────────────────────────────────────────────┘
```

## Components

### ESP32 (thin receiver)

Recommended: stock **WLED**.

- It receives realtime pixel data via **DDP** (UDP port 4048). WLED also supports E1.31, Art-Net and its own UDP realtime protocol, but DDP is the lightest.
- When realtime packets stop, WLED falls back to its own effects after a timeout, so the tree never goes dark if the server dies.
- It provides a **native Home Assistant integration** with auto-discovery: on/off, brightness, presets.
- It handles the automatic brightness/current limiter, multiple parallel outputs, and LED type and colour order.
- Its built-in effects are 1D/2D only. All 3D-aware content comes from the server.

Possible later upgrade: a custom firmware (Rust `esp-hal` or C++/FastLED) that stores the coordinates and runs a few 3D scenes on-device as an offline fallback, or plays baked animations from flash. This is not needed for v1.

### Server (Docker container on the LAN)

Owns everything non-trivial:

1. **Web portal + API.** It serves the SPA over **HTTPS**, which is required because iOS Safari only exposes `getUserMedia` in secure contexts. Options: a real domain with Let's Encrypt via DNS-01 challenge behind Caddy or Traefik, or a private CA installed on the phone.
2. **Calibration pipeline.** It drives LED patterns (via DDP or the WLED JSON API), receives frames or video from the phone, decodes the LED IDs and reconstructs 3D positions. See [calibration.md](calibration.md).
3. **Scene engine.** It steps the active scene, samples it at LED coordinates, runs the shared colour/output stage and sends DDP frames. See [scenes-and-rendering.md](scenes-and-rendering.md).
4. **Live control channel.** A WebSocket carries parameter changes and user inputs (touch, tilt, mic level) from browsers, and preview frames (LED colours, optionally field slices for debugging) back to them.
5. **Home Assistant bridge.** It publishes entities via **MQTT discovery**, for example `switch.xmas_show_3d` (streaming on/off) and `select.xmas_animation`, plus maybe a few numbers for key parameters.

Suggested stack (open): Rust (axum + tokio) for the server and scene engine, with scenes as WGSL compute shaders via `wgpu`. Use a GPU if available, otherwise a CPU fallback (lavapipe, or a pure-Rust path with rayon).

### Browser / phone

- **Portal:** choose a scene, tweak its parameters (UI generated from the scene's schema), and see a 3D preview (Three.js or raw WebGPU) of the point cloud with live colours.
- **Calibration flow:** a camera capture page. See [calibration.md](calibration.md).
- **Local preview / dev mode:** the same scene code runs in the browser via WebGPU against a virtual tree. Safari 26 (iOS 26, macOS 26) enables WebGPU by default, including compute shaders.
- **Input sources for interactive scenes:** touch/raycast on the 3D preview, `DeviceOrientation`/`DeviceMotion` (tilt), and the Web Audio microphone level (blow on the fire).

## Data flow and timing

- The simulation steps at a fixed dt (e.g. 1/60 s). The output loop runs at 40–60 fps and always sends the **latest** frame, with no queue, to keep interaction latency low.
- Parameter changes are smoothed over time inside the engine, so sliders never cause discontinuities.
- Bandwidth: 500 LEDs × 3 bytes = 1.5 KB per frame, which is about 4 DDP packets at ~1440 bytes (480 px) each. At 40 fps that is ~60 KB/s, which is trivial for Wi-Fi.
- Wi-Fi jitter is the main risk. Give the ESP32 good signal (external antenna if needed).

## Home Assistant behaviour

- The WLED integration controls power and brightness and provides WLED's own presets.
- The server's MQTT entities control whether the 3D show is streaming and which scene runs.
- **To verify:** how WLED's realtime mode interacts with being switched off from HA. It is probably best for the server to stop streaming when HA turns the light off (watch WLED state via its JSON API or HA), and to resume when it is turned back on.

## Persistence

- Calibration results: versioned coordinates files (keep history, so you can roll back after re-decorating).
- Scene presets: named parameter sets per scene.
- Settings: WLED host, LED count, output stage settings (gamma/matrix/white balance/brightness cap).

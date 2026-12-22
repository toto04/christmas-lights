# Christmas sprint plan (Dec 21 → Dec 25)

This replaces [roadmap.md](roadmap.md) for the 2026 sprint. It's a gimmick: get it working, have fun, skip polish.

## Decisions (made Dec 21)

| Topic | Decision |
|---|---|
| Language | **TypeScript everywhere.** Bun server, shared `@xmas/engine` package (runs on server and in the browser), Vite + Three.js web. No Rust/wgpu this year. |
| Controller | **ESP32-S3** + stock **WLED**, 4 outputs × 200 LEDs (one per strand), 74AHCT125 level shifter (4 channels, one per strand). A C3 only has 2 RMT outputs and one core, so it would need strands chained 2+2 and would stutter more under Wi-Fi load. |
| LEDs | 800 WS2812B = 4 strands × 200, concatenated as indices 0–799 (strand s = indices 200s…200s+199). |
| Transport | DDP over UDP 4048, 2 packets/frame, 50 fps, latest frame only. |
| Server host | Farore (Proxmox). Docker container, `network_mode: host`, behind the **existing reverse proxy** for HTTPS (WebSocket upgrade must be enabled). |
| Calibration | Live web capture page in iOS Safari over HTTPS. Phone on a tripod (or held steady) at **4 views: 0°/90°/180°/270°**. Binary + Manchester-coded IDs, per-pixel decoding, orthographic reconstruction. Decoding and reconstruction run **in the browser**; the server only lights patterns and stores the result. Free-viewpoint SfM is out of scope. |
| Fire | CPU fluid sim in TS (start at 24×24×48, tune by eye), real combustion + blackbody per [fire-simulation.md](fire-simulation.md). Runs on the server; the browser shows the streamed result. |
| HA | WLED's native integration gives on/off/brightness. The server adds MQTT discovery: scene `select`, show `switch`, brightness `number`. The server stops streaming when WLED is off. |

**Must-haves for Dec 25:** calibrated tree, a few procedural scenes, **fire**, **HA scene select**.
**Stretch (wave 3):** handheld live calibration + touch-up, a self-running auto show, and more simulated scenes. No phone interactivity (tilt/mic/tap): the owner wants a show to watch, not to play with.

## Architecture in one picture

```
packages/engine   shared TS: contracts (types.ts, protocol.ts), Engine runner, output stage, scenes, sims, calibration math
packages/server   Bun: HTTP + WS, render loop → DDP, WLED poll, state persistence, HA MQTT bridge
packages/web      Vite: index.html (portal + 3D preview), calibrate.html (capture flow)
data/             runtime: coords.json, coords-history/, state.json (gitignored)
```

The **contracts are already written**: `packages/engine/src/types.ts`, `protocol.ts`, `server/src/controller.ts`, plus stub files whose signatures and doc comments define each module. Tasks fill in the stubs. Every file has exactly one owning task, so tasks run in parallel without conflicts.

## Timeline

| Day | Software (agents) | Hardware (you) |
|---|---|---|
| **Dec 21** | Dispatch **wave 1** (10 tasks, all parallel) | H1: flash WLED on the S3, wire level shifter + power, test one strand |
| **Dec 22** | Merge wave 1, run **wave 2** (T05c fire, T07 calibration page, T10 integration), deploy to Farore | H2: all 4 strands on the tree, WLED shows its own effects on all 800 |
| **Dec 23** | Fix whatever broke, tune the fire | Calibrate (dark room, 4 views), set up HA |
| **Dec 24** | Stretch goals only if everything above works | Buffer |
| **Dec 25** | 🎄 | |

## Task graph

```
wave 1 (parallel, no deps beyond the contracts)
  T01 engine core ──────┐
  T02 procedural scenes │
  T03 server core       │
  T04 web portal        ├──► wave 2
  T05a fluid solver ────┤      T05c fire scene      (needs T05a, T05b, T01)
  T05b emission LUT ────┤      T07 calibration page (needs T06a, T06b, T03, T04)
  T06a cal decode ──────┤      T10 integration + deploy smoke test (needs everything in wave 1)
  T06b cal reconstruct ─┤
  T08 HA bridge         │
  T09 docker + deploy ──┘
wave 3 (stretch, 3 at a time)
  3a: S1 free-viewpoint solver, S4 auto show, S5 snowfall
  3b: S2 live capture page (needs S1), S6 thunderstorm, S7 fireworks
  3c: S3 touch-up (needs S2), S8 liquid, S9 living patterns
```

Cards live in [`tasks/`](../tasks/). See [`tasks/README.md`](../tasks/README.md) for the agent workflow and suggested model per task.

## Open decisions (answer when you reach them)

| # | Decision | When | Default if you don't care |
|---|---|---|---|
| D1 | Is a Mosquitto broker running on HA? | Before running T08 | Assume yes (Mosquitto add-on). If not, use the REST fallback in `docs/home-assistant.md`. |
| D2 | S3 GPIO pins for the 4 outputs | H1 | GPIO 4, 5, 6, 7 on an S3-DevKitC-1 (avoid 0/3/45/46 strapping, 19/20 USB, 35–37 PSRAM) |
| D3 | PSU size → `maxCurrentA` (WLED limiter + output stage) | H1 | 5 V 20 A+ PSU, cap at ~80% of its rating. Inject power at both ends of each strand. |
| D4 | How Farore runs the server | T09/T10 | **Done:** Debian LXC 102 at 192.168.1.203, Bun + systemd without Docker (`deploy/deploy.sh`) |
| D5 | Fire grid size / sim rate | Tuning on Dec 23 | Drop to 30 Hz sim, or a 20×20×40 grid, if Farore's CPU struggles |
| D6 | Reverse proxy hostname + WebSocket toggle | Deploy | e.g. `tree.<your-domain>` → `farore-lxc:8080`, websockets on |

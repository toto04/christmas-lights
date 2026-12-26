# christmas-lights

Volumetric (3D-mapped) Christmas tree lights.

WS2812B LED strips on a real tree, driven by an ESP32. A calibration step uses a phone camera, viewed from a few angles, to recover the 3D position of every LED. A home server then runs live 3D animations, from simple procedural patterns up to real-time physics simulations such as a combustion-based fire. It streams the resulting pixel colours to the tree over the LAN. Home Assistant can switch the lights on and off and pick animations.

> Status: **Christmas 2026 sprint.** See [docs/plan.md](docs/plan.md) and [tasks/](tasks/). Dev: `bun install && bun run dev` (no hardware needed: the virtual tree is used when `WLED_HOST` is unset).
>
> **Deployed** on Farore in LXC 102 (`christmas`, 192.168.1.203:8080) with Bun as a systemd service, not Docker (the host is short on RAM). Update it with `./deploy/deploy.sh`; settings are in `/etc/xmas.env` in the container. WLED is at 192.168.1.250.

> **Bad Apple scene:** projection-maps the video so it reads from one direction ("View from" 0° = +x, where calibration started). The video isn't in the repo: run `bun scripts/bad-apple.ts <video file or URL>` (needs ffmpeg, plus yt-dlp for a URL), then copy `data/bad-apple.xmv.gz` into the server's data dir (`/var/lib/xmas` on Farore). Until then a placeholder apple plays.

> **Doom scene:** the original engine, compiled to WebAssembly, plays its own demos with the tree as the screen (same "View from" idea). Neither the engine (GPL) nor the game data is in the repo: run `bun scripts/doom/build.ts [your.wad]` (needs git and Emscripten; downloads the shareware episode by default), then copy `data/doom.wasm` and `data/doom1.wad` into the server's data dir. Until then the tree glows red.

> **Clips scene:** upload videos under *Your clips* in the portal and press ▶. The server shrinks them with ffmpeg to 48 rows of colour at up to 30 fps and separates the sound, which the portal plays in sync. They live in `clips/` in the data dir (about 25 MB a minute); the original isn't kept. The view settings carry over from clip to clip.

> **Settings and presets:** every scene comes back the way you left it (`state.json` in the data dir), also after a restart or when Home Assistant picks it. *Presets* holds the looks a scene comes with (`packages/engine/src/scenes/looks.ts`, fixed) and the ones you save (`presets.json`). *Default* goes back to the scene's own settings, and the arrow next to a changed parameter resets just that one. The star marks favourites, *Default* included: Home Assistant lists only those. The auto show uses its own variations of the defaults; under *Advanced* you can leave scenes out of it. Where you're watching from is shared by Doom, Clips and Bad Apple and isn't part of a preset.

> **Power:** the switch next to the scene's name stops the show and, through Home Assistant, cuts the smart plug of the LED supply; back on takes about 6 s. WLED never lights the tree by itself: without the server's frames it goes dark after 2.5 s. The plug, its schedule (16:00 to 01:30) and its power readings are in [docs/home-assistant.md](docs/home-assistant.md).

> **Scene pictures:** the tiles in the scene picker are rendered by the engine. After adding a scene, run `bun scripts/thumbs.ts <scene id>` (needs ffmpeg) and commit the picture.

> **Picture:** with Doom, Clips and Bad Apple the portal also shows the flat picture (top left), to compare the tree with. *LEDs only* dims everything that doesn't land on one, and *Viewer's spot* puts the 3D preview where the picture is meant to be seen from.

## Goals

- **Effortless mapping.** Calibration should feel like a polished one-stop flow: open a web page on the phone, walk around the tree, done. Complexity behind the scenes is welcome (this is partly a "flex" project). Friction for the user is not.
- **Arbitrarily complex animations.** Beyond parametric patterns: live physics simulations with runtime-tweakable parameters, plus interactive input from phones (touch, tilt, microphone).
- **Web portal** to pick and tune animations, preview them on a virtual 3D tree, and run calibration.
- **Home Assistant** integration (on/off and brightness at minimum, animation selection as a bonus).
- **No Blender dependency.** Baked/offline animations may exist, but the core is live, code-defined scenes.

## Documentation map

| Doc | What it covers |
|---|---|
| [AGENTS.md](AGENTS.md) | Start here if you are an agent: context, principles, decisions, conventions |
| [docs/architecture.md](docs/architecture.md) | System components, what runs where, protocols, Home Assistant |
| [docs/calibration.md](docs/calibration.md) | 3D LED mapping: capture, encoding, reconstruction, cleanup |
| [docs/scenes-and-rendering.md](docs/scenes-and-rendering.md) | The scene model ("simulate a volume, sample at LEDs"), scene API, colour pipeline |
| [docs/fire-simulation.md](docs/fire-simulation.md) | Flagship scene: physically-inspired fire (fluid + combustion + emission) |
| [docs/animation-ideas.md](docs/animation-ideas.md) | Backlog of procedural, simulated and interactive animation ideas |
| [docs/hardware.md](docs/hardware.md) | LEDs, ESP32, power, timing limits |
| [docs/prior-art.md](docs/prior-art.md) | Existing projects, tools and references worth studying |
| [docs/roadmap.md](docs/roadmap.md) | Suggested milestones and open questions |

## Comment from the Human
this is heavily vibe coded, there a lot of things in the docs written by Claude for Claude about my personal setup (there are mentions about "Farore" which is a local proxmox machine I use mainly for home-assistant).
to make something similar you only really need an ESP32S3 with [WLED](https://install.wled.me) flashed, some addressable LEDs (I have WS2812B strands), a beafy enough power supply, and a computer to run the server (although many things could probably run directly on the ESP32).

this is a personal project, not a product. It is not intended for general use, and it is not supported, at all. If you want to build something similar, you are welcome to study the code and documentation, but you will be on your own.


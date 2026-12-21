# Animation ideas backlog

Grouped by implementation style. All scenes use the "sample at LED positions" model ([scenes-and-rendering.md](scenes-and-rendering.md)).

## Procedural (stateless `f(x, y, z, t)`)

Cheap, fun, and good for testing the whole pipeline.

- **Planes:** a plane sweeping through the tree, or rotating about the vertical axis. Colour by distance to the plane.
- **Spheres:** expanding shells from random points (explosions, fireworks, ripples).
- **Cylindrical coordinates (θ, z):** spirals, a rotating candy-cane barber pole, a lighthouse beam, a vertical rainbow scroll.
- **3D noise (Perlin/simplex/curl), scrolling in time:** rising fire (cheap version), aurora, mist.
- **SDF shapes:** a star or heart rotating inside the tree, morphing between shapes.
- **Text/patterns projected from a direction:** this only reads well from one viewpoint, so mark it as directional.

Inspiration: the Pixelblaze pattern library (`render3D`), and the community animations submitted for Matt Parker's 2021 tree (Python examples in his repo).

## Simulations (stateful)

- **Fire:** the flagship. See [fire-simulation.md](fire-simulation.md).
- **Liquid in the tree** (FLIP/PIC with a free surface): an "aquarium tree" that sloshes when you tilt the phone.
- **Snow that accumulates:** particles fall and stick when they pass close to an LED, and the tree gradually turns white. It uses the real geometry.
- **3D reaction–diffusion (Gray–Scott)** on the grid: slowly evolving organic patterns.
- **Boids / fireflies:** flocking particles, or firefly synchronisation (Kuramoto-style coupling).
- **Strange attractors (Lorenz etc.):** particles leave fading light trails.
- **3D Game of Life** on the grid or on the LED neighbour graph.

## Physics on the LED graph

Build a k-nearest-neighbour graph of the real LED positions, then run dynamics on the graph (graph Laplacian):

- heat diffusion / "infection" spreading along the branches;
- the wave equation (pluck an LED and watch ripples travel along the real structure);
- **lightning:** a dielectric-breakdown model from the top star to the ground, branching along the actual LEDs.

## Interactive inputs

- **Microphone (Web Audio):** blow to make a gust on the fire, clap to make a firework, audio-reactive levels.
- **Tilt (DeviceOrientation/Motion):** a gravity vector for liquids, the flame's lean, falling snow direction. This is where phone orientation is actually useful.
- **Touch on the 3D preview → raycast into tree space:** spawn sparks, heat, dye, fireworks at the touched point.
- **Multiplayer:** everyone in the house opens the portal and each person steers their own firefly. Or play **3D Snake** on the tree from a phone.

## Baked / external (low priority)

- `CsvPlayback` scene for GIFT/Harvard-format CSV animations, for community compatibility.
- Export of the coordinates so that external tools (Blender add-ons, scripts) can bake animations if someone wants to. The owner does not plan to use Blender.
- Video → tree projection (map an mp4 onto the tree from one direction). It loses depth, so it is a novelty.

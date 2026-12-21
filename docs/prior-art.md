# Prior art and references

## 3D-mapped Christmas trees

- **Matt Parker / Stand-up Maths**: the origin of the community trend. 500 LEDs on a Raspberry Pi, mapped by photographing each LED from several sides. Defined the **GIFT** coordinate format.
  - 2020: https://github.com/standupmaths/xmastree2020 (video "I wired my tree with 500 LED lights and calculated their 3D coordinates")
  - 2021: https://github.com/standupmaths/xmastree2021 (video "My 500-LED xmas tree got into Harvard"). Includes `coords_2021.csv` (GIFT) and `light_fixer.py`, which corrects outliers in pixel space. The examples folder has many community animations.
- **Harvard GSD-6338**: https://github.com/GSD6338/XmasTree. Grasshopper workflow that *bakes* animations to CSV files (one row per frame), then plays them back on the Pi. Downside: the CSVs are tree-specific.
- **Blender add-on for the Parker/Harvard tree**: https://github.com/Sharkmanblu/Blender_XmasTree. Animate and preview in Blender, import/export CSV. (Reference only; Blender is out of scope for us.)
- **JolonB/XmasTree**: https://github.com/JolonB/XmasTree. Converts mp4 videos into tree animations (projection, which loses depth) and uses a compressed `.xmas` format.
- **garamizo/xmas-lights**: https://github.com/garamizo/xmas-lights. **Closest to this project:** ESP32, colour-coded calibration patterns, 5+ videos from different viewpoints, then **bundle adjustment** in a notebook, with the coordinates compiled into the firmware.
- **jsw800/tree**: https://github.com/jsw800/tree. Simple pipeline: 4 photos per LED (one per side), a detector, manual correction, Perlin-noise effects.
- **NoMoor/3dLEDs**, **Valthoron/TreeLights**: more Python capture → 2D → 3D pipelines with error correction.
- **DoctorDalek1963/winter-wonderlights**: Rust project for 3D effects on a tree.
- **WLED forum thread "2D effects on a christmas tree"**: https://wled.discourse.group/t/2d-effects-on-a-christmas-tree/10416. One-LED-at-a-time mapping with 3 rotations of 120°, using dark-frame subtraction.

## Mapping tools

- **MariMapper**: https://github.com/TheMariday/marimapper. Maps addressable LEDs to 3D using a webcam. COLMAP-style SfM; advises ≥3 views roughly 6°–20° apart; lights LEDs one at a time; WLED and Pixelblaze backends exist. Good exposure and detection tips (dark room, low exposure, threshold).
- **led3dmap**: https://github.com/lights0123/led3dmap. **Browser-based** (Rust/WASM + Vue) 3D mapping from two videos. Direct prior art for our web + WASM approach.

## Pattern engines

- **Pixelblaze** pixel mapper: https://github.com/simap/pixelblaze/blob/master/README.mapper.md. Patterns implement `render3D(index, x, y, z)` and scale to any mapped layout. A large library of 3D patterns to port or borrow ideas from.

## Firmware, protocols and integration

- **WLED**: https://kno.wled.ge. DDP / E1.31 / Art-Net / UDP realtime input, native Home Assistant integration with auto-discovery, MQTT, JSON API.
- WLED realtime protocol ports: E1.31 5568, Art-Net 6454, **DDP 4048**, UDP realtime 21324.
- **LedFx** (audio-reactive effects, streams to WLED via DDP/E1.31) and **Hyperion**: examples of server → WLED streaming setups.

## Web platform constraints

- `getUserMedia` / `navigator.mediaDevices` is only exposed in **secure contexts** (HTTPS) in WebKit/iOS Safari. Plan HTTPS on the LAN.
- **WebGPU** is enabled by default in Safari 26 (macOS/iOS/iPadOS/visionOS 26), including compute shaders on mobile Safari. So the same WGSL scene code can run in the browser.

## Simulation and graphics papers

- Jos Stam, *Stable Fluids*, SIGGRAPH 1999; *Real-Time Fluid Dynamics for Games*, GDC 2003.
- Fedkiw, Stam, Jensen, *Visual Simulation of Smoke*, SIGGRAPH 2001 (vorticity confinement).
- Nguyen, Fedkiw, Jensen, *Physically Based Modeling and Animation of Fire*, SIGGRAPH 2002.
- Bridson, *Fluid Simulation for Computer Graphics* (book): FLIP/PIC liquids, curl noise.
- Planck's law and the CIE 1931 colour matching functions, for blackbody colour LUTs.

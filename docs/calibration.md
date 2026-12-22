# Calibration: recovering 3D LED positions

Goal: for each LED index `i`, estimate `(x, y, z)` in a tree-centred frame, with a confidence value, from phone footage of the lit tree. UX goal: **as easy as possible**. Open a page, follow prompts, walk around the tree, done.

## Key insight: no phone orientation data needed

Every LED identifies itself through the coded patterns, so the 2D↔2D correspondences between views are known for free. That is normally the hardest part of photogrammetry. With ≥8 shared correspondences between two views you can estimate the relative camera pose (essential/fundamental matrix), triangulate, and refine everything with **bundle adjustment**. Phone IMU/compass data (DeviceOrientation) gives at best rotation, not position, and is noisy. It is optional, at most an initial guess.

## What is built: walk around, live (`/calibrate.html`)

The tree doesn't have to fit in the picture, and nobody has to stand still.

- **Light code** (`live-code.ts`): every LED is always lit, in red, green or blue, and spells its ID with 10 colours of 120 ms each, over and over (`cal.run`). Always lit, so LEDs can be followed between frames and the exposure stays put.
- **Following** (`live-blobs.ts`, `live-track.ts`): spots are matched from frame to frame. The step boundaries and the start of the word are worked out from the picture itself, so network delay doesn't matter.
- **Map** (`live-map.ts`): every ~0.3 s a frame is added to a growing model of LEDs and phone positions, on the phone, in a worker. Once there is a map, it predicts which LED is where, and 4 matching steps are enough to name one (`live-pose.ts`).
- **Phone sensors** are used only for "which way is up" (`motion.ts`). They drift too much to give a position, and the LEDs give a far better one.
- **Recordings**: each walk is saved in `data/cal-logs/` (spots only, no pictures). `bun scripts/replay-walk.ts <file> [coords.json]` runs it again.
- `?synth` walks a pretend phone around the current tree. `?spots` (stand still at ~8 spots) and `?classic` (four tripod views) are the older flows; they need the whole tree in the picture.

In simulation, a 60 s walk at ~1.2 m places ~640 of 800 LEDs with a median error of 0.3% of the tree's radius.

The rest of this page is the original design discussion.

## Two reconstruction strategies

1. **Simple / orthographic (Matt Parker style).** Fixed camera (tripod). Rotate the tree, or stand at 0°/90°/180°/270° at the same distance. The front view gives (x, z) and the side view gives (y, z). Combine and average, using the opposite views for occluded LEDs. Crude but adequate for animations. A good **first milestone**.
2. **Free-viewpoint SfM (target).** Arbitrary viewpoints, ideally many (e.g. a slow walk around the tree). Estimate the camera poses from the LED correspondences, triangulate, then bundle-adjust (scipy `least_squares` / Ceres / a Rust equivalent). MariMapper advises ≥3 views roughly 6°–20° apart, and uses a COLMAP-style SfM pipeline.

Camera intrinsics: use EXIF/known iPhone values as an initial guess and let bundle adjustment refine the focal length. Alternatively, run a one-off checkerboard calibration.

## Pattern encoding (don't light LEDs one at a time)

One LED per frame costs N frames per view (500+). Instead:

- **Binary IDs:** ⌈log2 N⌉ bit-planes (9 bits → 512 LEDs). Frame k lights every LED whose index has bit k set.
- **Manchester / complementary frames:** follow each bit-plane with its inverse. Each LED is compared against itself, so no global brightness threshold is needed. This is robust to LEDs that are partly occluded or dim. About 20 frames per view.
- **Colour symbols (optional):** use R/G/B as separate channels to pack more bits per frame (garamizo/xmas-lights uses a colour code).
- **Blob segmentation first:** capture an "all on" frame (and an "all off" dark frame) to find LED blobs. Then decode bits per blob, so neighbouring LEDs lit together don't merge into ambiguity.
- **Error detection:** add a parity bit or a few redundant planes. Reject blobs whose decoded ID is invalid or duplicated.
- **Hold each pattern ~150–250 ms** (several camera frames) so frame-accurate sync isn't required. Prefix the sequence with a sync preamble (e.g. full white flash → black).

## Capture options

### A. Web page in the browser (preferred, best UX)

- The page uses `getUserMedia`. On iOS Safari this needs a **secure context (HTTPS)**, even on the LAN. See [architecture.md](architecture.md).
- **Closed loop:** the page tells the server "ready", the server sets pattern k on the tree, the page grabs a frame, uploads it, and asks for the next pattern. Optionally it decodes on-device (Rust→WASM) for instant feedback.
- **Live feedback:** an overlay of detected blobs and "412/500 LEDs seen from at least 2 views", with a coverage indicator suggesting where to stand next.
- **Exposure is the main challenge.** Safari gives limited control over camera exposure. Mitigations: run in a dark room; drive the LEDs at low brightness during calibration; try `applyConstraints` with `exposureMode`/`exposureCompensation` where supported; detect in a robust way (background subtraction against the "all off" frame, local maxima, the Manchester pairs).
- Rust→WASM is explicitly welcome for the decoding and even the reconstruction. led3dmap is prior art for a browser-based (Rust/WASM) mapper working from two videos.

### B. Native camera video upload (fallback)

- Lock AE/AF on the iPhone (long-press), lower the exposure, and record while the ESP32 loops the sequence with a sync preamble. Upload to the server, which decodes with OpenCV.
- No HTTPS or camera-permission hassles, but there is no live feedback.

## Post-processing

- **Occluded LEDs:** LEDs on a strip are at a fixed spacing, so interpolate missing positions along the index between the nearest well-observed neighbours. Mark them `interpolated: true`.
- **Outliers:** if the distance between consecutive LEDs greatly exceeds the strip pitch, flag the point and re-estimate it from its neighbours (cf. Matt Parker's `light_fixer.py`).
- **Frame alignment:** find the vertical axis (fit a cone/cylinder axis to the point cloud, or use the camera "up" vectors), put the origin at the base centre, and scale so x, y ∈ [-1, 1] with z proportional (GIFT-like).
- **Manual touch-up UI** in the portal: click an LED in the 3D view to light it on the real tree, and drag or fix bad points.

## Output format (proposal)

```json
{
  "version": 1,
  "created": "2026-12-21T00:00:00Z",
  "led_count": 500,
  "convention": "gift-normalized",
  "leds": [ { "i": 0, "x": 0.12, "y": -0.40, "z": 0.05, "confidence": 0.93, "interpolated": false } ]
}
```

Also export it as GIFT CSV (one `x,y,z` line per LED), for compatibility with the existing community tools and animations.

# Hardware notes

**Chosen:** 800 LEDs as 4 strands × 200, ESP32-S3 running WLED with one output per strand. PSU: 5 V 20 A. Build checklist: [tasks/H1.md](../tasks/H1.md).

## LEDs

- WS2812B addressable RGB, 5 V.
- Strips on a tree are less flexible than fairy-string pixels. Plan how they will be draped. The calibration and scenes don't assume any layout, but **known fixed spacing along the strip** is used to interpolate occluded LEDs.
- Colour order and exact primaries vary by batch. The output stage's colour matrix and white balance should be tuned on the real LEDs.

## ESP32

- Runs WLED (see [architecture.md](architecture.md)).
- **Refresh limit:** a WS2812B takes ~30 µs per LED. 500 LEDs on one data pin is ~15 ms per frame, so ~60 fps max. For more LEDs or higher fps, split across multiple outputs (WLED supports parallel outputs on ESP32).
- **Level shifting:** ESP32 GPIO is 3.3 V and WS2812B expects ~5 V logic. Use a level shifter (e.g. 74AHCT125) or a known-good workaround.
- **Smaller boards** (looked up on 26 Dec 2026, not tried yet). Frames are computed on the server, so what counts is outputs: 200 LEDs take 6 ms, 400 take 12 ms, and a frame at 50 fps has 20 ms.
  - **C6:** only in WLED's nightly builds (17.0.0-dev, `ESP32-C6_4MB`), with 8 parallel outputs in hardware (PARLIO), so the 4 strands stay as they are.
  - **C3:** the stable builds have 2 outputs, so strands would be chained 2+2. The nightly adds 4 parallel ones over SPI.
- Good Wi-Fi signal matters for smooth streaming. Consider a board with an external antenna.

## Power

- Budget worst case ~50–60 mA per LED at full white (500 LEDs ≈ 25–30 A at 5 V). In practice, cap the brightness and current in software (WLED's limiter and/or the server's output stage).
- **Measured** at the plug on 26 Dec 2026, white on all LEDs: 7.3 W above idle at level 16 of 255, but only 16.4 W at level 64. Even with a lossless supply that is at most 10 mA per channel at low levels and 5.5 mA at level 64, not 20: the strips' voltage sags as they get brighter. The server estimates with 10 (`mAPerChannel` in `state.json`), which stays on the safe side. WLED's own limiter (12 A) is set to the same, 30 mA per LED instead of 55. It dims all-white frames from about level 118, where the tree draws 28 W: at most 4.5 A for the LEDs.
- **Inject power** at several points along long strips, to avoid voltage drop and colour shift toward the end.
- Fuse appropriately. Common ground between the ESP32 and the LED supply.

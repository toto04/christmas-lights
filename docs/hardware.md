# Hardware notes

**Chosen:** 800 LEDs as 4 strands × 200, ESP32-S3 running WLED with one output per strand. PSU: TBD (see D3 in [plan.md](plan.md)). Build checklist: [tasks/H1.md](../tasks/H1.md).

## LEDs

- WS2812B addressable RGB, 5 V.
- Strips on a tree are less flexible than fairy-string pixels. Plan how they will be draped. The calibration and scenes don't assume any layout, but **known fixed spacing along the strip** is used to interpolate occluded LEDs.
- Colour order and exact primaries vary by batch. The output stage's colour matrix and white balance should be tuned on the real LEDs.

## ESP32

- Runs WLED (see [architecture.md](architecture.md)).
- **Refresh limit:** a WS2812B takes ~30 µs per LED. 500 LEDs on one data pin is ~15 ms per frame, so ~60 fps max. For more LEDs or higher fps, split across multiple outputs (WLED supports parallel outputs on ESP32).
- **Level shifting:** ESP32 GPIO is 3.3 V and WS2812B expects ~5 V logic. Use a level shifter (e.g. 74AHCT125) or a known-good workaround.
- Good Wi-Fi signal matters for smooth streaming. Consider a board with an external antenna.

## Power

- Budget worst case ~50–60 mA per LED at full white (500 LEDs ≈ 25–30 A at 5 V). In practice, cap the brightness and current in software (WLED's limiter and/or the server's output stage).
- **Inject power** at several points along long strips, to avoid voltage drop and colour shift toward the end.
- Fuse appropriately. Common ground between the ESP32 and the LED supply.

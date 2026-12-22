// OWNER: S2. Entry of the calibration page: live handheld capture, or the old four-spot flow with `?classic`.
if (new URLSearchParams(location.search).has("classic")) void import("./calibrate/classic.ts");
else void import("./calibrate/live.ts");

// Entry of the calibration page: a live walk around the tree; `?spots` = stand still at a few spots; `?classic` = four spots on a tripod.
const params = new URLSearchParams(location.search);
if (params.has("classic")) void import("./calibrate/classic.ts");
else if (params.has("spots")) void import("./calibrate/live.ts");
else void import("./calibrate/walk.ts");

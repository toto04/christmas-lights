// Replaces a phone clip's mic audio with the clean song, aligned to what the mic heard.
//
//   bun scripts/replace-audio.ts <clip.mov> [song.m4a] [out.mov] [--offset <s>]
//   (defaults: song = data/bad-apple.m4a, out = <clip>-song.mov next to the clip)
//
// Alignment: both tracks → 24 log-spaced bands of spectral flux at 5 ms hops; the global lag is the peak of their
// cross-correlation (FFT, any lag), refined to sub-frame. Broadband onsets alone lock onto the beat, a beat off;
// per-band flux follows the melody, so it doesn't. Then 30 s windows re-measure the lag to show any drift.
// --offset skips the search (seconds into the clip where the song starts; may be negative).
// The video is copied untouched (tagged hvc1 so Apple players accept HEVC); the song is padded with silence to the clip.
import { basename, dirname, extname, join } from "node:path";

const SR = 8000, N = 512, HOP = 40, BANDS = 24;
const FRAME = HOP / SR; // s per feature frame

const args = process.argv.slice(2);
const oi = args.indexOf("--offset");
const forced = oi >= 0 ? Number(args.splice(oi, 2)[1]) : undefined;
const [clip, song = "data/bad-apple.m4a", out = join(dirname(clip ?? ""), `${basename(clip ?? "", extname(clip ?? ""))}-song.mov`)] = args;
if (!clip || (forced !== undefined && !Number.isFinite(forced))) {
  console.error("usage: bun scripts/replace-audio.ts <clip> [song] [out] [--offset <s>]");
  process.exit(1);
}

function run(cmd: string[]): Uint8Array {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "inherit", maxBuffer: 1 << 30 });
  if (r.exitCode !== 0) throw new Error(`${cmd[0]} failed`);
  return new Uint8Array(r.stdout);
}
/** Mono 8 kHz float samples of a file's first audio track. */
function pcm(path: string): Float32Array {
  const b = run(["ffmpeg", "-loglevel", "error", "-i", path, "-vn", "-map", "0:a:0", "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"]);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}

/** In-place radix-2 FFT (inverse when inv). */
function fft(re: Float64Array, im: Float64Array, inv = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]!; re[i] = re[j]!; re[j] = t; t = im[i]!; im[i] = im[j]!; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = ((inv ? 2 : -2) * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < h; k++) {
        const p = i + k, q = p + h;
        const vr = re[q]! * cr - im[q]! * ci, vi = re[q]! * ci + im[q]! * cr;
        re[q] = re[p]! - vr; im[q] = im[p]! - vi; re[p] = re[p]! + vr; im[p] = im[p]! + vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Per-band positive log-spectral flux, each band normalised to zero mean, unit variance. */
function features(x: Float32Array): Float32Array[] {
  const edges = Array.from({ length: BANDS + 1 }, (_, b) => Math.round((N / 2) * (100 / 4000) * 40 ** (b / BANDS)));
  const T = Math.max(0, Math.floor((x.length - N) / HOP));
  const f = Array.from({ length: BANDS }, () => new Float32Array(T));
  const re = new Float64Array(N), im = new Float64Array(N), prev = new Float64Array(BANDS);
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < N; i++) { re[i] = x[t * HOP + i]! * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let s = 0;
      for (let k = edges[b]!; k < Math.max(edges[b]! + 1, edges[b + 1]!); k++) s += re[k]! ** 2 + im[k]! ** 2;
      const l = Math.log(1e-9 + s);
      f[b]![t] = t ? Math.max(0, l - prev[b]!) : 0;
      prev[b] = l;
    }
  }
  for (const a of f) {
    let m = 0, v = 0;
    for (const x of a) m += x;
    m /= a.length || 1;
    for (const x of a) v += (x - m) ** 2;
    const sd = Math.sqrt(v / (a.length || 1)) || 1;
    for (let i = 0; i < a.length; i++) a[i] = (a[i]! - m) / sd;
  }
  return f;
}

/** Parabolic peak of scores: [index with sub-sample offset, z-score of the peak]. */
function peak(sc: Float64Array): [number, number] {
  let bi = 0;
  for (let i = 1; i < sc.length; i++) if (sc[i]! > sc[bi]!) bi = i;
  let m = 0, v = 0;
  for (const x of sc) m += x;
  m /= sc.length;
  for (const x of sc) v += (x - m) ** 2;
  const y0 = sc[bi - 1] ?? sc[bi]!, y1 = sc[bi]!, y2 = sc[bi + 1] ?? sc[bi]!, d = y0 - 2 * y1 + y2;
  return [bi + (d ? (0.5 * (y0 - y2)) / d : 0), (y1 - m) / (Math.sqrt(v / sc.length) || 1)];
}

/** Lag (frames, song frame i ↔ clip frame i + lag) over all overlaps, via FFT cross-correlation summed over bands. */
function globalLag(fc: Float32Array[], fs: Float32Array[]): [number, number] {
  const Tc = fc[0]!.length, Ts = fs[0]!.length;
  let n = 1;
  while (n < Tc + Ts) n <<= 1;
  const accR = new Float64Array(n), accI = new Float64Array(n);
  for (let b = 0; b < BANDS; b++) {
    const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
    ar.set(fc[b]!); br.set(fs[b]!);
    fft(ar, ai); fft(br, bi);
    for (let k = 0; k < n; k++) { accR[k] += ar[k]! * br[k]! + ai[k]! * bi[k]!; accI[k] += ai[k]! * br[k]! - ar[k]! * bi[k]!; }
  }
  fft(accR, accI, true); // accR[lag mod n] = Σ clip[i + lag] · song[i]
  // lags with at least 10 s of overlap (or all of the shorter track)
  const minOv = Math.min(Tc, Ts, Math.round(10 / FRAME));
  const lo = -(Ts - minOv), hi = Tc - minOv, sc = new Float64Array(hi - lo + 1);
  for (let l = lo; l <= hi; l++) sc[l - lo] = accR[(l + n) % n]!;
  const [p, z] = peak(sc);
  return [p + lo, z];
}

/** Lag over song frames [a, b), searched ±r frames around c. */
function windowLag(fc: Float32Array[], fs: Float32Array[], a: number, b: number, c: number, r: number): [number, number] {
  const Tc = fc[0]!.length, sc = new Float64Array(2 * r + 1);
  for (let l = c - r; l <= c + r; l++) {
    let s = 0;
    for (let k = 0; k < BANDS; k++) {
      const x = fs[k]!, y = fc[k]!;
      for (let i = Math.max(a, -l); i < Math.min(b, Tc - l); i++) s += x[i]! * y[i + l]!;
    }
    sc[l - c + r] = s;
  }
  const [p, z] = peak(sc);
  return [p + c - r, z];
}

let offset = forced;
if (offset === undefined) {
  console.log("analysing…");
  const fc = features(pcm(clip)), fs = features(pcm(song));
  const [lag, z] = globalLag(fc, fs);
  offset = lag * FRAME;
  console.log(`song starts ${offset.toFixed(3)} s into the clip (confidence z = ${z.toFixed(1)}${z < 6 ? ", LOW: check by ear or pass --offset" : ""})`);
  const W = Math.round(30 / FRAME), c = Math.round(lag), lags: number[] = [];
  for (let a = Math.max(0, -c); a + W <= Math.min(fs[0]!.length, fc[0]!.length - c); a += Math.round(W / 2)) {
    const [l, wz] = windowLag(fc, fs, a, a + W, c, Math.round(0.5 / FRAME));
    lags.push(l * FRAME);
    console.log(`  song ${(a * FRAME).toFixed(0).padStart(4)} s: ${(l * FRAME).toFixed(3)} s (z ${wz.toFixed(1)})`);
  }
  if (lags.length > 1) {
    const drift = lags.at(-1)! - lags[0]!;
    console.log(`drift across the song: ${(drift * 1000).toFixed(0)} ms${Math.abs(drift) > 0.04 ? " (noticeable: the windows above show where)" : ""}`);
  }
}

// HEVC needs the hvc1 tag for QuickTime/Photos; other codecs keep theirs
const vcodec = new TextDecoder().decode(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", clip])).trim();

// song delayed (or trimmed, if it started before the clip) and padded with silence to the clip's length
const ms = Math.round(offset * 1000);
const audio = ms >= 0 ? `adelay=${ms}:all=1,apad` : `atrim=start=${-offset},asetpts=PTS-STARTPTS,apad`;
run([
  "ffmpeg", "-loglevel", "error", "-y", "-i", clip, "-i", song,
  "-map", "0:v:0", "-map", "1:a:0", "-map_metadata", "0", "-c:v", "copy", ...(vcodec === "hevc" ? ["-tag:v", "hvc1"] : []),
  "-af", audio, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-shortest", out,
]);
console.log(`wrote ${out}`);

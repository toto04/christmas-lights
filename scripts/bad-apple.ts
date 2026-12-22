// Converts a video into what the "Bad Apple" scene plays: the picture as 64×48 grayscale at 30 fps (gzipped),
// and the soundtrack as an .m4a next to it, which the portal plays in sync.
//
//   bun scripts/bad-apple.ts <video file | URL> [out]     (default out: data/bad-apple.xmv.gz, + data/bad-apple.m4a)
//
// Needs ffmpeg; a URL also needs yt-dlp. Any aspect works: the picture is centre-cropped to 4:3.
// Copy both files into the server's data dir (/var/lib/xmas on Farore); the scene picks them up the next time it starts.
import { encodeClip } from "../packages/engine/src/scenes/bad-apple/clip.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const W = 64, H = 48, FPS = 30;
const [src, out = "data/bad-apple.xmv.gz"] = process.argv.slice(2);
if (!src) {
  console.error("usage: bun scripts/bad-apple.ts <video file | URL> [out]");
  process.exit(1);
}

let input = src, tmp: string | undefined;
if (/^https?:\/\//.test(src)) {
  tmp = mkdtempSync(join(tmpdir(), "bad-apple-"));
  input = join(tmp, "video.mp4");
  console.log("downloading with yt-dlp…");
  const dl = Bun.spawnSync(["yt-dlp", "-q", "-f", "bv*[height<=480]/b[height<=480]/bv*/b", "--remux-video", "mp4", "-o", input, src], { stdout: "inherit", stderr: "inherit" });
  if (dl.exitCode !== 0) throw new Error("yt-dlp failed");
}

try {
  const ff = Bun.spawnSync([
    "ffmpeg", "-loglevel", "error", "-i", input, "-an",
    "-vf", `fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=increase:flags=area,crop=${W}:${H},format=gray`,
    "-f", "rawvideo", "-",
  ], { stdout: "pipe", stderr: "inherit", maxBuffer: 1 << 30 });
  if (ff.exitCode !== 0) throw new Error("ffmpeg failed");
  const pixels = new Uint8Array(ff.stdout);
  const clip = encodeClip(W, H, FPS, pixels);
  const gz = Bun.gzipSync(clip, { level: 9 });
  await Bun.write(out, gz);
  const frames = Math.floor(pixels.length / (W * H));
  console.log(`${out}: ${frames} frames (${(frames / FPS).toFixed(1)} s), ${(gz.length / 1e6).toFixed(2)} MB`);

  // soundtrack: AAC in MP4 plays everywhere (Safari included); copy it if it already is AAC, else encode
  const audioOut = out.replace(/\.xmv\.gz$/, "") + ".m4a";
  const probe = Bun.spawnSync(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", input]);
  const codec = probe.stdout.toString().trim();
  if (!codec) console.log("no audio track: the scene will play silently");
  else {
    const aac = Bun.spawnSync([
      "ffmpeg", "-loglevel", "error", "-y", "-i", input, "-vn", "-map", "0:a:0",
      ...(codec === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "160k"]), "-movflags", "+faststart", audioOut,
    ], { stdout: "inherit", stderr: "inherit" });
    if (aac.exitCode !== 0) throw new Error("ffmpeg (audio) failed");
    console.log(`${audioOut}: ${(Bun.file(audioOut).size / 1e6).toFixed(2)} MB`);
  }
} finally {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
}

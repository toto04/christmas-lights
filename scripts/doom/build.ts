// Builds what the "Doom" scene runs: data/doom.wasm (the original engine) and data/doom1.wad (the shareware episode).
//
//   bun scripts/doom/build.ts [your.wad]      (default: downloads the shareware v1.9 WAD)
//
// Needs git and Emscripten (brew install emscripten). The Doom source is GPL-2.0, unlike this repo, so neither it nor
// the binary is checked in: this fetches a pinned doomgeneric, compiles it with glue.c and leaves the result in data/.
// Your own WAD must be from Doom 1 (shareware, registered or Ultimate).
// Copy both files into the server's data dir (/var/lib/xmas on Farore); the scene picks them up the next time it starts.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = "https://github.com/ozkl/doomgeneric.git";
const COMMIT = "e257a09527062bfb986b6e5e0780839b6cbd5b71";
const WAD_URL = "https://github.com/Daivuk/PureDOOM/raw/master/doom1.wad";
const WAD_SHA256 = "1d7d43be501e67d927e415e0b8f3e29c3bf33075e859721816f652a526cac771";
const root = join(import.meta.dir, "../..");
const wasmOut = join(root, "data/doom.wasm"), wadOut = join(root, "data/doom1.wad");

function run(...cmd: string[]) {
  const r = Bun.spawnSync(cmd, { stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${cmd[0]} failed`);
}

for (const tool of ["git", "emcc"]) {
  if (!Bun.which(tool)) { console.error(`${tool} not found (brew install ${tool === "emcc" ? "emscripten" : tool})`); process.exit(1); }
}
mkdirSync(join(root, "data"), { recursive: true });

const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const own = process.argv[2];
if (own) {
  const wad = readFileSync(own);
  if (wad.toString("latin1", 0, 4) !== "IWAD") throw new Error(`${own} is not a complete game WAD (IWAD)`);
  await Bun.write(wadOut, wad);
} else if (!existsSync(wadOut) || sha256(readFileSync(wadOut)) !== WAD_SHA256) {
  console.log("downloading the shareware WAD…");
  const r = await fetch(WAD_URL);
  if (!r.ok) throw new Error(`WAD download: HTTP ${r.status}`);
  const wad = await r.bytes();
  if (sha256(wad) !== WAD_SHA256) throw new Error("WAD download: wrong checksum");
  await Bun.write(wadOut, wad);
}

const tmp = mkdtempSync(join(tmpdir(), "doom-"));
try {
  console.log("fetching doomgeneric…");
  run("git", "init", "-q", tmp);
  run("git", "-C", tmp, "fetch", "-q", "--depth", "1", REPO, COMMIT);
  run("git", "-C", tmp, "checkout", "-q", "FETCH_HEAD");
  const src = join(tmp, "doomgeneric");
  // everything but the other platforms, the sound back ends and the file access that glue.c replaces
  const skip = /^(doomgeneric_.*|i_(allegro|sdl).*|gusconf|mus2mid|w_file|w_file_stdc|icon)\.c$/;
  const files = readdirSync(src).filter((f) => f.endsWith(".c") && !skip.test(f)).map((f) => join(src, f));
  console.log(`compiling ${files.length} files…`);
  run("emcc", "-O2", "-w", "-std=gnu99", "-DNORMALUNIX", "-DLINUX", "-D_DEFAULT_SOURCE",
    "-DDOOMGENERIC_RESX=320", "-DDOOMGENERIC_RESY=200", "-I", src, ...files, join(import.meta.dir, "glue.c"),
    // a bare module (WASI imports only, no JS glue), so that it can be instantiated synchronously anywhere
    "--no-entry", "-sSTANDALONE_WASM", "-sALLOW_MEMORY_GROWTH", "-Wl,--wrap=M_FileExists", "-o", wasmOut);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
for (const f of [wasmOut, wadOut]) console.log(`${f}: ${(Bun.file(f).size / 1e6).toFixed(2)} MB`);

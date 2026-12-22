// Rear camera access + frame grabbing.
import { toGray, type GrayImage } from "@xmas/engine/calibration/decode.ts";

export class Camera {
  readonly video = document.createElement("video");
  private stream?: MediaStream;
  private canvas = document.createElement("canvas");
  /** Set when the browser doesn't say which way the camera faces: a selfie camera would give a mirrored tree. */
  warning = "";

  /** `still`: the largest picture and a locked, short exposure, for blinking patterns. Otherwise smooth HD video. */
  async start(still = true): Promise<string> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera not available (getUserMedia needs HTTPS or localhost). Try ?synth.");
    this.stop();
    const open = (facing: ConstrainDOMString) =>
      navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: still ? 3840 : 1920 }, height: { ideal: still ? 2160 : 1080 }, frameRate: { ideal: 30 } } });
    // Insist on the rear camera first; computers without one get whatever they have, with a warning.
    this.stream = await open({ exact: "environment" }).catch((e: Error) => {
      if (e.name === "OverconstrainedError" || e.name === "NotFoundError") return open({ ideal: "environment" });
      throw e;
    });
    const facing = this.stream.getVideoTracks()[0]!.getSettings().facingMode;
    if (facing === "user") {
      this.stop();
      throw new Error("Only the front (selfie) camera is available. It mirrors the tree: use a phone's rear camera.");
    }
    this.warning = facing === "environment" ? "" : "Can't tell which camera this is. It must not be a selfie or mirrored one.";
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.setAttribute("playsinline", "");
    await this.video.play();
    // Try to stop auto-exposure from fighting the blinking LEDs (supported on few browsers; ignore failures).
    let note = "";
    const track = this.stream.getVideoTracks()[0]!;
    const caps = (track.getCapabilities?.() ?? {}) as Record<string, any>;
    const adv: Record<string, unknown> = {};
    if (caps.exposureMode?.includes?.("manual")) adv.exposureMode = "manual";
    else if (caps.exposureMode?.includes?.("locked")) adv.exposureMode = "locked"; // eslint-disable-line
    if (caps.exposureCompensation) adv.exposureCompensation = caps.exposureCompensation.min;
    if (still && Object.keys(adv).length) {
      try { await track.applyConstraints({ advanced: [adv as MediaTrackConstraintSet] }); note = " (exposure constrained)"; } catch { /* unsupported */ }
    }
    const s = track.getSettings();
    return `${s.width}×${s.height}${note}`;
  }

  /** Resolve after the camera has delivered a new frame (or 500 ms). */
  private nextFrame(): Promise<void> {
    return new Promise((r) => {
      const t = setTimeout(r, 500);
      const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => void };
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => { clearTimeout(t); r(); });
      else { clearTimeout(t); setTimeout(r, 50); }
    });
  }

  /** Calls back for every new video frame with its time in ms, until stop(). */
  onFrame(each: (t: number) => void): () => void {
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { captureTime?: number }) => void) => number };
    let on = true, last = -1;
    const next = () => {
      if (!on) return;
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback((now, meta) => { tick(meta.captureTime ?? now); });
      else requestAnimationFrame((now) => tick(now));
    };
    const tick = (t: number) => {
      if (on && t > last) { last = t; each(t); }
      next();
    };
    next();
    return () => { on = false; };
  }

  /** The current video frame in colour, its longer side `long` px. */
  grabColor(long: number): ImageData {
    const w = this.video.videoWidth, h = this.video.videoHeight, k = Math.min(1, long / Math.max(w, h)), c = this.canvas;
    const cw = Math.round(w * k), ch = Math.round(h * k);
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(this.video, 0, 0, cw, ch);
    return g.getImageData(0, 0, cw, ch);
  }

  /** Grab the current video frame as a gray image, downscaled to about `targetWidth` px. */
  async grab(targetWidth = 960): Promise<GrayImage> {
    await this.nextFrame();
    const w = this.video.videoWidth, h = this.video.videoHeight;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(this.video, 0, 0, w, h);
    return toGray(ctx.getImageData(0, 0, w, h), Math.max(1, Math.round(w / targetWidth)));
  }

  /** The next video frame as a gray image with its longer side at most `long` px. Never mirrored. */
  async grabLong(long = 1280): Promise<GrayImage> {
    await this.nextFrame();
    const w = this.video.videoWidth, h = this.video.videoHeight;
    if (!w || !h) throw new Error("The camera stopped delivering pictures.");
    const k = Math.min(1, long / Math.max(w, h));
    const c = this.canvas;
    const cw = Math.round(w * k), ch = Math.round(h * k);
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(this.video, 0, 0, cw, ch);
    const g = toGray(ctx.getImageData(0, 0, cw, ch));
    return { ...g, data: Uint8ClampedArray.from(g.data) }; // bytes, not floats: 24 of these are kept per spot
  }

  /** False once the system has taken the camera away (phone call, app switch). */
  get running(): boolean {
    return this.stream?.getVideoTracks()[0]?.readyState === "live";
  }

  stop() { this.stream?.getTracks().forEach((t) => t.stop()); }
}

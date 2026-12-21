// Rear camera access + frame grabbing.
import { toGray, type GrayImage } from "@xmas/engine/calibration/decode.ts";

export class Camera {
  readonly video = document.createElement("video");
  private stream?: MediaStream;

  async start(): Promise<string> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera not available (getUserMedia needs HTTPS or localhost). Try ?synth.");
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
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
    if (Object.keys(adv).length) {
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

  stop() { this.stream?.getTracks().forEach((t) => t.stop()); }
}

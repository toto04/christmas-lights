// OWNER: T06a. Decode one view (the frames of calSequence, in order) into 2D LED detections.
// Method: per-pixel decoding (diff vs "off", Manchester pairs → bits → id, parity check), then group pixels by id → centroid.

export interface GrayImage { width: number; height: number; data: Float32Array | Uint8ClampedArray } // luminance, row-major
export interface Detection { i: number; u: number; v: number; weight: number } // pixel coords (u right, v down), weight ~ confidence
export interface ViewDetections { width: number; height: number; points: Detection[] }

export function decodeView(frames: GrayImage[], ledCount: number, opts?: { minContrast?: number; minPixels?: number }): ViewDetections {
  throw new Error("TODO(T06a)");
}
/** Helper for the browser: RGBA ImageData-like → GrayImage (optionally downscaled by an integer factor). */
export function toGray(img: { width: number; height: number; data: Uint8ClampedArray }, downscale?: number): GrayImage {
  throw new Error("TODO(T06a)");
}

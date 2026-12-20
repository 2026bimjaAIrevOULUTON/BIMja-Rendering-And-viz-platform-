// Writes real MP4 files in the browser on this PC: frames go to the browser's own H.264 encoder (WebCodecs, in Edge and
// Chrome on Windows it uses the graphics card or the CPU) and mp4-mux.js packs them into an .mp4. No FFmpeg and no internet.
// When the browser has no H.264 encoder, mp4Support() says so and the studio falls back to FFmpeg on this PC, then PNG frames.
import { buildMp4 } from "./mp4-mux.js";

/** The H.264 level a picture size and frame rate need (macroblocks per second), as the two hex digits of the codec string. */
export function h264Level(width, height, fps) {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16), rate = mbs * fps;
  for (const [hex, maxFs, maxRate] of [["1f", 3600, 108000], ["28", 8192, 245760], ["2a", 8704, 522240], ["32", 22080, 589824], ["33", 36864, 983040], ["34", 36864, 2073600]]) if (mbs <= maxFs && rate <= maxRate) return hex;
  return "34";
}
/** Bits per second for a size, frame rate and quality ("standard" | "high" | "best"): clean lines and flat surfaces need more than film does. */
export const videoBitrate = (width, height, fps, quality = "high") => Math.round(Math.min(120e6, Math.max(1.5e6, width * height * fps * ({ standard: 0.09, high: 0.17, best: 0.3 }[quality] || 0.17))));

/** The encoder settings this browser accepts for the size, or null (no H.264 encoder here). */
export async function mp4Support(width, height, fps, quality = "high") {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null; if (width % 2 || height % 2) return null;
  const level = h264Level(width, height, fps);
  for (const profile of ["6400", "4d00", "4200"]) { // High, Main, Baseline
    const config = { codec: `avc1.${profile}${level}`, width, height, framerate: fps, bitrate: videoBitrate(width, height, fps, quality), bitrateMode: "variable", latencyMode: "quality", avc: { format: "avc" } };
    try { const s = await VideoEncoder.isConfigSupported(config); if (s.supported) return config; } catch { /* try the next profile */ }
  }
  return null;
}

/**
 * Record frames into an MP4. const rec = await Mp4Recorder.start({ width, height, fps, quality }); await rec.add(canvas) for
 * each frame in order; const { blob, bytes, duration_s, frames } = await rec.finish(). rec.cancel() drops it.
 */
export class Mp4Recorder {
  static async start({ width, height, fps, quality = "high" }) {
    const config = await mp4Support(width, height, fps, quality); if (!config) throw Object.assign(new Error("this browser has no H.264 video encoder"), { code: "no_encoder" });
    return new Mp4Recorder(config);
  }
  constructor(config) {
    this.config = config; this.frames = []; this.count = 0; this.avcC = null; this.colorSpace = null; this.error = null;
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); this.frames.push({ data, key: chunk.type === "key", t: chunk.timestamp });
        const d = meta?.decoderConfig; if (d?.description && !this.avcC) { this.avcC = d.description instanceof ArrayBuffer ? new Uint8Array(d.description.slice(0)) : new Uint8Array(d.description.buffer.slice(d.description.byteOffset, d.description.byteOffset + d.description.byteLength)); }
        if (d?.colorSpace && !this.colorSpace) this.colorSpace = { primaries: d.colorSpace.primaries, transfer: d.colorSpace.transfer, matrix: d.colorSpace.matrix, fullRange: d.colorSpace.fullRange }; },
      error: (e) => { this.error = e; },
    });
    this.encoder.configure(config);
  }
  /** Add the next frame (a canvas, an ImageBitmap or a VideoFrame source). A key frame every two seconds, so the file seeks well. */
  async add(source) {
    if (this.error) throw this.error; const fps = this.config.framerate; const frame = new VideoFrame(source, { timestamp: Math.round((this.count * 1e6) / fps), duration: Math.round(1e6 / fps) });
    try { this.encoder.encode(frame, { keyFrame: this.count % Math.max(1, Math.round(fps * 2)) === 0 }); } finally { frame.close(); }
    this.count++; while (this.encoder.encodeQueueSize > 4 && !this.error) await new Promise((r) => setTimeout(r, 5));
  }
  async finish() {
    await this.encoder.flush(); this.encoder.close(); if (this.error) throw this.error;
    this.frames.sort((a, b) => a.t - b.t);
    const r = buildMp4({ width: this.config.width, height: this.config.height, fps: this.config.framerate, avcC: this.avcC, colorSpace: this.colorSpace }, this.frames);
    return { blob: new Blob(r.parts, { type: "video/mp4" }), bytes: r.bytes, duration_s: r.duration_s, frames: r.frames, codec: this.config.codec, bitrate: this.config.bitrate };
  }
  cancel() { try { this.encoder.close(); } catch { /* already closed */ } this.frames = []; }
}

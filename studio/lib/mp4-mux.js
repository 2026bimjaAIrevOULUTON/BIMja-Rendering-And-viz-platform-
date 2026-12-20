// A small MP4 writer for the rendering studio: one H.264 video track, written by this PC's browser (no FFmpeg, no internet).
// Pure functions on bytes (no DOM or Node APIs), so `npm test` checks the file structure (tests/bimja-studio.mjs).
// Layout: ftyp, moov (the index, first, so players start at once), mdat (the frames). Frames come from WebCodecs'
// VideoEncoder in "avc" format (length-prefixed NAL units) together with its avcC description: see video-encode.js.

const enc = new TextEncoder();
const u8 = (...v) => Uint8Array.from(v);
const u16 = (v) => u8((v >>> 8) & 255, v & 255);
const u32 = (v) => u8((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const u64 = (v) => { const hi = Math.floor(v / 2 ** 32), lo = v >>> 0; return join([u32(hi), u32(lo)]); };
const zeros = (n) => new Uint8Array(n);
const str = (s) => enc.encode(s);
function join(parts) { let n = 0; for (const p of parts) n += p.length; const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; }
/** A box: 32-bit size, four-character type, payload. */
export const box = (type, ...payload) => { const body = join(payload); return join([u32(body.length + 8), str(type), body]); };
const full = (type, version, flags, ...payload) => box(type, u8(version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255), ...payload);
const MATRIX = join([u32(0x00010000), u32(0), u32(0), u32(0), u32(0x00010000), u32(0), u32(0), u32(0), u32(0x40000000)]);

// colour description codes (ISO/IEC 23091-2) for the names WebCodecs reports
const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6 }, TRANSFER = { bt709: 1, smpte170m: 6, "iec61966-2-1": 13 }, MATRIX_CODES = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 };

/**
 * Build an MP4 from encoded H.264 frames.
 * opts: { width, height, fps, avcC: Uint8Array (the decoder configuration record), colorSpace?: { primaries, transfer, matrix, fullRange } }
 * frames: [{ data: Uint8Array (one access unit, length-prefixed NAL units), key: boolean }], in display order (no B-frames).
 * Returns { parts: Uint8Array[] (join them, or hand them to new Blob(parts)), bytes, duration_s, frames }.
 */
export function buildMp4({ width, height, fps, avcC, colorSpace = null }, frames) {
  if (!frames.length) throw new Error("mp4: no frames"); if (!avcC?.length) throw new Error("mp4: the encoder gave no H.264 description (avcC)");
  if (!frames[0].key) throw new Error("mp4: the first frame must be a key frame");
  const timescale = 90000, delta = Math.round(timescale / fps), n = frames.length, duration = delta * n;
  let dataBytes = 0; for (const f of frames) dataBytes += f.data.length;
  const keys = []; frames.forEach((f, i) => { if (f.key) keys.push(i + 1); });

  const colr = colorSpace && PRIMARIES[colorSpace.primaries] ? box("colr", str("nclx"), u16(PRIMARIES[colorSpace.primaries]), u16(TRANSFER[colorSpace.transfer] || 1), u16(MATRIX_CODES[colorSpace.matrix] ?? 1), u8(colorSpace.fullRange ? 0x80 : 0)) : zeros(0);
  const avc1 = box("avc1", zeros(6), u16(1), zeros(16), u16(width), u16(height), u32(0x00480000), u32(0x00480000), zeros(4), u16(1), zeros(32), u16(0x0018), u16(0xffff), box("avcC", avcC), colr);
  const stsd = full("stsd", 0, 0, u32(1), avc1);
  const stts = full("stts", 0, 0, u32(1), u32(n), u32(delta));
  const stss = full("stss", 0, 0, u32(keys.length), ...keys.map(u32));
  const stsc = full("stsc", 0, 0, u32(1), u32(1), u32(1), u32(1)); // one frame per chunk
  const stsz = full("stsz", 0, 0, u32(0), u32(n), ...frames.map((f) => u32(f.data.length)));

  const moovFor = (offsets, wide) => {
    const stco = wide ? full("co64", 0, 0, u32(n), ...offsets.map(u64)) : full("stco", 0, 0, u32(n), ...offsets.map(u32));
    const stbl = box("stbl", stsd, stts, stss, stsc, stsz, stco);
    const minf = box("minf", full("vmhd", 0, 1, zeros(8)), box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stbl);
    const mdia = box("mdia", full("mdhd", 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(0x55c4), u16(0)), full("hdlr", 0, 0, u32(0), str("vide"), zeros(12), str("BIMja video\0")), minf);
    const trak = box("trak", full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(duration), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(width * 65536), u32(height * 65536)), mdia);
    return box("moov", full("mvhd", 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(2)), trak);
  };
  const ftyp = box("ftyp", str("isom"), u32(0x200), str("isom"), str("iso2"), str("avc1"), str("mp41"));
  // the index holds each frame's place in the file, and its own size moves them: size it first, then write the real places
  const wide = dataBytes + 64 * 1024 * 1024 + n * 16 >= 2 ** 32; const mdatHead = wide ? 16 : 8;
  const moovSize = moovFor(new Array(n).fill(0), wide).length; let at = ftyp.length + moovSize + mdatHead; const offsets = frames.map((f) => { const o = at; at += f.data.length; return o; });
  const moov = moovFor(offsets, wide);
  const mdat = wide ? join([u32(1), str("mdat"), u64(dataBytes + 16)]) : join([u32(dataBytes + 8), str("mdat")]);
  return { parts: [ftyp, moov, mdat, ...frames.map((f) => f.data)], bytes: at, duration_s: n / fps, frames: n };
}

/** Read the box structure back (for the tests and for checking a file): [{ type, offset, size, children? }]. */
export function readBoxes(b, start = 0, end = b.length) {
  const out = []; const d = new DataView(b.buffer, b.byteOffset, b.byteLength); const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "dinf"]);
  for (let o = start; o + 8 <= end;) { let size = d.getUint32(o); const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]); let head = 8;
    if (size === 1) { size = d.getUint32(o + 8) * 2 ** 32 + d.getUint32(o + 12); head = 16; } if (size < head || o + size > end) throw new Error(`mp4: box ${type} at ${o} has a bad size`);
    out.push({ type, offset: o, size, head, ...(CONTAINERS.has(type) ? { children: readBoxes(b, o + head, o + size) } : {}) }); o += size; }
  return out;
}

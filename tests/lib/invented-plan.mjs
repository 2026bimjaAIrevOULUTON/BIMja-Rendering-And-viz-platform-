// An invented site plan as a picture, for the tests and the example files. No real place.
import zlib from "node:zlib";

/** An invented site plan as a PNG: a pale sheet with a grid, a road and a few coloured blocks. */
export function inventedPlan(w = 800, h = 600) {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const body = Buffer.concat([Buffer.from(t), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc(body)); return Buffer.concat([len, body, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) { const o = y * (w * 3 + 1); for (let x = 0; x < w; x++) { let c = [236, 232, 220]; if (x % 100 < 2 || y % 100 < 2) c = [190, 186, 176]; if (Math.abs(y - h * 0.8) < 14) c = [90, 92, 98]; if (x > w * 0.25 && x < w * 0.55 && y > h * 0.25 && y < h * 0.6) c = [200, 90, 60]; if (x > w * 0.62 && x < w * 0.8 && y > h * 0.3 && y < h * 0.5) c = [70, 120, 190]; raw.set(c, o + 1 + x * 3); } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}


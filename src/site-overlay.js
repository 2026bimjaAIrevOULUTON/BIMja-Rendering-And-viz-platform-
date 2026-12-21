// Reference pictures for the rendering studio (a site plan, an aerial photo, a page of a PDF saved as a picture): kept
// on this PC under <projects>/_studio/overlays, named by their content, so the same picture is kept once and a project
// names it by that id. The studio lays them over the model from control points (studio/lib/overlay-fit.js,
// studio/lib/render-overlay.js). Nothing is sent anywhere. MIT licence, see LICENSE.
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, createReadStream, readdirSync } from "node:fs"; import { join, isAbsolute, resolve, basename } from "node:path"; import { createHash } from "node:crypto";

const MAX = 96 * 1024 * 1024, ID = /^[a-f0-9]{24}$/, TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };
const fail = (message, code = "bad_picture", status = 400) => { throw Object.assign(new Error(message), { code, status }); };

/** What a picture file is, from its own bytes: { ext: "png" | "jpg" | "webp", type, width, height }. Throws for anything else. */
export function imageInfo(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString("latin1", 12, 16) === "IHDR") return { ext: "png", type: TYPES.png, width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) { let o = 2; while (o + 9 < b.length) { if (b[o] !== 0xff) { o++; continue; } const m = b[o + 1]; if (m === 0xff) { o++; continue; } if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { o += 2; continue; }
      const len = b.readUInt16BE(o + 2); if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { ext: "jpg", type: TYPES.jpg, width: b.readUInt16BE(o + 7), height: b.readUInt16BE(o + 5) }; o += 2 + len; } fail("this JPG has no size in it: save it again from a picture editor"); }
  if (b.length > 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") { const k = b.toString("latin1", 12, 16);
    if (k === "VP8X") return { ext: "webp", type: TYPES.webp, width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) }; if (k === "VP8 ") return { ext: "webp", type: TYPES.webp, width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (k === "VP8L") { const v = b.readUInt32LE(21); return { ext: "webp", type: TYPES.webp, width: 1 + (v & 0x3fff), height: 1 + ((v >> 14) & 0x3fff) }; } }
  if (b.length > 4 && b.toString("latin1", 0, 5) === "%PDF-") fail("this is a PDF: save the page you need as a PNG or JPG picture first (in a PDF reader: Export, or a screenshot of the page), then add that picture", "pdf");
  fail("a reference picture must be a PNG, JPG or WebP file");
}

/** The store: add(bytes) -> { id, ext, type, width, height, bytes, file }; file(id) -> path or null. */
export function overlayStore(projectsRoot) {
  const dir = join(projectsRoot, "_studio", "overlays");
  const file = (id) => { if (!ID.test(String(id)) || !existsSync(dir)) return null; const n = readdirSync(dir).find((x) => x.startsWith(`${id}.`)); return n ? join(dir, n) : null; };
  const add = (b) => { if (b.length > MAX) fail(`the picture is ${(b.length / 1048576).toFixed(0)} MB: ${MAX / 1048576} MB at most. Save it smaller`, "too_large", 413); const info = imageInfo(b); if (!(info.width >= 2 && info.height >= 2 && info.width <= 32768 && info.height <= 32768)) fail(`the picture is ${info.width} by ${info.height} pixels: 2 to 32,768 a side`);
    const id = createHash("sha256").update(b).digest("hex").slice(0, 24), f = join(dir, `${id}.${info.ext}`); if (!existsSync(f)) { mkdirSync(dir, { recursive: true }); writeFileSync(f, b); } return { id, ...info, bytes: b.length, file: f }; };
  return { dir, file, add };
}

/**
 * The agent's routes:
 *   POST /api/render-studio/overlay              the picture's bytes -> { id, width, height, bytes, type }
 *   POST /api/render-studio/overlay/import       { path, store? } a picture file on this PC (full path) -> the same, with name (store: false only looks)
 *   GET  /api/render-studio/overlay/<id>         the picture
 *   GET  /api/render-studio/overlay/<id>/info    { id, width, height, bytes, type } (404 when this PC does not have it)
 */
export function overlayRoutes({ json, readBody, store }) {
  const pub = ({ file: _f, ext: _e, ...r }) => r;
  return async (req, res, p) => { if (p !== "/api/render-studio/overlay" && !p.startsWith("/api/render-studio/overlay/")) return false; const sub = p.slice("/api/render-studio/overlay".length);
    try {
      if (sub === "" && req.method === "POST") return json(res, 200, pub(store.add(await readBody(req, MAX))));
      if (sub === "/import" && req.method === "POST") { const b = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}"); if (typeof b.path !== "string" || !isAbsolute(b.path)) fail("path: the picture file's full path on this PC, for example C:\\Site\\plan.png"); const f = resolve(b.path);
        if (!existsSync(f) || !statSync(f).isFile()) fail(`no such file: ${f}`, "not_found", 404); if (statSync(f).size > MAX) fail(`the picture is ${(statSync(f).size / 1048576).toFixed(0)} MB: ${MAX / 1048576} MB at most`, "too_large", 413); const bytes = readFileSync(f); if (b.store === false) { const i = imageInfo(bytes); return json(res, 200, { id: null, type: i.type, width: i.width, height: i.height, bytes: bytes.length, name: basename(f) }); } /* a dry run: looked at, not kept */ return json(res, 200, { ...pub(store.add(bytes)), name: basename(f) }); }
      const m = sub.match(/^\/([a-f0-9]{24})(\/info)?$/); if (m && req.method === "GET") { const f = store.file(m[1]); if (!f) return json(res, 404, { error: "that reference picture is not on this PC", code: "not_found" });
        if (m[2]) { const b = readFileSync(f), i = imageInfo(b); return json(res, 200, { id: m[1], type: i.type, width: i.width, height: i.height, bytes: b.length }); }
        res.writeHead(200, { "Content-Type": TYPES[f.split(".").pop()] || "application/octet-stream", "Content-Length": statSync(f).size, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" }); createReadStream(f).pipe(res); return true; }
      return json(res, 404, { error: "unknown overlay endpoint" });
    } catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code || "error" }); }
  };
}

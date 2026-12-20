// The rendering studio's own routes on this PC: saving stills, turning rendered frames into an MP4 with FFmpeg, and saving
// and loading studio scenes (materials, light, cameras, walkthroughs, render queue). Used by the agent (src/agent.js) and by
// the host-app handler (src/bimja-host-routes.js). Everything stays on this PC: renders under <outRoot>/studio, scenes
// under <projectsRoot>/_studio.
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync, createReadStream, rmSync, createWriteStream } from "node:fs"; import { join, extname, basename } from "node:path"; import { spawn, spawnSync } from "node:child_process"; import { randomBytes } from "node:crypto";

const NAME = /^[\w][\w .()-]{0,79}$/; const SESSION = /^[\w-]{6,40}$/;
const clean = (s, d = "render") => String(s || d).replace(/[^\w .()-]+/g, "-").replace(/^[^\w]+/, "").slice(0, 80) || d;
const stamp = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
let ffmpegFound = null; export const hasFfmpeg = () => (ffmpegFound ??= spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0);
export const SCENE_FORMAT = "bimja-studio-scene";

/**
 * Returns handle(req, res, path, body) -> Promise<boolean>. body() reads the request body (a Buffer). json(res, code, obj) answers.
 * Routes (under /api/render-studio): GET status; POST still?name= (PNG body); POST file?name=&ext=jpg|png|mp4 (a finished render); POST video {name, fps} -> session;
 * POST video/<session>/frame/<n> (PNG body); POST video/<session>/encode; GET files/<rel> (a render); GET scenes; GET|POST scenes/<name>.
 */
export function renderStudioRoutes({ outRoot, projectsRoot }) {
  const out = join(outRoot, "studio"), scenes = join(projectsRoot, "_studio"); const sessions = new Map();
  const json = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); return true; };
  const fileInfo = (f) => ({ file: f, url: `/api/render-studio/files/${encodeURIComponent(f.slice(out.length + 1).split(/[\\/]/).join("/"))}`, bytes: statSync(f).size });
  return async function handle(req, res, p, body) {
    if (!p.startsWith("/api/render-studio/") && p !== "/api/render-studio") return false; const sub = p.slice("/api/render-studio".length) || "/"; const url = new URL(req.url, "http://local");
    if (sub === "/status") return json(res, 200, { ffmpeg: hasFfmpeg(), renders: out, scenes });
    if (sub === "/still" && req.method === "POST") { const png = await body(64 * 1024 * 1024); if (png.subarray(1, 4).toString() !== "PNG") return json(res, 400, { error: "send a PNG" });
      const dir = join(out, stamp().slice(0, 10)); mkdirSync(dir, { recursive: true }); const f = join(dir, `${clean(url.searchParams.get("name"), "still")}-${stamp().slice(11)}.png`); writeFileSync(f, png); return json(res, 200, fileInfo(f)); }
    // a finished render made by the browser (an image, or an MP4 it encoded itself): POST file?name=&ext=jpg|png|mp4 with the bytes
    if (sub === "/file" && req.method === "POST") { const ext = String(url.searchParams.get("ext") || "").toLowerCase(); const b = await body(ext === "mp4" ? 3 * 1024 * 1024 * 1024 : 128 * 1024 * 1024);
      const ok = ext === "png" ? b.subarray(1, 4).toString() === "PNG" : ext === "jpg" ? b[0] === 0xff && b[1] === 0xd8 : ext === "mp4" ? b.subarray(4, 8).toString() === "ftyp" : false;
      if (!ok) return json(res, 400, { error: "send a PNG, JPG or MP4 file with ext=png, jpg or mp4" });
      const dir = join(out, stamp().slice(0, 10)); mkdirSync(dir, { recursive: true }); const f = join(dir, `${clean(url.searchParams.get("name"), ext === "mp4" ? "video" : "image")}-${stamp().slice(11)}.${ext}`); writeFileSync(f, b); return json(res, 200, fileInfo(f)); }
    if (sub === "/video" && req.method === "POST") { const b = JSON.parse((await body(64 * 1024)).toString("utf8") || "{}"); const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
      const dir = join(out, stamp().slice(0, 10), `${clean(b.name, "walkthrough")}-${stamp().slice(11)}`); mkdirSync(join(dir, "frames"), { recursive: true });
      sessions.set(id, { dir, name: clean(b.name, "walkthrough"), fps: Math.max(1, Math.min(120, Number(b.fps) || 30)), frames: 0 }); return json(res, 200, { session: id, dir, ffmpeg: hasFfmpeg() }); }
    let m = sub.match(/^\/video\/([\w-]+)\/frame\/(\d{1,6})$/);
    if (m && req.method === "POST") { const s = SESSION.test(m[1]) && sessions.get(m[1]); if (!s) return json(res, 404, { error: "no such video session" }); const png = await body(64 * 1024 * 1024); if (png.subarray(1, 4).toString() !== "PNG") return json(res, 400, { error: "send a PNG" });
      writeFileSync(join(s.dir, "frames", `frame_${String(Number(m[2])).padStart(5, "0")}.png`), png); s.frames++; return json(res, 200, { frames: s.frames }); }
    m = sub.match(/^\/video\/([\w-]+)\/encode$/);
    if (m && req.method === "POST") { const s = SESSION.test(m[1]) && sessions.get(m[1]); if (!s) return json(res, 404, { error: "no such video session" });
      if (!hasFfmpeg()) return json(res, 200, { encoded: false, folder: join(s.dir, "frames"), frames: s.frames, note: "FFmpeg is not installed, so the frames were kept as PNG files. Install it (winget install Gyan.FFmpeg) and press Render again, or encode the folder yourself." });
      const mp4 = join(s.dir, `${s.name}.mp4`);
      const code = await new Promise((ok) => { const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(s.fps), "-i", join(s.dir, "frames", "frame_%05d.png"), "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4], { stdio: ["ignore", "ignore", "pipe"] }); let err = ""; ff.stderr.on("data", (d) => { err += d; }); ff.on("close", (c) => ok(c === 0 ? 0 : err || `exit ${c}`)); });
      if (code !== 0) return json(res, 500, { error: `FFmpeg failed: ${String(code).slice(-400)}` });
      sessions.delete(m[1]); if (url.searchParams.get("keep_frames") !== "1") rmSync(join(s.dir, "frames"), { recursive: true, force: true });
      return json(res, 200, { encoded: true, ...fileInfo(mp4), frames: s.frames, fps: s.fps }); }
    m = sub.match(/^\/files\/(.+)$/);
    if (m && req.method === "GET") { const rel = decodeURIComponent(m[1]); if (rel.split("/").some((x) => x === ".." || x === "")) return json(res, 400, { error: "bad path" }); const f = join(out, ...rel.split("/"));
      if (!existsSync(f) || !statSync(f).isFile()) return json(res, 404, { error: "no such render" }); res.writeHead(200, { "Content-Type": { ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4" }[extname(f)] || "application/octet-stream", "Content-Length": statSync(f).size }); createReadStream(f).pipe(res); return true; }
    if (sub === "/scenes" && req.method === "GET") { mkdirSync(scenes, { recursive: true }); return json(res, 200, { scenes: readdirSync(scenes).filter((n) => n.endsWith(".json")).map((n) => ({ name: basename(n, ".json"), modified: statSync(join(scenes, n)).mtime.toISOString() })).sort((a, b) => b.modified.localeCompare(a.modified)) }); }
    m = sub.match(/^\/scenes\/([^/]+)$/);
    if (m) { const name = decodeURIComponent(m[1]); if (!NAME.test(name)) return json(res, 400, { error: "scene name: letters, digits, spaces, . ( ) - _" }); const f = join(scenes, `${name}.json`);
      if (req.method === "POST") { const j = JSON.parse((await body(16 * 1024 * 1024)).toString("utf8")); if (j.format !== SCENE_FORMAT) return json(res, 400, { error: `not a studio scene (format ${SCENE_FORMAT})` }); mkdirSync(scenes, { recursive: true }); writeFileSync(f, JSON.stringify({ ...j, saved: new Date().toISOString() }, null, 1)); return json(res, 200, { saved: name, file: f }); }
      if (!existsSync(f)) return json(res, 404, { error: "no such scene" }); return json(res, 200, JSON.parse(readFileSync(f, "utf8"))); }
    return json(res, 404, { error: "unknown render-studio endpoint" });
  };
}

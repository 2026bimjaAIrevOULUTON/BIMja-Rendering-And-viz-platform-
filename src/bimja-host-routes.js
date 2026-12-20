// Mount the local rendering studio inside another Node web app (your host app), under a path such as /bimja, without the rest of
// BIMja Render. One function: it serves the studio page and its scripts, three.js, and the two .bimja routes the studio reads
// (the library list and range reads). Plain Node http, and Express or any framework that hands over (req, res).
//
//   import { bimjaStudioHandler } from "./vendor/bimja/src/bimja-host-routes.js";
//   const bimja = bimjaStudioHandler({ mount: "/bimja", projectsRoot: "C:/BIMja/projects" });
//   http.createServer(async (req, res) => { if (await bimja(req, res)) return; /* your app's routes */ });
//   // Express: app.use((req, res, next) => bimja(req, res).then((done) => done || next(), next));
//
// The studio is then at http://127.0.0.1:<port>/bimja/render.html. token: when set, the API needs it (open the page with
// #token=<token>); leave it unset when your app already checks who may use it. Files are only read inside the roots.
import { createReadStream, existsSync, statSync } from "node:fs"; import { join, resolve, dirname, extname, normalize, sep } from "node:path"; import { fileURLToPath } from "node:url"; import { timingSafeEqual } from "node:crypto";
import { listBimja, bimjaFile, bimjaRoots } from "./bimja-library.js"; import { renderStudioRoutes } from "./render-studio-api.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".bimja": "application/octet-stream" };

export function bimjaStudioHandler({ outRoot = join(HERE, "..", "renders"), mount = "/bimja", studioDir = join(HERE, "..", "studio"), threeDir = join(HERE, "..", "node_modules", "three"), vendorThreeDir = join(HERE, "..", "vendor", "three"), projectsRoot = join(HERE, "..", "projects"), roots, token = null, threeCdn = "https://cdn.jsdelivr.net/npm/three@0.187.0/" } = {}) {
  mount = "/" + mount.replace(/^\/+|\/+$/g, ""); if (mount === "/") mount = "";
  studioDir = resolve(studioDir); threeDir = resolve(threeDir); vendorThreeDir = resolve(vendorThreeDir);
  const under = (base, rel) => { const p = normalize(join(base, rel)); return p.startsWith(base + sep) ? p : null; };
  const file = (res, f) => { res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream", "Cache-Control": "no-store" }); createReadStream(f).pipe(res); return true; };
  const json = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(body)); return true; };
  const tok = token ? Buffer.from(token) : null;
  const authed = (req, url) => { if (!tok) return true; const h = Buffer.from((req.headers.authorization || "").replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || ""); return h.length === tok.length && timingSafeEqual(h, tok); };
  const studio = renderStudioRoutes({ outRoot, projectsRoot }); // stills, videos (FFmpeg) and saved studio scenes
  const body = (req) => (limit) => new Promise((ok, no) => { const ch = []; let n = 0; req.on("data", (d) => { n += d.length; if (n > limit) { no(Object.assign(new Error("body too large"), { status: 413 })); req.destroy(); } else ch.push(d); }); req.on("end", () => ok(Buffer.concat(ch))); req.on("error", no); });
  return async function handle(req, res) {
    const url = new URL(req.url, "http://local"); let p = decodeURIComponent(url.pathname);
    if (mount && p !== mount && !p.startsWith(mount + "/")) return false; p = p.slice(mount.length) || "/";
    if (p === "/") { res.writeHead(302, { Location: `${mount}/render.html` }); res.end(); return true; }
    if (p.startsWith("/vendor/three/")) { for (const d of [threeDir, vendorThreeDir]) { const f = under(d, p.slice(14)); if (f && existsSync(f) && statSync(f).isFile()) return file(res, f); } res.writeHead(302, { Location: threeCdn + p.slice(14) }); res.end(); return true; }
    if (p.startsWith("/api/")) {
      if (!authed(req, url)) return json(res, 401, { error: "token required" });
      try { if (await studio(req, res, p, body(req))) return true; } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      const R = roots || bimjaRoots({ projectsRoot });
      if (p === "/api/bimja") return json(res, 200, listBimja(R));
      const m = p.match(/^\/api\/bimja\/file\/([\w-]+)$/); if (!m) return json(res, 404, { error: "unknown endpoint" });
      const f = bimjaFile(R, m[1]); if (!f) return json(res, 404, { error: "no such .bimja file" });
      const size = statSync(f).size; const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
      if (!r) { res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": size, "Accept-Ranges": "bytes" }); createReadStream(f).pipe(res); return true; }
      const a = Number(r[1]), b = Math.min(size - 1, r[2] ? Number(r[2]) : size - 1); if (a > b) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); res.end(); return true; }
      res.writeHead(206, { "Content-Type": "application/octet-stream", "Content-Length": b - a + 1, "Content-Range": `bytes ${a}-${b}/${size}`, "Accept-Ranges": "bytes" }); createReadStream(f, { start: a, end: b }).pipe(res); return true;
    }
    const f = under(studioDir, p.slice(1)); if (f && existsSync(f) && statSync(f).isFile()) return file(res, f);
    return false;
  };
}

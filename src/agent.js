// The PC agent: serves the web studio and a small render API on 127.0.0.1 only, protected by a token.
// `bimja-render serve` prints  http://127.0.0.1:7788/#token=...  — open it and the studio is connected to Blender here.
// The hosted studio (GitHub Pages) can also connect to this agent: paste the agent URL and token in Engines.
import http from "node:http"; import { readFileSync, existsSync, statSync, createReadStream, createWriteStream, rmSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join, resolve, dirname, extname, normalize, sep, isAbsolute } from "node:path"; import { fileURLToPath } from "node:url"; import { randomBytes, timingSafeEqual } from "node:crypto";
import { detectEngines } from "./engines.js"; import { detectHardware } from "./hardware.js"; import { startJob, jobs, publicJob, cancelJob } from "./blender.js"; import { estimate, checkJob } from "./job.js";
import { isUsd, usdStatus } from "./usd.js"; import { isGltf } from "./gltf-import.js";
import { updateProject, projectSummary, editViz, setPath, renderJobs, sketchProject, planProject, setViewpoint, setMaterial, clearMaterials, select } from "./viz.js";
import { writeState, clearState, setLocalStudio } from "./studio.js"; import { bimjaRoots, listBimja, bimjaFile } from "./bimja-library.js"; import { renderStudioRoutes } from "./render-studio-api.js"; import { overlayRoutes, overlayStore } from "./site-overlay.js"; import { commandRoutes } from "./studio-commands.js"; import { projectRoutes } from "./studio-project.js"; import { siteContextRoutes } from "./site-context.js"; import { buildingRoutes } from "./open-buildings.js"; import { studioChatRoutes } from "./studio-chat.js"; import { isBimja } from "./bimja.js"; import { skillRoutes } from "./skills-online.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."); const STUDIO = join(ROOT, "studio");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".webm": "video/webm", ".svg": "image/svg+xml", ".glb": "model/gltf-binary", ".frag": "application/octet-stream", ".hdr": "application/octet-stream", ".bimja": "application/octet-stream", ".mjs": "text/javascript", ".wasm": "application/wasm" };
const THREE_DIRS = [join(ROOT, "node_modules", "three"), join(ROOT, "vendor", "three")]; const THREE_CDN = "https://cdn.jsdelivr.net/npm/three@0.187.0/"; // npm install, else the copy shipped in the zip (scripts/vendor-three.mjs), else the CDN
const ALLOWED_ORIGINS = [/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/, /^https:\/\/2026bimjaairevouluton\.github\.io$/i, ...(process.env.BIMJA_RENDER_ORIGINS || "").split(",").filter(Boolean).map((o) => new RegExp(`^${o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`))];

const PROJECT = /^[\w][\w.-]{0,63}$/;
const bad = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };
const runningJobs = () => [...jobs.values()].filter((r) => ["starting", "rendering", "encoding"].includes(r.status)).length;

export function createAgent({ port = 7788, host = "127.0.0.1", token = process.env.BIMJA_RENDER_TOKEN || randomBytes(18).toString("base64url"), outRoot = join(ROOT, "renders"), projectsRoot = process.env.BIMJA_PROJECTS || join(ROOT, "projects"), state = false, chat } = {}) {
  if (!["127.0.0.1", "::1", "localhost"].includes(host) && !process.env.BIMJA_RENDER_ALLOW_REMOTE) throw new Error("The agent only listens on this PC (127.0.0.1). Use an SSH tunnel for remote access.");
  const scenes = join(outRoot, "_scenes"); mkdirSync(scenes, { recursive: true });
  const tok = Buffer.from(token);
  const authed = (req, url) => { const h = (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || ""; const b = Buffer.from(h); return b.length === tok.length && timingSafeEqual(b, tok); };
  const send = (res, code, body, type = "application/json") => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(type === "application/json" ? JSON.stringify(body) : body); };
  const readBody = (req, limit = 512 * 1024 * 1024) => new Promise((ok, no) => { const ch = []; let n = 0; req.on("data", (d) => { n += d.length; if (n > limit) { no(Object.assign(new Error("body too large"), { status: 413 })); req.destroy(); } else ch.push(d); }); req.on("end", () => ok(Buffer.concat(ch))); req.on("error", no); });
  // a model upload goes straight to disk (flat USD exports run to gigabytes), capped by BIMJA_MAX_UPLOAD_GB (default 16)
  const MAX_UPLOAD = Number(process.env.BIMJA_MAX_UPLOAD_GB || 16) * 1024 ** 3;
  const saveUpload = (req, file) => new Promise((ok, no) => { const out = createWriteStream(file); let n = 0;
    const stop = (e) => { req.unpipe(out); out.destroy(); rmSync(file, { force: true }); no(e); };
    req.on("data", (d) => { n += d.length; if (n > MAX_UPLOAD) { stop(Object.assign(new Error(`upload larger than ${MAX_UPLOAD / 1024 ** 3} GB (set BIMJA_MAX_UPLOAD_GB)`), { status: 413 })); req.destroy(); } });
    req.on("error", stop); out.on("error", stop); out.on("finish", () => ok(n)); req.pipe(out); });
  const fileUnder = (base, rel) => { const p = normalize(join(base, rel)); return p.startsWith(base + sep) ? p : null; };
  // live link to the open studio tabs (server-sent events): the chat, MCP tools and the plugin steer what the person sees
  const tabs = new Set(); let lastShow = null;
  const broadcast = (cmd, page) => { const m = { ...cmd, at: Date.now() }; if (m.type === "show") lastShow = m; const line = `data: ${JSON.stringify(m)}\n\n`; let n = 0; for (const t of tabs) if (!page || t.page === page) { t.write(line); n++; } return { tabs: n }; };
  // .bimja folders: the fixed ones (bimja-library.js) plus folders the Navisworks add-in exported to in this session (added at the end, so file ids stay the same)
  const extraRoots = []; const roots = () => [...new Set([...bimjaRoots({ projectsRoot }), ...extraRoots])];
  const app = { broadcast, projectsRoot, outRoot, tabs: () => tabs.size, chat };
  const studioRoutes = renderStudioRoutes({ outRoot, projectsRoot }); // the rendering studio's stills, videos and scenes
  // command files for the rendering studio: sent to the studio page opened last (one page runs them, not every tab)
  const commands = commandRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody, sendToPage: (msg) => { const page = [...tabs].filter((t) => t.page === "render").pop(); if (!page) return false; page.write(`data: ${JSON.stringify({ ...msg, at: Date.now() })}\n\n`); return true; } });
  const studioChat = studioChatRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody, chat, projectsRoot }); const skills = skillRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody });
  const overlays = overlayStore(projectsRoot), overlayPics = overlayRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody, store: overlays }); /* reference pictures laid over the site */
  const projectFiles = projectRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody, modelFile: (id) => bimjaFile(roots(), id), rendersRoot: join(outRoot, "studio"), appVersion: PKG.version, overlays }); /* a whole project as one .bimjaapp file */
  const buildings = buildingRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody }); /* open building data from a file */
  const siteContext = siteContextRoutes({ json: (res, code, body) => { send(res, code, body); return true; }, readBody });
  async function liveRoutes(req, res, url, p) { // chat box, studio commands and MCP over HTTP (Streamable HTTP, JSON responses)
    if (p === "/api/events") { res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" }); res.write(`retry: 2000\ndata: ${JSON.stringify({ type: "hello", tabs: tabs.size + 1 })}\n\n`);
      res.page = url.searchParams.get("page") || ""; tabs.add(res); const ping = setInterval(() => res.write(": ping\n\n"), 25000); req.on("close", () => { clearInterval(ping); tabs.delete(res); }); return true; }
    if (p === "/api/studio/command" && req.method === "POST") { const b = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}"); const { showCommand } = await import("./studio.js");
      send(res, 200, broadcast(b.type === "show" || !b.type ? await showCommand(b, projectsRoot) : bad("type: show"))); return true; }
    if (p === "/api/studio/status") { const { chatStatus } = await import("./chat.js"); send(res, 200, { tabs: tabs.size, projects_root: projectsRoot, last_show: lastShow, chat: await chatStatus(chat) }); return true; }
    if (p === "/api/chat/status") { const { chatStatus } = await import("./chat.js"); send(res, 200, await chatStatus(chat)); return true; }
    if (p === "/api/chat" && req.method === "POST") { const { chatTurn } = await import("./chat.js"); const b = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString("utf8") || "{}"); send(res, 200, await chatTurn(b, app)); return true; }
    if (p === "/mcp") { if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }); res.end(); return true; } const { handleRpc } = await import("./mcp.js");
      const msg = JSON.parse((await readBody(req, 8 * 1024 * 1024)).toString("utf8")); const batch = Array.isArray(msg); const out = (await Promise.all((batch ? msg : [msg]).map((m) => handleRpc(m)))).filter(Boolean);
      if (!out.length) { res.writeHead(202); res.end(); return true; } send(res, 200, batch ? out : out[0]); return true; }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || host}`); const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.some((r) => r.test(origin))) { res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin"); res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Range"); res.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length"); res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS"); res.setHeader("Access-Control-Allow-Private-Network", "true"); }
    if (req.method === "OPTIONS") return send(res, 204, "", "text/plain");
    try {
      const p = url.pathname;
      if (p.startsWith("/vendor/three/")) { // three.js for the rendering studio: node_modules, else vendor/three (both offline), else the same version from the CDN
        const rel = decodeURIComponent(p.slice("/vendor/three/".length)); const f = THREE_DIRS.map((d) => fileUnder(d, rel)).find((c) => c && existsSync(c) && !statSync(c).isDirectory());
        if (f && existsSync(f) && !statSync(f).isDirectory()) { res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "text/javascript", "Cache-Control": "max-age=3600" }); return createReadStream(f).pipe(res); }
        res.writeHead(302, { Location: THREE_CDN + p.slice("/vendor/three/".length) }); return res.end(); }
      if (p.startsWith("/vendor/3d-tiles-renderer/")) { /* the 3D tiles renderer of the studio's live globe: node_modules, else the copy shipped in the zip */
        const rel = decodeURIComponent(p.slice("/vendor/3d-tiles-renderer/".length)); const f = [join(ROOT, "node_modules", "3d-tiles-renderer"), join(ROOT, "vendor", "3d-tiles-renderer")].map((d) => fileUnder(d, rel)).find((c) => c && existsSync(c) && !statSync(c).isDirectory());
        if (f) { res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "text/javascript", "Cache-Control": "max-age=3600" }); return createReadStream(f).pipe(res); } return send(res, 404, { error: "not found" }); }
      if (!p.startsWith("/api/") && p !== "/mcp") { // the studio itself
        const f = fileUnder(STUDIO, p === "/" ? "index.html" : decodeURIComponent(p.slice(1))); if (!f || !existsSync(f) || statSync(f).isDirectory()) return send(res, 404, "not found", "text/plain");
        res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream" }); return createReadStream(f).pipe(res);
      }
      if (p === "/api/health") return send(res, 200, { ok: true, name: "bimja-render-agent", version: PKG.version });
      if ((p === "/mcp" || p.startsWith("/api/")) && origin && !ALLOWED_ORIGINS.some((r) => r.test(origin))) return send(res, 403, { error: "origin not allowed" });
      if (!authed(req, url)) return send(res, 401, { error: "token required (Authorization: Bearer <token>)" });
      if (await liveRoutes(req, res, url, p)) return;
      if (p === "/api/engines") return send(res, 200, { engines: detectEngines() });
      if (p === "/api/hardware") return send(res, 200, detectHardware({ busy: runningJobs() })); // used by the studio to pick PC or cloud
      if (p === "/api/scenes" && req.method === "POST") { const b = await readBody(req); const j = JSON.parse(b.toString("utf8")); if (j.format !== "bimja-render-scene") return send(res, 400, { error: "not a BIMja render scene (format: bimja-render-scene)" });
        const f = join(scenes, `${Date.now()}-${randomBytes(3).toString("hex")}.json`); writeFileSync(f, b); return send(res, 200, { scene: f, elements: j.elements?.length || 0 }); }
      if (p === "/api/estimate" && req.method === "POST") return send(res, 200, estimate(JSON.parse((await readBody(req)).toString("utf8"))));
      if (p === "/api/jobs" && req.method === "POST") { const j = JSON.parse((await readBody(req)).toString("utf8")); checkJob(structuredClone(j)); return send(res, 200, publicJob(startJob(j, { outRoot }))); }
      if (p === "/api/jobs") return send(res, 200, { jobs: [...jobs.values()].map(publicJob).reverse() });
      let m = p.match(/^\/api\/jobs\/([\w.-]+)$/); if (m) { const r = jobs.get(m[1]); return r ? send(res, 200, publicJob(r)) : send(res, 404, { error: "no such job" }); }
      m = p.match(/^\/api\/jobs\/([\w.-]+)\/cancel$/); if (m && req.method === "POST") { const r = cancelJob(m[1]); return r ? send(res, 200, r) : send(res, 404, { error: "no such job" }); }
      // viz projects under projectsRoot: the real-time viewer loads model.frag + viz.json from here and saves recorded walkthroughs back
      if (p === "/api/projects") { mkdirSync(projectsRoot, { recursive: true }); const list = readdirSync(projectsRoot).filter((n) => PROJECT.test(n) && existsSync(join(projectsRoot, n, "scene.json")));
        return send(res, 200, { root: projectsRoot, projects: list.map((n) => { try { const s = projectSummary(join(projectsRoot, n)); return { id: n, name: s.name, elements: s.elements, fragments: !!s.fragments, viewpoints: s.viz.viewpoints.length, paths: Object.keys(s.viz.paths).length }; } catch (e) { return { id: n, error: e.message }; } }) }); }
      if (p === "/api/render-studio/live") { // the Navisworks add-in tells the open rendering-studio pages about .bimja files it wrote (Export BIMja, Send / Update, Project)
        const pages = () => [...tabs].filter((t) => t.page === "render").length;
        if (req.method !== "POST") return send(res, 200, { tabs: pages() });
        const b = JSON.parse((await readBody(req, 256 * 1024)).toString("utf8") || "{}"); if (!["open", "add", "update", "save"].includes(b.action)) return send(res, 400, { error: "action: open, add, update or save" });
        const project = typeof b.project === "string" && /^[\w][\w .()-]{0,79}$/.test(b.project) ? b.project : null; if (b.action === "save" && !project) return send(res, 400, { error: "save needs a project name (letters, digits, spaces, . ( ) - _)" });
        const want = (Array.isArray(b.files) ? b.files : []).slice(0, 500).filter((f) => typeof f === "string" && isAbsolute(f) && isBimja(f)).map((f) => resolve(f)); const missing = want.filter((f) => !existsSync(f));
        const find = () => { const lib = want.length ? listBimja(roots()).files : []; return want.map((f) => lib.find((x) => join(x.root, x.folder === "." ? "" : x.folder, x.name) === f) || null); };
        let found = find(); const add = [...new Set(want.filter((f, i) => !found[i] && existsSync(f)).map((f) => dirname(f)))]; // a folder the Library does not list yet: it joins for this session (only .bimja files are ever served from it)
        if (add.length) { extraRoots.push(...add.filter((d) => !extraRoots.includes(d))); found = find(); }
        const files = found.filter(Boolean).map(({ id, name, size }) => ({ id, name, size }));
        return send(res, 200, { ...broadcast({ type: "bimja", action: b.action, files, project }, "render"), files: files.length, missing: missing.length }); }
      if (p === "/api/render-studio/navisworks-materials") { // the material editor's "Sync from Navisworks": the open model's materials as they are now, through the add-in
        try { const { bridgeCall } = await import("./navisworks.js"); return send(res, 200, await bridgeCall(`/api/materials?scope=${["selection", "export", "all"].includes(url.searchParams.get("scope")) ? url.searchParams.get("scope") : "auto"}&max_seconds=${Math.max(5, Math.min(120, Number(url.searchParams.get("max_seconds")) || 30))}`, { timeoutMs: 150000 })); }
        catch (e) { return send(res, e.code === "not_connected" || e.code === "stale_bridge" ? 503 : e.status || 502, { error: e.code === "not_connected" || e.code === "stale_bridge" ? "Navisworks is not connected. Open the model in Navisworks (with the BIMja add-in installed), press Connect on the BIMja tab, then sync again." : e.code === "timeout" ? "Navisworks did not answer in time: it is busy (an export or a dialog box), or the model is very large. Select the part you changed in Navisworks and sync again: it then reads only the selection." : e.message, code: e.code || "bridge_error" }); } }
      if (await commands(req, res, p, url)) return; if (await projectFiles(req, res, p)) return; if (await siteContext(req, res, p)) return; if (await buildings(req, res, p, url)) return; if (await overlayPics(req, res, p)) return; if (await studioChat(req, res, p)) return; if (await skills(req, res, p)) return;
      if (await studioRoutes(req, res, p, (limit) => readBody(req, limit))) return;
      // .bimja files on this PC (project folders, the add-in's export folder, BIMJA_FILES): listed, then read by range by the rendering studio
      if (p === "/api/bimja") return send(res, 200, listBimja(roots()));
      m = p.match(/^\/api\/bimja\/file\/([\w-]+)$/); if (m) { const f = bimjaFile(roots(), m[1]); if (!f) return send(res, 404, { error: "no such .bimja file" });
        const size = statSync(f).size; const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
        if (range) { const a = Number(range[1]), b = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1); if (a > b || a >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); return res.end(); }
          res.writeHead(206, { "Content-Type": "application/octet-stream", "Content-Length": b - a + 1, "Content-Range": `bytes ${a}-${b}/${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" }); return createReadStream(f, { start: a, end: b }).pipe(res); }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" }); return createReadStream(f).pipe(res); }
      if (p === "/api/usd") return send(res, 200, usdStatus()); // can this PC import USD (Python + usd-core)? The web app asks before an upload
      m = p.match(/^\/api\/projects\/([\w.-]+)\/import$/); if (m && req.method === "POST") { // upload a model file from the web app: .ifc, OpenUSD (.usd .usda .usdc .usdz) or GLB
        if (!PROJECT.test(m[1])) return send(res, 400, { error: "project id: letters, digits, . _ -" }); const name = String(url.searchParams.get("file") || ""); const ext = (name.match(/\.(ifc|usd|usda|usdc|usdz|glb|gltf)$/i) || [])[1];
        if (!ext) return send(res, 400, { error: "file must be .ifc, .usd, .usda, .usdc, .usdz, .glb or .gltf" }); const usd = isUsd(name);
        if (isGltf(name)) { // GLB: saved under uploads/ and moved into source/models/ (no second copy); add=1 federates it with the project's other GLBs
          const dir = join(projectsRoot, m[1]); const key = name.replace(/^.*[\\/]/, "").replace(/\.(glb|gltf)$/i, "").replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "").slice(0, 60) || "model";
          mkdirSync(join(dir, "uploads"), { recursive: true }); const f = join(dir, "uploads", `${key}.${ext.toLowerCase()}`); await saveUpload(req, f);
          try { return send(res, 200, await updateProject(dir, f, { name: url.searchParams.get("name") || m[1], add: url.searchParams.get("add") === "1", move: true, keys: [key] })); } finally { rmSync(f, { force: true }); } }
        if (usd) { const st = usdStatus(); if (!st.ready) return send(res, 503, { error: `USD import needs Python with usd-core and numpy on this PC: ${st.install}`, code: "missing_dependency", install: st.install }); }
        const dir = join(projectsRoot, m[1]); mkdirSync(join(dir, "source"), { recursive: true }); const f = join(dir, "source", `upload.${ext.toLowerCase()}`); await saveUpload(req, f);
        const o = { name: url.searchParams.get("name") || m[1] }; for (const k of ["simplify", "properties"]) if (url.searchParams.get(k)) o[k] = url.searchParams.get(k);
        return send(res, 200, await updateProject(dir, f, o)); }
      m = p.match(/^\/api\/projects\/([\w.-]+)\/ifc$/); if (m && req.method === "POST") { // upload an IFC: scene.json, model.frag, auto walkthroughs
        if (!PROJECT.test(m[1])) return send(res, 400, { error: "project id: letters, digits, . _ -" }); const dir = join(projectsRoot, m[1]); mkdirSync(join(dir, "source"), { recursive: true });
        const f = join(dir, "source", "upload.ifc"); writeFileSync(f, await readBody(req)); return send(res, 200, await updateProject(dir, f, { name: url.searchParams.get("name") || m[1] })); }
      m = p.match(/^\/api\/projects\/([\w.-]+)\/(model\.frag|viz\.json|scene\.json|bimja-project\.json|fragments\/index\.json|fragments\/part-\d{3,5}\.frag)$/); if (m) { const f = PROJECT.test(m[1]) && join(projectsRoot, m[1], m[2]);
        if (!f || !existsSync(f)) return send(res, 404, { error: "no such project file" }); res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream", "Content-Length": statSync(f).size, "Cache-Control": "no-store" }); return createReadStream(f).pipe(res); }
      m = p.match(/^\/api\/projects\/([\w.-]+)\/paths$/); if (m && req.method === "POST") { // a walkthrough recorded in the viewer becomes a viz path Blender can render
        if (!PROJECT.test(m[1])) return send(res, 400, { error: "bad project id" }); const b = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString("utf8"));
        const out = editViz(join(projectsRoot, m[1]), (v) => { const r = setPath(v, b); v.paths[b.name].source = "viewer"; return r; }); return send(res, 200, out); }
      m = p.match(/^\/api\/projects\/([\w.-]+)\/summary$/); if (m) return PROJECT.test(m[1]) ? send(res, 200, projectSummary(join(projectsRoot, m[1]))) : send(res, 400, { error: "bad project id" });
      // sketch mode, viewpoints and materials from the viewer (the same edits the agent tools make)
      m = p.match(/^\/api\/projects\/([\w.-]+)\/plan\.svg$/); if (m) { if (!PROJECT.test(m[1])) return send(res, 400, { error: "bad project id" }); const q = url.searchParams; const num = (k) => (q.get(k) === null || q.get(k) === "" ? undefined : Number(q.get(k)));
        const r = planProject(join(projectsRoot, m[1]), { level: q.get("level") || undefined, floor_z: num("floor_z"), eye_height: num("eye_height"), paths: q.get("paths") ? q.get("paths").split("|") : undefined });
        const body = Buffer.from(r.svg); res.writeHead(200, { "Content-Type": "image/svg+xml", "Content-Length": body.length, "Cache-Control": "no-store" }); return res.end(body); }
      m = p.match(/^\/api\/projects\/([\w.-]+)\/(sketch|viewpoints|materials)$/); if (m && req.method === "POST") { if (!PROJECT.test(m[1])) return send(res, 400, { error: "bad project id" });
        const dir = join(projectsRoot, m[1]); const b = JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8") || "{}");
        if (m[2] === "sketch") return send(res, 200, sketchProject(dir, b));
        if (m[2] === "viewpoints") return send(res, 200, editViz(dir, (v, scene) => setViewpoint(v, scene, b)));
        return send(res, 200, editViz(dir, (v, scene) => (b.clear ? { removed_rules: clearMaterials(v, b.select) } : { material: setMaterial(v, b.select && typeof b.select === "object" ? b.select : bad("select is required, e.g. {ids: [...]}"), b.material ?? bad("material is required")), elements: select(scene, b.select).length, rules: v.materials.length }))); }
      m = p.match(/^\/api\/projects\/([\w.-]+)\/render-jobs$/); if (m && req.method === "POST") { if (!PROJECT.test(m[1])) return send(res, 400, { error: "bad project id" });
        const b = JSON.parse((await readBody(req, 1024 * 1024)).toString("utf8") || "{}"); return send(res, 200, renderJobs(join(projectsRoot, m[1]), b)); }
      m = p.match(/^\/api\/files\/([\w.-]+)\/(.+)$/); if (m) { const r = jobs.get(m[1]); const f = r && fileUnder(r.dir, decodeURIComponent(m[2]));
        if (!f || !existsSync(f)) return send(res, 404, { error: "no such file" }); res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream", "Content-Length": statSync(f).size }); return createReadStream(f).pipe(res); }
      return send(res, 404, { error: "unknown endpoint" });
    } catch (e) { return send(res, e.status || (e.code === "bad_arg" ? 400 : 500), { error: e.message }); }
  });
  const listen = () => new Promise((ok, no) => { server.once("error", no); server.listen(port, host, () => { server.off("error", no); const base = `http://${host}:${server.address().port}`; const link = `${base}/#token=${token}`;
    if (state) { const s = { base, token, link, port: server.address().port, pid: process.pid, projects_root: projectsRoot, root: ROOT, started: new Date().toISOString() }; setLocalStudio({ ...s, broadcast }); writeState(s);
      const bye = () => clearState(); process.once("exit", bye); server.once("close", () => { setLocalStudio(null); bye(); process.off("exit", bye); }); }
    ok(link); }); });
  return { server, token, broadcast, listen };
}

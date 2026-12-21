// Skills and setups, updated from this repository online. The plugin (Claude Code) and the studio's own chat read the role
// skills (discipline lead, engineering, design manager, VDC) and the setups packs through here; a newer version published on
// the repository's main branch can be fetched and installed without a new zip or a reinstall.
//
// Safe by construction:
//  - one source only: raw.githubusercontent.com/<this repository>/main/ (BIMJA_SKILLS_SOURCE may point at 127.0.0.1 or
//    localhost for tests; any other address is refused);
//  - the catalogue (skills/catalog.json) names every file with its size and SHA-256; a file that does not match, is not .md or
//    .json, or has a path outside skills/ and plugin/skills/ is refused;
//  - nothing is written or used until the person has seen what changes (check) and confirmed it with the code the check gave
//    (install). Files are text the assistant reads (skills) or data the studio checks (setups); nothing fetched is ever run.
//  - installed files live in BIMJA_SKILLS_DIR, else %LOCALAPPDATA%\BIMja\skills (Windows) or ~/.bimja/skills; removing that
//    folder goes back to the versions shipped with the app.
// MIT licence, see LICENSE.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs"; import { join, dirname, normalize } from "node:path"; import { homedir } from "node:os"; import { fileURLToPath } from "node:url"; import { createHash } from "node:crypto";
import { validateSetups, setInstalledSetupsSource, newer, listSetups, buildSetup, loadSetups } from "./studio-setups.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REPOSITORY = "2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-", CATALOG_FORMAT = "bimja-skills-catalog", CATALOG_PATH = "skills/catalog.json";
export const ONLINE_SOURCE = `https://raw.githubusercontent.com/${REPOSITORY}/main/`;
const MAX_CATALOG = 256 * 1024, MAX_FILE = 512 * 1024, PENDING_S = 3600;
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** Where the online files come from: this repository's main branch, or (tests) a server on this PC. */
export function sourceUrl(env = process.env) {
  const s = env.BIMJA_SKILLS_SOURCE; if (!s) return ONLINE_SOURCE;
  let u; try { u = new URL(s); } catch { fail("BIMJA_SKILLS_SOURCE is not an address"); }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) fail(`skills are only taken from ${ONLINE_SOURCE} (BIMJA_SKILLS_SOURCE may only name a server on this PC, for tests)`, "source_refused");
  return u.href.endsWith("/") ? u.href : `${u.href}/`;
}
export function skillsDir(env = process.env) { return env.BIMJA_SKILLS_DIR || (process.platform === "win32" && env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "BIMja", "skills") : join(homedir(), ".bimja", "skills")); }

/** Check a catalogue (shipped or fetched). Returns problems; empty means usable. */
export function validateCatalog(c) {
  const out = [], p = (path, message) => out.push({ path, message });
  if (!c || typeof c !== "object" || c.format !== CATALOG_FORMAT || c.version !== 1) return [{ path: "format", message: `must be { "format": "${CATALOG_FORMAT}", "version": 1 }` }];
  if (!Array.isArray(c.items) || !c.items.length || c.items.length > 200) { p("items", "1 to 200 items"); return out; } const seen = new Set();
  for (const [i, it] of c.items.entries()) {
    const at = `items[${i}]`; if (typeof it?.id !== "string" || !/^[a-z0-9-]{2,60}$/.test(it.id)) p(`${at}.id`, "a short id"); else if (seen.has(it.id)) p(`${at}.id`, "used twice"); else seen.add(it.id);
    if (!["skill", "setups"].includes(it?.kind)) p(`${at}.kind`, "skill or setups"); if (typeof it?.version !== "string" || !/^\d+\.\d+\.\d+$/.test(it.version)) p(`${at}.version`, "x.y.z");
    if (!safePath(it?.path) || !(it.kind === "skill" ? it.path.endsWith(".md") : it.path.endsWith(".json"))) p(`${at}.path`, "a .md (skill) or .json (setups) file under skills/ or plugin/skills/");
    if (typeof it?.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(it.sha256)) p(`${at}.sha256`, "the file's SHA-256"); if (!Number.isInteger(it?.bytes) || it.bytes < 1 || it.bytes > MAX_FILE) p(`${at}.bytes`, `1 to ${MAX_FILE}`);
    if (typeof it?.title !== "string" || !it.title.trim() || it.title.length > 120) p(`${at}.title`, "text"); if (it?.summary != null && (typeof it.summary !== "string" || it.summary.length > 600)) p(`${at}.summary`, "text of 600 characters or fewer");
  }
  return out;
}
const safePath = (p) => typeof p === "string" && p.length < 200 && /^(skills|plugin\/skills)\/[A-Za-z0-9._/-]+$/.test(p) && !p.split("/").includes("..") && normalize(p).replace(/\\/g, "/") === p;

/** A file's content is what its kind needs: a skill is markdown with a name in its front matter; setups pass validateSetups. */
export function checkContent(item, text) {
  if (item.kind === "skill") { if (!/^---\r?\n[\s\S]*?\bname:\s*\S+[\s\S]*?\r?\n---/.test(text)) return ["a skill starts with front matter that has a name"]; return []; }
  let j; try { j = JSON.parse(text); } catch (e) { return [`not JSON: ${e.message}`]; } const v = validateSetups(j); if (v.length) return v.slice(0, 8).map((x) => `${x.path} ${x.message}`.trim()); if (j.pack_version !== item.version) return [`the catalogue says ${item.version}, the file says ${j.pack_version}`]; return [];
}

export const bundledCatalog = () => JSON.parse(readFileSync(join(ROOT, CATALOG_PATH), "utf8"));
function installedIndex(dir = skillsDir()) { try { const j = JSON.parse(readFileSync(join(dir, "installed.json"), "utf8")); return j && typeof j.items === "object" ? j : { items: {} }; } catch { return { items: {} }; } }
/** The text of an installed (newer, confirmed) file, checked again against its recorded hash; null when there is none. */
function installedText(id, dir = skillsDir()) {
  const rec = installedIndex(dir).items[id]; if (!rec) return null; const f = join(dir, "files", rec.path); if (!existsSync(f)) return null; const buf = readFileSync(f);
  return sha(buf) === rec.sha256 ? buf.toString("utf8") : null;
}
setInstalledSetupsSource((id) => { const b = bundledCatalog().items.find((x) => x.id === id), r = installedIndex().items[id]; return b && r && newer(r.version, b.version) ? installedText(id) : null; });

/** Every skill and setups pack: the version shipped with the app, the version installed from the repository, which one is used. */
export function skillsList() {
  const cat = bundledCatalog(), inst = installedIndex();
  return { source: ONLINE_SOURCE, folder: skillsDir(), items: cat.items.map((b) => { const r = inst.items[b.id]; const useInstalled = !!(r && newer(r.version, b.version) && installedText(b.id) != null);
    return { id: b.id, kind: b.kind, title: b.title, summary: b.summary || "", shipped: b.version, ...(r ? { installed: r.version, installed_at: r.at } : {}), in_use: useInstalled ? r.version : b.version, from: useInstalled ? "updated from the repository" : "shipped with the app" }; }),
    note: "check_online fetches the catalogue from the repository and says what is newer; nothing is installed until install is called with the code it gives." };
}
/** A skill's text (or a setups pack), the newest one confirmed on this PC. */
export function skillText(id) {
  const cat = bundledCatalog(), b = cat.items.find((x) => x.id === id) || fail(`no skill "${id}" (skills: ${cat.items.map((x) => x.id).join(", ")})`); const r = installedIndex().items[id];
  if (r && newer(r.version, b.version)) { const t = installedText(id); if (t != null) return { id, kind: b.kind, title: b.title, version: r.version, from: "updated from the repository", text: t }; }
  return { id, kind: b.kind, title: b.title, version: b.version, from: "shipped with the app", text: readFileSync(join(ROOT, b.path), "utf8") };
}

async function get(url, max) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error", headers: { "User-Agent": "bimja-render-skills" } }).catch((e) => fail(`could not reach ${url}: ${e.cause?.code || e.message}. Check the internet connection (or the office proxy) and try again.`, "offline"));
  if (!r.ok) fail(`${url} answered HTTP ${r.status}`, "fetch_failed"); const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > max) fail(`${url} is larger than ${max} bytes`, "fetch_failed"); return buf;
}

let pending = null; // { code, at, files: [{ item, buf }] }
/**
 * Fetch the catalogue from the repository and every file that is newer than what this PC uses, check them, and keep them in
 * memory. Returns { updates: [{ id, title, from, to, summary, preview }], code, unchanged, refused } (code: null when nothing is new).
 */
export async function checkOnline({ env = process.env } = {}) {
  const base = sourceUrl(env), raw = await get(base + CATALOG_PATH, MAX_CATALOG); let cat; try { cat = JSON.parse(raw.toString("utf8")); } catch { fail("the repository's skills/catalog.json is not JSON", "bad_catalog"); }
  const v = validateCatalog(cat); if (v.length) fail(`the repository's catalogue did not pass the checks: ${v.slice(0, 4).map((x) => `${x.path} ${x.message}`).join("; ")}`, "bad_catalog");
  const used = new Map(skillsList().items.map((x) => [x.id, x.in_use])), updates = [], files = [], refused = [], unchanged = [];
  for (const it of cat.items) {
    const now = used.get(it.id); if (now && !newer(it.version, now)) { unchanged.push(`${it.id} ${now}`); continue; }
    const buf = await get(base + it.path, MAX_FILE); if (buf.length !== it.bytes || sha(buf) !== it.sha256) { refused.push({ id: it.id, why: "the file does not match the catalogue's size and SHA-256" }); continue; }
    const problems = checkContent(it, buf.toString("utf8")); if (problems.length) { refused.push({ id: it.id, why: problems.join("; ") }); continue; }
    files.push({ item: it, buf }); const text = buf.toString("utf8");
    updates.push({ id: it.id, kind: it.kind, title: it.title, from: now || "not on this PC", to: it.version, summary: it.summary || "", bytes: it.bytes, sha256: it.sha256, preview: it.kind === "skill" ? text.replace(/^---[\s\S]*?---\s*/, "").split("\n").filter((l) => l.trim()).slice(0, 8).join("\n") : `${JSON.parse(text).setups.length} setups: ${JSON.parse(text).setups.map((s) => s.title).join(", ")}` });
  }
  const code = files.length ? sha(Buffer.from(files.map((f) => `${f.item.id}@${f.item.version}:${f.item.sha256}`).join("\n"))).slice(0, 8) : null;
  pending = code ? { code, at: Date.now(), files } : null;
  return { source: base, checked_at: new Date().toISOString(), updates, code, unchanged, refused, next: code ? `Show the person these updates. Only after they agree: install with code ${code} (valid for an hour, on this PC).` : "Everything on this PC is up to date." };
}

/** Install what the last check fetched, with the code it gave. Returns { installed: [{ id, version }], folder }. */
export function installChecked({ code, dir = skillsDir() } = {}) {
  if (!pending) fail("check for updates first (nothing was fetched yet, or the app restarted)", "no_check");
  if (Date.now() - pending.at > PENDING_S * 1000) { pending = null; fail("that check is older than an hour: check again", "stale_check"); }
  if (String(code || "").trim() !== pending.code) fail("that code is not the one the last check gave: show the person the updates and use its code", "bad_code");
  const idx = installedIndex(dir); mkdirSync(join(dir, "files"), { recursive: true }); const done = [];
  for (const { item, buf } of pending.files) { const f = join(dir, "files", item.path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(`${f}.part`, buf); renameSync(`${f}.part`, f); idx.items[item.id] = { version: item.version, path: item.path, sha256: item.sha256, at: new Date().toISOString() }; done.push({ id: item.id, version: item.version }); }
  writeFileSync(join(dir, "installed.json"), JSON.stringify(idx, null, 2)); pending = null;
  return { installed: done, folder: dir, note: "In use from now on in the studio chat and the plugin's tools. Delete the folder to go back to the versions shipped with the app." };
}
/** Forget every installed update (back to the shipped versions). */
export function resetInstalled({ dir = skillsDir() } = {}) { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true }); return { reset: true, folder: dir }; }

// ---------------------------------------------------------------- MCP tools, HTTP routes, chat words
export const SKILL_TOOLS = [
  { name: "studio_skills", description: "The BIMja skills and setups packs on this PC: the role skills (discipline lead, engineering, design manager, VDC) that make a data centre film technically correct and well shown, and the data centre setups. Each with the version shipped with the app, the version installed from the repository, and which is in use. Read a skill with studio_skill.",
    inputSchema: { type: "object", properties: {} }, run: () => skillsList() },
  { name: "studio_skill", description: "The text of one BIMja skill (or setups pack), the newest version confirmed on this PC. Follow it for the person's production: for example bimja-vdc before preparing a model, bimja-engineering before issuing a technical picture.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "skill id from studio_skills, for example bimja-design-manager" } }, required: ["id"] }, run: (a) => skillText(String(a.id || "")) },
  { name: "studio_skills_check", description: `Fetch the skills catalogue from this repository online (${ONLINE_SOURCE}) and say which skills and setups are newer than the ones on this PC, with a preview of each. Nothing is installed: show the person the list, and only after they agree call studio_skills_install with the code this returns.`,
    inputSchema: { type: "object", properties: {} }, run: () => checkOnline() },
  { name: "studio_skills_install", description: "Install the updates the last studio_skills_check fetched, with the code it returned. Only after the person has seen the list and agreed. Files are checked against the catalogue's SHA-256; they are text and data, never run.",
    inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] }, run: (a) => installChecked({ code: a.code }) },
  { name: "render_studio_setups", description: "The ready-made setups of the rendering studio (data centres: overview, white space, hot and cold aisles, cooling and MEP, power chain, MEP coordination, section, demonstration film), each with its purpose, legend and the checks to make before a picture is issued.",
    inputSchema: { type: "object", properties: {} }, run: () => listSetups() },
  { name: "render_studio_setup", description: "Turn one setup into a command file for the model the person has open (reads render_studio_context itself, with tree branches): materials, visibility, section box, views and, for the film, videos and timeline clips, from the categories, classes, layers and tree branches that name each part. Returns the command file, what was found and what is missing, the legend and the checks. Then render_studio_run with dry_run: true, show the person, and run it only when they agree.",
    inputSchema: { type: "object", properties: { setup: { type: "string", description: "setup id from render_studio_setups" }, context: { type: "object", description: "optional: a scene.context to plan from instead of the open studio (with tree branches for best results)" } }, required: ["setup"] },
    run: async (a) => { let ctx = a.context; if (!ctx) { const { RENDER_STUDIO_TOOLS } = await import("./studio-commands.js"); ctx = await RENDER_STUDIO_TOOLS.find((t) => t.name === "render_studio_context").run({ tree_depth: 4 }); } const { from } = loadSetups(); return buildSetup(String(a.setup || ""), ctx, { from }); } },
];

/** Routes: GET /api/render-studio/skills, GET /api/render-studio/skills/<id>, POST /api/render-studio/skills/check, POST /api/render-studio/skills/install { code }, GET /api/render-studio/setups. */
export function skillRoutes({ json, readBody }) {
  return async (req, res, p) => {
    if (p === "/api/render-studio/setups" && req.method === "GET") return json(res, 200, listSetups());
    if (p !== "/api/render-studio/skills" && !p.startsWith("/api/render-studio/skills/")) return false; const sub = p.slice("/api/render-studio/skills".length);
    try {
      if (sub === "" && req.method === "GET") return json(res, 200, skillsList());
      if (sub === "/check" && req.method === "POST") return json(res, 200, await checkOnline());
      if (sub === "/install" && req.method === "POST") { const b = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}"); return json(res, 200, installChecked({ code: b.code })); }
      const m = sub.match(/^\/([a-z0-9-]{2,60})$/); if (m && req.method === "GET") return json(res, 200, skillText(m[1]));
      return json(res, 404, { error: "unknown skills endpoint" });
    } catch (e) { return json(res, e.code === "offline" || e.code === "fetch_failed" ? 502 : e.code ? 400 : 500, { error: e.message, code: e.code || "error" }); }
  };
}

const ROLE_WORDS = [["bimja-discipline-lead", /\bdiscipline leads?\b/], ["bimja-engineering", /\bengineer(ing)?( review| check| lead)?\b/], ["bimja-design-manager", /\bdesign manager\b/], ["bimja-vdc", /\bvdc\b|\bvirtual design\b/]];
/** The role skill a message names ("as VDC", "design manager check"), or null. */
export function roleIn(text) { const t = String(text).toLowerCase(); return ROLE_WORDS.find(([, rx]) => rx.test(t))?.[0] || null; }
/** The short brief of a role skill (its "## Brief" section) for the studio chat's model and for the plain answer. */
export function roleBrief(id) { const t = skillText(id).text; const m = /\n## Brief\s*\n([\s\S]*?)(\n## |$)/.exec(t); return (m ? m[1] : t.replace(/^---[\s\S]*?---/, "")).trim().slice(0, 1500); }

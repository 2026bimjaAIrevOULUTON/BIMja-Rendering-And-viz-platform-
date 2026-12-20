// The local web app as something an AI agent can launch and drive.
// - launchStudio(): starts the web studio on this PC (127.0.0.1, with a token) unless one is already running, and remembers
//   its address in ~/.bimja-render/studio.json (only readable by you) so the chat, the MCP server and the plugin find it.
// - studioCommand(): tells every open studio tab what to show (open a project, go to a viewpoint, play a walkthrough, set the sun).
// - STUDIO_TOOLS: the same as MCP tools (studio_launch, studio_status, studio_projects, studio_show), so Claude, Codex or the
//   BIMja creative studio plugin can open the app and steer what the person sees while it works.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync, chmodSync } from "node:fs"; import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path"; import { fileURLToPath } from "node:url"; import { spawn } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = /^[\w][\w.-]{0,63}$/;
const fail = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };

/** Where the running studio's address and token are kept (override with BIMJA_RENDER_STATE). */
export const stateFile = () => process.env.BIMJA_RENDER_STATE || join(homedir(), ".bimja-render", "studio.json");
export function writeState(s) { const f = stateFile(); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(s, null, 1), { mode: 0o600 }); try { chmodSync(f, 0o600); } catch {} return f; }
export function readState() { try { return JSON.parse(readFileSync(stateFile(), "utf8")); } catch { return null; } }
export function clearState(pid = process.pid) { const s = readState(); if (s && s.pid === pid) rmSync(stateFile(), { force: true }); }

// the studio this process started (so tools and the chat talk to it in-process)
let local = null; export const localStudio = () => local; export function setLocalStudio(s) { local = s; }

async function healthy(s, ms = 1500) { try { const r = await fetch(`${s.base}/api/health`, { signal: AbortSignal.timeout(ms) }); return r.ok && (await r.json()).name === "bimja-render-agent"; } catch { return false; } }
/** The running studio: this process's own, or one started elsewhere on this PC (from the state file), or null. */
export async function findStudio() { if (local) return local; const s = readState(); return s && s.base && s.token && (await healthy(s)) ? s : null; }

export function openBrowser(url) { const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try { const p = spawn(cmd, args, { stdio: "ignore", detached: true }); p.on("error", () => {}); p.unref(); return true; } catch { return false; } }

/** Start the web studio here unless one is running. Returns { link, base, token, started, projects_root }. */
export async function launchStudio({ port = Number(process.env.BIMJA_RENDER_PORT) || 7788, open = false, quiet = true } = {}) {
  let s = await findStudio(); let started = false;
  if (!s) { const { createAgent } = await import("./agent.js"); const tryPort = async (p) => { const a = createAgent({ port: p, state: true }); try { await a.listen(); return a; } catch (e) { if (e.code === "EADDRINUSE" && p !== 0) return tryPort(0); throw e; } };
    const a = await tryPort(port); s = local; started = true; if (!quiet) console.error(`BIMja Render studio: ${s.link}`); void a; }
  const link = s.link || `${s.base}/#token=${s.token}`; if (open) openBrowser(link);
  return { link, viewer: `${s.base}/fragments.html#token=${s.token}`, base: s.base, token: s.token, started, projects_root: s.projects_root, note: started ? "Started the studio in this process; it stops when this process ends." : "The studio was already running." };
}

/** Send a command to every open studio tab (server-sent events). In-process when this process runs the studio, else over HTTP. */
export async function studioCommand(cmd) {
  if (local) return local.broadcast(cmd);
  const s = await findStudio(); if (!s) fail("The studio is not running. Start it with studio_launch (or `npm start`).");
  const r = await fetch(`${s.base}/api/studio/command`, { method: "POST", headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j;
}

export const projectsRootOf = (s) => s?.projects_root || process.env.BIMJA_PROJECTS || join(ROOT, "projects");
export async function listProjects(root) { root = root || projectsRootOf(await findStudio()); if (!existsSync(root)) return { root, projects: [] }; const { projectSummary } = await import("./viz.js");
  return { root, projects: readdirSync(root).filter((n) => PROJECT.test(n) && existsSync(join(root, n, "scene.json"))).map((n) => { try { const s = projectSummary(join(root, n)); return { id: n, name: s.name, folder: join(root, n), elements: s.elements, viewer: !!(s.fragments || s.fragment_parts), viewpoints: s.viz.viewpoints, paths: Object.keys(s.viz.paths) }; } catch (e) { return { id: n, folder: join(root, n), error: e.message }; } }) }; }

/** Check a show command against the project before sending it (names must exist). */
export async function showCommand(a, root) {
  const cmd = {}; if (a.project != null) { if (!PROJECT.test(a.project)) fail("project: the id from studio_projects (letters, digits, . _ -)"); cmd.project = a.project; }
  const id = cmd.project || a.current_project; const { projectSummary } = await import("./viz.js");
  const sum = id && existsSync(join(root, id, "scene.json")) ? projectSummary(join(root, id)) : null; if (cmd.project && !sum) fail(`no project "${cmd.project}" in ${root}`);
  const pick = (name, list, what) => { const hit = list.find((n) => n.toLowerCase() === String(name).toLowerCase()); if (!hit) fail(`no ${what} "${name}"${list.length ? `; ${what}s: ${list.join(", ")}` : ""}`); return hit; };
  if (a.viewpoint) cmd.viewpoint = sum ? pick(a.viewpoint, sum.viz.viewpoints, "viewpoint") : a.viewpoint;
  if (a.path) cmd.path = sum ? pick(a.path, Object.keys(sum.viz.paths), "walkthrough") : a.path;
  if (a.sun_hour != null) { const h = Number(a.sun_hour); if (!(h >= 5 && h <= 20)) fail("sun_hour: 5 to 20 (24-hour clock)"); cmd.sun_hour = h; }
  if (a.mode) { if (!["orbit", "fly", "walk"].includes(a.mode)) fail("mode: orbit, fly or walk"); cmd.mode = a.mode; }
  if (a.reload) cmd.reload = true; if (a.message) cmd.message = String(a.message).slice(0, 500);
  if (!Object.keys(cmd).length) fail("say what to show: project, viewpoint, path, sun_hour, mode, reload or message");
  return { type: "show", ...cmd };
}

export const STUDIO_TOOLS = [
  { name: "studio_launch", description: "Open the BIMja Render web app on this PC (127.0.0.1 with a token). Starts it if it is not running and returns the link to give the person (open: true also opens it in their browser). The app has a chat box, the studio (index) and the real-time viewer (fragments.html).",
    inputSchema: { type: "object", properties: { open: { type: "boolean", description: "open the link in the default browser (only when the person is at this PC)" }, port: { type: "number", description: "default 7788 (any free port if taken)" } } }, run: (a) => launchStudio({ open: !!a.open, port: a.port }) },
  { name: "studio_status", description: "Is the web app running, its link, how many browser tabs are connected, and which chat engine its chat box uses (a local model through Ollama or any OpenAI-compatible endpoint, or the built-in commands).",
    inputSchema: { type: "object", properties: {} }, run: async () => { const s = await findStudio(); if (!s) return { running: false, start: "studio_launch, or `npm start` in the repository" };
      const r = await fetch(`${s.base}/api/studio/status`, { headers: { Authorization: `Bearer ${s.token}` } }).then((x) => x.json()).catch((e) => ({ error: e.message }));
      return { running: true, link: s.link || `${s.base}/#token=${s.token}`, ...r }; } },
  { name: "studio_projects", description: "The viz projects the web app shows (projects_root), each with its id (for studio_show), absolute folder (for the viz_* tools), elements, viewpoints and walkthroughs.",
    inputSchema: { type: "object", properties: {} }, run: () => listProjects() },
  { name: "studio_show", description: "Steer what the person sees in every open web app tab: open a project in the real-time viewer, jump to a saved viewpoint, play a walkthrough, set the time of day (sun_hour), the navigation mode, reload the project after edits (reload: true, e.g. after viz_set_material) or show a short message. Names must exist in the project (see studio_projects).",
    inputSchema: { type: "object", properties: { project: { type: "string", description: "project id from studio_projects" }, viewpoint: { type: "string" }, path: { type: "string", description: "walkthrough name" }, sun_hour: { type: "number", description: "5 to 20" }, mode: { type: "string", enum: ["orbit", "fly", "walk"] }, reload: { type: "boolean" }, message: { type: "string" }, current_project: { type: "string", description: "the project the tab has open, to check viewpoint and path names when project is not given" } } },
    run: async (a) => { const s = await findStudio(); if (!s) fail("The studio is not running. Start it with studio_launch."); const cmd = await showCommand(a, projectsRootOf(s)); const r = await studioCommand(cmd); return { sent: cmd, tabs: r.tabs }; } },
];

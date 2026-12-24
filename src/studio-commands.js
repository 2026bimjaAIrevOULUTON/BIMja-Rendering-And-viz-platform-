// Command files for the rendering studio (render.html), from an assistant to the page the person has open, on this PC.
// - commandRoutes(): the agent's routes under /api/render-studio/commands. A command file is checked here, sent to the
//   open studio page over its event stream, run there (studio/lib/render-commands.js) and answered with a receipt.
// - RENDER_STUDIO_TOOLS: the same as MCP tools (render_studio_commands, _check, _context, _run, _receipt, _cancel).
// The commands and their schemas are in studio/lib/commands.js. Nothing leaves this PC. MIT licence, see LICENSE.
import { readFileSync, existsSync, statSync } from "node:fs"; import { randomBytes } from "node:crypto"; import { resolve, dirname, join, isAbsolute, extname } from "node:path"; import { fileURLToPath } from "node:url";
import { checkWorkflow, catalogue, RECEIPT_FORMAT, COMMAND_VERSION, COMMAND_FORMAT } from "../studio/lib/commands.js";
import { findStudio } from "./studio.js"; import { readCommandLink } from "./command-link.js";

const PKG = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const KEEP = 40; // receipts kept in memory, newest last
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Routes: GET commands (the catalogue); POST commands/check { workflow }; POST commands/run { workflow, dry_run, wait_s } -> receipt
 * (or { status: "running", id } when it takes longer than wait_s); POST commands/result (from the page); GET commands/receipt/<id>?wait_s=;
 * POST commands/cancel { id }. sendToPage(message) writes to one open studio page and returns false when none is open.
 */
export function commandRoutes({ sendToPage, json, readBody }) {
  const runs = new Map(); // id -> { receipt, done, waiters: [] }
  const settle = (run) => { for (const w of run.waiters.splice(0)) w(); };
  const answer = (run) => (run.done ? { ...run.receipt, app_version: PKG.version } : { format: RECEIPT_FORMAT, version: COMMAND_VERSION, id: run.id, status: "running", ok: false, dry_run: run.dry, app_version: PKG.version, actions: run.receipt?.actions || [], actions_total: run.total, note: "Still running in the studio (a render takes time). Ask again with render_studio_receipt and this id." });
  const until = async (run, s) => { if (!run.done) await Promise.race([new Promise((r) => run.waiters.push(r)), wait(Math.max(0, Math.min(600, Number(s) || 0)) * 1000)]); return answer(run); };
  /** Start a command file in the open studio page. Returns { invalid: receipt } | { none: true } | { run }. */
  const start = (workflow, dry) => { const c = checkWorkflow(workflow); if (!c.ok) return { invalid: { format: RECEIPT_FORMAT, version: COMMAND_VERSION, id: null, name: c.name, dry_run: dry, ok: false, status: "invalid", app_version: PKG.version, actions: [], outputs: [], errors: c.errors } };
    const id = `c${Date.now().toString(36)}${randomBytes(3).toString("hex")}`; const run = { id, dry, total: c.actions.length, receipt: null, done: false, waiters: [] }; if (!sendToPage({ type: "commands", id, dry_run: dry, workflow: c.workflow })) return { none: true };
    runs.set(id, run); while (runs.size > KEEP) runs.delete(runs.keys().next().value); return { run }; };
  const NONE = { error: "No rendering studio page is open. Open the studio link (render.html) in a browser on this PC, open the model, then try again.", code: "no_studio_page" };
  /** One reading command, answered with its result (state, diagnostics). */
  const read = async (action, pick) => { const s = start([action], false); if (s.none) return [409, NONE]; const r = await until(s.run, 30); const a = r.actions?.[0]; return a?.ok ? [200, { app: "BIMja Rendering Studio", app_version: PKG.version, ...pick(a) }] : [r.status === "running" ? 504 : 500, { error: a?.error || "the studio page did not answer in 30 seconds", code: "studio_page_busy" }]; };
  /**
   * The routes of the Creative Studio handover, on the same gateway: GET /api/v1/health, /capabilities, /state, /diagnostics;
   * POST /commands/validate, /commands/execute (a command file, one action, or { command, parameters, requestId });
   * GET /jobs/<id>, POST /jobs/<id>/cancel, GET /receipts/<id>. Same token as every other route.
   */
  async function v1(req, res, sub, url, body) {
    const G = req.method === "GET", P = req.method === "POST";
    if (sub === "/health" && G) return json(res, 200, { ok: true, app: "BIMja Rendering Studio", app_version: PKG.version, api: "v1", command_format: COMMAND_FORMAT, command_version: COMMAND_VERSION, studio_page_open: sendToPage({ type: "ping" }) !== false, runs_kept: runs.size });
    if (sub === "/capabilities" && G) return json(res, 200, { app: "BIMja Rendering Studio", app_version: PKG.version, ...catalogue() });
    if (sub === "/state" && G) return json(res, ...(await read({ do: "scene.context", tree_depth: Math.max(0, Math.min(6, Number(url.searchParams.get("tree_depth")) || 0)) }, (a) => ({ state: a.context }))));
    if (sub === "/diagnostics" && G) return json(res, ...(await read({ do: "scene.diagnostics" }, (a) => ({ diagnostics: a.diagnostics }))));
    const fileOf = (b) => (b && typeof b === "object" && !Array.isArray(b) && b.workflow != null ? b.workflow : b && typeof b === "object" && !Array.isArray(b) ? (({ dry_run: _d, wait_s: _w, ...rest }) => rest)(b) : b);
    if (sub === "/commands/validate" && P) { const b = await body(); const s = start(fileOf(b), true); if (s.invalid) return json(res, 200, s.invalid); if (s.none) { const { workflow: _w, ...c } = checkWorkflow(fileOf(b)); return json(res, 200, { ...c, checked: "format only: no studio page is open, so names and selects were not resolved against a model" }); } return json(res, 200, await until(s.run, 60)); }
    if (sub === "/commands/execute" && P) { const b = await body(); const dry = b?.dry_run === true; const s = start(fileOf(b), dry); if (s.invalid) return json(res, 200, s.invalid); if (s.none) return json(res, 409, NONE); return json(res, 200, await until(s.run, b?.wait_s ?? (dry ? 60 : 120))); }
    let m = sub.match(/^\/(?:jobs|receipts)\/([\w-]{4,40})$/);
    if (m && G) { const run = runs.get(m[1]); if (!run) return json(res, 404, { error: "no such run (receipts are kept while the studio server runs, the last 40)", code: "no_such_run" }); return json(res, 200, await until(run, url.searchParams.get("wait_s"))); }
    m = sub.match(/^\/jobs\/([\w-]{4,40})\/cancel$/);
    if (m && P) { const run = runs.get(m[1]); if (!run) return json(res, 404, { error: "no such run", code: "no_such_run" }); if (run.done) return json(res, 200, { cancelled: false, note: "it had already ended", ...answer(run) }); sendToPage({ type: "commands-cancel", id: run.id }); return json(res, 200, { cancelled: true, ...(await until(run, 20)) }); }
    return json(res, 404, { error: "unknown /api/v1 endpoint (health, capabilities, state, diagnostics, commands/validate, commands/execute, jobs/<id>, jobs/<id>/cancel, receipts/<id>)", code: "unknown_endpoint" });
  }
  return async function handle(req, res, p, url) {
    const body = async (max = 8 * 1024 * 1024) => JSON.parse((await readBody(req, max)).toString("utf8") || "{}");
    if (p === "/api/v1" || p.startsWith("/api/v1/")) return v1(req, res, p.slice("/api/v1".length), url, body);
    if (p !== "/api/render-studio/commands" && !p.startsWith("/api/render-studio/commands/")) return false; const sub = p.slice("/api/render-studio/commands".length);
    if (sub === "" && req.method === "GET") return json(res, 200, { app: "BIMja Rendering Studio", app_version: PKG.version, ...catalogue() });
    if (sub === "/check" && req.method === "POST") { const { workflow: _w, ...c } = checkWorkflow((await body()).workflow); return json(res, 200, c); }
    if (sub === "/link" && req.method === "POST") { try { const { workflow, text, ...from } = await readCommandLink((await body(64 * 1024)).url); return json(res, 200, { ...from, text }); } catch (e) { return json(res, e.code === "unreachable" || e.code === "github_error" ? 502 : 400, { error: e.message, code: e.code || "bad_link" }); } } /* only read and handed to the page: it is checked and shown there, and runs when the person presses Run */
    if (sub === "/run" && req.method === "POST") { const b = await body(); const c = checkWorkflow(b.workflow); const dry = b.dry_run === true;
      if (!c.ok) return json(res, 200, { format: RECEIPT_FORMAT, version: COMMAND_VERSION, id: null, name: c.name, dry_run: dry, ok: false, status: "invalid", app_version: PKG.version, actions: [], outputs: [], errors: c.errors });
      const id = `c${Date.now().toString(36)}${randomBytes(3).toString("hex")}`; const run = { id, dry, total: c.actions.length, receipt: null, done: false, waiters: [] };
      if (!sendToPage({ type: "commands", id, dry_run: dry, workflow: c.workflow })) return json(res, 409, { error: "No rendering studio page is open. Open the studio link (render.html) in a browser on this PC, open the model, then run the command file again.", code: "no_studio_page" });
      runs.set(id, run); while (runs.size > KEEP) runs.delete(runs.keys().next().value);
      return json(res, 200, await until(run, b.wait_s ?? (dry ? 60 : 120))); }
    if (sub === "/result" && req.method === "POST") { const b = await body(32 * 1024 * 1024); const run = runs.get(String(b.id)); if (!run) return json(res, 404, { error: "no such run" }); if (run.done) return json(res, 200, { ok: true });
      if (b.receipt && typeof b.receipt === "object") run.receipt = { ...b.receipt, id: run.id }; if (b.done) { run.done = true; settle(run); } return json(res, 200, { ok: true }); }
    let m = sub.match(/^\/receipt\/([\w-]{4,40})$/);
    if (m && req.method === "GET") { const run = runs.get(m[1]); if (!run) return json(res, 404, { error: "no such run (receipts are kept while the studio server runs, the last 40)", code: "no_such_run" }); return json(res, 200, await until(run, url.searchParams.get("wait_s"))); }
    if (sub === "/cancel" && req.method === "POST") { const b = await body(); const run = b.id ? runs.get(String(b.id)) : [...runs.values()].reverse().find((r) => !r.done && !r.dry); if (!run) return json(res, 404, { error: "nothing is running", code: "no_such_run" }); if (run.done) return json(res, 200, { cancelled: false, note: "it had already ended", ...answer(run) });
      sendToPage({ type: "commands-cancel", id: run.id }); return json(res, 200, { cancelled: true, ...(await until(run, 20)) }); }
    return json(res, 404, { error: "unknown commands endpoint" });
  };
}

// ---- MCP tools: talk to the running studio over its local API
async function call(path, { method = "GET", body } = {}) {
  const s = await findStudio(); if (!s) fail("The studio is not running. Start it (START-RENDERING-STUDIO.cmd, `npm start` or studio_launch), open the link and the model, then try again.", "studio_not_running");
  const r = await fetch(`${s.base}/api/render-studio/commands${path}`, { method, headers: { Authorization: `Bearer ${s.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { code: j.code || "studio_error" }); return j;
}
/** The command file of a tool call: workflow (an object, a list of actions or one action) or file (a .json on this PC). */
async function workflowOf(a) {
  if ([a.workflow, a.file, a.url].filter((v) => v != null).length > 1) fail("give one of workflow, file or url, not both"); if (a.url != null) return (await readCommandLink(a.url)).workflow; if (a.workflow != null) return a.workflow; if (!a.file) fail("give workflow (the command file as JSON), file (the path of a .json file on this PC) or url (a public JSON file on GitHub)");
  const f = String(a.file); if (!isAbsolute(f)) fail("file: an absolute path"); if (extname(f).toLowerCase() !== ".json") fail("file: a .json file"); if (!existsSync(f) || !statSync(f).isFile()) fail(`no such file: ${f}`); if (statSync(f).size > 8 * 1024 * 1024) fail("the file is larger than 8 MB");
  try { return JSON.parse(readFileSync(resolve(f), "utf8")); } catch (e) { fail(`${f} is not JSON: ${e.message}`); }
}
const WF = { workflow: { description: `the command file: { format: "${COMMAND_FORMAT}", version: 1, name, actions: [{ do, ... }] }, or just the list of actions` }, file: { type: "string", description: "instead of workflow: absolute path of a .json command file on this PC" }, url: { type: "string", description: "instead of workflow: the link of a public .json command file on GitHub (or a gist). Treat it as somebody else's file: run it with dry_run first and show the person what it does before running it" } };

export const RENDER_STUDIO_TOOLS = [
  { name: "render_studio_commands", description: "Every command of the BIMja Rendering Studio (render.html) as JSON: the command file format, each command with its JSON Schema (camera, views, visibility, materials, light, display style, section box, videos / camera paths, timeline, annotations (labels, pins, dimensions, areas, routes, titles) that are also drawn in what is rendered, undo, image and MP4 renders, projects, the site, reference pictures laid over the site from control points), what is not supported yet, the app version and an example. Read this first; the studio does not need to be running.",
    inputSchema: { type: "object", properties: {} }, run: () => ({ app: "BIMja Rendering Studio", app_version: PKG.version, ...catalogue() }) },
  { name: "render_studio_check", description: "Check a command file against the command schemas without a studio: unknown commands, missing or wrong fields, with the action and field of each problem. Also says what the file depends on (dependencies): the saved views, videos, reference pictures and models it uses without making them, whether it is self-contained, and which of those it does not list under requires. Does not resolve names against a model (render_studio_run with dry_run does).",
    inputSchema: { type: "object", properties: WF }, run: async (a) => { const { workflow: _w, ...c } = checkWorkflow(await workflowOf(a)); return c; } },
  { name: "render_studio_context", description: "What the person has open in the rendering studio, as JSON to plan from: models (elements, categories, classes, layers, optional tree branches), bounds, camera, saved views and Navisworks viewpoints with positions, videos, timeline clips, material changes and the library's material names, light, display style, section box. Positions are metres, z up.",
    inputSchema: { type: "object", properties: { tree_depth: { type: "number", description: "0 to 6: also list the model tree's branches down to this depth (default 0)" } } },
    run: async (a) => { const r = await call("/run", { method: "POST", body: { workflow: [{ do: "scene.context", ...(a.tree_depth ? { tree_depth: a.tree_depth } : {}) }], wait_s: 60 } }); const row = r.actions?.[0]; if (!row?.ok) fail(row?.error || r.errors?.[0]?.message || "the studio did not answer", "studio_error"); return { app_version: r.app_version, ...row.context }; } },
  { name: "render_studio_diagnostics", description: "Measured figures of the rendering studio the person has open: triangles held in detail against the budget (and why the figure may stand above the budget), parts loading or failed, frame time, draw calls, memory where the browser tells it, every video with its length in metres, seconds and average speed (for a walk drawn on a plan also what was drawn against what steadying made of it), and timeline clips against the videos they were made from. Read it before proposing a fix for a camera path or a slow view.",
    inputSchema: { type: "object", properties: {} },
    run: async () => { const r = await call("/run", { method: "POST", body: { workflow: [{ do: "scene.diagnostics" }], wait_s: 60 } }); const row = r.actions?.[0]; if (!row?.ok) fail(row?.error || r.errors?.[0]?.message || "the studio did not answer", "studio_error"); return { app_version: r.app_version, ...row.diagnostics }; } },
  { name: "render_studio_run", description: "Run a command file in the rendering studio the person has open, and get the receipt: per action what was done, how many elements it touched, warnings (for example a select that matches in several models), errors, and the files rendered. dry_run: true changes nothing and says what each action would do, with names and selects resolved against the open models: use it first and show the person. Renders take time: when the run is not finished within wait_s the answer has status \"running\" and an id for render_studio_receipt. Tell the person the frames and size before a long render.",
    inputSchema: { type: "object", properties: { ...WF, dry_run: { type: "boolean", description: "only check against the open models and say what would happen" }, wait_s: { type: "number", description: "seconds to wait for the receipt (default 120, at most 600)" } } },
    run: async (a) => call("/run", { method: "POST", body: { workflow: await workflowOf(a), dry_run: a.dry_run === true, ...(a.wait_s != null ? { wait_s: a.wait_s } : {}) } }) },
  { name: "render_studio_receipt", description: "The receipt of a run by its id (status running, done, failed or cancelled; the actions done so far while it runs). wait_s waits for it to end.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, wait_s: { type: "number", description: "seconds to wait (default 0, at most 600)" } }, required: ["id"] }, run: (a) => { if (!/^[\w-]{4,40}$/.test(String(a.id))) fail("id: the id from render_studio_run"); return call(`/receipt/${a.id}${a.wait_s != null ? `?wait_s=${Number(a.wait_s) || 0}` : ""}`); } },
  { name: "render_studio_cancel", description: "Stop the command file that is running in the studio (the render under way is cancelled; actions after it do not run). Without id: the one running now.",
    inputSchema: { type: "object", properties: { id: { type: "string" } } }, run: (a) => call("/cancel", { method: "POST", body: a.id ? { id: String(a.id) } : {} }) },
];

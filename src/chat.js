// The chat box of the local web app: the person types, BIMja Render does it with its own tools and shows the result.
// Two engines, picked by itself:
//  - a language model with tool calling through any OpenAI-compatible endpoint. Default: Ollama on this PC
//    (http://127.0.0.1:11434/v1, free, nothing leaves the PC). Set BIMJA_CHAT_URL, BIMJA_CHAT_MODEL and BIMJA_CHAT_KEY for
//    another one (LM Studio, OpenRouter, OpenAI, ...). The key stays in the agent process; it is never sent to the browser.
//  - built-in commands when no model is reachable (or BIMJA_CHAT=commands): open a project, go to a viewpoint, play a
//    walkthrough, set the sun, change materials, hide elements, prepare and start renders. Free, no setup.
// Tools run on this PC through the same code as the MCP tools (src/mcp.js). Cloud renders are never started from the chat.
import { join, resolve, dirname } from "node:path"; import { existsSync, readFileSync } from "node:fs"; import { fileURLToPath } from "node:url";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULT_URL = "http://127.0.0.1:11434/v1"; // Ollama's OpenAI-compatible API
// With no BIMJA_CHAT_URL, the usual local model servers on this PC are looked for, in this order: Ollama (11434), a
// Transformers or vLLM server (`transformers serve`, 8000), LM Studio (1234), llama.cpp (8080). Only 127.0.0.1 is asked.
const LOCAL_URLS = [DEFAULT_URL, "http://127.0.0.1:8000/v1", "http://127.0.0.1:1234/v1", "http://127.0.0.1:8080/v1"];
const PREFERRED = [/gpt-oss/i, /qwen3/i, /qwen2\.5/i, /llama3\.[123]/i, /mistral-(small|nemo)/i, /command-r/i, /granite/i];
const PROJECT = /^[\w][\w.-]{0,63}$/;
const fail = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };
/**
 * The part of a model's answer the person should see. Reasoning models (gpt-oss, Qwen3, DeepSeek-R1) can send their
 * reasoning inside the text: gpt-oss's Harmony channels (<|channel|>analysis ... <|end|>, then <|channel|>final<|message|>)
 * when the server does not parse them, or <think> ... </think>. That reasoning is not meant for the person (the gpt-oss
 * model card says so), so it is taken out; a separate reasoning_content field is never shown either.
 */
export function visibleText(content) {
  let t = String(content ?? "");
  const final = t.lastIndexOf("<|channel|>final<|message|>");
  if (final >= 0) t = t.slice(final + "<|channel|>final<|message|>".length);
  t = t.replace(/<\|channel\|>(?:analysis|commentary)[^]*?(?:<\|end\|>|$)/g, "").replace(/<think>[^]*?(?:<\/think>|$)/gi, "");
  if (/<\|[a-z]+\|>/.test(t)) t = t.replace(/<\|start\|>\s*assistant/g, "").replace(/<\|(?:start|end|return|message|channel|call)\|>/g, "");
  return t.trim();
}
/** gpt-oss reads its reasoning effort from the system prompt: low keeps a model on a CPU answering in seconds, not minutes. */
export function withReasoning(model, messages) {
  if (!/gpt-oss/i.test(String(model || "")) || process.env.BIMJA_CHAT_REASONING === "off") return messages;
  const level = /^(low|medium|high)$/.test(process.env.BIMJA_CHAT_REASONING || "") ? process.env.BIMJA_CHAT_REASONING : "low";
  const [first, ...rest] = messages;
  return first?.role === "system" ? [{ ...first, content: `Reasoning: ${level}\n\n${first.content}` }, ...rest] : [{ role: "system", content: `Reasoning: ${level}` }, ...messages];
}
/** An answer with no visible text, only reasoning: the model ran out of tokens while thinking. */
const emptyAnswer = (msg) => !visibleText(msg.content) && (msg.reasoning_content || msg.reasoning || /<\|channel\|>analysis|<think>/i.test(String(msg.content || "")));
const local = (u) => { try { return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(u).hostname); } catch { return false; } };

export function chatConfig(over = {}) {
  const e = process.env; return { mode: over.mode || e.BIMJA_CHAT || "auto", url: (over.url || e.BIMJA_CHAT_URL || DEFAULT_URL).replace(/\/$/, ""), urls: over.url || e.BIMJA_CHAT_URL ? null : (e.BIMJA_CHAT_LOCAL_URLS ? e.BIMJA_CHAT_LOCAL_URLS.split(",").map((u) => u.trim().replace(/\/$/, "")).filter(local) : LOCAL_URLS), model: over.model || e.BIMJA_CHAT_MODEL || "", key: over.key ?? e.BIMJA_CHAT_KEY ?? "", timeout_s: Number(over.timeout_s || e.BIMJA_CHAT_TIMEOUT || 240) };
}
let cache = { at: 0, key: "", value: null };
async function detect(cfg) {
  const k = `${cfg.mode}|${cfg.url}|${cfg.model}`; if (cache.value && cache.key === k && Date.now() - cache.at < 30000) return cache.value;
  let v; if (["commands", "off", "none"].includes(cfg.mode)) v = { engine: "commands", reason: "BIMJA_CHAT=commands" };
  else { const ask = async (url) => { try { const r = await fetch(`${url}/models`, { headers: cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {}, signal: AbortSignal.timeout(2000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const models = ((await r.json()).data || []).map((m) => m.id).filter((id) => typeof id === "string" && !/embed/i.test(id)); const model = cfg.model || PREFERRED.map((re) => models.find((m) => re.test(m))).find(Boolean) || models[0];
        return model ? { engine: "llm", model, models: models.slice(0, 20), url } : { engine: "commands", reason: `no model at ${url} (ollama pull gpt-oss:20b)` }; }
      catch (e) { return { engine: "commands", reason: `no model server at ${url} (${e.name === "TimeoutError" ? "timeout" : e.message})` }; } };
    const all = await Promise.all((cfg.urls || [cfg.url]).map(ask)); v = all.find((x) => x.engine === "llm") || (all.length > 1 ? { engine: "commands", reason: `no model server on this PC (looked on ports ${cfg.urls.map((u) => new URL(u).port).join(", ")})` } : all[0]); }
  cache = { at: Date.now(), key: k, value: v }; return v;
}
/** For the rendering studio's chat (studio-chat.js): the model found, and one question to it answered as text. */
export async function findModel(over) { const cfg = chatConfig(over); const d = await detect(cfg); return { cfg: { ...cfg, url: d.url || cfg.url }, found: d, local: local(d.url || cfg.url) }; }
export function forgetModel() { cache.value = null; }
export async function askModel(cfg, model, messages, { max_tokens = 1200 } = {}) {
  const r = await fetch(`${cfg.url}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", ...(cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {}) }, signal: AbortSignal.timeout(cfg.timeout_s * 1000), body: JSON.stringify({ model, messages: withReasoning(model, messages), temperature: 0.2, max_tokens, stream: false }) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`); const msg = (await r.json()).choices?.[0]?.message; if (!msg) throw new Error("empty answer");
  if (emptyAnswer(msg)) throw new Error("the model used its whole answer on reasoning; ask again, or set BIMJA_CHAT_REASONING=low"); return visibleText(msg.content);
}
/** Which engine the chat uses and what it costs. */
export async function chatStatus(over) { const cfg = chatConfig(over); const d = await detect(cfg);
  return { ...d, url: d.engine === "llm" ? d.url : undefined, cost: d.engine === "llm" ? (local(d.url) ? "free: the model runs on this PC" : `billed by ${new URL(d.url).hostname} for the tokens used, with your BIMJA_CHAT_KEY`) : "free: built-in commands, no model",
    enable_model: d.engine === "llm" ? undefined : "For free-form chat, install Ollama (ollama.com), run `ollama pull gpt-oss:20b` (16 GB+ RAM; `ollama pull qwen3:8b` for smaller PCs) and reload. A model server already on this PC is found by itself when it listens on 127.0.0.1 port 11434 (Ollama), 8000 (`transformers serve`, vLLM), 1234 (LM Studio) or 8080 (llama.cpp). Any other OpenAI-compatible server: set BIMJA_CHAT_URL, BIMJA_CHAT_MODEL and BIMJA_CHAT_KEY before starting the app." }; }

// ---------------------------------------------------------------- tools the chat may use
const CHAT_EXCLUDE = new Set(["render_cloud_start", "render_cloud_status", "render_wait", "navisworks_render_wait", "studio_launch", "studio_status"]); // no cloud runs, nothing that blocks for minutes
const CORE = /^(studio_|viz_|render_)/;
async function chatTools(app, text, ctx) {
  const { TOOLS } = await import("./mcp.js"); const { showCommand, listProjects } = await import("./studio.js");
  const wantNw = /navis|nwd|nwc|selection tree|viewpoint.*navis/i.test(text) || ctx.navisworks;
  const list = TOOLS.filter((t) => !CHAT_EXCLUDE.has(t.name) && (CORE.test(t.name) || (wantNw && t.name.startsWith("navisworks_"))));
  const override = { // inside the app the studio tools talk to this app directly
    studio_projects: () => listProjects(app.projectsRoot),
    studio_show: async (a) => { const cmd = await showCommand({ current_project: ctx.project, ...a }, app.projectsRoot); if (cmd.project) ctx.project = cmd.project; ctx.actions.push(cmd); return { sent: cmd, ...app.broadcast(cmd) }; },
  };
  return list.map((t) => ({ ...t, run: override[t.name] || t.run }));
}
const short = (o, n = 6000) => { const s = typeof o === "string" ? o : JSON.stringify(o); return s.length > n ? `${s.slice(0, n)}... (cut, ${s.length} characters)` : s; };
const summarize = (r) => { if (!r || typeof r !== "object") return ""; if (r.error) return r.error; if (r.sent) return Object.entries(r.sent).filter(([k]) => k !== "type").map(([k, v]) => `${k} ${v}`).join(", ");
  if (r.id && r.status) return `job ${r.id} ${r.status}`; if (r.jobs && !Array.isArray(r.jobs)) return `jobs: ${Object.keys(r.jobs).join(", ")}`; if (r.projects) return `${r.projects.length} project(s)`; if (r.elements != null) return `${r.elements} elements`; return ""; };
async function runTool(tools, name, args, steps) {
  const t = tools.find((x) => x.name === name); if (!t) { const e = `unknown tool ${name}`; steps.push({ tool: name, ok: false, summary: e }); return { error: e }; }
  try { const r = await t.run(args || {}); steps.push({ tool: name, args, ok: !r?.error, summary: summarize(r) }); return r; }
  catch (e) { const m = `${e.code === "bad_arg" ? "Invalid argument" : "Error"}: ${e.message}`; steps.push({ tool: name, args, ok: false, summary: m }); return { error: m }; }
}

// ---------------------------------------------------------------- context of the open project
async function projectContext(app, id) {
  if (!id || !PROJECT.test(id) || !existsSync(join(app.projectsRoot, id, "scene.json"))) return null; const { projectSummary } = await import("./viz.js");
  try { const s = projectSummary(join(app.projectsRoot, id)); return { id, folder: join(app.projectsRoot, id), name: s.name, elements: s.elements, by_class: s.by_class, by_category: s.by_category, levels: (s.levels || []).map((l) => l.name), viewpoints: s.viz.viewpoints, paths: Object.keys(s.viz.paths), presets: s.presets, heavy: s.heavy }; } catch { return null; }
}
function systemPrompt(app, ctx, pc) {
  return [`You are the chat box of BIMja Render, a web app running on the person's own PC for presentation renders and walkthroughs of BIM models.`,
    `Do what they ask with the tools, then answer in one to three short sentences. Never make up project, viewpoint or walkthrough names: use the ones listed or found with tools.`,
    `Projects live in ${app.projectsRoot}; each has an id (for studio_show) and an absolute folder (the "project" argument of the viz_* tools).`,
    pc ? `The person has project "${pc.id}" open (folder ${pc.folder}): ${pc.elements} elements; classes ${short(pc.by_class, 600)}; categories ${short(pc.by_category, 400)}; levels ${pc.levels.join(", ") || "none"}; viewpoints ${pc.viewpoints.join(", ") || "none"}; walkthroughs ${pc.paths.join(", ") || "none"}; material presets ${pc.presets.join(", ")}.` : `No project is open. studio_projects lists them; studio_show {project} opens one in the viewer.`,
    `To change what they see, call studio_show (project, viewpoint, path, sun_hour, mode). After editing materials, visibility, viewpoints or paths, call studio_show {reload: true}.`,
    `Renders: viz_render_jobs writes job files and an estimate. Tell the person the frames and time and ask before render_start, unless they already said to start. render_start takes the job file's JSON contents as "job". render_status reports progress.`,
    `Navisworks writes always take two calls: show the summary from the first call and only confirm when the person agrees. Cloud renders are not available in this chat.`,
    `Label renders as presentation images, not survey or engineering outputs.`].join("\n");
}

// ---------------------------------------------------------------- one turn
/** body: { messages: [{role: user|assistant, content}], project?: id of the project open in the tab }. Returns { reply, steps, actions, engine, model? }. */
export async function chatTurn(body, app) {
  const msgs = (Array.isArray(body?.messages) ? body.messages : []).filter((m) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string").slice(-20).map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
  const last = [...msgs].reverse().find((m) => m.role === "user"); if (!last) fail("messages: at least one {role: 'user', content}");
  if (body.project != null && !PROJECT.test(String(body.project))) fail("project: a project id");
  const ctx = { project: body.project || null, actions: [], navisworks: !!body.navisworks }; const steps = [];
  const cfg = chatConfig(app.chat); const d = await detect(cfg);
  if (d.engine === "llm") { cfg.url = d.url; try { return await llmTurn(msgs, app, ctx, steps, cfg, d.model); } catch (e) { cache.value = null; const r = await commandTurn(last.content, app, ctx, steps); return { ...r, reply: `${r.reply}\n\n(The model at ${cfg.url} did not answer: ${e.message}. I used the built-in commands.)` }; } }
  return commandTurn(last.content, app, ctx, steps);
}

async function llmTurn(msgs, app, ctx, steps, cfg, model) {
  const text = msgs.map((m) => m.content).join("\n"); const tools = await chatTools(app, text, ctx); const pc = await projectContext(app, ctx.project);
  const fns = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description.slice(0, 500), parameters: t.inputSchema } }));
  const convo = [{ role: "system", content: systemPrompt(app, ctx, pc) }, ...msgs];
  for (let round = 0; round < 8; round++) {
    const r = await fetch(`${cfg.url}/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json", ...(cfg.key ? { Authorization: `Bearer ${cfg.key}` } : {}) }, signal: AbortSignal.timeout(cfg.timeout_s * 1000),
      body: JSON.stringify({ model, messages: withReasoning(model, convo), tools: fns, tool_choice: "auto", temperature: 0.2, stream: false }) });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    const msg = (await r.json()).choices?.[0]?.message; if (!msg) throw new Error("empty answer");
    const calls = msg.tool_calls || [];
    if (!calls.length) { if (emptyAnswer(msg)) throw new Error("the model used its whole answer on reasoning; ask again, or set BIMJA_CHAT_REASONING=low");
      return { reply: visibleText(msg.content) || "Done.", steps, actions: ctx.actions, project: ctx.project, engine: "llm", model }; }
    convo.push({ role: "assistant", content: visibleText(msg.content), tool_calls: calls });
    for (const c of calls) { let args = {}; try { args = typeof c.function?.arguments === "string" ? JSON.parse(c.function.arguments || "{}") : c.function?.arguments || {}; } catch { args = {}; }
      const res = await runTool(tools, c.function?.name, args, steps); convo.push({ role: "tool", tool_call_id: c.id, name: c.function?.name, content: short(res) }); }
  }
  return { reply: "I stopped after eight rounds of tool calls. Tell me what to do next.", steps, actions: ctx.actions, project: ctx.project, engine: "llm", model };
}

// ---------------------------------------------------------------- built-in commands (no model)
export const COMMANDS_HELP = [
  "projects: list the projects on this PC", "sample: make and open the sample pavilion (an invented model)", "open <project>: open it in the viewer", "go to <viewpoint>, play <walkthrough>", "sun 9am (5 to 20), walk mode / fly mode / orbit mode",
  "make <walls | IfcSlab | name> <glass | concrete | timber | ...>, hide <...>, unhide <...>", "render (stills), render video, render all, render final, render 360: prepare the jobs and show the estimate, then start render", "status: render progress, engines: what can render here"];
const pending = new Map(); // project id -> job files prepared by "render", started by "start render"
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const best = (q, list) => { const n = norm(q); return list.find((x) => norm(x) === n) || list.find((x) => norm(x).startsWith(n)) || list.find((x) => norm(x).includes(n)) || (n.length > 3 && list.find((x) => n.includes(norm(x)))); };
function selectorFor(words, pc) {
  const w = norm(words).replace(/^(the|all|every)\s+/, ""); const sing = w.replace(/ies$/, "y").replace(/(s|es)$/, ""); if (!w) return null;
  if (w === "everything" || w === "all") return { all: true };
  const cats = Object.keys(pc.by_category || {}).filter((c) => c !== "(none)"); const cat = cats.find((c) => [w, sing].includes(norm(c)) || norm(c).replace(/s$/, "") === sing); if (cat) return { category: cat };
  const classes = Object.keys(pc.by_class || {}).filter((c) => { const k = c.toLowerCase().replace(/^ifc/, ""); return k === sing.replace(/ /g, "") || k.startsWith(sing.replace(/ /g, "")); }); if (classes.length) return { ifc_class: classes.length === 1 ? classes[0] : classes };
  return { name: words.trim() };
}
async function commandTurn(text, app, ctx, steps) {
  ctx.navisworks = false; const tools = await chatTools(app, text, ctx); const run = (n, a) => runTool(tools, n, a, steps); const out = (reply) => ({ reply, steps, actions: ctx.actions, project: ctx.project, engine: "commands" });
  const t = text.trim().replace(/[.!?]+$/, ""); const lo = t.toLowerCase(); let m;
  const pc = await projectContext(app, ctx.project); const needProject = () => out("Open a project first: say \"projects\" to list them, then \"open <name>\".");
  if (/^(help|\?|commands|what can (you|i) (do|say))/.test(lo) || !lo) return out(`I can do these without a language model:\n- ${COMMANDS_HELP.join("\n- ")}`);
  if (/^(list |show |my )?projects?$|^what projects/.test(lo)) { const r = await run("studio_projects", {}); if (!r.projects?.length) return out(`No projects yet in ${r.root}. Say "sample" for the sample pavilion, import an IFC with the Import IFC button in the viewer, or run \`npm run import -- model.ifc\`.`);
    return out(`Projects on this PC:\n${r.projects.map((p) => `- ${p.id}${p.name && p.name !== p.id ? ` (${p.name})` : ""}: ${p.elements ?? "?"} elements, ${p.viewpoints?.length || 0} viewpoints, ${p.paths?.length || 0} walkthroughs`).join("\n")}`); }
  if (/^(sample|demo|load (the )?sample|open (the )?sample)( pavilion| project)?$/.test(lo)) { const viz = await import("./viz.js"); const dir = join(app.projectsRoot, "sample-pavilion");
    const { sceneToIfc } = await import("./ifc.js"); const { mkdirSync, writeFileSync } = await import("node:fs"); mkdirSync(join(dir, "source"), { recursive: true }); const ifc = join(dir, "source", "sample-pavilion.ifc");
    writeFileSync(ifc, sceneToIfc(JSON.parse(readFileSync(join(ROOT, "examples", "pavilion.scene.json"), "utf8")), { name: "Sample pavilion" }).text); const r = await viz.updateProject(dir, ifc, { name: "Sample pavilion" }).catch(() => viz.updateProject(dir, join(ROOT, "examples", "pavilion.scene.json"), { name: "Sample pavilion" })); const P = viz.loadProject(dir); // without the viewer packages the IFC import fails: scene only
    if (!Object.keys(P.viz.viewpoints).length) viz.editViz(dir, (v, scene) => viz.setViewpoint(v, scene, { name: "Hero", look_at: { all: true }, frame: true }));
    steps.push({ tool: "viz_project_update", ok: true, summary: `${r.elements} elements` }); if (!r.fragments && !r.fragment_parts) return out("Made the sample pavilion project, but the real-time viewer needs the viewer packages: run `npm run setup`, restart the app and say \"open sample\".");
    await run("studio_show", { project: "sample-pavilion" }); return out("Opened the sample pavilion (an invented model). Try \"go to Hero\", \"make columns steel\" or \"render\"."); }
  if ((m = lo.match(/^(open|load)\s+(?:project\s+)?(.+)/))) { const { projects } = await run("studio_projects", {}); const hit = best(m[2], projects.map((p) => p.id)) || projects.find((p) => p.name && norm(p.name).includes(norm(m[2])))?.id;
    if (!hit) return out(`I can't find a project called "${m[2]}". Projects: ${projects.map((p) => p.id).join(", ") || "none"}.`); await run("studio_show", { project: hit }); const p = projects.find((x) => x.id === hit);
    return out(`Opened ${hit}.${p.viewpoints?.length ? ` Viewpoints: ${p.viewpoints.join(", ")}.` : ""}${p.paths?.length ? ` Walkthroughs: ${p.paths.join(", ")}.` : ""}`); }
  if ((m = lo.match(/^(?:set\s+)?(?:the\s+)?(?:sun|time)\b.*?(\d{1,2})(?::(\d\d))?\s*(am|pm)?/)) || (m = lo.match(/^(morning|noon|midday|afternoon|evening|sunset|sunrise)$/))) {
    const named = { sunrise: 6.5, morning: 9, noon: 12, midday: 12, afternoon: 15, evening: 17.5, sunset: 18.5 }; let h = m[1] in named ? named[m[1]] : Number(m[1]) + (m[2] ? Number(m[2]) / 60 : 0); if (m[3] === "pm" && h < 12) h += 12; if (m[3] === "am" && h === 12) h = 0;
    const r = await run("studio_show", { sun_hour: h }); return out(r.error ? r.error : `Sun set to ${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}.`); }
  if ((m = lo.match(/^(orbit|fly|walk)( mode)?$|^(?:switch to |use )(orbit|fly|walk)/))) { const mode = m[1] || m[3]; await run("studio_show", { mode }); return out(`${mode[0].toUpperCase() + mode.slice(1)} mode.${mode !== "orbit" ? " W A S D to move, Q E down and up, drag to look." : ""}`); }
  if ((m = lo.match(/^(?:play|run|start)\s+(?:the\s+)?(?:walkthrough\s+|path\s+)?(.+)/)) && !/render/.test(lo)) { if (!pc) return needProject(); const hit = best(m[1].replace(/\s*walkthrough$/, ""), pc.paths);
    if (!hit) return out(`No walkthrough "${m[1]}". Walkthroughs: ${pc.paths.join(", ") || "none yet"}.`); await run("studio_show", { path: hit }); return out(`Playing ${hit}.`); }
  if ((m = lo.match(/^(hide|unhide|show again)\s+(.+)/))) { if (!pc) return needProject(); const sel = selectorFor(m[2], pc); const r = await run("viz_set_visibility", { project: pc.folder, select: sel, visible: m[1] !== "hide" });
    if (r.error) return out(r.error); await run("studio_show", { reload: true }); return out(`${m[1] === "hide" ? "Hidden" : "Shown again"} in renders: ${r.elements} element(s).`); }
  if ((m = lo.match(/^(?:go to|goto|show( me)?|view|look at|viewpoint)\s+(?:the\s+)?(?:viewpoint\s+)?(.+)/))) { const q = m[2].replace(/\s*(view|viewpoint)$/, "");
    if (pc) { const hit = best(q, pc.viewpoints); if (hit) { await run("studio_show", { viewpoint: hit }); return out(`Here is ${hit}.`); } const path = best(q, pc.paths); if (path) { await run("studio_show", { path }); return out(`Playing ${path}.`); } }
    const { projects } = await run("studio_projects", {}); const p = best(q, projects.map((x) => x.id)); if (p) { await run("studio_show", { project: p }); return out(`Opened ${p}.`); }
    return pc ? out(`No viewpoint "${q}". Viewpoints: ${pc.viewpoints.join(", ") || "none yet"}. Save one with Save view.`) : needProject(); }
  if (/^(what('?s| is) in|summary|info|details|viewpoints|walkthroughs|describe|list (viewpoints|views|walkthroughs))/.test(lo)) { if (!pc) return needProject();
    return out(`${pc.id}: ${pc.elements} elements (${Object.entries(pc.by_class).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${v} ${k}`).join(", ")}). Viewpoints: ${pc.viewpoints.join(", ") || "none"}. Walkthroughs: ${pc.paths.join(", ") || "none"}.`); }
  if ((m = t.match(/^(?:make|paint|set|turn|change|apply)\s+(.+?)\s+(?:to\s+|into\s+|as\s+|in\s+)?([a-z ]+?)(?:\s+material)?$/i))) { if (!pc) return needProject();
    const preset = [...pc.presets].sort((a, b) => b.length - a.length).find((p) => norm(`${m[1]} ${m[2]}`).endsWith(norm(p)));
    if (preset) { const what = norm(`${m[1]} ${m[2]}`).slice(0, -norm(preset).length).replace(/\s+(to|into|as|in)$/, "").trim(); const sel = selectorFor(what, pc); if (!sel) return out("Say which elements, e.g. \"make walls glass\".");
      const r = await run("viz_set_material", { project: pc.folder, select: sel, material: preset }); if (r.error) return out(r.error); if (!r.elements) return out(`Nothing matches "${what}". Classes here: ${Object.keys(pc.by_class).join(", ")}.`);
      await run("studio_show", { reload: true }); return out(`${preset} applied to ${r.elements} element(s) (${Object.entries(sel).map(([k, v]) => `${k} ${v}`).join("")}). It shows in renders; the viewer previews rules made by element.`); } }
  if (/^(start|go|yes)\b.*render|^render (it|them|now)$|^start$/.test(lo)) { if (!pc) return needProject(); const files = pending.get(pc.id); if (!files?.length) return out("Say \"render\" first: I prepare the jobs and show the time before starting.");
    const started = []; for (const f of files) { const r = await run("render_start", { job: JSON.parse(readFileSync(f, "utf8")) }); if (!r.error) started.push(r.id); else return out(`Could not start: ${r.error}`); } pending.delete(pc.id);
    return out(`Started ${started.length} render job(s) with Blender on this PC: ${started.join(", ")}. Say "status" for progress.`); }
  if ((m = lo.match(/^render\b(.*)/))) { if (!pc) return needProject(); const rest = m[1]; const a = { project: pc.folder, quality: /final|high|best/.test(rest) ? "final" : "draft", ...(/360|pano/.test(rest) ? { panorama: true } : {}) };
    const vps = pc.viewpoints.filter((v) => rest.includes(norm(v))); const ps = pc.paths.filter((p) => rest.includes(norm(p))); if (vps.length) a.viewpoints = vps; if (ps.length) a.paths = ps; if (ps.length && !vps.length) a.viewpoints = []; if (/\bvideo|walkthrough|film/.test(rest)) { if (!ps.length) a.viewpoints = []; } else if (!ps.length && !/\ball\b|everything/.test(rest)) a.paths = []; // stills by default; videos when asked
    const r = await run("viz_render_jobs", a); if (r.error) return out(r.error); const files = Object.values(r.jobs || {}); if (!files.length) return out("Nothing to render yet: save a viewpoint (Save view) or a walkthrough first.");
    pending.set(pc.id, files); const est = Object.entries(r.estimate || {}).map(([k, e]) => `${k}: ${e.frames} frame(s), about ${e.cpu_minutes} CPU minute(s)`).join("; ");
    return out(`Ready to render ${a.quality} (${est}). A GPU is usually 5 to 20 times faster than that CPU estimate. Say "start render" to start them with Blender on this PC.`); }
  if (/^(status|jobs|progress|how('?s| is) (it|the render) going)/.test(lo)) { const r = await run("render_status", {}); const js = r.jobs || []; if (!js.length) return out("No render jobs yet.");
    return out(js.slice(-5).map((j) => `- ${j.id}: ${j.status} ${j.done ?? 0}/${j.total ?? "?"} frames${j.outputs?.length ? `, ${j.outputs.length} output(s)` : ""}`).join("\n")); }
  if (/engines|blender|ffmpeg|gpu|can (it|this pc) render/.test(lo)) { const r = await run("render_engines", {}); return out((r.engines || []).map((e) => `- ${e.name || e.id}: ${e.available ? "ready" : "not found"}${!e.available && e.install ? ` (${e.install})` : ""}`).join("\n")); }
  const st = await chatStatus(app.chat); return out(`I didn't catch that. Without a language model I understand:\n- ${COMMANDS_HELP.join("\n- ")}${st.enable_model ? `\n\n${st.enable_model}` : ""}`);
}

/** `bimja-render chat "<message>"`: through the running app when there is one (its tabs follow), else in this process. */
export async function chatCli(message, { project } = {}) {
  const { findStudio, projectsRootOf } = await import("./studio.js"); const s = await findStudio(); const body = { messages: [{ role: "user", content: message }], project };
  if (s) { const r = await fetch(`${s.base}/api/chat`, { method: "POST", headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; }
  return chatTurn(body, { projectsRoot: projectsRootOf(null), broadcast: () => ({ tabs: 0 }), tabs: () => 0 });
}

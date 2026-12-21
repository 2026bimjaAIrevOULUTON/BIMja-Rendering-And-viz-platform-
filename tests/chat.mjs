// The web app's chat box, live studio commands, MCP over HTTP, studio_launch over stdio and the creative studio plugin's launcher.
// No model needed: a stand-in OpenAI-compatible server checks the tool-calling loop.
import assert from "node:assert/strict"; import http from "node:http"; import { spawn } from "node:child_process"; import { mkdtempSync, existsSync, statSync, cpSync } from "node:fs";
import { tmpdir } from "node:os"; import { join, resolve } from "node:path";
const tmp = mkdtempSync(join(tmpdir(), "bimja-chat-")); process.env.BIMJA_RENDER_STATE = join(tmp, "studio.json"); const ROOT = resolve(".");
const viz = await import("../src/viz.js"); const { createAgent } = await import("../src/agent.js");
const projects = join(tmp, "projects"); await viz.updateProject(join(projects, "pavilion"), "examples/pavilion.scene.json", { name: "Pavilion" });
viz.editViz(join(projects, "pavilion"), (v, scene) => viz.setViewpoint(v, scene, { name: "Hero", pos: [30, -30, 8], target: [0, 0, 3], fov: 40 }));
viz.editViz(join(projects, "pavilion"), (v) => viz.setPath(v, { name: "Approach", keys: [{ pos: [40, -40, 2], target: [0, 0, 2] }, { pos: [10, -10, 2], target: [0, 0, 2] }] }));

// a stand-in model server (OpenAI-compatible): first asks for studio_show, then answers
const seen = []; let fail = false;
const llm = http.createServer(async (req, res) => { let b = ""; for await (const c of req) b += c; const json = (o, code = 200) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
  if (req.url === "/v1/models") return json({ data: [{ id: "nomic-embed-text" }, { id: "llama3.2:3b" }, { id: "gpt-oss:20b" }] });
  if (fail) return json({ error: "down" }, 500); const body = JSON.parse(b); seen.push({ body, auth: req.headers.authorization });
  if (!body.messages.some((m) => m.role === "tool")) return json({ choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "studio_show", arguments: JSON.stringify({ viewpoint: "hero" }) } }] } }] });
  // gpt-oss through a server that does not parse its Harmony channels (`transformers serve`): the reasoning must not reach the person
  return json({ choices: [{ message: { role: "assistant", content: "<|channel|>analysis<|message|>The person wants the hero view; it was shown.<|end|><|start|>assistant<|channel|>final<|message|>Here is the Hero view.<|return|>" } }] }); });
await new Promise((ok) => llm.listen(0, "127.0.0.1", ok)); const llmUrl = `http://127.0.0.1:${llm.address().port}/v1`;

const agent = createAgent({ port: 0, token: "chat-test-token", projectsRoot: projects, outRoot: join(tmp, "renders"), state: true, chat: { mode: "commands" } }); const link = await agent.listen(); const base = link.split("/#")[0];
assert.ok(existsSync(process.env.BIMJA_RENDER_STATE)); if (process.platform !== "win32") assert.equal(statSync(process.env.BIMJA_RENDER_STATE).mode & 0o777, 0o600);
const H = { Authorization: "Bearer chat-test-token", "Content-Type": "application/json" };
const post = async (p, body, headers = H) => { const r = await fetch(base + p, { method: "POST", headers, body: JSON.stringify(body) }); return { status: r.status, body: r.status === 202 ? null : await r.json() }; };
const say = async (text, project) => (await post("/api/chat", { messages: [{ role: "user", content: text }], project })).body;

// live commands reach open tabs (server-sent events)
const events = []; const es = await fetch(`${base}/api/events?token=chat-test-token`); const reader = es.body.getReader(); const dec = new TextDecoder();
(async () => { let buf = ""; for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value); let i; while ((i = buf.indexOf("\n\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); const d = l.split("\n").find((x) => x.startsWith("data: ")); if (d) events.push(JSON.parse(d.slice(6))); } } })().catch(() => {});
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(f()); };
await until(() => events.some((e) => e.type === "hello"));

// built-in commands (no model)
assert.equal((await fetch(`${base}/api/chat/status`, { headers: H }).then((r) => r.json())).engine, "commands");
let r = await say("projects"); assert.equal(r.engine, "commands"); assert.match(r.reply, /pavilion/);
r = await say("open pav"); assert.match(r.reply, /Opened pavilion/); assert.equal(r.project, "pavilion"); await until(() => events.some((e) => e.project === "pavilion"));
r = await say("go to hero", "pavilion"); assert.match(r.reply, /Hero/); await until(() => events.some((e) => e.viewpoint === "Hero"));
r = await say("play approach", "pavilion"); assert.match(r.reply, /Playing Approach/); await until(() => events.some((e) => e.path === "Approach"));
r = await say("set the sun to 6pm", "pavilion"); assert.match(r.reply, /18:00/); await until(() => events.some((e) => e.sun_hour === 18));
r = await say("walk mode", "pavilion"); await until(() => events.some((e) => e.mode === "walk"));
r = await say("make the columns steel", "pavilion"); assert.match(r.reply, /steel applied to 8/); assert.deepEqual(viz.loadProject(join(projects, "pavilion")).viz.materials.at(-1).select, { ifc_class: "IfcColumn" });
await until(() => events.some((e) => e.reload));
r = await say("hide plates", "pavilion"); assert.match(r.reply, /Hidden in renders: 3/);
r = await say("start render", "pavilion"); assert.match(r.reply, /Say "render" first/);
r = await say("render", "pavilion"); assert.match(r.reply, /Ready to render draft/); assert.match(r.reply, /start render/);
r = await say("sample"); assert.match(r.reply, /sample pavilion/); assert.ok(existsSync(join(projects, "sample-pavilion", "scene.json"))); assert.ok(viz.loadProject(join(projects, "sample-pavilion")).viz.viewpoints.Hero);
r = await say("go to nowhere", "pavilion"); assert.match(r.reply, /No viewpoint "nowhere"/);
r = await say("tell me a joke", "pavilion"); assert.match(r.reply, /didn't catch that/); assert.match(r.reply, /ollama pull/);
r = await say("go to hero"); assert.match(r.reply, /Open a project first|Opened/);
assert.equal((await post("/api/chat", { messages: [] })).status, 400); assert.equal((await post("/api/chat", { messages: [{ role: "user", content: "x" }], project: "../etc" })).status, 400);
assert.equal((await post("/api/chat", { messages: [{ role: "user", content: "projects" }] }, { "Content-Type": "application/json" })).status, 401);
assert.equal((await post("/api/chat", { messages: [{ role: "user", content: "projects" }] }, { ...H, Origin: "https://evil.example" })).status, 403);

// studio commands from outside (what MCP studio_show sends to a running app), names checked
assert.equal((await post("/api/studio/command", { type: "show", viewpoint: "Nope", current_project: "pavilion" })).status, 400);
assert.equal((await post("/api/studio/command", { type: "show", project: "pavilion", viewpoint: "hero" })).body.tabs, 1);

// MCP over HTTP (POST /mcp, JSON responses)
const rpc = async (method, params, id = 1) => (await post("/mcp", { jsonrpc: "2.0", id, method, params })).body;
assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "bimja-render");
const names = (await rpc("tools/list", {})).result.tools.map((t) => t.name); for (const t of ["studio_launch", "studio_show", "studio_projects", "viz_set_material", "render_start"]) assert.ok(names.includes(t), t);
const shown = (await rpc("tools/call", { name: "studio_show", arguments: { project: "pavilion", path: "approach", sun_hour: 9 } })).result.structuredContent; assert.equal(shown.sent.path, "Approach");
assert.equal((await rpc("tools/call", { name: "studio_projects", arguments: {} })).result.structuredContent.projects[0].folder, join(projects, "pavilion"));
assert.equal((await post("/mcp", { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
assert.equal((await fetch(`${base}/mcp`, { headers: H })).status, 405); assert.equal((await fetch(`${base}/mcp`, { method: "POST", body: "{}" })).status, 401);

// a language model with tool calls (stand-in server), and the fallback when it fails
const agent2 = createAgent({ port: 0, token: "chat-test-token", projectsRoot: projects, outRoot: join(tmp, "renders"), chat: { url: llmUrl, key: "secret-key" } }); const base2 = (await agent2.listen()).split("/#")[0];
const st = await fetch(`${base2}/api/chat/status`, { headers: H }).then((x) => x.json()); assert.equal(st.engine, "llm"); assert.equal(st.model, "gpt-oss:20b"); assert.match(st.cost, /free/); assert.ok(!JSON.stringify(st).includes("secret-key"));
r = await (await fetch(`${base2}/api/chat`, { method: "POST", headers: H, body: JSON.stringify({ messages: [{ role: "user", content: "show me the hero view" }], project: "pavilion" }) })).json();
assert.equal(r.engine, "llm"); assert.equal(r.reply, "Here is the Hero view."); assert.deepEqual(r.steps.map((s) => [s.tool, s.ok]), [["studio_show", true]]); assert.deepEqual(r.actions, [{ type: "show", viewpoint: "Hero" }]);
const sent = seen[0]; assert.equal(sent.auth, "Bearer secret-key"); assert.equal(sent.body.model, "gpt-oss:20b"); const offered = sent.body.tools.map((t) => t.function.name);
assert.ok(offered.includes("viz_set_material") && offered.includes("studio_show") && !offered.includes("render_cloud_start") && !offered.includes("render_wait") && !offered.some((n) => n.startsWith("navisworks_")));
assert.match(sent.body.messages[0].content, /project "pavilion" is open|has project "pavilion" open/); assert.match(sent.body.messages[0].content, /^Reasoning: low\n/, "gpt-oss is asked for low reasoning effort"); assert.equal(seen[1].body.messages.at(-1).role, "tool");
fail = true; r = await (await fetch(`${base2}/api/chat`, { method: "POST", headers: H, body: JSON.stringify({ messages: [{ role: "user", content: "projects" }] }) })).json(); assert.equal(r.engine, "commands"); assert.match(r.reply, /did not answer/);
agent2.server.close(); llm.close(); es.body.cancel().catch(() => {}); await new Promise((ok) => { agent.server.closeAllConnections?.(); agent.server.close(ok); });
assert.ok(!existsSync(process.env.BIMJA_RENDER_STATE), "state file removed when the app stops");

// stdio MCP: studio_launch starts the web app inside the MCP process; it stops when the client goes away
async function stdio(args, env, cwd = ROOT) { const p = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] }); let buf = ""; const waiting = new Map();
  p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } }); let n = 0;
  const call = (method, params) => new Promise((ok) => { const id = ++n; waiting.set(id, ok); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const exited = new Promise((ok) => p.on("exit", ok)); return { call, close: () => { p.stdin.end(); return exited; } }; }
const env = { BIMJA_PROJECTS: projects, BIMJA_RENDER_PORT: "0", BIMJA_RENDER_STATE: join(tmp, "studio2.json") };
const m = await stdio(["bin/bimja-render.mjs", "mcp"], env); await m.call("initialize", {});
const L = (await m.call("tools/call", { name: "studio_launch", arguments: {} })).result.structuredContent; assert.equal(L.started, true); assert.match(L.link, /^http:\/\/127\.0\.0\.1:\d+\/#token=/);
assert.equal((await fetch(`${L.base}/api/health`).then((x) => x.json())).name, "bimja-render-agent"); assert.equal((await m.call("tools/call", { name: "studio_launch", arguments: {} })).result.structuredContent.started, false);
assert.equal((await m.call("tools/call", { name: "studio_status", arguments: {} })).result.structuredContent.running, true);
await m.close(); assert.ok(!existsSync(env.BIMJA_RENDER_STATE)); await assert.rejects(fetch(`${L.base}/api/health`, { signal: AbortSignal.timeout(1000) }));

// the plugin's launcher: finds the clone and hands over to the real server; without a clone it explains the setup
const outside = mkdtempSync(join(tmpdir(), "bimja-plugin-")); cpSync("plugin", join(outside, "plugin"), { recursive: true }); const launcher = join(outside, "plugin", "server", "launch.mjs");
const p1 = await stdio([launcher], { ...env, BIMJA_RENDER_HOME: ROOT, CLAUDE_PROJECT_DIR: "" }, outside); await p1.call("initialize", {}); assert.ok((await p1.call("tools/list", {})).result.tools.some((t) => t.name === "studio_launch")); await p1.close();
const p2 = await stdio([launcher], { ...env, BIMJA_RENDER_HOME: "${user_config.studio_dir}", CLAUDE_PROJECT_DIR: "" }, outside); await p2.call("initialize", {}); const tl = (await p2.call("tools/list", {})).result.tools;
assert.deepEqual(tl.map((t) => t.name), ["studio_setup"]); assert.match(JSON.stringify((await p2.call("tools/call", { name: "studio_setup", arguments: {} })).result.structuredContent.steps), /git clone/); await p2.close();
// reasoning is never shown (issue #49: a local gpt-oss-20b served by `transformers serve`)
{ const { visibleText, withReasoning } = await import("../src/chat.js");
  assert.equal(visibleText("<think>which view?</think>\nOpened Hero."), "Opened Hero."); assert.equal(visibleText("Plain answer"), "Plain answer");
  assert.equal(visibleText("<|channel|>analysis<|message|>cut off while thinking"), ""); assert.equal(visibleText("assistant mode is on"), "assistant mode is on");
  assert.equal(withReasoning("qwen3:8b", [{ role: "user", content: "hi" }]).length, 1); assert.equal(withReasoning("openai/gpt-oss-20b", [{ role: "user", content: "hi" }])[0].content, "Reasoning: low"); }
console.log("chat OK: built-in commands (open, viewpoint, walkthrough, sun, mode, material, hide, render), live tab commands, MCP over HTTP, model tool calls + fallback, reasoning kept out of replies, studio_launch over stdio, plugin launcher");
process.exit(0);

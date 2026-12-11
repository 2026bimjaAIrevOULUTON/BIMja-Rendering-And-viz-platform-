// MCP server over stdio: initialize, list tools, call tools, errors as tool results.
import assert from "node:assert/strict"; import { spawn } from "node:child_process";
const p = spawn(process.execPath, ["bin/bimja-render.mjs", "mcp"], { stdio: ["pipe", "pipe", "inherit"] }); let buf = ""; const waiting = new Map();
p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); } });
let n = 0; const rpc = (method, params) => new Promise((ok) => { const id = ++n; waiting.set(id, ok); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }); assert.equal(init.result.serverInfo.name, "bimja-render");
p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
const tools = (await rpc("tools/list", {})).result.tools.map((t) => t.name); for (const t of ["render_engines", "render_auto_shots", "render_estimate", "render_start", "render_wait", "render_cloud_start"]) assert.ok(tools.includes(t), t);
const shots = (await rpc("tools/call", { name: "render_auto_shots", arguments: { scene: "examples/pavilion.scene.json" } })).result.structuredContent; assert.equal(shots.shots.length, 4);
const est = (await rpc("tools/call", { name: "render_estimate", arguments: { job: { scene: "examples/pavilion.scene.json", output: { kind: "video", fps: 12 }, shots: [shots.shots[1]] } } })).result.structuredContent; assert.equal(est.frames, 144);
const err = (await rpc("tools/call", { name: "render_start", arguments: { job: { scene: "x.json", shots: [] } } })).result; assert.equal(err.isError, true); assert.match(err.content[0].text, /Invalid argument/);
const hw = (await rpc("tools/call", { name: "render_hardware", arguments: {} })).result.structuredContent; assert.ok(hw.cores >= 1 && Array.isArray(hw.gpus) && hw.busy === 0);
const route = (await rpc("tools/call", { name: "render_route", arguments: { job: { scene: "examples/pavilion.scene.json", output: { kind: "video", fps: 12 }, shots: [shots.shots[1]] }, device: "phone" } })).result.structuredContent;
assert.ok(["cloud", "local"].includes(route.target) && route.why && route.frames === 144, JSON.stringify(route)); // a phone never renders a video in its browser
const manual = (await rpc("tools/call", { name: "render_route", arguments: { job: { scene: "examples/pavilion.scene.json", shots: [shots.shots[0]] }, preference: "cloud" } })).result.structuredContent; assert.equal(manual.rule, "manual");
assert.equal((await rpc("nope", {})).error.code, -32601);
p.kill(); console.log(`mcp OK: ${tools.length} tools, auto shots, estimate, argument errors as tool results`);

// Command files for the rendering studio: the catalogue, the checks, camera paths as files, and the way from an MCP tool
// through the agent to an open studio page and back as a receipt (the page is played by this test; the real one is
// covered by tests/studio-browser.mjs). Invented names and coordinates only.
import assert from "node:assert/strict"; import { join } from "node:path"; import { tmpdir } from "node:os"; import { rmSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { COMMANDS, COMMAND_FORMAT, RECEIPT_FORMAT, checkWorkflow, catalogue, selectMatches, pathFile, keysFromCommand, checkPath, EXAMPLE } from "../studio/lib/commands.js";
import { createAgent } from "../src/agent.js"; import { RENDER_STUDIO_TOOLS } from "../src/studio-commands.js"; import { TOOLS } from "../src/mcp.js";
let checks = 0; const ok = (v, m) => { assert.ok(v, m); checks++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

// ---- the catalogue: every command has a name, a description and a schema; the example is valid
const cat = catalogue(); eq(cat.format, COMMAND_FORMAT); ok(cat.commands.length === COMMANDS.length && cat.commands.length >= 25, "the commands are listed");
for (const c of cat.commands) ok(/^[a-z]+(\.[a-z]+)?$/.test(c.name) && c.description.length > 10 && c.schema.type === "object", `${c.name} is described`);
eq(new Set(cat.commands.map((c) => c.name)).size, cat.commands.length, "no command twice");
ok(checkWorkflow(EXAMPLE).ok, "the example in the catalogue is a valid command file"); eq(JSON.parse(readFileSync("examples/studio-commands.example.json", "utf8")), EXAMPLE, "examples/studio-commands.example.json is that example"); ok(cat.capabilities.not_yet.some((x) => /globe/.test(x)), "what is not there yet is said");
for (const name of ["scene.context", "camera.set", "view.save", "visibility.set", "material.set", "material.reset", "light.set", "section.set", "video.add", "video.check", "timeline.add", "render.photo", "render.video", "render.film", "project.save"]) ok(cat.commands.some((c) => c.name === name), `${name} is a command`);

// ---- checks: what a file may look like, and plain messages for what is wrong
const good = { format: COMMAND_FORMAT, version: 1, name: "Invented yard", actions: [{ do: "material.set", select: { category: "Walls", model: "Yard" }, material: "concrete", color: "#aabbcc", note: "walls" }, { do: "visibility.set", show: "all" }, { do: "video.add", name: "Loop", keys: [{ position: [0, 0, 10], target: [5, 5, 0] }, { position: [10, 0, 10], target: [5, 5, 0], seconds: 6, cut: true }] }] };
let c = checkWorkflow(good); ok(c.ok && c.actions.length === 3 && c.actions[0].changes && !c.actions[0].slow, "a good file passes"); eq(c.workflow.actions[0].note, "walls");
ok(checkWorkflow(JSON.stringify(good)).ok, "as text too"); ok(checkWorkflow(good.actions).ok, "a bare list of actions is a file"); ok(checkWorkflow({ do: "section.clear" }).ok, "so is one action");
ok(checkWorkflow([{ do: "render.video", video: "Loop", width: 1920, height: 1080, fps: 30 }]).actions[0].slow, "renders are marked slow"); ok(!checkWorkflow([{ do: "scene.context" }]).actions[0].changes, "reads are marked");
const bad = (w, re, m) => { const r = checkWorkflow(w); ok(!r.ok && r.workflow === null && r.errors.some((e) => re.test(`${e.path} ${e.message}`)), `${m}: ${JSON.stringify(r.errors.slice(0, 2))}`); return r; };
bad("{ not json", /not JSON/, "broken text"); bad({ format: "something-else", actions: [{ do: "section.clear" }] }, /format must be/, "another format"); bad({ format: COMMAND_FORMAT, actions: [] }, /one action or more/, "no actions");
bad({ format: COMMAND_FORMAT, version: 9, actions: [{ do: "section.clear" }] }, /version/, "a newer version");
eq(bad([{ do: "fly.to.moon" }], /unknown command "fly.to.moon"/, "an unknown command").errors[0].action, 0); bad([{ select: {} }], /needs "do"/, "no command name");
bad([{ do: "material.set", material: "concrete" }], /select is missing/, "no select"); bad([{ do: "material.set", select: { category: "Walls" }, material: "concrete", colour: "#fff" }], /colour is not a field/, "a field that does not exist");
bad([{ do: "material.set", select: { category: "Walls", name: "x" }, material: "concrete" }], /names name and category/, "two fields in one select"); bad([{ do: "material.set", select: {}, material: "concrete" }], /a select names one of/, "an empty select");
bad([{ do: "material.set", select: { all: true }, material: "concrete", color: "red" }], /color/, "a colour that is not #rrggbb"); bad([{ do: "camera.set", position: [1, 2], target: [0, 0, 0] }], /position needs 3/, "a point with two numbers");
bad([{ do: "camera.set", position: [1, 2, "3"], target: [0, 0, 0] }], /position\[2\] must be a number/, "text in a point"); bad([{ do: "light.set", hour: 30 }], /hour must be 21 or less/, "an hour out of range");
bad([{ do: "light.set", preset: "Midnight" }], /one of: Clear day/, "an unknown preset"); bad([{ do: "visibility.set", show: "hide" }], /select is missing/, "hide without a select"); bad([{ do: "section.set" }], /a box or a select/, "a section with nothing");
bad([{ do: "section.set", box: { min: [0, 0, 0], max: [1, 1, 0] } }], /min must be below max/, "a flat box"); bad([{ do: "video.add", name: "x" }], /keys or views/, "a video with nothing");
bad([{ do: "video.add", name: "x", keys: [{ position: [0, 0, 0], target: [1, 0, 0] }] }], /needs 2 or more/, "one stop"); bad([{ do: "video.add", name: "x", keys: [{ position: [0, 0, 0], target: [0, 0, 0] }, { position: [1, 0, 0], target: [0, 0, 0] }] }], /same point/, "a camera looking at itself");
bad([{ do: "material.reset" }], /select, or all: true/, "a reset of nothing"); bad([{ do: "render.video", video: "x", quality: "ultra" }], /one of: standard, high, best/, "an unknown quality"); bad([{ do: "render.photo", width: 4 }], /16 or more/, "a tiny picture");
const two = checkWorkflow([{ do: "section.clear" }, { do: "nope" }, { do: "light.set", hour: "noon" }]); eq(two.errors.map((e) => e.action), [1, 2], "every problem names its action");
eq(selectMatches([{ tree: "Site / Roads", model: "Yard" }, { all: true }]), [{ field: "tree", text: "Site / Roads", model: "Yard" }, { field: "all", text: "*" }], "selects become the studio's rule matches");

// ---- a camera path as a file: saved from a video, read back the same
const walk = { name: "Gate to hall", keys: [{ position: [0, -40, 12], target: [0, 0, 3], fov: 50, d: 0, thumb: "data:..." }, { position: [10, -20, 6], target: [0, 0, 3], fov: 40, d: 5 }, { position: [12, -5, 1.7], target: [0, 0, 1.7], fov: 60, d: 2.5, cut: true }] };
const file = pathFile(walk, [0, 5, 7.5]); ok(checkWorkflow(file).ok && file.actions.length === 1 && file.actions[0].do === "video.add" && !JSON.stringify(file).includes("thumb"), "a saved path is a command file with one video.add and no pictures");
eq(keysFromCommand(file.actions[0]), walk.keys.map(({ thumb, ...k }) => k), "loading it gives the same stops, times and cut");
eq(keysFromCommand({ seconds: 3, keys: [{ position: [0, 0, 1], target: [1, 0, 1] }, { position: [2, 0, 1], target: [3, 0, 1] }] }).map((k) => k.d), [0, 3], "stops without a time take the video's seconds");
const cp = checkPath(keysFromCommand(file.actions[0]), { fps: 30, bounds: { min: [-20, -20, 0], max: [20, 20, 10] }, section: { min: [-5, -30, 0], max: [15, 0, 8] } });
eq([cp.stops, cp.seconds, cp.frames], [3, 7.5, 226], "length and frames"); ok(Math.abs(cp.fastest_m_per_s - Math.hypot(10, 20, 6) / 5) < 0.01, "the fastest move ignores the cut"); ok(cp.warnings.some((w) => /stop 1 is outside the section box/.test(w)) && !cp.warnings.some((w) => /stop 3/.test(w)), "stops outside the section box are named");
eq(checkPath([{ position: [0, 0, 1], target: [1, 0, 1], d: 0 }, { position: [900, 0, -3], target: [1, 0, 1], d: 30 }], { bounds: { min: [0, 0, 0], max: [10, 10, 5] } }).warnings, ["stop 2 is far outside the model", "stop 2 is below the model's lowest point"]);
eq(checkPath([{ position: [0, 0, 1], target: [1, 0, 1], d: 0 }, { position: [1, 0, 1], target: [2, 0, 1], d: 30 }]).frames, 901, "30 s at 30 a second is 900 frames after the first");

// ---- through the agent: MCP tool -> studio server -> the open studio page -> receipt
const tool = (n) => RENDER_STUDIO_TOOLS.find((t) => t.name === n); for (const t of RENDER_STUDIO_TOOLS) ok(TOOLS.some((x) => x.name === t.name), `${t.name} is an MCP tool`);
ok((await tool("render_studio_commands").run({})).commands.length === COMMANDS.length, "the catalogue needs no studio"); ok(!(await tool("render_studio_check").run({ workflow: [{ do: "nope" }] })).ok && (await tool("render_studio_check").run({ workflow: good })).ok, "check needs no studio");
const dir = join(tmpdir(), `bimja-commands-test-${process.pid}`); mkdirSync(dir, { recursive: true }); process.env.BIMJA_RENDER_STATE = join(dir, "studio.json");
await assert.rejects(tool("render_studio_run").run({ workflow: good }), /studio is not running/); checks++;
const a = createAgent({ port: 0, token: "t0ken-for-tests-123456", outRoot: join(dir, "out"), projectsRoot: join(dir, "projects"), state: true }); const base = (await a.listen()).split("/#")[0]; const H = { Authorization: "Bearer t0ken-for-tests-123456", "Content-Type": "application/json" };
eq((await fetch(`${base}/api/render-studio/commands`)).status, 401, "the commands need the token"); const listed = await (await fetch(`${base}/api/render-studio/commands`, { headers: H })).json(); ok(listed.app_version && listed.commands.length === COMMANDS.length, "GET commands is the catalogue with the app version");
await assert.rejects(tool("render_studio_run").run({ workflow: good }), (e) => e.code === "no_studio_page" && /No rendering studio page is open/.test(e.message)); checks++;
const invalid = await tool("render_studio_run").run({ workflow: [{ do: "nope" }] }); ok(invalid.status === "invalid" && !invalid.ok && invalid.errors.length === 1, "an invalid file is answered at once and never sent");
// the page: reads the event stream, answers each command file; "slow" files are answered late, with progress first
const got = []; const ac = new AbortController(); const es = await fetch(`${base}/api/events?page=render&token=t0ken-for-tests-123456`, { signal: ac.signal }); const reader = es.body.getReader(); let cancelled = null;
const post = (b) => fetch(`${base}/api/render-studio/commands/result`, { method: "POST", headers: H, body: JSON.stringify(b) });
(async () => { let buf = ""; const dec = new TextDecoder(); for (;;) { const { value, done } = await reader.read().catch(() => ({ done: true })); if (done) return; buf += dec.decode(value); let i; while ((i = buf.indexOf("\n\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); if (!line.startsWith("data: ")) continue; const m = JSON.parse(line.slice(6));
  if (m.type === "commands-cancel") { cancelled = m.id; await post({ id: m.id, done: true, receipt: { format: RECEIPT_FORMAT, status: "cancelled", ok: false, actions: [], outputs: [], errors: [] } }); continue; } if (m.type !== "commands") continue; got.push(m);
  const rows = m.workflow.actions.map((x, k) => ({ index: k, do: x.do, ok: true, text: `did ${x.do}`, ...(x.do === "scene.context" ? { context: { format: "bimja-studio-context", models: [{ name: "Yard", elements: 12 }], asked_tree: x.tree_depth ?? 0 } } : {}) }));
  const receipt = { format: RECEIPT_FORMAT, version: 1, id: "page-made-id", name: m.workflow.name, dry_run: m.dry_run, ok: true, status: "done", actions: rows, outputs: [], errors: [] };
  if (m.workflow.name === "slow") { await post({ id: m.id, done: false, receipt: { ...receipt, status: "running", actions: rows.slice(0, 1) } }); continue; } await post({ id: m.id, done: true, receipt }); } } })();
await new Promise((r) => setTimeout(r, 150));
const dry = await tool("render_studio_run").run({ workflow: good, dry_run: true }); ok(dry.ok && dry.status === "done" && dry.dry_run === true && dry.actions.length === 3 && dry.app_version, "a dry run comes back as a receipt"); ok(got[0].dry_run === true && got[0].workflow.format === COMMAND_FORMAT && got[0].id === dry.id && dry.id !== "page-made-id", "the page got the checked file; the id is the server's");
const f = join(dir, "film.json"); writeFileSync(f, JSON.stringify(good)); const ran = await tool("render_studio_run").run({ file: f }); ok(ran.ok && got[1].dry_run === false && got[1].workflow.name === "Invented yard", "a .json file on this PC runs the same way");
await assert.rejects(async () => tool("render_studio_run").run({ file: "relative.json" }), /absolute path/); await assert.rejects(async () => tool("render_studio_run").run({ file: join(dir, "nope.json") }), /no such file/); await assert.rejects(async () => tool("render_studio_run").run({ file: f, workflow: good }), /not both/); await assert.rejects(async () => tool("render_studio_run").run({ file: join(dir, "studio.txt") }), /a \.json file/); checks += 4;
const ctx = await tool("render_studio_context").run({ tree_depth: 2 }); ok(ctx.format === "bimja-studio-context" && ctx.models[0].name === "Yard" && ctx.asked_tree === 2 && ctx.app_version, "the scene context comes from the page");
eq((await tool("render_studio_receipt").run({ id: ran.id })).status, "done", "a receipt can be read again"); await assert.rejects(tool("render_studio_receipt").run({ id: "c0000nope" }), (e) => e.code === "no_such_run"); checks++;
const slow = await tool("render_studio_run").run({ workflow: { format: COMMAND_FORMAT, name: "slow", actions: [{ do: "section.clear" }, { do: "render.film" }] }, wait_s: 0.3 }); ok(slow.status === "running" && !slow.ok && slow.id && slow.actions.length === 1 && slow.actions_total === 2, "a long run answers with running, the actions so far and an id");
eq((await tool("render_studio_receipt").run({ id: slow.id })).status, "running"); const stop = await tool("render_studio_cancel").run({}); ok(stop.cancelled && stop.status === "cancelled" && cancelled === slow.id, "cancel reaches the page and the receipt says cancelled");
eq((await post({ id: "c0000nope", done: true, receipt: {} })).status, 404, "a result for no run is refused");
// the newest studio page gets the file, not every tab
const ac2 = new AbortController(); const es2 = await fetch(`${base}/api/events?page=render&token=t0ken-for-tests-123456`, { signal: ac2.signal }); const r2 = es2.body.getReader(); await r2.read(); const before = got.length;
const p = tool("render_studio_run").run({ workflow: [{ do: "section.clear" }], wait_s: 0.3 }); const seen = new TextDecoder().decode((await r2.read()).value); const late = await p; ok(/"type":"commands"/.test(seen) && got.length === before && late.status === "running", "only the page opened last receives it");
ac.abort(); ac2.abort(); a.server.closeAllConnections?.(); a.server.close(); rmSync(dir, { recursive: true, force: true });
console.log(`studio commands OK: ${checks} checks (catalogue, file checks, camera paths as files, MCP tools through the agent to the page and back, running and cancel)`);
process.exit(0); // the event streams this test opened keep the process alive otherwise

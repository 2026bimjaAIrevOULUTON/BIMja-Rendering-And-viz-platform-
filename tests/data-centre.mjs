// Data centre setups, the invented data centre, the role skills and their updates from the repository online (played here by
// a server on this PC). Invented names only.
import assert from "node:assert/strict"; import http from "node:http"; import { join } from "node:path"; import { tmpdir } from "node:os"; import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs"; import { createHash } from "node:crypto"; import { execFileSync } from "node:child_process";
const tmp = mkdtempSync(join(tmpdir(), "bimja-dc-")); process.env.BIMJA_SKILLS_DIR = join(tmp, "skills");
const { validateSetups, buildSetup, loadSetups, setupFor, findClasses, SETUP_COMMANDS } = await import("../src/studio-setups.js");
const sk = await import("../src/skills-online.js"); const { setupTurn } = await import("../src/studio-chat-setups.js"); const { writeDemoDataCentre, DEMO_FILE } = await import("../src/demo-data-centre.js");
const { checkWorkflow } = await import("../studio/lib/commands.js"); const { TOOLS } = await import("../src/mcp.js"); const { createAgent } = await import("../src/agent.js");
let checks = 0; const ok = (v, m) => { assert.ok(v, m); checks++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

try {
  // ---- the bundled pack is valid, every material is in the studio's library, the catalogue matches the files
  const { pack, from } = loadSetups(); eq(validateSetups(pack), [], "the bundled setups pass their checks"); eq(from, "shipped with the app");
  ok(pack.setups.length >= 8, "eight setups or more"); for (const id of ["dc-overview", "dc-white-space", "dc-aisles", "dc-cooling", "dc-power", "dc-mep-coordination", "dc-section", "dc-demo-film"]) ok(pack.setups.some((s) => s.id === id), `setup ${id}`);
  execFileSync(process.execPath, [join(import.meta.dirname || new URL(".", import.meta.url).pathname, "..", "scripts", "skills-catalog.mjs"), "--check"], { stdio: "pipe" }); checks++;
  eq(sk.validateCatalog(sk.bundledCatalog()), [], "the bundled catalogue is valid");

  // ---- the invented data centre: every setup finds its parts by category or tree branch and gives a valid command file
  const demo = writeDemoDataCentre(join(tmp, "projects", "demo", DEMO_FILE)); ok(existsSync(demo.file) && demo.elements > 300, "the demo is written");
  const found = findClasses(demo.context, pack); for (const c of ["racks", "cold_aisle", "hot_aisle", "raised_floor", "crah", "chillers", "pumps", "chw_supply", "chw_return", "generators", "fuel", "ups", "batteries", "switchgear", "busway", "power_a", "power_b", "cable_trays", "fire", "roads", "fencing"]) ok(found.has(c), `the demo's ${c} are found`);
  eq(found.get("racks").elements, 240, "240 racks"); ok(found.get("chw_supply").selects.every((s) => s.tree?.endsWith("CHWS 300mm")), "chilled water supply by its tree branch");
  for (const s of pack.setups) { const r = buildSetup(s.id, demo.context); ok(r.ok, `${s.id} builds on the demo: ${r.say}`); ok(checkWorkflow(r.workflow).ok, `${s.id} is a valid command file`); ok(r.workflow.actions.length >= 4, `${s.id} has steps`); ok(r.legend.length && r.checks.length, `${s.id} has a legend and checks`); }
  const film = buildSetup("dc-demo-film", demo.context).workflow.actions; eq(film.filter((a) => a.do === "video.move").length, 6, "six chapters"); ok(film.every((a, i) => a.do !== "video.move" || film[i - 1].do === "camera.frame"), "each chapter starts framed on its parts"); eq(film.filter((a) => a.do === "timeline.add").length, 6, "six clips");
  ok(!film.some((a) => ["render.film", "render.video", "render.photo", "site.context"].includes(a.do)), "a setup never renders or calls the map service");
  const aisles = buildSetup("dc-aisles", demo.context); ok(aisles.workflow.actions.some((a) => a.do === "material.set" && a.color === "#2f7fd8"), "cold aisle blue"); ok(/not an airflow/.test(aisles.say), "the aisle colours are said not to be an airflow result");

  // ---- a model without the parts: told plainly, nothing invented
  const office = { models: [{ name: "Office", elements: 10, categories: { Walls: 8, Floors: 2 }, classes: {}, layers: {}, file_materials: {} }] };
  const no = buildSetup("dc-aisles", office); ok(!no.ok && /none I can find|nothing to show/.test(no.say), "no racks: no plan, and why"); ok(!buildSetup("dc-power", office).ok, "no power parts: no plan");
  ok(!buildSetup("dc-overview", { models: [] }).ok, "no model open: no plan");

  // ---- a fetched pack can only use the safe commands, known classes, library materials and plain words
  const bad = JSON.parse(JSON.stringify(pack)); bad.setups[0].steps.push({ do: "render.film" }, { paint: "unicorns", material: "server rack" }, { paint: "racks", material: "kryptonite" }); bad.classes.push({ id: "x", kw: ["a(b|c)"] });
  const bp = validateSetups(bad).map((p) => p.message).join(" | "); ok(/a setup may use/.test(bp) && /unknown class "unicorns"/.test(bp) && /kryptonite/.test(bp) && /plain words/.test(bp), `bad packs are refused (${bp})`); ok(!SETUP_COMMANDS.some((c) => /render|site|project|models/.test(c)), "no render, site, project or model command in a setup");

  // ---- the chat finds a setup only when asked for it
  eq(setupFor("hide cooling"), null, "hide cooling goes to the hide phrase"); eq(setupFor("make cooling red"), null); eq(setupFor("set up hot and cold aisles please"), "dc-aisles");
  const ov = buildSetup("dc-overview", demo.context).workflow.actions; ok(ov[0].do === "visibility.set" && ov[0].show === "all" && ov[1].do === "section.clear", "the overview shows everything again first");
  const sneaky = JSON.parse(JSON.stringify(pack)); sneaky.setups.find((s) => s.id === "dc-demo-film").steps.push({ clip: { do: "render.video", video: "1 Campus" } }); ok(validateSetups(sneaky).some((p) => /not do/.test(p.message)), "a clip cannot carry its own command");
  ok(!buildSetup("dc-demo-film", demo.context, { pack: sneaky }).workflow.actions.some((a) => a.do === "render.video"), "and is never built into one");
  eq(setupFor("show me the hot and cold aisles"), "dc-aisles"); eq(setupFor("data center film"), "dc-demo-film"); eq(setupFor("section through the data hall"), "dc-section", "the phrase the chat itself lists"); eq(setupFor("make the cooling pipes red"), null, "an edit that mentions cooling goes on to the model"); eq(setupFor("make walls concrete"), null);
  const t1 = await setupTurn("data centre demo", null, { projectsRoot: join(tmp, "projects2") }); ok(t1.workflow?.actions[0].do === "models.open" && existsSync(join(tmp, "projects2", "demo-data-centre", DEMO_FILE)), "the demo is made and opened from the chat");
  const t2 = await setupTurn("power chain", demo.context); ok(t2.workflow && t2.engine === "setups" && /A path: red/.test(t2.reply), "a setup from the chat, with its legend");
  const t3 = await setupTurn("setups", null); ok(/Hot and cold aisles/.test(t3.reply) && !t3.workflow, "the list of setups"); const t4 = await setupTurn("vdc check", null); ok(/VDC/.test(t4.reply), "a role brief without a model");
  ok((await setupTurn("make walls concrete", demo.context)) === null, "other requests go on");

  // ---- updates from the repository: only from it (here a server on this PC), checked, shown, installed with the code
  for (const s of ["https://evil.example/", "http://10.0.0.5/", "https://raw.githubusercontent.com/someone-else/x/main/"]) assert.throws(() => sk.sourceUrl({ BIMJA_SKILLS_SOURCE: s }), /only/); checks += 3; eq(sk.sourceUrl({}), sk.ONLINE_SOURCE);
  ok(sk.validateCatalog({ format: "bimja-skills-catalog", version: 1, items: [{ id: "x1", kind: "skill", version: "1.0.0", path: "skills/../../etc/passwd.md", sha256: "0".repeat(64), bytes: 10, title: "x" }] }).some((p) => p.path.endsWith(".path")), "a path out of skills/ is refused");
  ok(sk.validateCatalog({ format: "bimja-skills-catalog", version: 1, items: [{ id: "x1", kind: "skill", version: "1.0.0", path: "skills/run.sh", sha256: "0".repeat(64), bytes: 10, title: "x" }] }).length, "a script is refused");
  const sha = (t) => createHash("sha256").update(t).digest("hex"); const files = new Map();
  const vdc2 = readFileSync(join(import.meta.dirname || ".", "..", "plugin", "skills", "bimja-vdc", "SKILL.md"), "utf8").replace("## Brief\n\n", "## Brief\n\nUPDATED BRIEF LINE. ");
  const pack2 = JSON.parse(JSON.stringify(pack)); pack2.pack_version = "1.1.0"; pack2.setups.push({ ...pack2.setups.find((s) => s.id === "dc-section"), id: "dc-roof-plant", title: "Roof plant", phrases: ["roof plant only"] }); const pack2t = JSON.stringify(pack2);
  const eng2 = "---\nname: bimja-engineering\n---\nTAMPERED"; files.set("plugin/skills/bimja-vdc/SKILL.md", vdc2); files.set("skills/data-centre/setups.json", pack2t); files.set("plugin/skills/bimja-engineering/SKILL.md", eng2);
  const cat2 = sk.bundledCatalog(); for (const it of cat2.items) { if (it.id === "bimja-vdc") Object.assign(it, { version: "1.0.1", bytes: Buffer.byteLength(vdc2), sha256: sha(vdc2) }); if (it.id === "setups-data-centre") Object.assign(it, { version: "1.1.0", bytes: Buffer.byteLength(pack2t), sha256: sha(pack2t) }); if (it.id === "bimja-engineering") Object.assign(it, { version: "1.0.5" }); /* hash left as the old file: refused */ }
  files.set("skills/catalog.json", JSON.stringify(cat2)); const asked = [];
  const srv = http.createServer((req, res) => { const p = decodeURIComponent(req.url.slice(1)); asked.push(p); if (!files.has(p)) { res.writeHead(404); return res.end(); } res.writeHead(200); res.end(files.get(p)); }); await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  process.env.BIMJA_SKILLS_SOURCE = `http://127.0.0.1:${srv.address().port}/`;
  const c = await sk.checkOnline(); eq(c.updates.map((u) => `${u.id} ${u.from}->${u.to}`).sort(), ["bimja-vdc 1.0.0->1.0.1", "setups-data-centre 1.0.0->1.1.0"], "the two newer files are offered"); ok(c.refused.some((r) => r.id === "bimja-engineering" && /SHA-256/.test(r.why)), "a file that does not match its hash is refused"); ok(/^[0-9a-f]{8}$/.test(c.code), "a code to confirm");
  ok(/UPDATED BRIEF LINE/.test(c.updates.find((u) => u.id === "bimja-vdc").preview), "the preview shows the new text"); eq(sk.skillText("bimja-vdc").version, "1.0.0", "nothing changes before install");
  assert.throws(() => sk.installChecked({ code: "deadbeef" }), /not the one/); checks++;
  const inst = sk.installChecked({ code: c.code }); eq(inst.installed.length, 2); eq(sk.skillText("bimja-vdc").version, "1.0.1"); ok(/UPDATED BRIEF LINE/.test(sk.roleBrief("bimja-vdc")), "the chat uses the new brief");
  const now = loadSetups(); eq(now.pack.pack_version, "1.1.0", "the new setups pack is used"); eq(now.from, "updated from the repository"); eq(setupFor("roof plant only", now.pack), "dc-roof-plant");
  assert.throws(() => sk.installChecked({ code: c.code }), /check for updates first/); checks++;
  const c2 = await sk.checkOnline(); eq(c2.updates.length, 0, "after install nothing is newer"); eq(c2.code, null);
  // a file changed on this PC after install is not used
  const f = join(process.env.BIMJA_SKILLS_DIR, "files", "plugin", "skills", "bimja-vdc", "SKILL.md"); (await import("node:fs")).writeFileSync(f, "---\nname: x\n---\nchanged here"); eq(sk.skillText("bimja-vdc").version, "1.0.0", "a changed installed file falls back to the shipped one");
  srv.close(); delete process.env.BIMJA_SKILLS_SOURCE; sk.resetInstalled(); eq(loadSetups().from, "shipped with the app", "reset goes back to the shipped pack");

  // ---- MCP tools and routes
  for (const n of ["studio_skills", "studio_skill", "studio_skills_check", "studio_skills_install", "render_studio_setups", "render_studio_setup"]) ok(TOOLS.some((t) => t.name === n), `tool ${n}`);
  const viaTool = await TOOLS.find((t) => t.name === "render_studio_setup").run({ setup: "dc-cooling", context: demo.context }); ok(viaTool.ok && viaTool.workflow.actions.length > 4, "render_studio_setup with a context");
  const agent = createAgent({ port: 0, token: "dc-test-token", projectsRoot: join(tmp, "projects"), outRoot: join(tmp, "renders"), chat: { mode: "commands" } }); const base = (await agent.listen()).split("/#")[0]; const H = { Authorization: "Bearer dc-test-token", "Content-Type": "application/json" };
  const r1 = await (await fetch(`${base}/api/render-studio/setups`, { headers: H })).json(); ok(r1.setups.length >= 8, "GET setups");
  const r2 = await (await fetch(`${base}/api/render-studio/skills`, { headers: H })).json(); ok(r2.items.some((i) => i.id === "bimja-design-manager"), "GET skills");
  ok((await fetch(`${base}/api/render-studio/skills`)).status === 401, "the skills route needs the token");
  const r3 = await (await fetch(`${base}/api/render-studio/chat`, { method: "POST", headers: H, body: JSON.stringify({ messages: [{ role: "user", content: "hot and cold aisles" }], context: demo.context }) })).json(); ok(r3.workflow && r3.engine === "setups", "the studio chat answers a setup without a model");
  await agent.close?.();
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(`data-centre: OK (${checks} checks)`); process.exit(0);

// Automatic Navisworks walkthroughs, Node side: site analysis, route planning, frames, the request that writes viewpoints into
// Navisworks, and the MCP tools against a stand-in add-in. Navisworks itself is not needed. The building is invented.
import assert from "node:assert/strict"; import http from "node:http"; import { mkdtempSync, mkdirSync, existsSync, readFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { analyseSite, planWalkthrough, sampleWalkthrough, cameraAtTime, saveRequest, checkPlan, retime, orderStops, savePlan, loadPlan, NAVISWORKS_WALKTHROUGH_TOOLS } from "../src/navisworks-walkthrough.js";
import { videoRequest } from "../src/navisworks-render.js"; import { viewpointCamera } from "../src/navisworks.js"; import { TOOLS, withCameras } from "../src/mcp.js";
import { fakeSite } from "./fixtures/navisworks-site-fake.mjs";

const near = (a, b, e = 1e-3) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= e), `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const dist = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const dir = mkdtempSync(join(tmpdir(), "bimja-nww-")); mkdirSync(join(dir, "linked"));

// 1. site analysis: levels from floors named after grid levels, ground level, main entrance, stairs
const a = analyseSite(fakeSite());
assert.deepEqual(a.levels.map((l) => [l.name, l.z]), [["Ground Floor", 0], ["First Floor", 4], ["Second Floor", 8], ["Roof", 12]]);
assert.equal(a.buildings.length, 1); const b = a.buildings[0];
assert.equal(a.levels[b.ground_level].name, "Ground Floor"); assert.match(b.ground_from, /outside doors/);
assert.equal(b.entrance.name, "Main door", "the wide south door is the main entrance"); assert.deepEqual(b.entrance.outward, [0, -1]);
assert.equal(b.entrances.length, 2); assert.equal(b.stairs.length, 1); assert.deepEqual(b.stairs[0].joins, [0, 1, 2]);
assert.equal(b.doors.length, 7); assert.equal(b.doors.filter((d) => d.outside).length, 2); assert.equal(b.terrain_z, 0);
assert.deepEqual(a.warnings, []);
assert.throws(() => analyseSite(null), /\/api\/site/); assert.throws(() => analyseSite({ elements: {} }), /no geometry/);

// 2. the plan: aerial, approach, entrance, every level bottom to top by the stairs, closing view; the roof is left out
const p = planWalkthrough(a);
const kinds = p.keys.map((k) => k.kind);
assert.deepEqual(kinds.slice(0, 6), ["aerial", "aerial", "approach", "approach", "entrance", "inside"]); assert.equal(kinds.at(-1), "aerial");
assert.deepEqual(p.summary.levels_visited, ["Ground Floor", "First Floor", "Second Floor"]); assert.equal(p.summary.stairs_used, 2);
assert.ok(p.warnings.some((w) => /Roof has no doors/.test(w)), "the roof is reported, not visited");
assert.ok(p.keys.every((k) => !/Roof/.test(k.name)));
const ent = p.keys.find((k) => k.kind === "entrance"); assert.ok(ent.pos[1] < 200 && Math.abs(ent.pos[0] - 115) < 1e-6, "entrance view stands outside the main door"); assert.equal(ent.pos[2], 1.6);
assert.ok(ent.target[1] > ent.pos[1], "and looks in");
const levelZ = p.keys.filter((k) => ["door", "stair", "inside", "level"].includes(k.kind)).map((k) => k.pos[2]);
for (let i = 1; i < levelZ.length; i++) assert.ok(levelZ[i] >= levelZ[i - 1] - 1e-9, "levels go bottom to top");
for (const z of levelZ) assert.ok([1.6, 5.6, 9.6].some((e) => Math.abs(e - z) < 1e-9), `eye height above a floor: ${z}`);
// speeds: walking parts at walking speed, nothing faster than the fly speed
for (let i = 1; i < p.keys.length; i++) { const k = p.keys[i], q = p.keys[i - 1]; if (k.cut_before) continue;
  const v = dist(k.pos, q.pos) / (k.t - q.t - q.pause); assert.ok(v <= 8 * 1.001, `segment ${i} at ${v} m/s`);
  if (["door", "stair"].includes(k.kind)) assert.ok(Math.abs(v - 1.2) < 5e-3, `walking at 1.2 m/s, got ${v}`);
  if (k.kind === "level" && q.kind === "stair") assert.ok(Math.abs(v - 0.6) < 5e-3, "climbing the stairs at 0.6 m/s"); }
assert.ok(p.keys.filter((k) => k.pause === 2).length >= 4, "main views hold for 2 s");
assert.equal(p.duration, Math.round((p.keys.at(-1).t + p.keys.at(-1).pause) * 1000) / 1000);
checkPlan(p);

// options: interior only, chosen levels, a named entrance, faster walk, no stairs, below ground, start cameras
const inside = planWalkthrough(a, { exterior: false }); assert.equal(inside.keys[0].kind, "inside"); assert.ok(inside.keys.every((k) => k.kind !== "aerial"));
const two = planWalkthrough(a, { levels: ["First Floor", 2] }); assert.deepEqual(two.summary.levels_visited, ["First Floor", "Second Floor"]);
const side = planWalkthrough(a, { entrance: "Side door" }); const se = side.keys.find((k) => k.kind === "entrance"); assert.ok(se.pos[0] > 130, "enters by the east door");
assert.ok(planWalkthrough(a, { entrance: "Nope" }).warnings.some((w) => /No door named "Nope"/.test(w)));
assert.ok(planWalkthrough(a, { walk_speed: 2.4 }).duration < p.duration);
const st = planWalkthrough(a, { start_cameras: [{ name: "Owner view", pos: [90, 150, 30], target: [115, 210, 0], fov: 40 }] }); assert.equal(st.keys[0].name, "Owner view"); assert.equal(st.keys[1].cut_before, true);
assert.equal(planWalkthrough(a, { max_stops_per_level: 1 }).keys.filter((k) => k.kind === "door").length, 3);
assert.throws(() => planWalkthrough(a, { walk_speed: 0 }), /walk_speed/); assert.throws(() => planWalkthrough(a, { building: 4 }), /no building 4/);
assert.throws(() => planWalkthrough(a, { exterior: false, interior: false }), /fewer than two/);

const noStairs = fakeSite(); noStairs.elements.stairs = []; const ns = planWalkthrough(analyseSite(noStairs));
assert.ok(ns.summary.cuts >= 2, "cuts between levels with no stairs"); assert.ok(ns.warnings.some((w) => /no stairs join/.test(w)));

const basement = fakeSite(); basement.elements.floors.push({ name: "Basement slab", bbox: [100, 200, -4.3, 130, 220, -4] }); basement.grid_levels.push({ name: "Basement", elevation_m: -4 });
const ba = analyseSite(basement); assert.equal(ba.levels[0].name, "Basement"); assert.equal(ba.levels[ba.buildings[0].ground_level].name, "Ground Floor", "ground is the level with the outside doors, not the lowest");
assert.ok(planWalkthrough(ba).warnings.some((w) => /below the ground level are not visited/.test(w)));
assert.ok(planWalkthrough(ba, { below_ground: true }).summary.levels_visited.includes("Basement"));

// two buildings and a model far from the origin (absolute coordinates are kept as they are)
const far = fakeSite(); const OFF = [512340, 4123000, 35];
const shift = (bx) => [bx[0] + OFF[0], bx[1] + OFF[1], bx[2] + OFF[2], bx[3] + OFF[0], bx[4] + OFF[1], bx[5] + OFF[2]];
for (const r of Object.values(far.elements)) for (const e of r) e.bbox = shift(e.bbox); far.model_bbox = shift(far.model_bbox); far.grid_levels.forEach((g) => (g.elevation_m += OFF[2]));
far.elements.floors.push({ name: "Kiosk slab", bbox: shift([150, 240, -0.3, 158, 246, 0]) });
const fa = analyseSite(far); assert.equal(fa.buildings.length, 2); assert.equal(fa.buildings[0].area_m2, 2400, "the largest building comes first");
near(fa.buildings[0].entrance.centre, [115 + OFF[0], 200 + OFF[1], OFF[2]]);
const fp = planWalkthrough(fa); assert.ok(fp.keys.every((k) => k.pos[0] > 500000), "plan stays in absolute model coordinates");
assert.equal(planWalkthrough(fa, { building: "all" }).summary.buildings.length, 2);

// no doors: stops fall back to the middle of the floor, entrance guessed on the most open side
const bare = fakeSite(); bare.elements.doors = []; const bw = analyseSite(bare);
assert.ok(bw.buildings[0].entrance.guessed); assert.ok(bw.warnings.some((w) => /No doors were found/.test(w))); assert.ok(planWalkthrough(bw).keys.some((k) => k.kind === "floor"));
const gridOnly = analyseSite({ model_bbox: [0, 0, 0, 20, 10, 9], grid_levels: [{ name: "L0", elevation_m: 0 }, { name: "L1", elevation_m: 3.5 }], elements: {} });
assert.deepEqual(gridOnly.levels.map((l) => l.name), ["L0", "L1"]); assert.ok(gridOnly.warnings.some((w) => /grid levels/.test(w)));

// route order: a short open path from the start ending at the stairs
const ord = orderStops([{ c: [10, 0] }, { c: [1, 0] }, { c: [5, 0] }, { c: [20, 0] }], [0, 0], [21, 0]); assert.deepEqual(ord.map((s) => s.c[0]), [1, 5, 10, 20]);

// 3. frames: one per frame, smooth, holding still at pauses and jumping only at cuts
const fps = 24; const frames = sampleWalkthrough(p, fps);
assert.equal(frames.length, Math.round(p.duration * fps) + 1); assert.ok(frames.every((f) => [...f.pos, ...f.target, f.fov_v_deg].every(Number.isFinite)));
near(frames[0].pos, p.keys[0].pos); near(frames.at(-1).pos, p.keys.at(-1).pos);
const cutTimes = p.keys.filter((k) => k.cut_before).map((k) => k.t); let maxStep = 0;
for (let i = 1; i < frames.length; i++) { const t = i / fps; if (cutTimes.some((c) => c > t - 1 / fps - 1e-9 && c <= t + 1e-9)) continue; maxStep = Math.max(maxStep, dist(frames[i].pos, frames[i - 1].pos)); }
assert.ok(maxStep < (8 * 1.75) / fps, `no frame jumps outside a cut; eased stops peak at 1.5x the mean speed (largest step ${maxStep} m)`);
const hold = p.keys.find((k, i) => i > 0 && k.pause > 0 && k.kind === "entrance"); near(cameraAtTime(p, hold.t + 0.5).pos, hold.pos); near(cameraAtTime(p, hold.t + 1.9).pos, hold.pos);
const mid = cameraAtTime(p, (p.keys[6].t + p.keys[7].t) / 2); assert.ok(Math.abs(mid.pos[2] - 1.6) < 0.05, "walking keeps eye height");
assert.throws(() => sampleWalkthrough(p, 0), /fps/);

// 4. writing into Navisworks: numbered key viewpoints and a viewpoint animation with a cut at every stop
const body = saveRequest(p, { folder: "Auto walkthrough" });
assert.equal(body.folder, "Auto walkthrough"); assert.equal(body.viewpoints.length, p.keys.length); assert.match(body.viewpoints[0].name, /^01 Site overview$/);
for (const [i, vp] of body.viewpoints.entries()) { near(vp.position, p.keys[i].pos);
  const back = viewpointCamera({ position: vp.position, rotation: vp.rotation, fov_v_deg: vp.fov_v_deg }, { lookDistance: 1 });
  near(unit(back.target.map((t, j) => t - vp.position[j])), unit(p.keys[i].target.map((t, j) => t - p.keys[i].pos[j])), 1e-4); assert.ok(back.up[2] > 0, "level camera"); }
assert.ok(body.animation.keys.length > p.keys.length); assert.ok(body.animation.cuts.length >= p.keys.filter((k) => k.pause > 0).length);
assert.ok(body.animation.cuts.every((c) => c.after >= 0 && c.after < body.animation.keys.length && c.delay_s > 0));
assert.equal(saveRequest(p, { animation: false }).animation, undefined); assert.ok(saveRequest(p, { anim_step_s: 0.5 }).animation.keys.length > body.animation.keys.length);
assert.equal(saveRequest({ ...p, keys: p.keys.map((k, i) => (i === 0 ? { ...k, name: "a/b\\c" } : k)) }).viewpoints[0].name, "01 a-b-c", "slashes would make folders");
assert.throws(() => saveRequest(p, { anim_step_s: 0 }), /anim_step_s/);

// checks on hand-edited plans, re-timing, files, and rendering a plan with Navisworks' renderer
assert.throws(() => checkPlan({}), /not a walkthrough plan/); const bad = structuredClone(p); bad.keys[3].pos = [1, 2]; assert.throws(() => checkPlan(bad), /keys\[3\].*pos/);
const moved = structuredClone(p); moved.keys[7].pos = [moved.keys[7].pos[0] + 6, moved.keys[7].pos[1], moved.keys[7].pos[2]]; retime(moved); checkPlan(moved); assert.notEqual(moved.duration, p.duration);
const file = savePlan(p, join(dir, "walkthroughs", "test.plan.json")); assert.deepEqual(loadPlan(file).keys, p.keys);
const vr = videoRequest({ plan_file: file, fps: 2 }); assert.equal(vr.kind, "frames"); assert.equal(vr.shots.length, Math.round(p.duration * 2) + 1); near(vr.shots[0].position, p.keys[0].pos, 1e-4);
assert.throws(() => videoRequest({ plan_file: file, keys: [] }), /not more than one/);

// viewpoints with cameras: absolute model metres with the origin offset added back
const wc = withCameras({ origin_offset_m: [1000, 2000, 0], current: { name: "c", position: [0, 0, 1.6], rotation: [0, 0, 0, 1] }, viewpoints: [{ name: "v", position: [1, 2, 3], rotation: [0.5, 0.5, 0.5, 0.5], fov_v_deg: 50 }] });
near(wc.viewpoints[0].camera.pos, [1001, 2002, 3]); assert.equal(wc.viewpoints[0].camera.fov, 50); near(wc.current.camera.pos, [1000, 2000, 1.6]);

// 5. the MCP tools against a stand-in add-in, including the dry run / confirm rule for writing viewpoints
const token = "t0k"; const writes = []; const renders = []; let lastConfirm = null;
const srv = http.createServer(async (req, res) => {
  const send = (code, j) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "bad token" });
  let raw = ""; for await (const c of req) raw += c; const body = raw ? JSON.parse(raw) : null;
  if (req.url === "/api/site") return send(200, { ...fakeSite(), document: { title: "test" } });
  if (req.url === "/api/project") return send(200, { project: join(dir, "linked") });
  if (req.url === "/api/viewpoints") return send(200, { origin_offset_m: [0, 0, 0], current: { name: "Current view", position: [115, 180, 1.6], rotation: [0.7071068, 0, 0, 0.7071068], fov_v_deg: 55 },
    viewpoints: [{ name: "Overview", path: ["Owner"], position: [90, 150, 30], rotation: [0.5, 0, 0, 0.8660254], fov_v_deg: 40 }, { name: "Plan", path: [], projection: "orthographic", position: [0, 0, 50], rotation: [0, 0, 0, 1] }] });
  if (req.url === "/api/viewpoints/save" && req.method === "POST") {
    if (body.dry_run) { lastConfirm = `c${writes.length}x`; return send(200, { dry_run: true, would_write: { folder: body.folder, viewpoints: body.viewpoints.length, animation_keys: body.animation?.keys.length ?? 0 }, confirm: lastConfirm }); }
    if (body.confirm !== lastConfirm) return send(409, { error: "the plan or the document changed since the dry run; dry-run again and ask the person" });
    writes.push(body); return send(200, { written: { folder: body.folder, viewpoints: body.viewpoints.length, animation: !!body.animation } });
  }
  if (req.url === "/api/render" && req.method === "POST") { renders.push(body); return send(200, { id: `nwr${renders.length}`, kind: body.kind, state: "running", total: body.shots.length }); }
  send(404, { error: "no such endpoint" });
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok)); const env = { BIMJA_NAVISWORKS_URL: `http://127.0.0.1:${srv.address().port}/`, BIMJA_NAVISWORKS_TOKEN: token };
const tool = (n) => { const t = NAVISWORKS_WALKTHROUGH_TOOLS.find((x) => x.name === n); assert.ok(t, n); assert.ok(TOOLS.includes(t), `${n} is served by the MCP server`); return t; };
for (const n of ["navisworks_site_analysis", "navisworks_walkthrough_plan", "navisworks_walkthrough_build", "navisworks_viewpoint_save"]) tool(n);
const { analyseOpenModel, planOpenModel, buildInNavisworks, saveViewpoint } = await import("../src/navisworks-walkthrough.js");
const an = await analyseOpenModel({}, { env }); assert.equal(an.buildings[0].doors, 7); assert.equal(an.buildings[0].outside_doors, 2);
const pl = await planOpenModel({ name: "Test walk", start_viewpoints: ["Owner/Overview"] }, { env });
assert.ok(existsSync(pl.plan_file) && pl.plan_file.startsWith(join(dir, "linked", "walkthroughs")), "plan kept in the linked project"); assert.equal(pl.keys[0].name, "Owner/Overview");
await assert.rejects(planOpenModel({ start_viewpoints: ["Plan"] }, { env }), /orthographic/); await assert.rejects(planOpenModel({ start_viewpoints: ["Nope"] }, { env }), /no saved viewpoint named "Nope"/);
const dry = await buildInNavisworks({ plan_file: pl.plan_file }, { env }); assert.equal(dry.dry_run, true); assert.ok(dry.would_write.animation_keys > 0); assert.equal(writes.length, 0, "a dry run writes nothing");
await assert.rejects(buildInNavisworks({ plan_file: pl.plan_file, dry_run: false }, { env }), /first run with dry_run: true/);
await assert.rejects(buildInNavisworks({ plan_file: pl.plan_file, dry_run: false, confirm: "wrong" }, { env }), /dry-run again/);
const done = await buildInNavisworks({ plan_file: pl.plan_file, dry_run: false, confirm: dry.confirm }, { env }); assert.equal(done.written.folder, "Test walk"); assert.equal(writes.length, 1);
assert.equal(JSON.parse(readFileSync(pl.plan_file, "utf8")).format, "bimja-walkthrough-plan");
const one = await saveViewpoint({ name: "Here", from_current: true }, { env }); assert.equal(one.dry_run, true);
await saveViewpoint({ name: "Here", from_current: true, dry_run: false, confirm: one.confirm }, { env }); const w = writes.at(-1);
near(w.viewpoints[0].position, [115, 180, 1.6]); assert.equal(w.viewpoints[0].fov_v_deg, 55); assert.equal(w.folder, null);
await assert.rejects(saveViewpoint({ name: "x", pos: [0, 0, 0], target: [0, 0, 0] }, { env }), /same point/); await assert.rejects(saveViewpoint({}, { env }), /name is required/);

// the whole flow in one tool: first call plans and dry-runs only, second call (confirm) writes and starts both renders
const { autoWalkthrough, keyStills, NAVISWORKS_AUTO_TOOLS } = await import("../src/navisworks-auto.js");
assert.ok(TOOLS.includes(NAVISWORKS_AUTO_TOOLS[0]), "navisworks_auto_walkthrough is served");
const ks = keyStills(p); assert.ok(ks.length >= 4 && ks.length <= 12); assert.ok(ks.some((c) => /Main-entrance/.test(c.name)) && ks.some((c) => /First-Floor/.test(c.name))); assert.equal(new Set(ks.map((c) => c.name)).size, ks.length);
const nW = writes.length; const first = await autoWalkthrough({ name: "Auto", renderer: "viewport", width: 1280, height: 720, fps: 12 }, { env });
assert.equal(first.dry_run, true); assert.equal(writes.length, nW, "first call writes nothing"); assert.equal(renders.length, 0, "and renders nothing");
assert.ok(first.render.stills.length >= 4 && first.render.video.frames > 100); assert.match(first.in_words, /stills/); assert.ok(first.confirm);
await assert.rejects(autoWalkthrough({ name: "Auto", renderer: "viewport", width: 1280, height: 720, fps: 12, confirm: "nope" }, { env }), /changed since the dry run/);
const second = await autoWalkthrough({ name: "Auto", renderer: "viewport", width: 1280, height: 720, fps: 12, confirm: first.confirm }, { env });
assert.equal(writes.length, nW + 1, "viewpoints written once"); assert.equal(renders.length, 2); assert.deepEqual(renders.map((r) => r.kind), ["stills", "frames"]);
assert.ok(renders.every((r) => r.renderer === "viewport" && r.width === 1280)); assert.equal(renders[1].shots.length, first.render.video.frames); assert.ok(second.jobs.stills.id && second.jobs.video.id);
await assert.rejects(autoWalkthrough({ renderer: "cycles" }, { env }), /renderer must be/);
srv.close();
console.log(`navisworks walkthrough OK: site analysis, plan, frames, viewpoint writes, dry run + confirm (${p.keys.length} keys, ${p.duration} s, ${frames.length} frames)`);

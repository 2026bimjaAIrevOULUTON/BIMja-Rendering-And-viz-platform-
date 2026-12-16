// Sketched walkthroughs, timed paths and the plan drawing: a small invented two-room building (no client data) with a wall
// between the rooms and one door, so a line drawn straight through the wall must be routed through the door.
import assert from "node:assert/strict"; import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { traceSketch, timeKeys, floorFor } from "../src/sketch.js"; import { planSvg } from "../src/plan.js";
import { cameraAt, checkShot } from "../studio/lib/shots.js"; import * as viz from "../src/viz.js"; import { createAgent } from "../src/agent.js"; import { TOOLS } from "../src/mcp.js";

let n = 0; const box = (cls, name, x0, y0, z0, x1, y1, z1) => ({ id: `E${String(++n).padStart(21, "0")}`, name, ifc_class: cls, discipline: "A", category: cls.slice(3) + "s", color: "#cccccc",
  parts: [{ verts: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    faces: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]] }] });
const scene = { format: "bimja-render-scene", version: 1, units: "m", up: "z", name: "Two rooms", levels: [{ id: "L0", name: "Ground floor", elevation: 0 }, { id: "L1", name: "Roof", elevation: 3000 }],
  elements: [box("IfcSlab", "floor", 0, 0, -0.2, 12, 8, 0), box("IfcRoof", "roof", 0, 0, 3, 12, 8, 3.2),
    box("IfcWall", "south", 0, 0, 0, 12, 0.2, 3), box("IfcWall", "north", 0, 7.8, 0, 12, 8, 3), box("IfcWall", "west", 0, 0, 0, 0.2, 8, 3), box("IfcWall", "east", 11.8, 0, 0, 12, 8, 3),
    box("IfcWall", "middle a", 5.9, 0, 0, 6.1, 3, 3), box("IfcWall", "middle b", 5.9, 4.2, 0, 6.1, 8, 3), box("IfcDoor", "door leaf", 5.96, 3.05, 0, 6.04, 4.15, 2.1)] }; // door 3.0 to 4.2 m
const doorY = [3, 4.2]; const crossesWall = (a, b) => { if ((a[0] - 6) * (b[0] - 6) > 0) return false; const t = (6 - a[0]) / (b[0] - a[0] || 1e-9); const y = a[1] + (b[1] - a[1]) * t; return y < doorY[0] || y > doorY[1]; };

// 1. timing: holds, easing and turn-limited stretches
const T = timeKeys([{ pos: [0, 0, 1.6], target: [10, 0, 1.6] }, { pos: [10, 0, 1.6], target: [20, 0, 1.6] }, { pos: [20, 0, 1.6], target: [20, 10, 1.6] }], { speed: 2, turn_rate: 30, holds: [0, 3, 0] });
assert.equal(T.keys[1].hold, 3); assert.ok(T.keys[1].t >= 5 && T.duration > T.keys[1].t + 3 + 5, JSON.stringify(T));
const shot = { kind: "path", duration: T.duration, keys: T.keys }; checkShot(shot);
const at = (t) => cameraAt(shot, t).pos; assert.deepEqual(at(T.keys[1].t + 1).map(Math.round), [10, 0, 2], "the camera holds at a stop");
assert.ok(at(T.keys[1].t / 2)[0] < 5.2 && at(T.keys[1].t * 0.1)[0] < 0.6, "and eases away from the start");
assert.throws(() => checkShot({ kind: "path", duration: 5, keys: [{ ...T.keys[0], t: 0 }, { ...T.keys[1], t: 9 }] }));

// 2. walk sketch drawn straight through the wall: routed through the door, clear of walls, eye height, stop held
assert.equal(floorFor(scene, { level: "ground" }), 0);
const r = traceSketch(scene, { points: [[2, 6], [10, 6]], stops: [{ at: [9, 2], hold: 2.5, look_at: [11, 1, 1.5] }] });
assert.ok(r.report.rerouted >= 1, JSON.stringify(r.report)); assert.equal(r.report.warnings.length, 0, r.report.warnings.join(" "));
for (const k of r.keys) { assert.ok(Math.abs(k.pos[2] - 1.6) < 1e-6, "eye height"); assert.ok(k.pos[0] > 0.4 && k.pos[0] < 11.6 && k.pos[1] > 0.4 && k.pos[1] < 7.6, `inside the rooms: ${k.pos}`); }
for (let i = 1; i < r.keys.length; i++) assert.ok(!crossesWall(r.keys[i - 1].pos, r.keys[i].pos), `stretch ${i} goes through the door, not the wall`);
for (let i = 1; i < r.plan.length; i++) assert.ok(!crossesWall(r.plan[i - 1], r.plan[i]), "the traced line too");
assert.equal(r.report.stops.length, 1); assert.equal(r.report.stops[0].hold_s, 2.5); const ks = r.keys[r.report.stops[0].key]; assert.ok(Math.hypot(ks.pos[0] - 9, ks.pos[1] - 2) < 0.8, "the stop is where it was put");
const look = [ks.target[0] - ks.pos[0], ks.target[1] - ks.pos[1]]; assert.ok(look[0] > 0 && look[1] < 0, "the stop looks at its look_at");
const walk = { kind: "path", duration: r.duration, keys: r.keys }; checkShot(walk); assert.ok(r.report.average_speed > 0.6 && r.report.average_speed <= 1.2);
for (let t = 0; t <= r.duration; t += 0.25) assert.ok(cameraAt(walk, t).pos.every(Number.isFinite));

// 3. stops only (no line): routed from viewpoint to viewpoint, passing exactly through the viewpoint's camera
const vps = { Lobby: { pos: [2, 2, 1.7], target: [4, 4, 1.6], fov: 55 }, Studio: { pos: [10, 6, 1.6], target: [11, 7, 1.6], fov: 60 } };
const r2 = traceSketch(scene, { stops: ["Lobby", { viewpoint: "Studio", hold: 4 }] }, vps);
assert.deepEqual(r2.keys[0].pos, vps.Lobby.pos); assert.deepEqual(r2.keys.at(-1).pos, vps.Studio.pos); assert.equal(r2.keys.at(-1).hold, 4);
for (let i = 1; i < r2.keys.length; i++) assert.ok(!crossesWall(r2.keys[i - 1].pos, r2.keys[i].pos), "stop-to-stop route uses the door");

// 4. fly mode ignores walls; bad input is refused with a reason
const f = traceSketch(scene, { mode: "fly", points: [[-10, -10], [20, -10], [20, 20]], height: 25 }); assert.ok(f.keys.every((k) => Math.abs(k.pos[2] - 25) < 1e-6) && f.report.average_speed > 3);
assert.throws(() => traceSketch(scene, { points: [[0, 0]] }), /two or more/); assert.throws(() => traceSketch(scene, { points: [[0, 0], [1, 1]], mode: "run" }), /walk or fly/);
assert.throws(() => traceSketch(scene, { stops: ["Nowhere", "Lobby"] }, vps), /no viewpoint Nowhere/);

// 5. plan drawing with the coordinate mapping the viewer uses
const P = planSvg(scene, { viewpoints: vps, paths: { Walk: { keys: r.keys, duration: r.duration, sketch: { points: [[2, 6], [10, 6]] } } } }, { level: "Ground floor" });
assert.ok(P.svg.startsWith("<svg") && P.svg.includes("data-bimja-plan") && P.svg.includes("Lobby") && P.svg.includes("2.5 s")); assert.equal(P.cut_z, 1.6);
const px = (x, y) => [P.origin.pad + (x - P.origin.x0) * P.px_per_m, P.origin.pad + (P.origin.ytop - y) * P.px_per_m]; const [qx, qy] = px(6, 3.5);
assert.ok(qx > 0 && qx < P.width && qy > 0 && qy < P.height);

// 6. in a project: viz_set_path pacing, viz_sketch_path (preview, save, kept and re-traced on update), viz_plan, agent routes
const dir = mkdtempSync(join(tmpdir(), "bimja-sketch-")); const project = join(dir, "projects", "rooms"); mkdirSync(join(dir, "projects"), { recursive: true }); writeFileSync(join(dir, "rooms.json"), JSON.stringify(scene));
await viz.updateProject(project, join(dir, "rooms.json"), { fragments: false, auto: false }); const tool = (name, a) => TOOLS.find((t) => t.name === name).run(a);
viz.editViz(project, (v) => { v.viewpoints = { ...v.viewpoints, ...vps }; });
const paced = await tool("viz_set_path", { project, name: "Paced", keys: [{ viewpoint: "Lobby", hold: 2 }, { pos: [4, 2, 1.6], target: [5, 3, 1.6], fov: 60 }, "Studio"], speed: 1 });
const pp = viz.loadProject(project).viz.paths.Paced; checkShot({ kind: "path", ...pp }); assert.equal(pp.keys[0].hold, 2); assert.ok(pp.keys.every((k) => Number.isFinite(k.t)), JSON.stringify(paced));
const pre = await tool("viz_sketch_path", { project, name: "Through the door", points: [[2, 6], [10, 6]], save: false }); assert.equal(pre.saved, false); assert.ok(!viz.loadProject(project).viz.paths["Through the door"]);
const saved = await tool("viz_sketch_path", { project, name: "Through the door", points: [[2, 6], [10, 6]], stops: ["Studio"] }); assert.ok(saved.saved && !saved.path, "keys stay in viz.json");
const sp = viz.loadProject(project).viz.paths["Through the door"]; assert.equal(sp.source, "sketch"); assert.deepEqual(sp.sketch.points, [[2, 6], [10, 6]]); assert.equal(sp.floor_z, 0);
const doorId = scene.elements.find((e) => e.ifc_class === "IfcDoor").id; assert.deepEqual(sp.open_doors, [doorId], "the door the walk passes through is noted");
const ps = { kind: "path", duration: sp.duration, keys: sp.keys }; for (let t = 0.05; t <= sp.duration; t += 0.05) assert.ok(!crossesWall(cameraAt(ps, t - 0.05).pos, cameraAt(ps, t).pos), `the camera curve stays out of the wall at ${t.toFixed(2)} s`);
const jobs = viz.renderJobs(project, { quality: "draft" }); const J = Object.fromEntries(Object.entries(jobs.jobs).map(([k, f]) => [k, JSON.parse(readFileSync(f, "utf8"))])); const wk = Object.keys(J).find((k) => /Through/.test(k)); assert.ok(wk, JSON.stringify(Object.keys(J)));
assert.ok(J[wk].hide?.ids?.includes(doorId), "and left out of that walkthrough's render"); assert.ok(!Object.entries(J).filter(([k]) => k !== wk).some(([, j]) => j.hide?.ids?.includes(doorId)), "but not out of other shots");
const moved = structuredClone(scene); moved.elements.find((e) => e.name === "middle b").parts[0].verts.forEach((v) => { if (v[1] === 4.2) v[1] = 5; }); // door now 3.0 to 5.0
writeFileSync(join(dir, "rooms2.json"), JSON.stringify(moved)); const up = await viz.updateProject(project, join(dir, "rooms2.json"), { fragments: false, auto: false });
assert.ok(up.sketches_retraced?.["Through the door"], JSON.stringify(up)); assert.ok(viz.loadProject(project).viz.paths.Paced, "agent paths are kept");
const plan = await tool("viz_plan", { project, level: "Ground" }); assert.ok(readFileSync(plan.file, "utf8").includes("Through the door"));

const token = "sketch-tests-token-123"; const a = createAgent({ port: 0, token, projectsRoot: join(dir, "projects"), outRoot: join(dir, "renders") }); const base = (await a.listen()).split("/#")[0];
const H = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }; const post = (p, b) => fetch(`${base}/api/projects/rooms/${p}`, { method: "POST", headers: H, body: JSON.stringify(b) });
assert.equal((await fetch(`${base}/api/projects/rooms/plan.svg`)).status, 401, "plan needs the token");
const svg = await fetch(`${base}/api/projects/rooms/plan.svg?level=Ground`, { headers: H }); assert.equal(svg.headers.get("content-type"), "image/svg+xml"); assert.ok((await svg.text()).includes("data-x0"));
const sum = await (await fetch(`${base}/api/projects/rooms/summary`, { headers: H })).json(); assert.equal(sum.levels[0].name, "Ground floor"); assert.ok(sum.presets.includes("glass"));
const tr = await (await post("sketch", { name: "Viewer walk", points: [[2, 6], [10, 6]], save: true })).json(); assert.ok(tr.saved && tr.plan.length > 2 && tr.report.rerouted >= 1);
assert.equal((await post("viewpoints", { name: "Saved view", pos: [3, 3, 1.6], target: [6, 3.5, 1.6], fov: 60 })).status, 200);
const wallId = scene.elements.find((e) => e.name === "middle a").id; const mat = await (await post("materials", { select: { ids: [wallId] }, material: "timber" })).json(); assert.equal(mat.elements, 1); assert.equal(mat.material.name, "timber");
assert.equal((await post("materials", { material: "glass" })).status, 400, "a material needs a selection"); assert.equal((await post("sketch", { name: "x", points: [[1, 1]] })).status, 400);
const after = viz.loadProject(project).viz; assert.ok(after.paths["Viewer walk"] && after.viewpoints["Saved view"] && after.materials.length === 1);
assert.equal((await (await post("materials", { select: { ids: [wallId] }, clear: true })).json()).removed_rules, 1);
a.server.close(); rmSync(dir, { recursive: true, force: true });
console.log(`sketch OK: timed keys, walk routed through the door (${r.report.length_m} m, ${r.duration} s, ${r.report.rerouted} re-route), stops, fly, plan drawing, viz_sketch_path / viz_plan / paced viz_set_path, re-trace on update, agent routes`);

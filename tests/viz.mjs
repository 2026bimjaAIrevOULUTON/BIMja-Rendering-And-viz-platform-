// Viz projects: send / update a model, agent edits (materials, visibility, viewpoints, paths, section box, view states),
// applying them to the scene and writing render jobs; also the same through the MCP tools and the CLI's `tool` command.
// The pavilion is an invented model. No Navisworks or Blender needed.
import assert from "node:assert/strict"; import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { execFileSync } from "node:child_process";
import * as viz from "../src/viz.js"; import { TOOLS } from "../src/mcp.js"; import { checkJob } from "../src/job.js";
import { fakeExport, pav } from "./fixtures/navisworks-fake.mjs";

const dir = mkdtempSync(join(tmpdir(), "bimja-viz-")); const project = join(dir, "Pavilion"); const call = (name, args) => TOOLS.find((t) => t.name === name).run(args);

// 1. Selectors
const S = pav; const cols = viz.select(S, { ifc_class: "IfcColumn" }); assert.equal(cols.length, 8);
assert.equal(viz.select(S, { ifc_class: "column" }).length, 8, "Ifc prefix optional, any case");
assert.equal(viz.select(S, { all: true }).length, S.elements.length);
assert.equal(viz.select(S, { ifc_class: ["IfcColumn", "IfcMember"] }).length, 8 + viz.select(S, { ifc_class: "IfcMember" }).length);
assert.equal(viz.select(S, { ids: [cols[0].id] }).length, 1);
assert.ok(viz.select(S, { name: "/col/i" }).length >= 1);
assert.throws(() => viz.select(S, {}), /empty/); assert.throws(() => viz.select(S, { colour: "red" }), /unknown select key/);

// 2. Create a project from a Navisworks export, then update it with a smaller model
fakeExport(join(dir, "send1"));
const first = await viz.updateProject(project, join(dir, "send1"), { fragments: true });
assert.equal(first.update, "created"); assert.equal(first.elements, S.elements.length); assert.ok(existsSync(join(project, "source", "model.glb")));
assert.equal(first.viewpoints, 4, "4 perspective viewpoints from Navisworks (the plan is orthographic)"); assert.equal(first.paths, 1);
const sum0 = viz.projectSummary(project); assert.equal(sum0.by_category["Structural Columns"], 8); assert.ok(sum0.viz.viewpoints.includes("Entrance"));

// 3. Agent edits through the MCP tools
const mat = await call("viz_set_material", { project, select: { category: "Structural Columns" }, material: "black metal" }); assert.equal(mat.elements, 8);
await call("viz_set_material", { project, select: { ifc_class: "IfcCovering" }, material: { preset: "timber", color: "#9a6b40" } });
await assert.rejects(async () => call("viz_set_material", { project, select: { all: true }, material: "unobtainium" }), /unknown material preset/);
await assert.rejects(async () => call("viz_set_material", { project, select: { all: true }, material: { color: "red" } }), /#rrggbb/);
const hid = await call("viz_set_visibility", { project, select: { discipline: "L" }, visible: false }); assert.ok(hid.elements >= 1);
const vp = await call("viz_set_viewpoint", { project, name: "Corner", from: "Hero view", orbit: { yaw_deg: 90 } });
const hero = viz.loadProject(project).viz.viewpoints["Hero view"]; const d0 = Math.hypot(...[0, 1, 2].map((i) => hero.pos[i] - hero.target[i])), d1 = Math.hypot(...[0, 1, 2].map((i) => vp.pos[i] - vp.target[i]));
assert.ok(Math.abs(d0 - d1) < 0.01, "orbit keeps the distance"); assert.ok(Math.abs(vp.pos[2] - hero.pos[2]) < 0.01, "a yaw keeps the height");
const framed = await call("viz_set_viewpoint", { project, name: "Columns", look_at: { ifc_class: "IfcColumn" } }); assert.equal(framed.source, "agent");
// Framing or cutting around everything fits the building, not the 80 m site ground; site alone still frames the site
const whole = viz.boxOf(S.elements), core = viz.focusBox(S.elements); assert.ok(core[3] - core[0] < (whole[3] - whole[0]) / 2, "site left out of the focus box");
assert.deepEqual(viz.focusBox(S.elements.filter(viz.isSite)), viz.boxOf(S.elements.filter(viz.isSite)), "a site-only selection keeps the site");
const all = await call("viz_set_viewpoint", { project, name: "All", look_at: { all: true } }); assert.ok(Math.hypot(...all.pos.map((c, i) => c - all.target[i])) < 60, "look_at all frames the building");
const eye = await call("viz_set_viewpoint", { project, name: "Eye level", from: "Entrance", height: 1.6 }); assert.equal(eye.pos[2], 1.6);
await assert.rejects(async () => call("viz_set_viewpoint", { project, name: "bad/name", pos: [0, 0, 0], target: [1, 0, 0] }), /name must be/);
const path = await call("viz_set_path", { project, name: "Arrival", keys: ["Approach 1", "Entrance", { pos: [0, 2, 1.7], target: [0, 10, 1.7], fov: 60 }], speed: 1.4 });
assert.equal(path.keys, 3); assert.ok(Math.abs(path.duration - Math.round((path.length_m / 1.4) * 10) / 10) < 0.11);
const sb = await call("viz_set_section_box", { project, min: [-40, -40, -1], max: [40, 0, 20] }); assert.deepEqual(sb.section_box.max, [40, 0, 20]);
const st = await call("viz_view_state", { project, action: "save", name: "Section south", viewpoint: "Corner", path: "Arrival", look: "golden" }); assert.equal(st.section_box, true);
await call("viz_set_section_box", { project, clear: true }); await call("viz_set_material", { project, clear: true });
assert.equal(viz.loadProject(project).viz.materials.length, 0);
await call("viz_view_state", { project, action: "apply", name: "Section south" });
const v = viz.loadProject(project).viz; assert.equal(v.materials.length, 2); assert.ok(v.section_box); assert.equal(v.look, "golden");

// 4. Applying the edits
const P = viz.loadProject(project); const { scene, stats } = viz.applyViz(P.scene, P.viz);
assert.ok(stats.hidden >= 1 && stats.restyled >= 1 && stats.cut >= 1, JSON.stringify(stats));
for (const e of scene.elements) for (const p of e.parts) for (const [, y] of p.verts) assert.ok(y <= 1e-6, "nothing beyond the section box");
const col = scene.elements.find((e) => e.category === "Structural Columns"); assert.equal(scene.materials[col.render_material].name, "black metal"); assert.ok(col.parts.every((p) => p.material === null));
assert.ok(!scene.elements.some((e) => e.discipline === "L"), "hidden discipline removed");
// clipping keeps area: a 2 x 2 square cut in half is 2 m2
const sq = viz.clipFaces([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], [[0, 1, 2, 3]], [-1, -1, -1, 1, 3, 1]);
const area = sq.faces.reduce((s, [a, b, c]) => { const A = sq.verts[a], B = sq.verts[b], C = sq.verts[c]; return s + Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1])) / 2; }, 0);
assert.ok(Math.abs(area - 2) < 1e-9, `clipped area ${area}`);

// 5. Render jobs for the saved state and for the current edits
const jobs = await call("viz_render_jobs", { project, state: "Section south", panorama: true });
assert.deepEqual(Object.keys(jobs.jobs).sort(), ["panorama", "stills", "walk-Arrival"]); for (const f of Object.values(jobs.jobs)) checkJob(JSON.parse(readFileSync(f, "utf8")));
assert.equal(JSON.parse(readFileSync(jobs.jobs.stills, "utf8")).shots[0].name, "Corner"); assert.equal(JSON.parse(readFileSync(jobs.jobs.stills, "utf8")).look, "golden");
const cur = viz.renderJobs(project, {}); assert.ok(cur.jobs.stills && Object.keys(cur.jobs).filter((k) => k.startsWith("walk-")).length === 2, "Navisworks walkthrough + agent path");

// 6. Update the scene: the model changes, edits and agent viewpoints stay, Navisworks viewpoints are refreshed
const fewer = { ...pav, elements: pav.elements.filter((e) => e.ifc_class !== "IfcCovering") }; writeFileSync(join(dir, "fewer.json"), JSON.stringify(fewer));
fakeExport(join(dir, "send2")); const up = await viz.updateProject(project, join(dir, "send2"));
assert.equal(up.update, "updated"); assert.equal(up.added, 0); assert.equal(up.removed, 0); assert.equal(up.kept, pav.elements.length);
const after = viz.loadProject(project).viz; assert.equal(after.materials.length, 2); assert.ok(after.viewpoints.Corner && after.viewpoints["Hero view"]); assert.ok(after.view_states["Section south"]);
const up2 = await viz.updateProject(project, join(dir, "fewer.json")); assert.ok(up2.removed >= 1 && up2.added === 0, JSON.stringify(up2));
assert.equal(viz.loadProject(project).project.updates.length, 3);

// 7. The same tools from a shell (for agents without MCP)
const out = JSON.parse(execFileSync(process.execPath, ["bin/bimja-render.mjs", "tool", "viz_find_elements", JSON.stringify({ project, select: { ifc_class: "IfcColumn" }, limit: 2 })], { encoding: "utf8" }));
assert.equal(out.count, 8); assert.equal(out.elements.length, 2);
assert.throws(() => execFileSync(process.execPath, ["bin/bimja-render.mjs", "tool", "viz_set_path", JSON.stringify({ project, name: "x", keys: ["nope", "Corner"] })], { stdio: "pipe" }), /no viewpoint nope/);

console.log(`viz OK: selectors, project create + 2 updates (edits kept), ${Object.keys(v.viewpoints).length} viewpoints, path ${path.duration} s, section box cut ${stats.cut} elements, view state, ${Object.keys(jobs.jobs).length} jobs, shell tool call`);
// glTF/GLB in the studio view (needs three from npm install; skips itself without it). Run from here so npm test and CI cover it.
await import("./glb-view.mjs");

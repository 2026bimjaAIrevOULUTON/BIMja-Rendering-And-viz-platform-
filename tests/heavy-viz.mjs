// Heavy-model pipeline: IFC import (web-ifc), auto walkthroughs, presentation dressing, IFC viz projects (scene + Fragments +
// showcase look) and the PC agent's project routes used by the real-time viewer. Uses the invented pavilion, written out as
// IFC by our own exporter, so no client data. Skips (with a note) when the optional npm packages are not installed.
import assert from "node:assert/strict"; import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { sceneToIfc } from "../src/ifc.js"; import { ifcImportAvailable, ifcToScene } from "../src/ifc-import.js";
import { autoWalkthrough, buildingBox } from "../src/walkthrough.js"; import { autoDressing, autoHide, interiorLights } from "../src/dressing.js";
import * as viz from "../src/viz.js"; import { checkJob } from "../src/job.js"; import { createAgent } from "../src/agent.js";

if (!(await ifcImportAvailable())) { console.log("heavy-viz SKIPPED: run `npm install` (web-ifc) to test IFC import"); process.exit(0); }
const pav = JSON.parse(readFileSync("examples/pavilion.scene.json", "utf8")); const ifc = new TextEncoder().encode(sceneToIfc(pav).text);
const dir = mkdtempSync(join(tmpdir(), "bimja-heavy-")); const finite = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

// 1. IFC -> scene
const r = await ifcToScene(ifc, { name: "Pavilion" });
assert.equal(r.stats.schema, "IFC4"); assert.equal(r.scene.elements.length, pav.elements.length, "every product comes back");
assert.ok(r.triangles > 1000 && r.stats.materials > 1); assert.ok(r.scene.elements.every((e) => /^[\w$]{22}$/.test(e.id)), "element ids are IFC GlobalIds");
assert.ok(r.scene.elements.some((e) => e.ifc_class === "IfcColumn"));

// 2. Walkthroughs worked out from the model
const w = autoWalkthrough(r.scene); const box = buildingBox(r.scene);
for (const n of ["Hero", "Aerial", "Entrance"]) assert.ok(finite(w.viewpoints[n].pos) && finite(w.viewpoints[n].target), n);
assert.ok(w.paths.Drone.keys.length >= 4 && w.paths.Drone.duration > 5); assert.ok(w.paths.Approach.keys.every((k) => finite(k.pos)));
const interior = Object.entries(w.paths).find(([n]) => n.startsWith("Interior"));
if (interior) { const [, p] = interior; assert.ok(Number.isFinite(p.floor_z) && p.keys.length >= 2); for (const k of p.keys) assert.ok(k.pos[2] > p.floor_z + 1 && k.pos[2] < p.floor_z + 2.2, "eye height above the floor"); }
assert.ok(w.paths.Drone.keys.every((k) => k.pos[2] > box[2]), "drone stays above the building base");

// 3. Dressing: trees and context stay out of the cameras, hide list for design options
const d = autoDressing(r.scene, { cameras: Object.values(w.viewpoints) }); assert.ok(d.proc_trees.length > 0 && d.surfaces.length === 1 && Number.isFinite(d.ground_z));
for (const t of d.proc_trees) assert.ok(t.h >= 5 && t.h <= 13 && ["broadleaf", "conifer"].includes(t.kind));
const named = { ...r.scene, elements: [...r.scene.elements, { ...r.scene.elements[0], id: "x".repeat(22), name: "Facade OPTION B" }] };
const h = autoHide(named); assert.deepEqual(h.ids, ["x".repeat(22)]); assert.ok(h.classes.includes("IfcSpace"));
if (interior) assert.ok(interiorLights(r.scene, [interior[1].floor_z]).length > 0, "lights in covered rooms");

// 4. Viz project from an IFC: scene, model.frag, auto viewpoints/paths, showcase look, render jobs carry the dressing
writeFileSync(join(dir, "pavilion.ifc"), ifc); const project = join(dir, "Pavilion");
const up = await viz.updateProject(project, join(dir, "pavilion.ifc"));
assert.equal(up.update, "created"); assert.equal(up.elements, pav.elements.length); assert.ok(up.auto.paths.Drone);
assert.ok(existsSync(join(project, "scene.json")) && existsSync(join(project, "source", "model.ifc")));
if (up.fragments) assert.ok(up.fragments.bytes > 1000 && existsSync(join(project, "model.frag")));
const V = JSON.parse(readFileSync(join(project, "viz.json"), "utf8")); assert.equal(V.look, "showcase"); assert.equal(V.dressing.source, "auto");
viz.editViz(project, (v) => viz.setPath(v, { name: "Mine", keys: [{ pos: [0, -20, 2], target: [0, 0, 2] }, { pos: [5, -15, 2], target: [0, 0, 2] }], duration: 6 }));
const again = await viz.updateProject(project, join(dir, "pavilion.ifc"), { fragments: false }); assert.equal(again.update, "updated");
const V2 = JSON.parse(readFileSync(join(project, "viz.json"), "utf8")); assert.ok(V2.paths.Mine, "paths people and agents made survive an update"); assert.ok(V2.paths.Drone);
const jobs = viz.renderJobs(project, {}); assert.ok(jobs.jobs.stills && jobs.jobs["walk-Drone"] && jobs.jobs["walk-Mine"]);
for (const f of Object.values(jobs.jobs)) { const job = JSON.parse(readFileSync(f, "utf8")); assert.doesNotThrow(() => checkJob(job)); assert.ok(job.dressing?.proc_trees, "dressing goes to Blender"); }

// 5. PC agent project routes (what the real-time viewer calls)
const token = "t0ken-for-heavy-tests-1"; const a = createAgent({ port: 0, token, projectsRoot: join(dir, "projects"), outRoot: join(dir, "renders") });
const base = (await a.listen()).split("/#")[0]; const H = { Authorization: `Bearer ${token}` };
assert.equal((await fetch(`${base}/api/projects`)).status, 401, "projects need the token");
assert.equal((await fetch(`${base}/api/projects/..%2fx/ifc`, { method: "POST", headers: H, body: ifc })).status, 404, "no traversal in project ids");
const imp = await (await fetch(`${base}/api/projects/pav/ifc?name=Pavilion`, { method: "POST", headers: H, body: ifc })).json(); assert.equal(imp.elements, pav.elements.length, JSON.stringify(imp));
const list = await (await fetch(`${base}/api/projects`, { headers: H })).json(); assert.ok(list.projects.some((p) => p.id === "pav"));
const pv = await (await fetch(`${base}/api/projects/pav/viz.json`, { headers: H })).json(); assert.equal(pv.format, "bimja-viz");
const sp = await fetch(`${base}/api/projects/pav/paths`, { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Recorded", keys: [{ pos: [0, -20, 1.6], target: [0, 0, 1.6] }, { pos: [3, -18, 1.6], target: [0, 0, 1.6] }], duration: 4 }) });
assert.equal(sp.status, 200); assert.ok((await (await fetch(`${base}/api/projects/pav/viz.json`, { headers: H })).json()).paths.Recorded);
if (imp.fragments) assert.equal((await fetch(`${base}/api/projects/pav/model.frag`, { headers: H })).status, 200);
a.server.close(); rmSync(dir, { recursive: true, force: true });
console.log(`heavy-viz OK: IFC import (${r.triangles} triangles), auto walkthroughs (${Object.keys(w.paths).join(", ")}), dressing, IFC viz project${up.fragments ? " with Fragments" : ""}, agent project routes`);

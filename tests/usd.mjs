// OpenUSD import (src/usd.js + scripts/usd_to_export.py): an invented data hall in tests/fixtures/usd/datahall.usda with
// instanceable racks, a PointInstancer, IFC attributes, an opening that must be left out, a repeated flat mesh turned 90°,
// colours and two cameras; and a column authored in centimetres with Y up. Skipped when Python has no usd-core, unless
// BIMJA_REQUIRE_USD=1 (CI sets it). The large pilot runs (5M to 300M triangles) are measured in docs/USD-IMPORT.md.
import assert from "node:assert/strict"; import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { findPython, usdStatus, usdToExport, isUsd } from "../src/usd.js"; import { readExport, exportToScene } from "../src/navisworks.js"; import { expandPart } from "../src/instances.js";
import * as viz from "../src/viz.js"; import { checkJob } from "../src/job.js"; import { fragmentsAvailable } from "../src/fragments.js"; import { TOOLS } from "../src/mcp.js"; import { createAgent } from "../src/agent.js";

const FX = new URL("./fixtures/usd/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const py = findPython();
if (!py) {
  if (process.env.BIMJA_REQUIRE_USD === "1") assert.fail("Python with usd-core and numpy is required (python -m pip install usd-core numpy)");
  assert.equal(usdStatus().ready, false); console.log("usd SKIPPED: no Python with usd-core (python -m pip install usd-core numpy)"); process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), "bimja-usd-"));
const box = (el, protos) => { const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; for (const p0 of el.parts) for (const v of expandPart(p0, protos).verts) for (let c = 0; c < 3; c++) { b[c] = Math.min(b[c], v[c]); b[c + 3] = Math.max(b[c + 3], v[c]); } return b; };
const near = (a, b, msg) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-3, `${msg}: ${a} vs ${b}`));

// 1. USD -> export folder: the Navisworks add-in's format, so everything after it is the same pipeline
assert.ok(isUsd("a/b.USDZ") && isUsd("x.usda") && !isUsd("x.ifc"));
const ex = join(dir, "export"); const sum = await usdToExport(join(FX, "datahall.usda"), ex, { simplify: "none" });
assert.equal(sum.items, 10, "wall + 4 racks + 3 tiles + 2 brackets; the opening is left out");
assert.equal(sum.triangles, 120); assert.equal(sum.triangles_stored, 48, "rack, tile and bracket stored once each");
assert.equal(sum.viewpoints, 2); assert.equal(sum.colours_authored, true);
assert.ok(sum.warnings.some((w) => /RK-003/.test(w)), "a repeated id is reported");
const e = readExport(ex); assert.equal(e.manifest.source.from, "usd"); assert.equal(e.manifest.simplify.usd_instances, 4); assert.equal(e.manifest.simplify.point_instances, 3);
assert.equal(e.manifest.simplify.repeated_flat_meshes, 1); assert.equal(e.manifest.simplify.items_left_out_class, 1);
assert.deepEqual(e.viewpoints.map((v) => v.name), ["Door", "Aisle"]); assert.deepEqual(e.viewpoints[0].path, ["Views", "Entrance"]);

// 2. scene: geometry where USD put it (model frame, metres, z up), classes, ids, storeys and property sets kept
const { scene } = exportToScene(ex); const byName = Object.fromEntries(scene.elements.map((x) => [x.name, x])); const protos = scene.prototypes || {};
assert.equal(scene.source.from, "usd"); assert.equal(new Set(scene.elements.map((x) => x.id)).size, 10, "ids are unique");
const wall = byName["Basic Wall:Concrete 200"]; assert.equal(wall.ifc_class, "IfcWall"); assert.equal(wall.global_id, "2N1qr4_Yf0BxlG0C2pW0aB"); assert.equal(wall.storey, "Level 1");
assert.equal(wall.properties.Pset_WallCommon.FireRating, "EI60"); near(box(wall, protos), [0, 6, 0, 10, 6.2, 3], "wall box");
near(box(byName.Rack_B, protos), [2, 1, 0, 2.6, 2.2, 2], "instanced rack box");
near(box(byName.Rack_C, protos), [1.8, 1, 0, 3, 1.6, 2], "rack turned 90° about z");
near(box(byName["FT-3"], protos), [1.2, 0, -0.05, 1.8, 0.6, 0], "point-instanced tile box");
near(box(byName.Bracket_2_turned, protos), [6.9, 1, 1, 7, 1.3, 1.1], "repeated flat mesh found turned");
assert.equal(scene.elements.filter((x) => /Opening/i.test(x.name)).length, 0);

// 3. centimetres, Y up: the stage's units and axis are honoured
const ex2 = join(dir, "column"); await usdToExport(join(FX, "column_yup_cm.usda"), ex2);
const col = exportToScene(ex2).scene.elements[0]; assert.equal(col.ifc_class, "IfcColumn");
near(box(col, exportToScene(ex2).scene.prototypes || {}), [1, -2.5, 0, 1.5, -2, 3], "100 cm column, Y up -> 3 m tall in z");

// 4. a viz project: scene for Blender, IFC + Fragments for the web viewer, USD cameras as viewpoints, auto walkthroughs
const proj = join(dir, "project"); const r = await viz.updateProject(proj, join(FX, "datahall.usda"));
assert.equal(r.update, "created"); assert.equal(r.elements, 10); assert.equal(r.usd.items, 10);
const P = viz.loadProject(proj); assert.equal(P.viz.viewpoints.Door.source, "usd"); assert.ok(Object.values(P.viz.paths).some((p) => p.source === "usd"), "camera folder becomes a walkthrough");
assert.ok(r.auto, "auto viewpoints and walkthroughs are on for USD"); assert.equal(P.project.updates.at(-1).from, "usd");
const ifc = readFileSync(join(proj, "model.ifc"), "utf8"); assert.match(ifc, /IFCWALL\('2N1qr4_Yf0BxlG0C2pW0aB'/); assert.match(ifc, /'Pset_WallCommon'/); assert.match(ifc, /'FireRating',\$,IFCLABEL\('EI60'\)/);
assert.match(ifc, /exported from OpenUSD/);
const haveFrag = await fragmentsAvailable(); if (process.env.BIMJA_REQUIRE_FRAGMENTS === "1") assert.ok(haveFrag);
if (haveFrag) assert.ok(existsSync(join(proj, "model.frag")), "model.frag for the web viewer");
const jobs = viz.renderJobs(proj, {}); assert.ok(jobs.jobs.stills && jobs.jobs["walk-Views---Entrance"], "stills and the USD camera walkthrough become render jobs");
const still = JSON.parse(readFileSync(jobs.jobs.stills, "utf8")); assert.ok(checkJob(still).ok !== false, "the stills job passes the job check");
// updating again keeps the ids (and so the viz edits on them)
const r2 = await viz.updateProject(proj, join(FX, "datahall.usda")); assert.equal(r2.update, "updated"); assert.equal(r2.kept, 10); assert.equal(r2.added, 0);

// 4b. heavy path (threshold turned down): instances stay prototypes placed by matrices in the scene parts
process.env.BIMJA_HEAVY_TRIANGLES = "50";
const hp = join(dir, "heavy"); const rh = await viz.updateProject(hp, join(FX, "datahall.usda")); assert.equal(rh.heavy, true); assert.equal(rh.elements, 10);
const part = JSON.parse(readFileSync(join(hp, "scene-parts", "part-001.json"), "utf8")); const racks = part.elements.filter((x) => /^Rack_/.test(x.name));
assert.equal(racks.length, 4); assert.equal(new Set(racks.map((x) => x.parts[0].proto)).size, 1, "the four racks share one prototype");
near(box(racks.find((x) => x.name === "Rack_C"), part.prototypes), [1.8, 1, 0, 3, 1.6, 2], "turned rack, heavy path");
delete process.env.BIMJA_HEAVY_TRIANGLES;

// 5. errors an agent can act on, and the MCP tools
await assert.rejects(usdToExport(join(dir, "nope.usd"), join(dir, "x")), /not found/);
await assert.rejects(usdToExport(join(FX, "../navisworks-fake.mjs"), join(dir, "x")), /not a USD file/);
const bad = join(dir, "broken.usda"); writeFileSync(bad, "#usda 1.0\ndef Xform \"A\" ( this is not usd\n"); await assert.rejects(usdToExport(bad, join(dir, "b")), (err) => err.code === "usd_failed");
assert.ok(TOOLS.find((t) => t.name === "usd_status") && TOOLS.find((t) => t.name === "usd_convert")); assert.equal((await TOOLS.find((t) => t.name === "usd_status").run({})).ready, true);

// 6. the local web app: Import IFC / USD posts the file to the agent on 127.0.0.1, which makes the project the viewer opens
{ const token = "t0ken-for-usd-web-import-1"; const a = createAgent({ port: 0, token, projectsRoot: join(dir, "web-projects"), outRoot: join(dir, "renders") });
  const base = (await a.listen()).split("/#")[0]; const H = { Authorization: `Bearer ${token}` };
  try {
    assert.equal((await (await fetch(`${base}/api/usd`, { headers: H })).json()).ready, true);
    assert.equal((await fetch(`${base}/api/usd`)).status, 401, "token required");
    const r = await fetch(`${base}/api/projects/hall/import?file=datahall.usda&name=Data%20hall`, { method: "POST", headers: H, body: readFileSync(join(FX, "datahall.usda")) });
    const j = await r.json(); assert.equal(r.status, 200, j.error); assert.equal(j.elements, 10); assert.equal(j.usd.viewpoints, 2); assert.equal(j.usd.instanced, 8, "4 racks, 3 tiles and the repeated bracket");
    assert.ok(existsSync(join(dir, "web-projects", "hall", "source", "upload.usda")));
    const list = (await (await fetch(`${base}/api/projects`, { headers: H })).json()).projects; assert.ok(list.some((p) => p.id === "hall" && p.name === "Data hall"));
    if (haveFrag) assert.equal((await fetch(`${base}/api/projects/hall/model.frag`, { headers: H })).status, 200, "the viewer can load the Fragments");
    assert.equal((await fetch(`${base}/api/projects/hall/import?file=model.obj`, { method: "POST", headers: H, body: "x" })).status, 400);
    assert.equal((await fetch(`${base}/api/projects/..bad/import?file=a.usda`, { method: "POST", headers: H, body: "x" })).status, 400);
  } finally { a.server.close(); } }
console.log(`usd OK: datahall ${sum.items} items, ${sum.triangles} triangles (${sum.triangles_stored} stored), instancing, point instancing, properties, cameras, cm/Y-up, project with${haveFrag ? "" : "out"} Fragments, web app import`);

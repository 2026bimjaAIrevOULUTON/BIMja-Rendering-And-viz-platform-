// Navisworks bridge, Node side: GLB read/write, export folder -> scene, viewpoints -> shots and jobs, IFC + Fragments,
// and the client for the add-in's local API (against a stand-in server). Navisworks itself is not needed.
// The pavilion is an invented model. Set BIMJA_REQUIRE_FRAGMENTS=1 to fail when @thatopen/fragments is not installed.
import assert from "node:assert/strict"; import http from "node:http"; import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { writeGlb, readGlbMeshes, parseGlb } from "../src/glb.js";
import { classify, exportToScene, viewpointCamera, viewpointsToShots, importExport, bridgeInfo, exportSelection, navisworksStatus, rotate, lookRotation, exportWarnings, simplifyBody } from "../src/navisworks.js";
import { sceneToIfc, stepStr, stepNum, ifcGuid } from "../src/ifc.js"; import { fragmentsAvailable, fragmentsSummary } from "../src/fragments.js";
import { checkJob, estimate } from "../src/job.js";

const near = (a, b, e = 1e-3) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= e), `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const pav = JSON.parse(readFileSync("examples/pavilion.scene.json", "utf8"));
import { fakeExport } from "./fixtures/navisworks-fake.mjs";

const dir = mkdtempSync(join(tmpdir(), "bimja-nw-")); const meshes = fakeExport(join(dir, "export"));

// 2. GLB round trip, node transforms (TRS) and the unsupported-compression message
const { meshes: back } = readGlbMeshes(readFileSync(join(dir, "export", "model.glb")));
assert.equal(back.length, meshes.length); assert.deepEqual(back[0].extras.id, pav.elements[0].id); near([...back[0].positions.slice(0, 3)], meshes[0].positions.slice(0, 3));
{ const g = parseGlb(writeGlb([{ name: "t", positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }])); g.json.nodes[0].translation = [10, 0, 0]; g.json.nodes[0].rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const js = Buffer.from(JSON.stringify(g.json).padEnd(Math.ceil(JSON.stringify(g.json).length / 4) * 4, " ")); const h = Buffer.alloc(20); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4);
  h.writeUInt32LE(20 + js.length + 8 + g.bin.length, 8); h.writeUInt32LE(js.length, 12); h.writeUInt32LE(0x4e4f534a, 16); const bh = Buffer.alloc(8); bh.writeUInt32LE(g.bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  const m = readGlbMeshes(Buffer.concat([h, js, bh, g.bin])).meshes[0]; near([...m.positions.slice(3, 6)], [10, 1, 0]); // (1,0,0) turned 90 degrees about z, then moved 10 along x
  g.json.extensionsRequired = ["KHR_draco_mesh_compression"]; const js2 = Buffer.from(JSON.stringify(g.json).padEnd(Math.ceil(JSON.stringify(g.json).length / 4) * 4, " ")); h.writeUInt32LE(js2.length, 12);
  assert.throws(() => readGlbMeshes(Buffer.concat([h, js2, bh, g.bin])), /KHR_draco_mesh_compression/); }
assert.throws(() => readGlbMeshes(Buffer.from("not a glb at all, really")), /not a binary glTF/);

// 3. categories
assert.equal(classify({ category: "Curtain Wall Mullions" }).ifc_class, "IfcMember"); assert.equal(classify({ category: "Curtain Panels" }).ifc_class, "IfcCurtainWall");
assert.equal(classify({ category: "Walls" }).ifc_class, "IfcWall"); assert.equal(classify({ category: "Structural Framing" }).discipline, "S"); assert.equal(classify({ category: "Stairs: Railings" }).part, "Rail");
assert.equal(classify({ category: "", class_name: "Solid", parents: ["Ducts"] }).ifc_class, "IfcDuctSegment"); assert.equal(classify({}).ifc_class, "IfcBuildingElementProxy");

// 4. export folder -> scene: back in the z-up frame, same geometry, colours kept (glass as transparent material)
const r = exportToScene(join(dir, "export")); const s = r.scene;
assert.equal(s.format, "bimja-render-scene"); assert.equal(s.elements.length, pav.elements.length); assert.deepEqual(s.source.origin_offset_m, [512340, 4123000, 0]);
near(s.elements[3].parts[0].verts[0], pav.elements[3].parts[0].verts[0]); assert.equal(s.elements.find((e) => e.category === "Structural Columns")?.ifc_class, "IfcColumn"); assert.equal(s.elements.find((e) => e.category === "Roofs")?.ifc_class, "IfcRoof");
const glassy = Object.values(s.materials).filter((m) => m.opacity < 1); assert.ok(glassy.length >= 1, "transparent colours become glass materials"); assert.deepEqual(r.warnings, []);
const pres = exportToScene(join(dir, "export"), { materials: "presentation" }).scene; assert.deepEqual(pres.materials, {}); assert.equal(pres.elements[0].render_material, null); assert.equal(pres.elements[0].color, undefined);

// 5. viewpoints -> cameras -> shots -> jobs
near(rotate([0, 0, 0, 1], [0, 0, -1]), [0, 0, -1]); const c = viewpointCamera({ position: [0, -30, 1.7], rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], fov_v_deg: 50 });
near(c.target, [0, -20, 1.7]); near(c.up, [0, 0, 1]); assert.equal(c.fov, 50); assert.equal(viewpointCamera({ position: [0, 0, 0], height_field_rad: Math.PI / 4 }).fov, 45);
for (const [p, t] of [[[20, -20, 4], [0, 0, 3]], [[0, 0, 2], [-5, 1, 2]], [[3, 3, 10], [0, 0, 0]], [[0, 0, 0], [0, -1, 0]]]) { const cam = viewpointCamera({ position: p, rotation: lookRotation(p, t), focal_m: Math.hypot(...p.map((v, i) => t[i] - v)) });
  near(cam.target, t, 2e-3); assert.ok(cam.up[2] > 0, "level camera keeps +z up"); }
near(lookRotation([0, -30, 1.7], [0, 0, 1.7]), [Math.SQRT1_2, 0, 0, Math.SQRT1_2], 1e-5);
const shots = viewpointsToShots(JSON.parse(readFileSync(join(dir, "export", "viewpoints.json"))).viewpoints);
assert.equal(shots.stills.length, 4); assert.equal(shots.paths.length, 1); assert.deepEqual(shots.skipped, ["Plan"]); assert.equal(shots.paths[0].keys.length, 3);
assert.equal(shots.paths[0].duration, Math.round((25 / 1.4) * 10) / 10); assert.equal(shots.stills[2].name, "Entrance"); near(shots.stills[2].target, [0, 1, 1.7]); // focal distance 6 m

// 6. import: scene, jobs (valid for the renderer), IFC and, when installed, Fragments
const imp = await importExport(join(dir, "export"), { out: join(dir, "out"), fragments: true });
for (const k of ["stills", "walkthrough", "panorama"]) { const j = JSON.parse(readFileSync(imp.jobs[k], "utf8")); checkJob(structuredClone(j)); assert.ok(estimate(j).frames >= 1, k); }
assert.equal(JSON.parse(readFileSync(imp.jobs.walkthrough, "utf8")).shots[0].kind, "path"); assert.ok(existsSync(imp.scene) && existsSync(imp.ifc));
const ifc = readFileSync(imp.ifc, "utf8"); assert.match(ifc, /FILE_SCHEMA\(\('IFC4'\)\)/); assert.match(ifc, /IFCCOLUMN\('/); assert.match(ifc, /IFCTRIANGULATEDFACESET/);
assert.equal(stepStr("It's C:\\é"), "'It''s C:\\\\\\X2\\00E9\\X0\\'"); assert.equal(stepNum(2), "2."); assert.equal(stepNum(-0.00001), "0."); assert.equal(stepNum(1.23456), "1.2346");
assert.equal(ifcGuid("a"), ifcGuid("a")); assert.match(ifcGuid("a"), /^[0-3][0-9A-Za-z_$]{21}$/);
let frag = "not installed";
if (await fragmentsAvailable()) { const sum = await fragmentsSummary(readFileSync(imp.fragments)); assert.ok(sum.classes.IFCCOLUMN === 8 && sum.with_geometry >= pav.elements.length - 2, JSON.stringify(sum)); assert.ok(sum.volume_m3 > 0); frag = `${sum.with_geometry} items, ${sum.volume_m3} m3`; }
else { assert.ok(!process.env.BIMJA_REQUIRE_FRAGMENTS, "BIMJA_REQUIRE_FRAGMENTS is set but @thatopen/fragments is not installed"); assert.ok(imp.warnings.some((w) => /npm install/.test(w))); }
{ const box = { id: "b", name: "Box", ifc_class: "IfcWall", color: "#ff0000", parts: [{ verts: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], faces: [[3, 2, 1, 0], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] }] };
  assert.equal(sceneToIfc({ elements: [box] }).triangles, 12); }

// 7. the client for the add-in's local API, against a stand-in on 127.0.0.1
assert.throws(() => bridgeInfo({ BIMJA_NAVISWORKS_URL: "http://example.com:7790", BIMJA_NAVISWORKS_TOKEN: "x" }), /on this PC/);
assert.equal(bridgeInfo({ BIMJA_NAVISWORKS_BRIDGE_FILE: join(dir, "missing.json") }), null);
const token = "test-token"; const seen = [];
const srv = http.createServer(async (req, res) => { seen.push(`${req.method} ${req.url}`); const send = (c, b) => { res.writeHead(c, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); };
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "token required" });
  if (req.url === "/api/health") return send(200, { ok: true, name: "bimja-navisworks-bridge", navisworks: "2025", document: "pavilion.nwd", selected: 3 });
  if (req.url === "/api/export" && req.method === "POST") { let b = ""; for await (const ch of req) b += ch; const body = JSON.parse(b); const out = join(body.out_dir, "pavilion-1"); fakeExport(out); return send(200, { dir: out, items: pav.elements.length, triangles: 999 }); }
  send(404, { error: "not found" }); });
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok)); const env = { BIMJA_NAVISWORKS_URL: `http://127.0.0.1:${srv.address().port}/`, BIMJA_NAVISWORKS_TOKEN: token };
assert.equal((await navisworksStatus({ env })).document, "pavilion.nwd"); assert.equal((await navisworksStatus({ env: { ...env, BIMJA_NAVISWORKS_TOKEN: "wrong" } })).connected, false);
await assert.rejects(exportSelection({ out_dir: "relative/folder" }, { env }), /absolute/);
const ex = await exportSelection({ out_dir: join(dir, "exports") }, { env }); assert.equal(ex.import.elements, pav.elements.length); assert.ok(existsSync(ex.import.jobs.stills));
const file = join(dir, "bridge.json"); writeFileSync(file, JSON.stringify({ url: env.BIMJA_NAVISWORKS_URL, token, navisworks: "2025" })); assert.equal((await navisworksStatus({ env: { BIMJA_NAVISWORKS_BRIDGE_FILE: file } })).connected, true);
srv.close(); assert.equal((await navisworksStatus({ env })).connected, false);
// The add-in's own GLB writer (C#), when CI has just run navisworks/tests: Node must read what Navisworks will write.
let csharp = "";
if (process.env.BIMJA_CSHARP_GLB) { const m = readGlbMeshes(readFileSync(process.env.BIMJA_CSHARP_GLB)).meshes; assert.deepEqual(m.map((x) => [x.name, x.extras.id, x.color, x.opacity]), [['Wall "A"', "w1", "#cc3333", 1], ["Glass", "g1", "#99cce6", 0.3]]);
  assert.equal(Math.max(...m[0].positions.filter((_, i) => i % 3 === 1)), 3, "C# writer turns z-up into y-up"); csharp = ", C# GLB read";
  // lines and points from the add-in (issue #10): the grid line arrives as a rod, says it was a line, and keeps its 21 m
  const lw = join(process.env.BIMJA_CSHARP_GLB, "..", "linework", "model.glb");
  if (existsSync(lw)) { const g = readGlbMeshes(readFileSync(lw)).meshes; const grid = g.find((x) => x.name === "grid 1"); assert.ok(grid, "grid line read");
    assert.equal(grid.extras.geometry, "lines"); assert.equal(g.find((x) => x.name === "kerb").extras.geometry, "mixed"); assert.equal(g.length, 4);
    const zs = grid.positions.filter((_, i) => i % 3 === 2); assert.ok(Math.abs(Math.max(...zs) - Math.min(...zs) - 21) < 1e-3, "grid line length"); csharp += ", C# lines and points read"; } }
// Lines, points and omitted items (issue #10): an incomplete export is said to be one; the rod width is checked
assert.match(exportWarnings({ complete: false, omitted_count: 2, failed_count: 0 }, 3, [0, 0, 0, 10, 10, 3]).join("\n"), /not complete: 2 item\(s\) omitted/);
assert.deepEqual(exportWarnings({ complete: false, omitted_count: 2, warnings: ["2 selected items had nothing to export and are listed under 'omitted' in manifest.json: a, b"] }, 3, [0, 0, 0, 10, 10, 3]).length, 1);
assert.deepEqual(exportWarnings({ complete: true }, 3, [0, 0, 0, 10, 10, 3]), []);
assert.equal(simplifyBody({ line_width_m: 0.05 }).line_width_m, 0.05); assert.throws(() => simplifyBody({ line_width_m: 0 }), /line_width_m/); assert.throws(() => simplifyBody({ line_width_m: 5 }), /line_width_m/);
console.log(`navisworks OK: GLB round trip, ${s.elements.length} elements, ${shots.stills.length} stills + ${shots.paths.length} walkthrough, IFC, fragments: ${frag}, bridge client (${seen.length} calls), incomplete exports reported${csharp}`);

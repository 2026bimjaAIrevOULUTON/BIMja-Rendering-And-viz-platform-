// Simplifying very heavy models (docs/NAVISWORKS-BRIDGE.md, "Simplifying very heavy models"): repeated parts kept as
// instances from the add-in's GLB through the render scene parts, IFC and Fragments, and lighter copies far from the
// cameras. An invented data hall: 240 racks (one mesh, placed 240 times, some turned), 12 cooling units, a floor slab.
// Set BIMJA_CSHARP_SIMPLIFY to the folder where `dotnet run --project navisworks/tests` wrote simplify.glb to also check
// the add-in's own instanced GLB.
import assert from "node:assert/strict"; import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { writeGlb, openGlb, glbMeshes, glbTriangles, readGlbMeshes } from "../src/glb.js";
import { importExport, exportToScene, simplifyBody } from "../src/navisworks.js"; import { readScenePartsIndex } from "../src/heavy.js";
import { gltfToScene, apply34, clusterMesh, lodScene, expandPart, partBox, partFaces, cameraPoints } from "../src/instances.js";
import { sceneToIfc } from "../src/ifc.js"; import { fragmentsAvailable, fragmentsSummary } from "../src/fragments.js"; import * as viz from "../src/viz.js";

const dir = mkdtempSync(join(tmpdir(), "bimja-simplify-")); const haveFrag = await fragmentsAvailable();

// 1. small pieces: matrices, clustering
assert.deepEqual(gltfToScene([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1]), [1, 0, 0, 5, 0, 1, 0, -7, 0, 0, 1, 6], "glTF translation (x, y, z) is scene (x, -z, y)");
{ // a 2 m cube made of 1,000 small cubes: clustered at 0.5 m it keeps its size with far fewer triangles
  const verts = [], faces = []; const cube = (x, y, z, s) => { const o = verts.length; for (const c of [[0,0,0],[s,0,0],[s,s,0],[0,s,0],[0,0,s],[s,0,s],[s,s,s],[0,s,s]]) verts.push([x + c[0], y + c[1], z + c[2]]);
    for (const f of [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]]) faces.push(f.map((i) => i + o)); };
  for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) for (let k = 0; k < 10; k++) cube(i * 0.2, j * 0.2, k * 0.2, 0.18);
  const m = clusterMesh(verts, faces, 0.5); assert.ok(m.faces.length < faces.length / 20, `${m.faces.length} of ${faces.length}`);
  const b = partBox({ verts: m.verts, faces: m.faces }); assert.ok(b[0] < 0.3 && b[3] > 1.7, "the clustered cube keeps its extent");
  assert.equal(clusterMesh(verts, faces, 0.001).faces.length, faces.length, "a cell finer than the detail changes nothing"); }

assert.deepEqual(simplifyBody({ simplify: "light", min_size_m: "0.1", instances: false }), { simplify: "light", min_size_m: 0.1, instances: false }, "export request settings");
assert.deepEqual(simplifyBody({}), {}); assert.throws(() => simplifyBody({ simplify: "max" }), /none, light, strong or auto/); assert.throws(() => simplifyBody({ detail_m: -1 }), /metres/);

// 2. the invented data hall as the add-in writes it with instances on (z-up model frame -> glTF y-up)
const box = (x0, y0, z0, x1, y1, z1) => { const v = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  return { verts: v, faces: [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]] }; };
const join2 = (...ms) => { const verts = [], faces = []; for (const m of ms) { const o = verts.length; verts.push(...m.verts); faces.push(...m.faces.map((f) => f.map((i) => i + o))); } return { verts, faces }; };
// a rack: cabinet, 40 server faces and a door frame, local frame with its corner at the origin (488 triangles)
const rack = join2(box(0, 0, 0, 0.6, 1.2, 2.2), ...Array.from({ length: 40 }, (_, k) => box(0.05, -0.02, 0.1 + k * 0.05, 0.55, 0, 0.14 + k * 0.05)));
const cooler = join2(box(0, 0, 0, 2, 0.9, 2.4), box(0.2, -0.05, 1.8, 1.8, 0, 2.3));
const toGltf = (v) => v.flatMap(([x, y, z]) => [x, z, -y]); const tri = (m) => m.faces.flat();
// scene-frame placement (rotation about z by quarter turns, translation) -> glTF column-major matrix C M C^T
const place = (turns, t) => { const c = Math.round(Math.cos(turns * Math.PI / 2)), s = Math.round(Math.sin(turns * Math.PI / 2));
  const R = [[c, -s, 0], [s, c, 0], [0, 0, 1]]; const C = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]; const G = [[0,0,0],[0,0,0],[0,0,0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let x = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) x += C[i][a] * R[a][b] * C[j][b]; G[i][j] = x; }
  return [G[0][0], G[1][0], G[2][0], 0, G[0][1], G[1][1], G[2][1], 0, G[0][2], G[1][2], G[2][2], 0, t[0], t[2], -t[1], 1]; };
const meshes = [], plain = []; const world = (m, turns, t) => m.verts.map(([x, y, z]) => { const c = Math.round(Math.cos(turns * Math.PI / 2)), s = Math.round(Math.sin(turns * Math.PI / 2)); return [c * x - s * y + t[0], s * x + c * y + t[1], z + t[2]]; });
const add = (name, id, m, share, turns, t, color, category) => {
  const extras = { id, name, category, layer: "Level 1", source_file: "hall.nwc" };
  meshes.push({ name, positions: toGltf(m.verts), indices: tri(m), color, share, matrix: place(turns, t), extras });
  plain.push({ name, positions: toGltf(world(m, turns, t)), indices: tri(m), color, extras }); };
let n = 0;
for (let row = 0; row < 12; row++) for (let k = 0; k < 20; k++) add(`Server Rack ${++n}`, `r${n}`, rack, "rack", row % 2 ? 2 : 0, [k * 0.6 + (row % 2 ? 0.6 : 0), row * 3 + (row % 2 ? 1.2 : 0), 0.3], "#2b2f36", "Specialty Equipment");
for (let k = 0; k < 12; k++) add(`CRAH Unit ${k + 1}`, `c${k + 1}`, cooler, "crah", 1, [14, k * 3, 0.3], "#d9dcdf", "Mechanical Equipment");
const slab = box(-2, -2, 0, 18, 38, 0.3); meshes.push({ name: "Raised Floor", positions: toGltf(slab.verts), indices: tri(slab), color: "#9a9a9a", extras: { id: "f1", name: "Raised Floor", category: "Floors", layer: "Level 1", source_file: "hall.nwc" } }); plain.push(meshes.at(-1));
const manifest = (items) => JSON.stringify({ format: "bimja-navisworks-export", version: 1, source: { file: "hall.nwd" }, units: { source: "Meters", to_metres: 1 }, origin_offset_m: [0, 0, 0], items, warnings: [],
  simplify: { preset: "light", items_in: items + 3, items_out: items, items_left_out_small: 3, items_instanced: 250, note: "invented test model" } });
const ex = join(dir, "export"), exPlain = join(dir, "export-plain");
for (const [d, ms] of [[ex, meshes], [exPlain, plain]]) { (await import("node:fs")).mkdirSync(d, { recursive: true }); writeFileSync(join(d, "model.glb"), writeGlb(ms, { generator: "test" })); writeFileSync(join(d, "manifest.json"), manifest(ms.length));
  writeFileSync(join(d, "viewpoints.json"), JSON.stringify({ viewpoints: [{ name: "Aisle", path: [], position: [6, -6, 1.7], rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], fov_v_deg: 50 }] })); }
const placed = 240 * rack.faces.length + 12 * cooler.faces.length + 12, stored = rack.faces.length + cooler.faces.length + 12;
const g = openGlb(join(ex, "model.glb")); assert.equal(glbTriangles(g), placed, "placed triangles count every instance");
const yielded = [...glbMeshes(g, { instances: true })]; g.close();
assert.equal(yielded.filter((m) => m.proto).length, 252); assert.equal(new Set(yielded.filter((m) => m.proto).map((m) => m.proto)).size, 2);
assert.ok(statSize(join(ex, "model.glb")) * 20 < statSize(join(exPlain, "model.glb")), `instanced GLB ${statSize(join(ex, "model.glb"))} B, plain ${statSize(join(exPlain, "model.glb"))} B`);
function statSize(f) { return readFileSync(f).length; }

// 3. heavy path (thresholds turned down): scene parts keep prototypes, and expanding them gives the plain model's geometry
process.env.BIMJA_HEAVY_TRIANGLES = "1000"; process.env.BIMJA_FRAGMENT_PART_TRIANGLES = "40000";
const r = await importExport(ex, { out: join(dir, "out"), fragments: true });
assert.equal(r.heavy, true); assert.equal(r.triangles, placed); assert.equal(r.instances, 252); assert.equal(r.simplify.preset, "light"); assert.ok(r.triangles_stored < placed / 10, `stored ${r.triangles_stored} of ${placed}`);
const si = readScenePartsIndex(r.scene); const els = []; const protosSeen = new Set(); let protoParts = 0;
for (const p of si.parts) { const j = JSON.parse(readFileSync(p.path, "utf8")); assert.ok(j.prototypes, "each scene part carries its prototypes");
  for (const e of j.elements) { for (const q of e.parts) if (q.proto != null) { protoParts++; protosSeen.add(q.proto); assert.ok(j.prototypes[q.proto], "a part's prototype is in the same scene part"); }
    els.push({ id: e.id, parts: e.parts.map((q) => expandPart(q, j.prototypes)) }); } }
assert.equal(protoParts, 252); assert.equal(protosSeen.size, 2);
const ref = exportToScene(exPlain).scene; assert.equal(els.length, ref.elements.length);
let worst = 0; const byId = new Map(els.map((e) => [e.id, e]));
for (const e of ref.elements) { const a = byId.get(e.id); assert.ok(a, e.id); for (let k = 0; k < e.parts.length; k++) { const pv = e.parts[k].verts, av = a.parts[k].verts; assert.equal(av.length, pv.length);
  for (let i = 0; i < pv.length; i++) for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(pv[i][c] - av[i][c])); } }
assert.ok(worst < 1e-3, `instances land where the plain copies are (worst ${worst} m)`);

// 4. IFC from a scene with prototypes: one representation map per prototype, a mapped item per placement; Fragments read it
{ const j = JSON.parse(readFileSync(si.parts[0].path, "utf8")); const ifc = sceneToIfc(j).text;
  const maps = (ifc.match(/IFCREPRESENTATIONMAP\(/g) || []).length, items = (ifc.match(/IFCMAPPEDITEM\(/g) || []).length;
  assert.ok(maps >= 1 && maps <= 2 && items === j.elements.filter((e) => e.parts.length === 1 && e.parts[0].proto != null).length, `${maps} maps, ${items} mapped items`); }
let fragParts = 0;
if (haveFrag) { const idx = JSON.parse(readFileSync(r.fragments, "utf8")); fragParts = idx.parts.length; let geo = 0;
  for (const p of idx.parts) geo += (await fragmentsSummary(readFileSync(join(dir, "out", "fragments", p.file)))).with_geometry;
  assert.equal(geo, ref.elements.length, "every element, instanced or not, has geometry in the Fragments parts"); }

// 5. level of detail: racks far from the aisle camera get lighter prototype copies; near ones keep every triangle
{ const j = JSON.parse(readFileSync(si.parts[0].path, "utf8")); const before = j.elements.reduce((t, e) => t + e.parts.reduce((u, q) => u + partFaces(q, j.prototypes), 0), 0);
  const st = lodScene(j, cameraPoints([{ pos: [0, -2, 1.7] }]), {}); assert.equal(st.triangles_before, before);
  assert.ok(st.triangles_after < before && st.lightened > 0, JSON.stringify(st)); assert.ok(Object.keys(j.prototypes).some((k) => k.includes("@")), "lighter prototype copies are shared by name");
  const near = j.elements.find((e) => e.id === "r1"); if (near) assert.ok(!String(near.parts[0].proto).includes("@"), "the rack next to the camera keeps full detail"); }
const project = join(dir, "projects", "hall"); const up = await viz.updateProject(project, ex, { fragments: true }); assert.equal(up.heavy, true);
viz.editViz(project, (v, s) => viz.setViewpoint(v, s, { name: "Aisle", pos: [6, -3, 1.7], target: [6, 10, 1.5] }));
const rj = viz.renderJobs(project, { viewpoints: ["Aisle"], paths: [] }); assert.ok(rj.instances > 0 && rj.lod && rj.lod.triangles_after < rj.lod.triangles_before, JSON.stringify({ i: rj.instances, lod: rj.lod }));
const off = viz.renderJobs(project, { viewpoints: ["Aisle"], paths: [], lod: false }); assert.equal(readScenePartsIndex(off.scene).triangles, placed);

// 6. the add-in's own instanced GLB (navisworks/tests/SimplifyTests.cs): placed positions match what the C# side expects
let csharp = "skipped (set BIMJA_CSHARP_SIMPLIFY)";
if (process.env.BIMJA_CSHARP_SIMPLIFY) { const d = process.env.BIMJA_CSHARP_SIMPLIFY; const exp = JSON.parse(readFileSync(join(d, "simplify-expected.json"), "utf8"));
  const ms = readGlbMeshes(readFileSync(join(d, "simplify.glb"))).meshes; assert.equal(ms.length, exp.items.length); let w = 0;
  exp.items.forEach((it, i) => { const p = ms[i].positions; assert.equal(ms[i].name, it.name); for (let k = 0; k < it.positions.length; k += 3) { const s = [p[k], -p[k + 2], p[k + 1]]; for (let c = 0; c < 3; c++) w = Math.max(w, Math.abs(s[c] - it.positions[k + c])); } });
  assert.ok(w < 1e-3, `C# instances land where expected (worst ${w} m)`); const g2 = openGlb(join(d, "simplify.glb")); assert.ok([...glbMeshes(g2, { instances: true })].some((m) => m.proto)); g2.close(); csharp = `${ms.length} items checked`; }

rmSync(dir, { recursive: true, force: true }); delete process.env.BIMJA_HEAVY_TRIANGLES; delete process.env.BIMJA_FRAGMENT_PART_TRIANGLES;
console.log(`simplify OK: clustering, ${placed} placed triangles stored as ${stored}, 252 instances through scene parts (worst ${worst.toExponential(1)} m), IFC mapped items${haveFrag ? `, ${fragParts} Fragments parts` : ""}, level of detail, C# GLB ${csharp}`);

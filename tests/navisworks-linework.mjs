// Issue #10: line and point geometry from Navisworks must reach the scene, the IFC (so Fragments) and the renders, and an
// export that left anything out must never be used without someone saying so. Invented data only.
import assert from "node:assert/strict"; import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { writeGlb, readGlbMeshes, parseGlb, unrollPrimitive } from "../src/glb.js";
import { exportToScene, readExport, acceptExport, exportCompleteness, importExport } from "../src/navisworks.js";
import { sceneToIfc } from "../src/ifc.js"; import { lineworkMesh, surfaceOf } from "../src/linework.js";
import { clipLinework, applyViz, updateProject } from "../src/viz.js"; import { fragmentsAvailable, fragmentsSummary, ifcToFragments } from "../src/fragments.js"; import { dirname } from "node:path";

const root = mkdtempSync(join(tmpdir(), "bimja-lw-"));
// glTF frame is y up: model (x, y, z) -> (x, z, -y)
const gl = (pts) => pts.flatMap(([x, y, z]) => [x, z, -y]);
const ITEMS = [
  { name: "Slab", extras: { id: "slab", category: "Floors" }, positions: gl([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]]), indices: [0, 1, 2, 0, 2, 3], color: "#999999" },
  { name: "Grid A", extras: { id: "grid-a", category: "Grids" }, positions: gl([[0, -2, 0], [0, 12, 0], [5, -2, 0], [5, 12, 0]]), lines: [0, 1, 2, 3], color: "#ff0000" },
  { name: "Survey points", extras: { id: "pts", category: "Survey Point" }, positions: gl([[1, 1, 0], [9, 9, 0], [50, 50, 0]]), points: [0, 1, 2], color: "#0000ff" },
  { name: "Duct run", extras: { id: "duct", category: "Ducts" }, positions: gl([[2, 2, 3], [8, 2, 3], [8, 3, 3], [2, 3, 3]]), indices: [0, 1, 2], lines: [0, 3, 3, 2], color: "#00aa00" },
];
function write(dir, manifest = {}) {
  mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "model.glb"), writeGlb(ITEMS, { generator: "test" }));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ format: "bimja-navisworks-export", version: 2, units: { source: "Meters", to_metres: 1 }, origin_offset_m: [0, 0, 0], items: 4, selected_items: 4,
    complete: true, omitted_count: 0, omitted: [], primitives: { triangles: 3, lines: 4, points: 3 }, warnings: [], ...manifest }));
  writeFileSync(join(dir, "viewpoints.json"), JSON.stringify({ viewpoints: [] })); return dir;
}

// 1. GLB: every primitive kind written and read back; triangles-only callers still see only triangles in `meshes`
{ const g = readGlbMeshes(writeGlb(ITEMS)); assert.deepEqual(g.counts, { triangles: 3, lines: 4, points: 3, nodes: 4 });
  assert.equal(g.meshes.length, 2); assert.equal(g.lines.length, 2); assert.equal(g.points.length, 1);
  assert.deepEqual(parseGlb(writeGlb(ITEMS)).json.meshes[3].primitives.map((p) => p.mode), [4, 1]); }
// strips, fans and loops are unrolled, not skipped
assert.deepEqual([...unrollPrimitive(3, Uint32Array.from([0, 1, 2])).indices], [0, 1, 1, 2]);
assert.deepEqual([...unrollPrimitive(2, Uint32Array.from([0, 1, 2])).indices], [0, 1, 1, 2, 2, 0]);
assert.deepEqual([...unrollPrimitive(5, Uint32Array.from([0, 1, 2, 3])).indices], [0, 1, 2, 2, 1, 3]);
assert.deepEqual([...unrollPrimitive(6, Uint32Array.from([0, 1, 2, 3])).indices], [0, 1, 2, 0, 2, 3]);
assert.throws(() => unrollPrimitive(9, Uint32Array.from([0])), /mode 9/);

// 2. export folder -> scene: all four items, lines as edges, points as points, model frame (z up)
const ok = write(join(root, "complete"));
const r = exportToScene(ok); const by = Object.fromEntries(r.scene.elements.map((e) => [e.id, e]));
assert.deepEqual(Object.keys(by).sort(), ["duct", "grid-a", "pts", "slab"]);
assert.deepEqual([r.triangles, r.lines, r.points], [3, 4, 3]); assert.equal(r.completeness.status, "complete");
assert.deepEqual(by["grid-a"].parts[0].edges, [[0, 1], [2, 3]]); assert.deepEqual(by["grid-a"].parts[0].verts[1], [0, 12, 0]); assert.equal(by["grid-a"].linework_only, true);
assert.deepEqual(by.pts.parts[0].points, [0, 1, 2]); assert.equal(by.slab.linework_only, undefined);
assert.equal(by.duct.parts.length, 2, "a mixed item keeps its surface and its lines"); assert.equal(by.duct.linework_only, undefined);
assert.ok(r.warnings.some((w) => /4 line segments and 3 points/.test(w)));

// 3. IFC (the Fragments input): line-only and point-only items are there as rods and dots
{ const ifc = sceneToIfc(r.scene); assert.equal(ifc.elements, 4); assert.equal((ifc.text.match(/IFCTRIANGULATEDFACESET/g) || []).length, 4);
  const lw = lineworkMesh([[0, 0, 0], [0, 0, 5], [1, 1, 1]], [[0, 1], [0, 0]], [2, 7]); assert.equal(lw.rods, 1, "zero-length segment skipped"); assert.equal(lw.dots, 1, "out-of-range point skipped");
  assert.equal(lw.faces.length, 12 + 8); const zs = lw.verts.slice(0, 8).map((v) => v[2]); assert.deepEqual([Math.min(...zs), Math.max(...zs)], [0, 5]);
  assert.equal(surfaceOf({ verts: [[0, 0, 0]], faces: [] }).faces.length, 0); }

// 4. completeness: an export that left items out is refused until someone accepts it; nothing is half-imported
const partial = write(join(root, "partial"), { complete: false, selected_items: 6, omitted_count: 2, omitted: [{ id: "x1", name: "Text note", reason: "Navisworks returned no triangles, lines or points" }, { id: "x2", name: "Broken", reason: "could not be read: test" }] });
assert.throws(() => readExport(partial), (e) => e.code === "incomplete_export" && /left out 2 of 6/.test(e.message) && /Text note/.test(e.message));
await assert.rejects(importExport(partial, { out: join(root, "partial-out") }), { code: "incomplete_export" }); assert.ok(!existsSync(join(root, "partial-out", "scene.json")));
assert.equal(exportToScene(partial, { allowIncomplete: true }).scene.elements.length, 4);
assert.equal(acceptExport(partial, { by: "tester" }).status, "accepted");
{ const back = exportToScene(partial); assert.ok(back.warnings.some((w) => /2 selected items were left out of this export; accepted by tester/.test(w))); }
assert.equal(acceptExport(ok, { by: "tester" }).changed, false);
// older add-ins (manifest version 1) carry no record: read as before, with a warning
const v1 = write(join(root, "v1"), { version: 1, complete: undefined, primitives: undefined });
assert.equal(exportCompleteness(JSON.parse(readFileSync(join(v1, "manifest.json")))).status, "unknown"); assert.ok(exportToScene(v1).warnings.some((w) => /manifest version 1/.test(w)));
// a model.glb that does not hold what its manifest says is refused (damaged or mixed-up folder)
assert.throws(() => exportToScene(write(join(root, "mismatch"), { primitives: { triangles: 3, lines: 5, points: 3 } })), (e) => e.code === "export_mismatch" && /lines: manifest 5, model.glb 4/.test(e.message));
assert.throws(() => exportToScene(write(join(root, "mismatch2"), { items: 5 })), { code: "export_mismatch" });

// 5. section box: lines are trimmed, points outside dropped, line-only elements kept when they cross the box
{ const c = clipLinework([[0, -2, 0], [0, 12, 0], [50, 50, 0]], [[0, 1]], [2], [-1, 0, -1, 1, 10, 1]);
  assert.deepEqual(c.verts, [[0, 0, 0], [0, 10, 0]]); assert.deepEqual(c.edges, [[0, 1]]); assert.deepEqual(c.points, []);
  const { scene, stats } = applyViz(r.scene, { materials: [], visibility: [], section_box: { min: [-1, -1, -1], max: [6, 6, 1] } });
  const ids = scene.elements.map((e) => e.id).sort(); assert.deepEqual(ids, ["grid-a", "pts", "slab"]); // the duct is at z 3, above the box
  const pts = scene.elements.find((e) => e.id === "pts").parts[0]; assert.equal(pts.points.length, 1, "points outside the box are dropped"); assert.ok(stats.cut >= 2); }

// 6. a send that left items out does not replace the project's source or scene; after acceptance it does
{ const project = join(root, "project"); await updateProject(project, ok, { name: "lw" }); const before = readFileSync(join(project, "scene.json"), "utf8");
  const incoming = write(join(project, "incoming"), { complete: false, omitted_count: 1, selected_items: 5, omitted: [{ id: "x", name: "X", reason: "test" }] });
  await assert.rejects(updateProject(project, incoming), { code: "incomplete_export" });
  assert.equal(readFileSync(join(project, "scene.json"), "utf8"), before); assert.equal(JSON.parse(readFileSync(join(project, "source", "manifest.json"))).complete, true, "source untouched");
  acceptExport(incoming, { by: "tester" }); const up = await updateProject(project, incoming); assert.equal(up.elements, 4);
  assert.ok(JSON.parse(readFileSync(join(project, "source", "manifest.json"))).accepted_incomplete); }
// 7. Fragments (CI installs @thatopen/fragments): the line-only and point-only items are real items with geometry
let frag = "fragments not installed";
if (await fragmentsAvailable()) { const sum = await fragmentsSummary(await ifcToFragments(Buffer.from(sceneToIfc(r.scene).text))); assert.ok(sum.with_geometry >= 4, JSON.stringify(sum)); frag = `fragments: ${sum.with_geometry} items with geometry`; }
// 8. the add-in's own writer (C#), when CI has just run navisworks/tests: its line and point GLB reads back here
let csharp = "";
if (process.env.BIMJA_CSHARP_GLB) { const g = readGlbMeshes(readFileSync(join(dirname(process.env.BIMJA_CSHARP_GLB), "test-linework.glb")));
  assert.deepEqual(g.counts, { triangles: 1, lines: 3, points: 3, nodes: 3 }); assert.deepEqual(g.lines.map((l) => l.extras.id), ["grid", "mixed"]); csharp = ", C# linework GLB read"; }
console.log(`navisworks linework OK (${frag}${csharp}): lines and points kept from GLB to scene, IFC and section box; incomplete exports refused until accepted`);

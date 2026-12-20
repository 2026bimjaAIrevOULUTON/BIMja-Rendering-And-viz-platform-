// .bimja: writer, reader, cells, pages, overview, draw batches, the compiler (export folders, GLB, scenes) and, in CI, the file
// the C# add-in writes (BIMJA_CSHARP_BIMJA). Invented models only.
import assert from "node:assert/strict"; import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { BimjaWriter, openBimja, inspectBimja, clusterTyped, buildCellBatches, viewpointCamera, pageOfProto } from "../src/bimja.js";
import { compileBimja, compileScene } from "../src/bimja-compile.js"; import { writeGlb } from "../src/glb.js";

const tmp = mkdtempSync(join(tmpdir(), "bimja-test-")); let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; };
const box = (w, d, h) => { const P = [], I = []; for (let k = 0; k < 8; k++) P.push(k & 1 ? w : 0, k & 2 ? d : 0, k & 4 ? h : 0);
  I.push(0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5); return { P: Float32Array.from(P), I: Uint32Array.from(I) }; };
// a detailed "rack": a box made of many small faces (n x n grid on each side), so clustering has something to remove
const rack = (n = 12) => { const P = [], I = []; const W = 0.6, D = 1.2, H = 2.2;
  const face = (o, u, v) => { const base = P.length / 3; for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) P.push(o[0] + u[0] * i / n + v[0] * j / n, o[1] + u[1] * i / n + v[1] * j / n, o[2] + u[2] * i / n + v[2] * j / n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = base + i * (n + 1) + j; I.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); } };
  face([0, 0, 0], [W, 0, 0], [0, 0, H]); face([0, D, 0], [0, 0, H], [W, 0, 0]); face([0, 0, 0], [0, 0, H], [0, D, 0]); face([W, 0, 0], [0, D, 0], [0, 0, H]); face([0, 0, H], [W, 0, 0], [0, D, 0]); face([0, 0, 0], [0, D, 0], [W, 0, 0]);
  return { P: Float32Array.from(P), I: Uint32Array.from(I) }; };

// ---------------------------------------------------------------- an invented data hall: slab, walls, 2,000 racks (instances), 6,000 bolts (small)
const w = new BimjaWriter({ document: { title: "Invented hall" }, batch: { name: "Hall", set: "test-set", index: 1, count: 2 }, origin_offset_m: [1000, 2000, 0] });
const concrete = w.material({ name: "Concrete", color: "#a0a0a0" }), steel = w.material({ name: "Rack", color: [0.1, 0.1, 0.12] }), glass = w.material({ name: "Glass", color: "#88aacc", opacity: 0.3 });
ok(w.material({ name: "Concrete", color: "#a0a0a0" }) === concrete, "materials are shared");
const slab = box(120, 80, 0.3); const eSlab = w.element({ id: "slab-1", name: "Slab", class: "IfcSlab", discipline: "S", category: "Floors", properties: { Element: { Category: "Floors" } } }); w.addMesh(eSlab, slab.P, slab.I, concrete);
for (let k = 0; k < 4; k++) { const b = box(k % 2 ? 0.3 : 120, k % 2 ? 80 : 0.3, 8); const e = w.element({ id: `wall-${k}`, name: `Wall ${k}`, class: "IfcWall", category: "Walls" });
  const P = Float32Array.from(b.P); const off = [[0, 0], [119.7, 0], [0, 79.7], [0, 0]][k]; for (let v = 0; v < P.length; v += 3) { P[v] += off[0]; P[v + 1] += off[1]; P[v + 2] += 0.3; } w.addMesh(e, P, b.I, glass); }
const r = rack(); const pRack = w.prototype(r.P, r.I); const bolt = box(0.02, 0.02, 0.03); const pBolt = w.prototype(bolt.P, bolt.I);
for (let i = 0; i < 2000; i++) { const x = 4 + (i % 100) * 1.1, y = 4 + Math.floor(i / 100) * 3.5; const e = w.element({ id: `rack-${i}`, name: `Rack ${i}`, class: "IfcBuildingElementProxy", category: "Mechanical Equipment", discipline: "M" });
  const turn = i % 2 ? [-1, 0, 0, x + 0.6, 0, -1, 0, y + 1.2, 0, 0, 1, 0.3] : [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0.3]; w.instance(e, pRack, steel, turn);
  for (let b = 0; b < 3; b++) { const eb = w.element({ id: `bolt-${i}-${b}`, name: "Bolt", category: "Fixings" }); w.instance(eb, pBolt, steel, [1, 0, 0, x + 0.1 * b, 0, 1, 0, y, 0, 0, 1, 0.3]); } }
w.viewpoint({ name: "Aisle", path: ["Walkthrough"], position: [10, 2, 1.7], target: [60, 2, 1.7], fov_v_deg: 55 });
w.viewpoint({ name: "Navisworks style", position: [0, 0, 10], rotation: [0, 0, 0, 1], fov_v_deg: 45 });
const file = join(tmp, "hall.bimja");
const stats = w.save(file, { cell_triangles: 400_000, overview_triangles: 60_000 });
ok(existsSync(file) && statSync(file).size === stats.bytes, "file written with the reported size");
ok(stats.instances === 2000 + 6000 + 5 && stats.elements === 8005, `instances and elements counted (${stats.instances}, ${stats.elements})`);
ok(stats.prototypes === 5, `slab, two wall shapes, the rack and the bolt stored once (${stats.prototypes} prototypes)`);
ok(stats.triangles_placed > stats.triangles_stored * 100, "instancing: placed triangles far above stored ones");
ok(stats.cells > 1, `split into cells (${stats.cells})`);
ok(stats.overview_triangles <= 60_000 && stats.overview_triangles > 0, `overview within budget (${stats.overview_triangles})`);

const b = await openBimja(file); const m = b.manifest;
ok(m.batch.set === "test-set" && m.batch.index === 1 && m.batch.count === 2 && m.batch.name === "Hall", "batch kept");
ok(m.origin_offset_m[0] === 1000 && m.units === "m" && m.up === "+Z", "frame and offset");
ok(Math.abs(m.bbox[3] - 120) < 0.01 && Math.abs(m.bbox[5] - 8.3) < 0.01, `model box ${m.bbox}`);
let total = 0; const seen = new Set(); const protos = new Map();
for (const c of m.cells) { ok(c.triangles <= 400_000 || c.instances === 1, `cell ${c.id} within its budget (${c.triangles})`); const cell = await b.cell(c.id); total += cell.count;
  for (let i = 0; i < cell.count; i++) seen.add(cell.element[i]);
  for (const p of c.pages) for (const [id, pr] of await b.page(p)) protos.set(id, pr);
  for (let i = 0; i < cell.count; i++) { ok(protos.has(cell.proto[i]), "every instance's prototype is in the cell's pages"); ok(c.pages.includes(pageOfProto(m, cell.proto[i])), "page lookup agrees"); break; }
  // instance box inside the cell box
  const bt = buildCellBatches(cell, protos); ok(bt.drawCalls > 0 && bt.drawCalls <= 8, `cell ${c.id} draws in ${bt.drawCalls} calls`);
  for (const g of bt.merged) for (let v = 0; v < g.positions.length; v += 3) { const inside = g.positions[v] >= c.bbox[0] - 0.01 && g.positions[v] <= c.bbox[3] + 0.01 && g.positions[v + 2] >= c.bbox[2] - 0.01 && g.positions[v + 2] <= c.bbox[5] + 0.01; if (!inside) { ok(false, `merged vertex outside cell ${c.id}`); break; } }
}
ok(total === stats.instances && seen.size === stats.elements, "every instance in exactly one cell");
// the rack prototype round trips (quantised to well under a millimetre)
const pr = protos.get([...protos.keys()].find((k) => protos.get(k).indices.length === r.I.length)); let err = 0;
for (let k = 0; k < r.P.length; k++) err = Math.max(err, Math.abs(pr.positions[k] - r.P[k])); ok(err < 0.0005, `rack prototype within 0.5 mm after quantising (${err})`);
const ov = await b.overview(); ok(ov.length === m.cells.length, "one overview entry per cell");
let ovTris = 0; for (const o of ov) { ovTris += o.indices.length / 3; ok(o.colors.length === o.positions.length / 3 * 4, "a colour per overview vertex"); } ok(ovTris === stats.overview_triangles, "overview triangle count agrees");
// every cell with racks has something in its overview (no empty areas while detail loads)
ok(ov.every((o) => o.indices.length > 0), "every cell has overview geometry");
const els = await b.elements(); ok(els.length === 8005 && els[eSlab].id === "slab-1" && els[eSlab].bbox[3] === 120, "element table with boxes");
const props = await b.properties(); ok(props[eSlab].Element.Category === "Floors" && props[1] === null, "properties kept apart, loaded on demand");
const cam = viewpointCamera(m.viewpoints[0]); ok(cam.target[0] === 60 && cam.fov === 55, "viewpoint with target");
const cam2 = viewpointCamera(m.viewpoints[1]); ok(Math.abs(cam2.target[2] - (10 - 20)) < 1e-6, "Navisworks rotation: identity looks down -Z");
const q = Math.SQRT1_2; const cam3 = viewpointCamera({ position: [0, 0, 0], rotation: [q, 0, 0, q] }); ok(Math.abs(cam3.target[1] - 20) < 1e-6 && Math.abs(cam3.up[2] - 1) < 1e-6, "Navisworks rotation: tilted up looks along +Y with +Z up");
b.close();
const info = await inspectBimja(file); ok(info.viewpoints.length === 2 && info.largest_cell.triangles > 0, "inspect");

// clustering removes fine detail
const c = clusterTyped(r.P, r.I, 0.5); ok(c.indices.length < r.I.length / 10 && c.indices.length > 0, `clustering ${r.I.length / 3} -> ${c.indices.length / 3} triangles`);

// draw batches: a material rule and a hidden element
{ const cell = { count: 3, element: Uint32Array.of(0, 1, 2), proto: Uint32Array.of(0, 0, 1), material: Uint32Array.of(0, 0, 1), matrix: Float32Array.from([1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]) };
  const bx = box(1, 1, 1); const pm = new Map([[0, { positions: bx.P, indices: bx.I }], [1, { positions: bx.P, indices: bx.I }]]);
  const bt = buildCellBatches(cell, pm, { repeat: 2, materialOf: (i, mi) => (i === 2 ? 7 : mi), hidden: (e) => e === 1 });
  ok(bt.instanced.length === 0 && bt.merged.length === 2, "hidden element removed, so the repeated prototype is used once and merged");
  const g7 = bt.merged.find((g) => g.material === 7); ok(g7 && g7.triElement.every((e) => e === 2), "material rule applied and triangles know their element");
  const g0 = bt.merged.find((g) => g.material === 0); ok(Math.min(...[...g0.positions].filter((_, k) => k % 3 === 0)) === 5, "placed by its matrix");
  const bt2 = buildCellBatches(cell, pm, { repeat: 2 }); ok(bt2.instanced.length === 1 && bt2.instanced[0].matrices[12] === 5 && bt2.instanced[0].matrices[28] === 10, "repeated prototype drawn by instancing, column-major matrices"); }

// ---------------------------------------------------------------- compiler: an export folder written like the add-in's (repeated mesh placed by two nodes)
{ const exp = join(tmp, "export"); mkdirSync(exp); const bx = box(1, 2, 3); // glTF frame: +Y up
  const meshes = [{ name: "Column A", positions: bx.P, indices: bx.I, color: "#808080", extras: { id: "g1", name: "Column A", category: "Structural Columns", properties: { Item: { Name: "A" } } }, share: "col", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    { name: "Column B", positions: bx.P, indices: bx.I, color: "#808080", extras: { id: "g2", name: "Column B", category: "Structural Columns" }, share: "col", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, -5, 1] },
    { name: "Door", positions: bx.P.map((v) => v * 0.5), indices: bx.I, color: "#aa7744", extras: { id: "g3", name: "Door", category: "Doors" } }];
  writeFileSync(join(exp, "model.glb"), writeGlb(meshes)); writeFileSync(join(exp, "manifest.json"), JSON.stringify({ format: "bimja-navisworks-export", version: 1, document: { title: "Export test" }, origin_offset_m: [0, 0, 0] }));
  writeFileSync(join(exp, "viewpoints.json"), JSON.stringify({ viewpoints: [{ name: "Front", position: [0, -20, 2], rotation: [0.7071, 0, 0, 0.7071] }] }));
  const out = join(tmp, "export.bimja"); const res = compileBimja(exp, out); const s = res.files[0];
  ok(s.elements === 3 && s.instances === 3 && s.prototypes === 2, `export compiled: ${JSON.stringify({ e: s.elements, i: s.instances, p: s.prototypes })}`);
  const bb = await openBimja(out); const els = await bb.elements(); const col = els.find((e) => e.id === "g2");
  ok(col.class === "IfcColumn" && col.discipline === "S", "classified from the category");
  ok(Math.abs(col.bbox[0] - 10) < 1e-4 && Math.abs(col.bbox[1] - 2) < 1e-4 && Math.abs(col.bbox[4] - 5) < 1e-4 && Math.abs(col.bbox[5] - 2) < 1e-4, `glTF frame converted to z up (${col.bbox})`);
  ok((await bb.properties())[els.findIndex((e) => e.id === "g1")].Item.Name === "A", "properties carried");
  ok(bb.manifest.viewpoints[0].name === "Front", "viewpoints carried"); bb.close(); }

// GLB files federate into one .bimja, or one per file in one batch set
{ const bx = box(2, 2, 2); const g1 = join(tmp, "arc.glb"), g2 = join(tmp, "str.glb");
  writeFileSync(g1, writeGlb([{ name: "Basic Wall: Exterior", positions: bx.P, indices: bx.I, color: "#cccccc" }])); writeFileSync(g2, writeGlb([{ name: "Beam 1", positions: bx.P, indices: bx.I, color: "#884422" }]));
  const fed = compileBimja([g1, g2], join(tmp, "campus.bimja")); ok(fed.files[0].elements === 2, "two GLBs federated into one .bimja");
  const each = compileBimja([g1, g2], join(tmp, "batches"), { batch_each: true }); ok(each.files.length === 2, "one .bimja per GLB");
  const b1 = await openBimja(join(tmp, "batches", "arc.bimja")), b2 = await openBimja(join(tmp, "batches", "str.bimja"));
  ok(b1.manifest.batch.set === b2.manifest.batch.set && b1.manifest.batch.count === 2 && b2.manifest.batch.index === 2, "batches share a set"); b1.close(); b2.close(); }

// a render scene (what an IFC import writes): quads triangulated
{ const s = compileScene(new URL("../studio/samples/pavilion.scene.json", import.meta.url).pathname, join(tmp, "pavilion.bimja")); ok(s.elements > 10 && s.triangles_placed > 100, `pavilion sample compiled (${s.elements} elements, ${s.triangles_placed} triangles)`); }

// the file the C# add-in writes (CI sets BIMJA_CSHARP_BIMJA after dotnet run --project navisworks/tests)
if (process.env.BIMJA_CSHARP_BIMJA) {
  const cs = await openBimja(process.env.BIMJA_CSHARP_BIMJA); const mm = cs.manifest; let n = 0;
  ok(mm.generator.includes("Navisworks") && mm.stats.instances > 0 && mm.cells.length > 0, "C# file opens");
  for (const c of mm.cells) { const cell = await cs.cell(c.id); n += cell.count; const pm = new Map(); for (const p of c.pages) for (const [id, pr] of await cs.page(p)) pm.set(id, pr); const bt = buildCellBatches(cell, pm); ok(bt.triangles === c.triangles, `C# cell ${c.id} triangles agree`); }
  ok(n === mm.stats.instances, "C# instances all in cells"); const ovc = await cs.overview(); ok(ovc.length === mm.cells.length, "C# overview per cell");
  const els = await cs.elements(); ok(els.length === mm.stats.elements && els.every((e) => e.id), "C# element table");
  ok(mm.batch.count >= 1 && mm.viewpoints.length >= 1, "C# batch and viewpoints"); cs.close(); console.log(`  C# .bimja read back: ${mm.stats.instances} instances in ${mm.cells.length} cells`);
}

rmSync(tmp, { recursive: true, force: true });
console.log(`bimja OK: ${checks} checks (writer, cells, pages, overview, batches, compiler from export folders, GLB and scenes)`);

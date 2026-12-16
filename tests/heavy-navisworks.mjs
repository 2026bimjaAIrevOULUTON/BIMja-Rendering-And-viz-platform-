// Heavy Navisworks models: the streaming path that writes the render scene, scene-index.ndjson and the Fragments model in parts
// (src/heavy.js). The thresholds are turned down so the invented pavilion, copied 6 times, takes the heavy path and splits
// into several Fragments parts; the real limits (3M triangles a model, 1.5M a part) are measured in docs/NAVISWORKS-BRIDGE.md.
// Set BIMJA_REQUIRE_FRAGMENTS=1 to fail when @thatopen/fragments is not installed.
import assert from "node:assert/strict"; import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { writeGlb, readGlbMeshes, openGlb, glbMeshes, glbTriangles, parseBigJson, bigJsonBuffer } from "../src/glb.js";
import { importExport, exportToScene } from "../src/navisworks.js"; import { readLightScene, projectIds, projectFragments, isHeavy, ndjsonLines, readScenePartsIndex, isScenePartsFile } from "../src/heavy.js";
import { componentPreset } from "../src/component-materials.js";
import { fragmentsAvailable, fragmentsSummary } from "../src/fragments.js"; import * as viz from "../src/viz.js"; import { createAgent } from "../src/agent.js";
import { fakeExport, pav } from "./fixtures/navisworks-fake.mjs";

const dir = mkdtempSync(join(tmpdir(), "bimja-heavy-nw-")); const haveFrag = await fragmentsAvailable();
if (process.env.BIMJA_REQUIRE_FRAGMENTS === "1") assert.ok(haveFrag, "@thatopen/fragments is required");

// 1. GLB JSON of any size: item-by-item writer and reader agree with JSON, also on the path used past 256 MB
const o = { asset: { version: "2.0", note: 'quote " slash \\ brackets ]} [{' }, scene: 0, nodes: [{ name: 'a,"]}', extras: { list: [1, { b: "[{" }] } }, { mesh: 0 }], empty: [], buffers: [{ byteLength: 8 }] };
assert.deepEqual(JSON.parse(bigJsonBuffer(o).toString()), o);
{ const b = bigJsonBuffer(o); const big = Buffer.concat([b.subarray(0, b.length - 1), Buffer.from(`,"pad":"${"x".repeat(257 * 1024 * 1024)}"}`)]); const back = parseBigJson(big); delete back.pad; assert.deepEqual(back, o); }

// 2. an invented federated model: the pavilion copied 6 times side by side, one source file each
const ex = join(dir, "export"); const base = fakeExport(ex); const meshes = [];
for (let c = 0; c < 6; c++) for (const m of base) { const p = Float32Array.from(m.positions); for (let k = 0; k < p.length; k += 3) p[k] += c * 40; meshes.push({ ...m, positions: p, extras: { ...m.extras, id: `${c}-${m.extras.id}`, source_file: `block-${c}.nwc` } }); }
writeFileSync(join(ex, "model.glb"), writeGlb(meshes, { generator: "test" }));
const g = openGlb(join(ex, "model.glb")); const tris = glbTriangles(g); const streamed = [...glbMeshes(g)]; g.close();
const inMemory = readGlbMeshes(readFileSync(join(ex, "model.glb"))).meshes; assert.equal(streamed.length, inMemory.length); assert.deepEqual([...streamed.at(-1).positions], [...inMemory.at(-1).positions]);
assert.equal(tris, inMemory.reduce((t, m) => t + m.indices.length / 3, 0), "triangle count from the accessors alone");
const full = exportToScene(ex).scene; const elements = full.elements.length; assert.equal(elements, pav.elements.length * 6);

// 3. heavy path: the render scene in parts (together the same content as the in-memory path), index, Fragments in parts
process.env.BIMJA_HEAVY_TRIANGLES = String(Math.floor(tris / 3)); process.env.BIMJA_FRAGMENT_PART_TRIANGLES = String(Math.ceil(tris / 4));
const out = join(dir, "out"); const r = await importExport(ex, { out, fragments: true });
assert.equal(r.heavy, true); assert.equal(r.elements, elements); assert.equal(r.triangles, tris); assert.ok(existsSync(join(out, "scene-index.ndjson")));
assert.ok(isScenePartsFile(join(out, "scene.json")), "scene.json is the index of the scene parts");
const si = readScenePartsIndex(join(out, "scene.json")); assert.equal(si.elements, elements); assert.equal(si.triangles, tris); assert.ok(si.parts.length >= 3); assert.equal(r.scene_parts, si.parts.length);
const sc = { elements: si.parts.flatMap((p) => { const j = JSON.parse(readFileSync(p.path, "utf8")); assert.equal(j.format, "bimja-render-scene"); assert.ok(j.materials); return j.elements; }) };
assert.deepEqual(sc.elements.map((e) => e.id), full.elements.map((e) => e.id)); assert.deepEqual(sc.elements[7].parts, full.elements[7].parts); assert.deepEqual(si.materials, full.materials);
const light = readLightScene(out); assert.equal(light.light, true); assert.equal(light.elements.length, elements); assert.equal(light.elements[0].parts[0].verts.length, 8, "a box stands in for the geometry");
assert.ok([...ndjsonLines(join(out, "scene-index.ndjson"))].at(-1)._scene, "the index ends with the scene header");
let parts = 0;
if (haveFrag) {
  const idx = JSON.parse(readFileSync(r.fragments, "utf8")); parts = idx.parts.length; assert.equal(idx.format, "bimja-fragments-parts"); assert.ok(parts >= 3, `${parts} parts`); assert.equal(idx.elements, elements);
  let geo = 0; for (const p of idx.parts) geo += (await fragmentsSummary(readFileSync(join(out, "fragments", p.file)))).with_geometry;
  assert.equal(geo, elements, "every element has geometry in one of the Fragments parts");
} else assert.ok(r.warnings.some((w) => /no Fragments/.test(w)));

// 4. a viz project from the heavy export: light scene for camera work, automatic cameras and dressing, ids for update diffs,
//    and render jobs made part by part: materials by component, the viz edits, a section box that skips whole parts
const project = join(dir, "projects", "fed"); const up = await viz.updateProject(project, ex, { fragments: true });
assert.equal(up.heavy, true); assert.equal(up.elements, elements); assert.ok(isHeavy(project)); assert.equal(projectIds(project, join(project, "scene.json")).length, elements);
assert.ok(up.auto?.viewpoints.includes("Hero") && up.auto.paths.Drone, "a heavy model gets automatic cameras and walkthroughs");
viz.editViz(project, (v, s) => viz.setViewpoint(v, s, { name: "Hero", pos: [0, -40, 6], target: [100, 0, 3] }));
viz.editViz(project, (v, s) => viz.setMaterial(v, { name: "Column" }, "granite"));
const rj = viz.renderJobs(project, {}); assert.equal(rj.heavy, true); assert.equal(rj.elements, elements); assert.equal(rj.look, "showcase");
assert.ok(rj.materials_by_component.marble > 0 && rj.materials_by_component.grass > 0, JSON.stringify(rj.materials_by_component));
const ri = readScenePartsIndex(rj.scene); assert.equal(ri.parts.length, si.parts.length);
assert.ok(rj.lod && ri.triangles < tris && ri.triangles === rj.lod.triangles_after, `far away detail is lighter: ${ri.triangles} of ${tris}, ${JSON.stringify(rj.lod)}`);
{ const full2 = viz.renderJobs(project, { lod: false }); assert.equal(readScenePartsIndex(full2.scene).triangles, tris, "lod: false keeps every triangle"); assert.equal(full2.lod, undefined); }
{ const p1 = JSON.parse(readFileSync(ri.parts[0].path, "utf8")); const col = p1.elements.find((e) => e.name === "Column"); const dome = p1.elements.find((e) => e.name === "Dome");
  assert.equal(p1.materials[col.render_material].name, "granite", "a person's material wins over the automatic one"); assert.equal(p1.materials[dome.render_material].name, "marble", "the material name comes first"); }
const job = JSON.parse(readFileSync(rj.jobs.stills, "utf8")); assert.equal(job.scene, rj.scene); assert.ok(job.dressing.ground_size >= 800);
assert.equal(componentPreset({ category: "Roads", name: "Carriageway 7m" }), "asphalt"); assert.equal(componentPreset({ category: "Structural Framing" }), "steel"); assert.equal(componentPreset({ category: "Curtain Panels" }), "glass");
assert.equal(componentPreset({ category: "Generic Models", ifc_class: "IfcBuildingElementProxy" }), null, "unknown items keep their own colour");
assert.equal(componentPreset({ category: "Doors", material: "Steel, Paint Finish" }), "steel"); assert.equal(componentPreset({ category: "Ducts", material: "Default" }), "galvanised");
viz.editViz(project, (v) => { v.section_box = { min: [-10, -100, -10], max: [30, 100, 50] }; });
const cut = viz.renderJobs(project, {}); assert.ok(cut.removed_by_section > 0 && cut.elements < elements); assert.ok(readScenePartsIndex(cut.scene).parts.length < si.parts.length, "parts outside the box are skipped");
viz.editViz(project, (v) => { v.section_box = null; });
const again = await viz.updateProject(project, ex, { fragments: true }); assert.equal(again.update, "updated"); assert.equal(again.kept, elements); assert.equal(again.added, 0);
const sum = viz.projectSummary(project); assert.equal(sum.heavy, true); if (haveFrag) assert.equal(sum.fragment_parts, parts);

// 5. the PC agent serves the parts index and each part to the real-time viewer
if (haveFrag) {
  const token = "t0ken-for-heavy-navisworks-1"; const a = createAgent({ port: 0, token, projectsRoot: join(dir, "projects"), outRoot: join(dir, "renders") });
  const url = (await a.listen()).split("/#")[0]; const H = { Authorization: `Bearer ${token}` };
  const list = await (await fetch(`${url}/api/projects`, { headers: H })).json(); assert.ok(list.projects.find((p) => p.id === "fed")?.fragments, "listed with Fragments");
  const idx = await (await fetch(`${url}/api/projects/fed/fragments/index.json`, { headers: H })).json(); assert.equal(idx.parts.length, parts);
  const p1 = await fetch(`${url}/api/projects/fed/fragments/${idx.parts[0].file}`, { headers: H }); assert.equal(p1.status, 200); assert.equal((await p1.arrayBuffer()).byteLength, idx.parts[0].bytes);
  assert.equal((await fetch(`${url}/api/projects/fed/fragments/..%2fscene.json`, { headers: H })).status, 404, "only part files are served");
  a.server.close();
}

// 6. sending a small selection afterwards goes back to one model.frag and removes the parts, so the viewer never opens stale ones
process.env.BIMJA_HEAVY_TRIANGLES = String(tris * 10); const small = await viz.updateProject(project, ex, { fragments: true });
assert.equal(small.heavy, false); assert.ok(!isHeavy(project)); assert.ok(!existsSync(join(project, "fragments")));
if (haveFrag) assert.equal(projectFragments(project).kind, "single");
assert.doesNotThrow(() => viz.renderJobs(project, {}));

rmSync(dir, { recursive: true, force: true }); delete process.env.BIMJA_HEAVY_TRIANGLES; delete process.env.BIMJA_FRAGMENT_PART_TRIANGLES;
console.log(`heavy navisworks OK: GLB JSON of any size, streamed GLB reader, heavy export (${elements} elements, ${tris} triangles)${haveFrag ? ` in ${parts} Fragments parts, every element with geometry` : " (no Fragments installed)"}, light project scene, automatic cameras, render jobs made part by part with materials by component, agent part routes, back to one model.frag`);

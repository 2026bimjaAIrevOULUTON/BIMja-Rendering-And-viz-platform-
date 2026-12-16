// Heavy Navisworks models: the streaming path that writes scene.json, scene-index.ndjson and the Fragments model in parts
// (src/heavy.js). The thresholds are turned down so the invented pavilion, copied 6 times, takes the heavy path and splits
// into several Fragments parts; the real limits (3M triangles a model, 1.5M a part) are measured in docs/NAVISWORKS-BRIDGE.md.
// Set BIMJA_REQUIRE_FRAGMENTS=1 to fail when @thatopen/fragments is not installed.
import assert from "node:assert/strict"; import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { writeGlb, readGlbMeshes, openGlb, glbMeshes, glbTriangles, parseBigJson, bigJsonBuffer } from "../src/glb.js";
import { importExport, exportToScene } from "../src/navisworks.js"; import { readLightScene, projectIds, projectFragments, isHeavy, ndjsonLines } from "../src/heavy.js";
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

// 3. heavy path: streamed scene.json (same content as the in-memory path), index, Fragments in parts
process.env.BIMJA_HEAVY_TRIANGLES = String(Math.floor(tris / 3)); process.env.BIMJA_FRAGMENT_PART_TRIANGLES = String(Math.ceil(tris / 4));
const out = join(dir, "out"); const r = await importExport(ex, { out, fragments: true });
assert.equal(r.heavy, true); assert.equal(r.elements, elements); assert.equal(r.triangles, tris); assert.ok(existsSync(join(out, "scene-index.ndjson")));
const sc = JSON.parse(readFileSync(join(out, "scene.json"), "utf8")); assert.equal(sc.format, "bimja-render-scene"); assert.equal(sc.elements.length, elements);
assert.deepEqual(sc.elements.map((e) => e.id), full.elements.map((e) => e.id)); assert.deepEqual(sc.elements[7].parts, full.elements[7].parts); assert.deepEqual(sc.materials, full.materials);
const light = readLightScene(out); assert.equal(light.light, true); assert.equal(light.elements.length, elements); assert.equal(light.elements[0].parts[0].verts.length, 8, "a box stands in for the geometry");
assert.ok([...ndjsonLines(join(out, "scene-index.ndjson"))].at(-1)._scene, "the index ends with the scene header");
let parts = 0;
if (haveFrag) {
  const idx = JSON.parse(readFileSync(r.fragments, "utf8")); parts = idx.parts.length; assert.equal(idx.format, "bimja-fragments-parts"); assert.ok(parts >= 3, `${parts} parts`); assert.equal(idx.elements, elements);
  let geo = 0; for (const p of idx.parts) geo += (await fragmentsSummary(readFileSync(join(out, "fragments", p.file)))).with_geometry;
  assert.equal(geo, elements, "every element has geometry in one of the Fragments parts");
} else assert.ok(r.warnings.some((w) => /no Fragments/.test(w)));

// 4. a viz project from the heavy export: light scene for camera work, renders refused with a clear reason, ids for update diffs
const project = join(dir, "projects", "fed"); const up = await viz.updateProject(project, ex, { fragments: true });
assert.equal(up.heavy, true); assert.equal(up.elements, elements); assert.ok(isHeavy(project)); assert.equal(projectIds(project, join(project, "scene.json")).length, elements);
viz.editViz(project, (v, s) => viz.setViewpoint(v, s, { name: "Hero", pos: [0, -40, 6], target: [100, 0, 3] }));
assert.throws(() => viz.renderJobs(project, {}), (e) => e.code === "too_large" && /Navisworks' own renderer/.test(e.message));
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
console.log(`heavy navisworks OK: GLB JSON of any size, streamed GLB reader, heavy export (${elements} elements, ${tris} triangles)${haveFrag ? ` in ${parts} Fragments parts, every element with geometry` : " (no Fragments installed)"}, light project scene, renders refused with a reason, agent part routes, back to one model.frag`);

// GLB route: GLB / glTF from other programs into BIMja Render projects (src/gltf-import.js, src/glb.js, src/navisworks.js).
// The files are invented here, shaped like Unreal's glTF Exporter output after a Datasmith import (actor nodes holding
// StaticMeshComponent nodes, the Navisworks selection tree as parent actors, shared static meshes, quantised positions,
// GPU instancing, a CineCamera, a textured material). No client data.
// Set BIMJA_REQUIRE_FRAGMENTS=1 to fail when @thatopen/fragments is not installed (CI installs it).
import assert from "node:assert/strict"; import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { inspectGltf, gltfToExport, gltfViewpoints, isGltf } from "../src/gltf-import.js"; import { openModel, glbMeshes, glbTriangles } from "../src/glb.js";
import { genericNodeName, viewpointCamera } from "../src/navisworks.js"; import * as viz from "../src/viz.js"; import { fragmentsAvailable } from "../src/fragments.js"; import { createAgent } from "../src/agent.js";

const haveFrag = await fragmentsAvailable(); if (process.env.BIMJA_REQUIRE_FRAGMENTS === "1") assert.ok(haveFrag, "@thatopen/fragments is required");
const dir = mkdtempSync(join(tmpdir(), "bimja-gltf-"));

// ---------------------------------------------------------------- a tiny glTF writer for test files
function build({ nodes, scenes, meshes, materials = [], cameras, extensionsUsed, extensionsRequired, blobs, accessors, generator = "Unreal Engine glTF Exporter (test)" }) {
  let bin = Buffer.alloc(0); const views = [];
  for (const b of blobs) { bin = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]); views.push({ buffer: 0, byteOffset: bin.length, byteLength: b.length }); bin = Buffer.concat([bin, b]); }
  bin = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const json = { asset: { version: "2.0", generator }, ...(extensionsUsed ? { extensionsUsed } : {}), ...(extensionsRequired ? { extensionsRequired } : {}), scene: 0, scenes, nodes, meshes, materials, ...(cameras ? { cameras } : {}),
    accessors, bufferViews: views, buffers: [{ byteLength: bin.length }] };
  return { json, bin };
}
function glbOf({ json, bin }) {
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  return Buffer.concat([head, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]);
}
const f32 = (a) => Buffer.from(Float32Array.from(a).buffer), u32 = (a) => Buffer.from(Uint32Array.from(a).buffer), i16 = (a) => Buffer.from(Int16Array.from(a).buffer);
// a box 0..1 in each axis: 8 corners, 12 triangles
const BOX = [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 1];
const BOXI = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
const TRS = (t, s = [1, 1, 1]) => ({ translation: t, scale: s });

/**
 * An "architecture" GLB like Unreal writes it: Campus > Level 1 > walls (actor > StaticMeshComponent0 > mesh), the same wall
 * mesh placed 4 times (shared mesh), a slab with two material sections, quantised positions on the slab (int16 normalized,
 * scaled back by its node), 30 racks drawn by EXT_mesh_gpu_instancing, a CineCamera and a textured material.
 */
function architecture() {
  const blobs = [f32(BOX), u32(BOXI), i16(BOX.map((v) => v * 32767)), u32(BOXI.slice(0, 18)), u32(BOXI.slice(18)), f32(Array.from({ length: 30 }, (_, k) => [k * 1.5, 0, -20]).flat())];
  const accessors = [{ bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [1, 1, 1] }, { bufferView: 1, componentType: 5125, count: 36, type: "SCALAR" },
    { bufferView: 2, componentType: 5122, normalized: true, count: 8, type: "VEC3", min: [0, 0, 0], max: [32767, 32767, 32767] }, { bufferView: 3, componentType: 5125, count: 18, type: "SCALAR" },
    { bufferView: 4, componentType: 5125, count: 18, type: "SCALAR" }, { bufferView: 5, componentType: 5126, count: 30, type: "VEC3" }];
  const meshes = [{ name: "SM_Wall", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] },
    { name: "SM_Slab", primitives: [{ attributes: { POSITION: 2 }, indices: 3, material: 1 }, { attributes: { POSITION: 2 }, indices: 4, material: 2 }] },
    { name: "SM_Rack", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 3 }] }];
  const materials = [{ name: "Concrete", pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.58, 1] } }, { name: "Screed", pbrMetallicRoughness: { baseColorFactor: [0.4, 0.4, 0.4, 1] } },
    { name: "Tiles", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 } } }, { name: "Rack black", pbrMetallicRoughness: { baseColorFactor: [0.05, 0.05, 0.05, 1] } }];
  const nodes = [{ name: "Campus", children: [1] }, { name: "Level 1", children: [2, 4, 6, 8, 10, 12] }];
  for (let k = 0; k < 4; k++) { nodes[2 + k * 2] = { name: `Basic Wall: Exterior 300 [${k + 1}]`, ...TRS([k * 6, 0, 0], [5, 3, 0.3]), children: [3 + k * 2] }; nodes[3 + k * 2] = { name: "StaticMeshComponent0", mesh: 0 }; }
  nodes[10] = { name: "Floor: Slab 250", children: [11], translation: [-1, -0.25, -30] }; nodes[11] = { name: "StaticMeshComponent0", mesh: 1, scale: [30, 0.25, 32] }; // quantised: unit box scaled by the node
  nodes[12] = { name: "Server Rack row", mesh: 2, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 5 } } }, scale: [0.6, 2.2, 1.2] };
  nodes.push({ name: "CineCamera Entrance", camera: 0, translation: [10, 1.7, 15] }); nodes[1].children.push(13); // looks down -Z (glTF) = +Y north (model frame)
  return build({ nodes, scenes: [{ nodes: [0] }], meshes, materials, cameras: [{ type: "perspective", perspective: { yfov: 0.8, znear: 0.1 } }], blobs, accessors,
    extensionsUsed: ["KHR_mesh_quantization", "EXT_mesh_gpu_instancing"], extensionsRequired: ["KHR_mesh_quantization", "EXT_mesh_gpu_instancing"] });
}
/** A "structure" GLB: 6 columns, each its own actor node with its own mesh (no hierarchy). */
function structure() {
  const blobs = [], accessors = [], meshes = [], nodes = [];
  for (let k = 0; k < 6; k++) { blobs.push(f32(BOX.map((v, i) => (i % 3 === 1 ? v * 3 : v * 0.4)))); blobs.push(u32(BOXI));
    accessors.push({ bufferView: k * 2, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [0.4, 3, 0.4] }, { bufferView: k * 2 + 1, componentType: 5125, count: 36, type: "SCALAR" });
    meshes.push({ primitives: [{ attributes: { POSITION: k * 2 }, indices: k * 2 + 1, material: 0 }] }); nodes.push({ name: `Concrete Column C${k + 1}`, mesh: k, translation: [k * 6, 0, -5] }); }
  return build({ nodes, scenes: [{ nodes: nodes.map((_, i) => i) }], meshes, materials: [{ name: "Concrete", pbrMetallicRoughness: { baseColorFactor: [0.7, 0.7, 0.7, 1] } }], blobs, accessors, generator: "Blender (test)" });
}

// ---------------------------------------------------------------- reader: quantisation, GPU instancing, names, cameras
const archFile = join(dir, "ARC.glb"); writeFileSync(archFile, glbOf(architecture()));
const strFile = join(dir, "STR.glb"); writeFileSync(strFile, glbOf(structure()));
assert.ok(isGltf(archFile) && isGltf("a.GLTF") && !isGltf("a.ifc"));
assert.ok(genericNodeName("StaticMeshComponent0") && genericNodeName("Node_12") && genericNodeName("") && !genericNodeName("Basic Wall: Exterior 300") && !genericNodeName("Level 1"));
{ const g = openModel(archFile); try {
  assert.equal(glbTriangles(g), 4 * 12 + 12 + 30 * 12, "triangles count every GPU instance");
  const all = [...glbMeshes(g)]; const slab = all.filter((m) => m.name === "StaticMeshComponent0" && m.positions.length && m.ancestors.at(-1)?.name === "Floor: Slab 250");
  assert.equal(slab.length, 2, "the slab's two material sections");
  const xs = slab[0].positions.filter((_, i) => i % 3 === 0); assert.ok(Math.abs(Math.min(...xs) - -1) < 1e-3 && Math.abs(Math.max(...xs) - 29) < 1e-3, "quantised positions are dequantised and scaled by the node");
  assert.ok(slab.some((m) => m.textured) && slab.some((m) => !m.textured), "textured material flagged");
  const racks = all.filter((m) => m.instance != null); assert.equal(racks.length, 30, "every GPU instance drawn"); assert.ok(Math.abs(Math.max(...racks[29].positions.filter((_, i) => i % 3 === 0)) - 0.6 * (29 * 1.5 + 1)) < 1e-3, "instance places sit in the node's own frame (node scale applies)");
  const inst = [...glbMeshes(g, { instances: true })].filter((m) => m.proto != null); assert.equal(inst.length, 4 + 30, "shared wall mesh and GPU racks become instances");
} finally { g.close(); } }

const info = inspectGltf(archFile);
assert.equal(info.readable, true); assert.equal(info.from_unreal, true); assert.equal(info.elements, 4 + 1 + 30); assert.equal(info.triangles, 420); assert.equal(info.triangles_stored, 12 + 12 + 12);
assert.equal(info.cameras.length, 1); assert.equal(info.textured_materials, 1); assert.equal(info.colours_authored, true); assert.equal(info.merged_hint, false);
assert.deepEqual(info.gpu_instancing, { nodes: 1, instances: 30 });

// a camera at (10, 1.7, 15) in glTF looking down -Z -> model frame (10, -15, 1.7) looking north (+Y)
{ const vps = gltfViewpoints(architecture().json, "ARC"); assert.equal(vps.length, 1); const c = viewpointCamera(vps[0]);
  assert.deepEqual(c.pos, [10, -15, 1.7]); assert.ok(c.target[1] > c.pos[1] + 5 && Math.abs(c.target[0] - 10) < 1e-6 && Math.abs(c.target[2] - 1.7) < 1e-6, "camera looks north, level"); assert.ok(Math.abs(c.fov - 45.84) < 0.01); }

// compression is refused with the fix in the message; inspect still reports it
{ const d = architecture(); d.json.extensionsUsed.push("KHR_draco_mesh_compression"); d.json.extensionsRequired.push("KHR_draco_mesh_compression"); const f = join(dir, "draco.glb"); writeFileSync(f, glbOf(d));
  const r = inspectGltf(f); assert.equal(r.readable, false); assert.match(r.verdict[0], /Draco/); assert.throws(() => gltfToExport([f], join(dir, "x")), /Draco/); }

// a .gltf with its buffer next to it, and one with a data: URI, become the same GLB; a buffer outside the folder is refused
{ const d = structure(); writeFileSync(join(dir, "STR2.bin"), d.bin); writeFileSync(join(dir, "STR2.gltf"), JSON.stringify({ ...d.json, buffers: [{ byteLength: d.bin.length, uri: "STR2.bin" }] }));
  writeFileSync(join(dir, "STR3.gltf"), JSON.stringify({ ...d.json, buffers: [{ byteLength: d.bin.length, uri: `data:application/octet-stream;base64,${d.bin.toString("base64")}` }] }));
  writeFileSync(join(dir, "bad.gltf"), JSON.stringify({ ...d.json, buffers: [{ byteLength: d.bin.length, uri: "../STR2.bin" }] }));
  const out = join(dir, "gltf-export"); const r = gltfToExport([join(dir, "STR2.gltf"), join(dir, "STR3.gltf")], out);
  assert.equal(r.models.length, 2); assert.equal(r.triangles, 2 * 72); assert.ok(existsSync(join(out, "models", "STR2.glb")) && existsSync(join(out, "models", "STR3.glb")));
  const bad = inspectGltf(join(dir, "bad.gltf")); assert.equal(bad.readable, false); assert.match(bad.verdict[0], /next to the model/); assert.throws(() => gltfToExport([join(dir, "bad.gltf")], join(dir, "y")), /next to the model/); }

// ---------------------------------------------------------------- projects: federation, names, classes, cameras, add, heavy
const project = join(dir, "project");
const p1 = await viz.updateProject(project, [archFile, strFile], { name: "Federated test" });
assert.equal(p1.update, "created"); assert.equal(p1.gltf.models.length, 2); assert.equal(p1.elements, 35 + 6, "every actor and GPU instance is an element");
const P = viz.loadProject(project); const names = new Set(P.scene.elements.map((e) => e.name));
assert.ok(names.has("Basic Wall: Exterior 300 [1]") && names.has("Floor: Slab 250") && names.has("Concrete Column C3") && !names.has("StaticMeshComponent0"), "elements are named after their actors");
const wall = P.scene.elements.find((e) => e.name === "Basic Wall: Exterior 300 [1]"); assert.equal(wall.ifc_class, "IfcWall"); assert.equal(wall.source_layer, "ARC");
assert.equal(P.scene.elements.find((e) => e.name === "Floor: Slab 250").ifc_class, "IfcSlab"); assert.equal(P.scene.elements.find((e) => e.name === "Concrete Column C1").ifc_class, "IfcColumn");
assert.equal(P.scene.elements.find((e) => e.name === "Floor: Slab 250").parts.length, 2, "two material sections, one element");
assert.equal(new Set(P.scene.elements.map((e) => e.id)).size, P.scene.elements.length, "ids unique across federated models");
assert.ok(P.viz.viewpoints["CineCamera Entrance"]?.source === "gltf", "Unreal camera becomes a viewpoint"); assert.ok(p1.auto, "automatic cameras and walkthroughs");
if (haveFrag) assert.ok(existsSync(join(project, "model.frag")), "model.frag for the web viewer");

// an agent's edit survives adding a third GLB; the camera viewpoint is refreshed, not duplicated
viz.editViz(project, (v) => viz.setMaterial(v, { name: "Column" }, "concrete"));
const mepFile = join(dir, "MEP rack.glb"); { const d = structure(); d.json.nodes.forEach((n, k) => { n.name = `Cable Tray ${k + 1}`; }); writeFileSync(mepFile, glbOf(d)); }
const p2 = await viz.updateProject(project, mepFile, { add: true });
assert.equal(p2.update, "updated"); assert.equal(p2.gltf.models.length, 3); assert.equal(p2.added, 6); assert.equal(p2.removed, 0); assert.equal(p2.elements, 47);
const P2 = viz.loadProject(project); assert.equal(P2.viz.materials.length, 1, "viz edits kept"); assert.equal(Object.keys(P2.viz.viewpoints).filter((k) => k.startsWith("CineCamera")).length, 1);
assert.equal(P2.scene.elements.find((e) => e.name === "Cable Tray 2").ifc_class, "IfcCableCarrierSegment");
await assert.rejects(viz.updateProject(join(dir, "nw"), join(dir, "nowhere"), { add: true }), /add works/);

// heavy path: the same federation streamed into scene parts and Fragments parts, every element kept
process.env.BIMJA_HEAVY_TRIANGLES = "100"; process.env.BIMJA_FRAGMENT_PART_TRIANGLES = "150";
const heavyDir = join(dir, "heavy"); const h = await viz.updateProject(heavyDir, [archFile, strFile, mepFile]);
assert.equal(h.heavy, true); assert.equal(h.elements, 47); const idx = readFileSync(join(heavyDir, "scene-index.ndjson"), "utf8").trim().split("\n").filter((l) => !l.includes("_scene"));
assert.equal(idx.length, 47, "every element in the scene index"); const scene = JSON.parse(readFileSync(join(heavyDir, "scene.json"), "utf8")); assert.ok(scene.parts.length > 1, "scene in parts");
if (haveFrag) { const fi = JSON.parse(readFileSync(join(heavyDir, "fragments", "index.json"), "utf8")); assert.ok(fi.parts.length > 1); assert.equal(fi.elements, 47); }
delete process.env.BIMJA_HEAVY_TRIANGLES; delete process.env.BIMJA_FRAGMENT_PART_TRIANGLES;

// replacing (no add) drops the old models
const p3 = await viz.updateProject(project, strFile); assert.equal(p3.gltf.models.length, 1); assert.equal(readdirSync(join(project, "source", "models")).length, 1); assert.equal(p3.elements, 6);

// the web app's upload: a GLB posted to the agent becomes a project; a second one with add=1 joins it; nothing is left in uploads/
{ const token = "t0ken-for-gltf-import-test-1"; const a = createAgent({ port: 0, token, projectsRoot: join(dir, "projects"), outRoot: join(dir, "renders") });
  const url = (await a.listen()).split("/#")[0]; const H = { Authorization: `Bearer ${token}` };
  try {
    const up = async (file, q) => (await fetch(`${url}/api/projects/campus/import?file=${encodeURIComponent(file.split(/[\\/]/).pop())}${q}`, { method: "POST", headers: H, body: readFileSync(file) })).json();
    const r1 = await up(archFile, "&name=Campus"); assert.equal(r1.elements, 35, JSON.stringify(r1).slice(0, 300)); assert.deepEqual(r1.gltf.added, ["ARC"]);
    const r2 = await up(strFile, "&add=1"); assert.equal(r2.elements, 41); assert.equal(r2.gltf.models.length, 2);
    assert.deepEqual(readdirSync(join(dir, "projects", "campus", "uploads")), [], "uploads moved into source/models");
    const list = await (await fetch(`${url}/api/projects`, { headers: H })).json(); assert.ok(list.projects.some((p) => p.id === "campus"));
    const bad = await fetch(`${url}/api/projects/campus/import?file=model.obj`, { method: "POST", headers: H, body: "x" }); assert.equal(bad.status, 400);
  } finally { a.server.close(); } }

rmSync(dir, { recursive: true, force: true });
console.log(`gltf import OK: quantised + GPU-instanced + shared meshes read, Unreal component nodes named after actors, camera -> viewpoint, Draco refused with the fix, .gltf buffers, 3 GLBs federated (47 elements, edits kept), web app upload + add, heavy parts${haveFrag ? " with Fragments" : " (no Fragments installed)"}`);

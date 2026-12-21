// Navisworks bridge, Node side. The add-in in navisworks/ runs inside Navisworks Manage or Simulate on Windows and
// exports the current selection to a folder:
//   model.glb        glTF 2.0 binary, metres, +Y up (the glTF frame), one node per Navisworks item with extras
//   manifest.json    format "bimja-navisworks-export", units, origin offset, counts, warnings
//   viewpoints.json  saved viewpoints (folders become walkthroughs), in the model frame: metres, z up, offset removed
// The same folder layout carries GLB files from other programs (src/gltf-import.js): manifest.models lists one or more
// models/<name>.glb, federated into one project, with elements named from the glTF node tree.
// This module talks to that add-in over 127.0.0.1, and turns an export folder into a BIMja render scene, shots and
// render jobs, and optionally an IFC4 file and a Fragments (.frag) model for the web viewer. See docs/NAVISWORKS-BRIDGE.md.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, renameSync } from "node:fs"; import { join, resolve, isAbsolute } from "node:path"; import { homedir } from "node:os"; import { randomUUID } from "node:crypto";
import { openModel, glbMeshes, glbTriangles } from "./glb.js"; import { fileWriter, indexLine, clearHeavy, clearSingle, heavyTriangles, partTriangles, writeScenePart, SCENE_INDEX, PARTS_DIR, PARTS_INDEX, PARTS_FORMAT, SCENE_PARTS_DIR, SCENE_PARTS_FORMAT } from "./heavy.js"; import { sceneToIfc } from "./ifc.js"; import { ifcToFragments, fragmentsAvailable } from "./fragments.js";
import { autoShots } from "../studio/lib/shots.js"; import { gltfToScene, partBox } from "./instances.js";

export const EXPORT_FORMAT = "bimja-navisworks-export";
export const BRIDGE_PORT = 7790;
const PART_ELEMENTS = 60000; // a scene part also breaks at this many elements, so instance-heavy parts stay small
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r4 = (n) => Math.round(n * 1e4) / 1e4;

// ------------------------------------------------------------------ categories -> IFC class, discipline, render role
// Tested against the item's Revit or Navisworks category first, then its class, type and parent names. First match wins.
// `part` is a part material the Blender worker knows (PART_ROLE in blender/cycles_render.py), used by the presentation look.
export const CATEGORY_RULES = [
  [/mullion/i, "IfcMember", "A", "Frame"], [/curtain|glazing|glass/i, "IfcCurtainWall", "A", "Curtain"], [/window|skylight/i, "IfcWindow", "A", "Window"],
  [/door/i, "IfcDoor", "A", "Door"], [/railing|handrail|balustrade|guardrail/i, "IfcRailing", "A", "Rail"], [/stair|landing/i, "IfcStair", "A", "Stair"],
  [/ramp/i, "IfcRamp", "A", null], [/roof|soffit|fascia|gutter/i, "IfcRoof", "A", null], [/ceiling/i, "IfcCovering", "A", null],
  [/column/i, "IfcColumn", "S", null], [/framing|beam|joist|brac|truss|girder/i, "IfcBeam", "S", null], [/foundation|footing|pile|pad/i, "IfcFooting", "S", null],
  [/floor|slab|deck/i, "IfcSlab", "S", null], [/wall|partition/i, "IfcWall", "A", null],
  [/duct|air terminal/i, "IfcDuctSegment", "M", null], [/pipe|plumbing|sprinkler|fitting/i, "IfcPipeSegment", "M", null], [/cable tray|conduit/i, "IfcCableCarrierSegment", "E", null],
  [/lighting|luminaire|light fixture/i, "IfcLightFixture", "E", null], [/furniture|casework|furnishing|seating/i, "IfcFurniture", "A", "Timber"],
  [/topograph|toposolid|terrain|site|planting|tree|hardscape/i, "IfcGeographicElement", "L", null], [/mechanical|electrical|equipment/i, "IfcBuildingElementProxy", "M", null],
];
/** Map what Navisworks says about an item to { ifc_class, discipline, part }. */
export function classify(info = {}) {
  const texts = [info.category, info.class_name, info.type, ...(info.parents || [])].filter((s) => typeof s === "string" && s);
  let hit = { ifc_class: "IfcBuildingElementProxy", discipline: "A", part: null };
  outer: for (const t of texts) for (const [re, ifc_class, discipline, part] of CATEGORY_RULES) if (re.test(t)) { hit = { ifc_class, discipline, part }; break outer; }
  // An item that already says its IFC class (USD from an IFC or Revit source: ifc:class) keeps it; the rules still pick discipline and part.
  const own = typeof info.class_name === "string" && /^Ifc[A-Z][A-Za-z]+$/.test(info.class_name) && info.class_name !== "IfcBuildingElementProxy" ? info.class_name.replace(/StandardCase$/, "") : null;
  return own ? { ...hit, ifc_class: own } : hit;
}
const SOURCE_NAMES = { navisworks: "Navisworks", usd: "OpenUSD", gltf: "glTF" };
/** Display name of the program an export folder came from (manifest source.from). */
export const sourceName = (m) => SOURCE_NAMES[m?.source?.from] || "Navisworks";

// ------------------------------------------------------------------ export folder -> BIMja render scene
/**
 * Read an export folder: { dir, manifest, glb (path of the first model), models: [{ file, key, name, source_file }], viewpoints }.
 * A Navisworks or USD export has one model.glb; a glTF import (src/gltf-import.js) lists its federated models in manifest.models.
 */
export function readExport(dir) {
  dir = resolve(dir); if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`export folder not found: ${dir}`);
  const read = (f) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : null);
  const manifest = read("manifest.json") || { format: EXPORT_FORMAT, version: 1, note: "no manifest.json: assumed metres and no origin offset" };
  if (manifest.format && manifest.format !== EXPORT_FORMAT) fail(`manifest.json format is ${manifest.format}, expected ${EXPORT_FORMAT}`);
  let models;
  if (Array.isArray(manifest.models) && manifest.models.length) models = manifest.models.map((m, i) => {
    const rel = String(m.file || ""); if (!/^models\/[\w.-]+\.(glb|gltf)$/i.test(rel)) fail(`manifest.json models[${i}].file must be models/<name>.glb`);
    const file = join(dir, rel); if (!existsSync(file)) fail(`${rel} listed in manifest.json is missing from ${dir}`);
    return { file, key: String(m.key || m.name || `m${i + 1}`), name: m.name || null, source_file: m.source_file || null }; });
  else { const glb = join(dir, "model.glb"); if (!existsSync(glb)) fail(`no model.glb in ${dir} (export a selection from Navisworks first)`); models = [{ file: glb, key: null, name: null, source_file: null }]; }
  return { dir, manifest, glb: models[0].file, models, viewpoints: read("viewpoints.json")?.viewpoints || [] };
}

// Names exporters give to nodes that only hold a mesh (Unreal's components, Blender's and three's defaults). An element is
// named after the nearest node above it with a real name, so "StaticMeshComponent0" under "Basic Wall: Exterior" is the wall.
const GENERIC_NODE = /^(?:static ?mesh ?component|instanced ?static ?mesh ?component|hierarchical ?instanced ?static ?mesh ?component|scene ?component|default ?scene ?root|root ?component|component|node|mesh|object|primitive|geometry|group|root|scene)?[\s_.:-]*\d*$/i;
export const genericNodeName = (s) => GENERIC_NODE.test(String(s || "").trim());
/**
 * A mesh from a glTF made by another program -> the extras the scene builder reads: id (model key + owning node, + GPU instance),
 * name and type (the owning node's name, which classify() reads), parents (the node tree above it), layer (the model's name).
 * Navisworks and USD exports already carry these in node extras, so their meshes pass through unchanged.
 */
export function gltfElementExtras(me, model) {
  const chain = [...(me.ancestors || []), { node: me.node, name: me.name }]; let owner = chain[chain.length - 1];
  for (let k = chain.length - 1; k >= 0; k--) if (!genericNodeName(chain[k].name)) { owner = chain[k]; break; }
  const parents = chain.slice(0, chain.indexOf(owner)).map((c) => c.name).filter((n) => n && !genericNodeName(n));
  const x = me.extras || {}; const name = !genericNodeName(owner.name) ? owner.name : model.name || "element";
  return { ...x, id: x.id ?? `${model.key}:${owner.node}${me.instance != null ? `.${me.instance}` : ""}`, name: x.name || name, type: x.type || name, parents: x.parents || parents,
    layer: x.layer || model.name || null, source_file: x.source_file || model.source_file || null };
}
/** Every mesh of every model in an export folder, in order, each model opened and closed in turn (glbMeshes options pass through). */
export function* exportMeshes(ex, opts = {}) {
  const gltf = ex.manifest?.source?.from === "gltf";
  for (const model of ex.models) { const g = openModel(model.file);
    try { for (const me of glbMeshes(g, opts)) { if (gltf) me.extras = gltfElementExtras(me, model); yield me; } } finally { g.close(); } }
}
/** Triangles of every model in an export folder (accessor counts only). */
export function exportTriangles(ex) { let t = 0; for (const m of ex.models) { const g = openModel(m.file); try { t += glbTriangles(g); } finally { g.close(); } } return t; }

/** The scene header (everything but the elements) for an export. */
function sceneHeader(m, project) {
  const from = SOURCE_NAMES[m.source?.from] ? m.source.from : "navisworks", label = SOURCE_NAMES[from];
  return { format: "bimja-render-scene", version: 1, project: project || m.document?.title || m.source?.file || `${label} selection`, units: "m", up: "z", levels: [], materials: {},
    source: { from, file: m.source?.file || null, exported: m.exported || null, origin_offset_m: m.origin_offset_m || [0, 0, 0], note: `Presentation geometry exported from ${label}. Not a survey or engineering output.` } };
}
/**
 * Mesh -> element: one element per Navisworks item (node extras.id), one part per mesh. Returns add(mesh, i, byId, elements),
 * which adds the mesh to its element (made when first seen) and returns { el, triangles, isNew, bbox: the part's box }.
 */
function elementMaker(scene, materials) {
  return (me, i, byId, elements, protos) => {
    const x = me.extras || {}; const id = String(x.id ?? `nw${me.node ?? i}`).slice(0, 80);
    let el = byId.get(id), isNew = false;
    if (!el) { const c = classify(x); const mid = `nw-${me.color.slice(1)}${me.opacity < 1 ? `-t${Math.round(me.opacity * 100)}` : ""}`;
      if (materials === "model" && !scene.materials[mid]) scene.materials[mid] = { name: me.material && !/^colour /.test(me.material) ? me.material : `Navisworks colour ${me.color}`, color: me.color, opacity: r4(me.opacity), roughness: 0.7 };
      el = { id, name: String(x.name || me.name || id).slice(0, 200), ifc_class: c.ifc_class, discipline: c.discipline, material: x.material || null,
        render_material: materials === "model" ? mid : null, ...(materials === "model" ? { color: me.color } : {}),
        category: x.category || null, source_layer: x.layer || null, source_file: x.source_file || null,
        ...(x.global_id ? { global_id: String(x.global_id) } : {}), ...(x.storey ? { storey: String(x.storey) } : {}), ...(x.usd_path ? { source_path: String(x.usd_path) } : {}),
        ...(x.properties && typeof x.properties === "object" && Object.keys(x.properties).length ? { properties: x.properties } : {}), parts: [], _part: c.part };
      byId.set(id, el); elements.push(el); isNew = true; }
    const material = materials === "presentation" ? el._part || x.material || null : x.material || el._part || null;
    if (me.proto != null && protos) {
      // A repeated part: its mesh is stored once per scene part (protos) and placed by the node's matrix.
      let isNewProto = false;
      if (!protos[me.proto]) { const p = me.positions, v = new Array(p.length / 3); for (let k = 0; k < v.length; k++) v[k] = [r4(p[k * 3]), r4(-p[k * 3 + 2]), r4(p[k * 3 + 1])];
        const f = []; for (let k = 0; k + 2 < me.indices.length; k += 3) f.push([me.indices[k], me.indices[k + 1], me.indices[k + 2]]); protos[me.proto] = { verts: v, faces: f }; isNewProto = true; }
      const part = { material, proto: me.proto, matrix: gltfToScene(me.matrix) }; el.parts.push(part);
      return { el, triangles: me.triangles, isNew, bbox: partBox(part, protos), cost: (isNewProto ? me.triangles : 0) + 12 };
    }
    const p = me.positions, verts = new Array(p.length / 3); const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let k = 0; k < verts.length; k++) { const v = [r4(p[k * 3]), r4(-p[k * 3 + 2]), r4(p[k * 3 + 1])]; verts[k] = v; for (let c = 0; c < 3; c++) { if (v[c] < bbox[c]) bbox[c] = v[c]; if (v[c] > bbox[c + 3]) bbox[c + 3] = v[c]; } }
    const faces = []; for (let k = 0; k + 2 < me.indices.length; k += 3) faces.push([me.indices[k], me.indices[k + 1], me.indices[k + 2]]);
    el.parts.push({ material, verts, faces });
    return { el, triangles: faces.length, isNew, bbox, cost: faces.length };
  };
}
const grow = (b, p) => { for (let c = 0; c < 3; c++) { if (p[c] < b[c]) b[c] = p[c]; if (p[c + 3] > b[c + 3]) b[c + 3] = p[c + 3]; } };
export function exportWarnings(m, count, bbox) {
  const warnings = [...(m.warnings || [])]; const span = bbox[3] - bbox[0] + bbox[4] - bbox[1];
  // the add-in lists every selected item it could not export (issue #10); say so even when its own warning is missing
  if (m.complete === false && !warnings.some((w) => /omitted|could not be read/.test(String(w))))
    warnings.push(`the export is not complete: ${m.omitted_count || 0} item(s) omitted and ${m.failed_count || 0} could not be read (see "omitted" in manifest.json)`);
  if (!count) warnings.push("the export has no triangle geometry (was anything selected?)");
  else if (span > 20000) warnings.push(`the model spans ${Math.round(span)} m: check units (manifest says ${m.units?.source || "unknown"}, scale ${m.units?.to_metres ?? "?"})`);
  else if (span < 0.05) warnings.push("the model is smaller than 5 cm: check units");
  return warnings;
}

/**
 * GLB meshes -> BIMja render scene (metres, z up). One element per Navisworks item (node extras.id), one part per mesh.
 * materials: "model" keeps the Navisworks colours (transparent ones render as glass);
 *            "presentation" drops them so the Blender worker picks materials from the IFC class (plaster walls, glass windows).
 * Holds the whole scene in memory: importExport uses the streaming heavy path instead for large exports.
 */
export function exportToScene(dir, { materials = "model", project } = {}) {
  if (!["model", "presentation"].includes(materials)) fail("materials must be model or presentation");
  const ex = readExport(dir); const m = ex.manifest;
  const scene = { ...sceneHeader(m, project), elements: [] }; const add = elementMaker(scene, materials);
  const byId = new Map(); let triangles = 0, i = 0; const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const me of exportMeshes(ex)) { const r = add(me, i++, byId, scene.elements); triangles += r.triangles; grow(bbox, r.bbox); }
  for (const el of scene.elements) delete el._part;
  return { scene, triangles, bbox: scene.elements.length ? bbox.map((n) => Math.round(n * 100) / 100) : null, warnings: exportWarnings(m, scene.elements.length, bbox), viewpoints: ex.viewpoints, manifest: m };
}

/**
 * The heavy path (see src/heavy.js): stream model.glb into scene parts (scene-parts/part-NNN.json, indexed by scene.json),
 * scene-index.ndjson and Fragments parts, holding one part's elements in memory at a time. Each scene part holds the same
 * elements as the Fragments part of the same number. Returns the same fields as exportToScene's caller needs, without the
 * scene itself.
 */
export async function streamExport(dir, outDir, { materials = "model", project, fragments = true, onProgress } = {}) {
  if (!["model", "presentation"].includes(materials)) fail("materials must be model or presentation");
  const ex = readExport(dir); const m = ex.manifest; const total = exportTriangles(ex);
  const head = sceneHeader(m, project); const add = elementMaker(head, materials); const withFrag = fragments && await fragmentsAvailable();
  const partsDir = join(outDir, PARTS_DIR), scenePartsDir = join(outDir, SCENE_PARTS_DIR); clearHeavy(outDir); clearSingle(outDir);
  mkdirSync(scenePartsDir, { recursive: true }); if (withFrag) mkdirSync(partsDir, { recursive: true });
  const indexTmp = join(outDir, `${SCENE_INDEX}.part`); const indexOut = fileWriter(indexTmp);
  const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; const parts = [], sceneParts = []; const seen = new Set(); let sceneBytes = 0;
  let triangles = 0, count = 0, split = 0, i = 0, instanced = 0, stored = 0; const newChunk = () => ({ elements: [], byId: new Map(), boxes: new Map(), tris: new Map(), triangles: 0, cost: 0, protos: {} }); let chunk = newChunk(); const t0 = Date.now();
  const flush = async () => {
    if (!chunk.elements.length) return;
    const pb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const el of chunk.elements) { delete el._part; const b = chunk.boxes.get(el); grow(pb, b); indexOut.write(JSON.stringify(indexLine(el, b.map(r4), chunk.tris.get(el))) + "\n"); }
    const sfile = `part-${String(sceneParts.length + 1).padStart(3, "0")}.json`; const protoIds = Object.keys(chunk.protos); const phead = protoIds.length ? { ...head, prototypes: chunk.protos } : head;
    const bytes = writeScenePart(join(scenePartsDir, sfile), phead, chunk.elements); sceneBytes += bytes;
    sceneParts.push({ file: `${SCENE_PARTS_DIR}/${sfile}`, elements: chunk.elements.length, triangles: chunk.triangles, ...(protoIds.length ? { prototypes: protoIds.length, triangles_stored: chunk.cost - 12 * chunk.instances } : {}), bytes, bbox: pb.map(r4) });
    if (withFrag) { const t1 = Date.now(); const ifc = sceneToIfc({ ...phead, elements: chunk.elements }); const frag = await ifcToFragments(Buffer.from(ifc.text));
      const file = `part-${String(parts.length + 1).padStart(3, "0")}.frag`; writeFileSync(join(partsDir, file), frag);
      parts.push({ file, elements: chunk.elements.length, triangles: chunk.triangles, bytes: frag.length, seconds: Math.round((Date.now() - t1) / 100) / 10 }); }
    onProgress?.({ triangles, total, parts: parts.length, seconds: Math.round((Date.now() - t0) / 1000) });
    chunk = newChunk();
  };
  {
    for (const me of exportMeshes(ex, { release: true, instances: true })) {
      const id = String(me.extras?.id ?? `nw${me.node ?? i}`).slice(0, 80);
      // parts break between elements, never inside one; a part's size is what it stores (an instance costs little)
      if ((chunk.cost >= partTriangles() || chunk.elements.length >= PART_ELEMENTS) && !chunk.byId.has(id)) await flush();
      const r = add(me, i++, chunk.byId, chunk.elements, chunk.protos); triangles += r.triangles; chunk.triangles += r.triangles; chunk.cost += r.cost; grow(bbox, r.bbox);
      if (me.proto != null) { instanced++; chunk.instances = (chunk.instances || 0) + 1; } stored += me.proto != null ? r.cost - 12 : r.cost;
      if (r.isNew) { count++; if (seen.has(id)) split++; else seen.add(id); chunk.boxes.set(r.el, [...r.bbox]); chunk.tris.set(r.el, r.triangles); }
      else { grow(chunk.boxes.get(r.el), r.bbox); chunk.tris.set(r.el, chunk.tris.get(r.el) + r.triangles); }
    }
    await flush();
  }
  indexOut.write(JSON.stringify({ _scene: head }) + "\n"); indexOut.close();
  // scene.json: the index of the scene parts, with the scene header (materials of every part), read by Blender and by renderJobs
  const { format, version, elements: _e, ...rest } = head;
  writeFileSync(join(outDir, "scene.json"), JSON.stringify({ format: SCENE_PARTS_FORMAT, version: 1, elements: count, triangles, bbox: count ? bbox.map(r4) : null, parts: sceneParts, ...rest }, null, 1));
  renameSync(indexTmp, join(outDir, SCENE_INDEX));
  const warnings = exportWarnings(m, count, bbox);
  if (split) warnings.push(`${split} Navisworks item(s) appear in more than one part of the export (their meshes were not next to each other in model.glb), so their id repeats across scene parts`);
  let frag = null;
  if (withFrag) { const idx = { format: PARTS_FORMAT, version: 1, elements: count, triangles, bytes: parts.reduce((s, p) => s + p.bytes, 0), parts }; writeFileSync(join(partsDir, PARTS_INDEX), JSON.stringify(idx, null, 1));
    frag = { index: join(partsDir, PARTS_INDEX), parts: parts.length, bytes: idx.bytes }; }
  else if (fragments) warnings.push("no Fragments: run `npm install` to add @thatopen/fragments and web-ifc, then send again");
  return { elements: count, triangles, ...(instanced ? { instances: instanced, triangles_stored: stored } : {}), simplify: m.simplify || null,
    ...(m.complete != null ? { complete: m.complete, omitted_count: m.omitted_count || 0 } : {}), ...(m.primitives ? { primitives: m.primitives } : {}), bbox: count ? bbox.map((n) => Math.round(n * 100) / 100) : null, warnings, viewpoints: ex.viewpoints, scene_bytes: sceneBytes, scene_parts: sceneParts.length, fragments: frag, seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

// ------------------------------------------------------------------ viewpoints -> cameras, shots, jobs
/** Rotate v by unit quaternion q = [x, y, z, w]. */
export function rotate([x, y, z, w], v) { const n = Math.hypot(x, y, z, w) || 1; x /= n; y /= n; z /= n; w /= n;
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])]; }
/**
 * A Navisworks viewpoint -> { pos, target, up, fov }. Navisworks: Rotation3D (A, B, C, D) is a quaternion with D the scalar part,
 * applied to a camera that looks down -Z with +Y up; HeightField is the vertical field of view in radians (perspective).
 */
export function viewpointCamera(vp, { lookDistance = 10 } = {}) {
  const pos = vp.position; if (!Array.isArray(pos) || pos.length !== 3) fail(`viewpoint ${vp.name || "?"}: position [x, y, z] missing`);
  const q = vp.rotation || [0, 0, 0, 1]; const dir = rotate(q, [0, 0, -1]), up = rotate(q, [0, 1, 0]);
  const d = vp.focal_m > 0.5 && vp.focal_m < 2000 ? vp.focal_m : lookDistance;
  const fovDeg = vp.fov_v_deg ?? (vp.height_field_rad != null ? (vp.height_field_rad * 180) / Math.PI : 45);
  return { pos: pos.map(r4), target: pos.map((p, i) => r4(p + dir[i] * d)), up: up.map(r4), fov: Math.round(Math.max(6, Math.min(140, fovDeg)) * 100) / 100, orthographic: vp.projection === "orthographic" };
}
/** The Navisworks rotation (quaternion [A, B, C, D]) of a level camera at pos looking at target: the inverse of viewpointCamera. */
export function lookRotation(pos, target) {
  const f = [0, 1, 2].map((i) => target[i] - pos[i]); const fl = Math.hypot(...f) || 1; f.forEach((v, i) => (f[i] = v / fl));
  let r = [f[1], -f[0], 0]; const rl = Math.hypot(...r); r = rl < 1e-9 ? [1, 0, 0] : r.map((v) => v / rl); const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const m = [[r[0], u[0], -f[0]], [r[1], u[1], -f[1]], [r[2], u[2], -f[2]]]; const t = m[0][0] + m[1][1] + m[2][2]; let q; // columns: camera x, y, z in the model frame
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, s / 4]; }
  else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2; q = [s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s]; }
  else if (m[1][1] > m[2][2]) { const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2; q = [(m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s]; }
  else { const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2; q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4, (m[1][0] - m[0][1]) / s]; }
  return q.map((v) => Math.round(v * 1e6) / 1e6);
}
const shotName = (s, used) => { let n = String(s || "view").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "view"; let k = n, i = 2; while (used.has(k)) k = `${n}-${i++}`; used.add(k); return k; };

/**
 * Saved viewpoints -> shots. Every viewpoint becomes a still; every folder with two or more viewpoints becomes one walkthrough
 * (a path shot through them in order, at walking speed). Orthographic views are skipped (they have no eye position to walk from).
 */
export function viewpointsToShots(viewpoints, { speed = 1.4, minKeySeconds = 2 } = {}) {
  const used = new Set(), stills = [], paths = [], folders = new Map(), skipped = [];
  for (const vp of viewpoints || []) {
    if (vp.projection === "orthographic") { skipped.push(vp.name); continue; }
    const cam = viewpointCamera(vp); stills.push({ kind: "still", name: shotName(vp.name, used), pos: cam.pos, target: cam.target, fov: cam.fov });
    const folder = (vp.path || []).join(" / "); if (folder) { if (!folders.has(folder)) folders.set(folder, []); folders.get(folder).push(cam); }
  }
  for (const [folder, cams] of folders) {
    if (cams.length < 2) continue; let dist = 0; for (let i = 1; i < cams.length; i++) dist += Math.hypot(...[0, 1, 2].map((c) => cams[i].pos[c] - cams[i - 1].pos[c]));
    const duration = Math.round(Math.min(600, Math.max(dist / speed, minKeySeconds * (cams.length - 1), 3)) * 10) / 10;
    paths.push({ kind: "path", name: shotName(`walk-${folder}`, used), duration, ease: "smooth", keys: cams.map((c) => ({ pos: c.pos, target: c.target, fov: c.fov })) });
  }
  return { stills, paths, skipped };
}

/** Render jobs for a converted scene: viewpoint stills and walkthrough videos, or suggested shots when there are no viewpoints. */
export function jobsFor(sceneFile, { stills, paths }, bbox, { look = "daylight", quality = "draft" } = {}) {
  const jobs = {}; const auto = bbox ? autoShots(bbox) : [];
  const s = stills.length ? stills : auto.filter((x) => x.kind === "still"); const p = paths.length ? paths : auto.filter((x) => x.kind === "path" || x.kind === "orbit");
  if (s.length) jobs.stills = { name: "navisworks-stills", scene: sceneFile, look, output: { kind: "stills", width: 1920, height: 1080, quality }, shots: s };
  if (p.length) jobs.walkthrough = { name: "navisworks-walkthrough", scene: sceneFile, look, output: { kind: "video", width: 1280, height: 720, fps: 24, quality }, shots: p };
  const pano = auto.find((x) => x.kind === "panorama"); if (pano) jobs.panorama = { name: "navisworks-panorama", scene: sceneFile, look, output: { kind: "panorama", width: 4096, height: 2048, quality }, shots: [pano] };
  return jobs;
}

/**
 * Export folder -> scene.json, jobs/*.json and (fragments: true) model.ifc + model.frag, all written next to the export
 * unless `out` is given. Returns what was written and anything to check.
 */
export async function importExport(dir, { out, materials = "model", fragments = false, look, quality, heavy } = {}) {
  const outDir = resolve(out || dir); mkdirSync(join(outDir, "jobs"), { recursive: true }); const sceneFile = join(outDir, "scene.json");
  const ex = readExport(dir); const tris = exportTriangles(ex);
  heavy = heavy ?? tris > heavyTriangles();
  let r, result;
  if (heavy) { // large federated models: streamed, Fragments in parts (src/heavy.js)
    r = await streamExport(dir, outDir, { materials, fragments });
    result = { scene: sceneFile, heavy: true, elements: r.elements, triangles: r.triangles, bbox: r.bbox, scene_parts: r.scene_parts, ...(r.instances ? { instances: r.instances, triangles_stored: r.triangles_stored } : {}), ...(r.simplify ? { simplify: r.simplify } : {}), scene_index: join(outDir, SCENE_INDEX), seconds: r.seconds };
    if (r.fragments) result.fragments = r.fragments.index, result.fragment_parts = r.fragments.parts, result.fragment_bytes = r.fragments.bytes;
  } else {
    clearHeavy(outDir); r = exportToScene(dir, { materials }); writeFileSync(sceneFile, JSON.stringify(r.scene));
    result = { scene: sceneFile, elements: r.scene.elements.length, triangles: r.triangles, bbox: r.bbox };
  }
  const shots = viewpointsToShots(r.viewpoints); const jobs = jobsFor(sceneFile, shots, r.bbox, { look, quality }); const jobFiles = {};
  for (const [k, j] of Object.entries(jobs)) { jobFiles[k] = join(outDir, "jobs", `${k}.json`); writeFileSync(jobFiles[k], JSON.stringify(j, null, 1)); }
  Object.assign(result, { viewpoints: r.viewpoints.length, stills: shots.stills.length, walkthroughs: shots.paths.length,
    skipped_orthographic: shots.skipped, jobs: jobFiles, warnings: r.warnings, next: "render_estimate then render_start with one of the job files (bimja-render render <job.json>)" });
  if (fragments && !heavy) {
    const ifc = sceneToIfc(r.scene); result.ifc = join(outDir, "model.ifc"); writeFileSync(result.ifc, ifc.text);
    if (await fragmentsAvailable()) { result.fragments = join(outDir, "model.frag"); writeFileSync(result.fragments, await ifcToFragments(Buffer.from(ifc.text))); }
    else result.warnings.push("model.ifc written, but no model.frag: run `npm install` to add @thatopen/fragments and web-ifc, then import again");
  }
  return result;
}

// ------------------------------------------------------------------ the add-in's local API
// Transport (issue #12, docs/NAVISWORKS-BRIDGE.md "Connection, timeouts and retries"). Every failure carries a code and
// whether trying again can help (retryable):
//   not_connected    no bridge file, or nothing listens at its address: Navisworks is not open (retryable once it is)
//   stale_bridge     the bridge file names a Navisworks process that has ended (crash): start Navisworks again
//   unauthorized     the token was refused: the file is from another Navisworks session
//   timeout          no answer in time: the bridge may still be working (a long export); check, do not repeat a write
//   connection_lost  the connection dropped after the request was sent: it may have arrived; check, do not repeat a write
//   conflict         409: another export runs, the open document changed, or nothing is selected
//   bad_arg          400: the request itself is wrong
//   bridge_error     5xx or any other refusal (503 while Navisworks closes is retryable)
//   cancelled        the export was cancelled (in Navisworks, or with navisworks_cancel_export)
//   export_unknown   after a lost reply, the bridge has no record of the request (Navisworks restarted, or an older add-in)
const RETRYABLE = { not_connected: true, stale_bridge: false, unauthorized: false, timeout: true, connection_lost: true, conflict: false, bad_arg: false, bridge_error: false, cancelled: false, export_unknown: false };
const bridgeFail = (m, code, extra = {}) => { throw Object.assign(new Error(m), { code, retryable: RETRYABLE[code] ?? false, ...extra }); };
/** Is this process still running? Only checked on Windows, where the bridge file's pid is a process on this PC. */
export function pidAlive(pid) {
  if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) return true;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}
/**
 * Where the add-in said it listens: BIMJA_NAVISWORKS_URL/TOKEN, else the file it writes at start (%LOCALAPPDATA%\BIMja\navisworks-bridge.json).
 * Throws stale_bridge when the file names a Navisworks process that has ended (alive(pid) false; tests pass their own).
 */
export function bridgeInfo(env = process.env, { alive = pidAlive } = {}) {
  let info = null;
  if (env.BIMJA_NAVISWORKS_URL) info = { url: env.BIMJA_NAVISWORKS_URL, token: env.BIMJA_NAVISWORKS_TOKEN || "", from: "environment" };
  else { const f = env.BIMJA_NAVISWORKS_BRIDGE_FILE || join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "BIMja", "navisworks-bridge.json");
    if (existsSync(f)) { let j; try { j = JSON.parse(readFileSync(f, "utf8")); } catch { bridgeFail(`the bridge file ${f} is unreadable; restart Navisworks to write it again`, "stale_bridge"); }
      if (j.pid != null && !alive(Number(j.pid))) bridgeFail(`Navisworks closed without removing the bridge file (process ${j.pid} has ended). Start Navisworks again; the add-in writes a new file. ${f}`, "stale_bridge");
      info = { url: j.url, token: j.token, from: f, pid: j.pid ?? null, navisworks: j.navisworks, started: j.started }; } }
  if (!info) return null;
  const u = new URL(info.url); if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.protocol !== "http:") fail(`the Navisworks bridge must be on this PC (http://127.0.0.1); got ${u.origin}`);
  return info;
}
const HOW_TO = "Open Navisworks Manage or Simulate with the BIMja bridge add-in installed (docs/NAVISWORKS-BRIDGE.md). It writes %LOCALAPPDATA%\\BIMja\\navisworks-bridge.json when it starts. From WSL or another folder, set BIMJA_NAVISWORKS_URL and BIMJA_NAVISWORKS_TOKEN.";
const REFUSED = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENOTFOUND", "EADDRNOTAVAIL"]);
/** One call to the add-in's local API. Errors carry code, retryable and (for HTTP refusals) status; see the list above. */
export async function bridgeCall(path, { method = "GET", body, timeoutMs = 15 * 60 * 1000, env, alive } = {}) {
  const info = bridgeInfo(env, alive ? { alive } : undefined); if (!info) bridgeFail(`Navisworks bridge not found. ${HOW_TO}`, "not_connected");
  let res, text;
  try {
    res = await fetch(new URL(path, info.url), { method, headers: { Authorization: `Bearer ${info.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    text = await res.text();
  } catch (e) {
    const cause = e.cause?.code || e.code || e.cause?.name || e.name;
    if (e.name === "TimeoutError" || e.cause?.name === "TimeoutError") bridgeFail(`Navisworks bridge at ${info.url} did not answer ${method} ${path} within ${Math.round(timeoutMs / 1000)} s. It may still be working (a large export takes minutes); check before trying again.`, "timeout");
    if (REFUSED.has(cause)) bridgeFail(`Navisworks bridge at ${info.url} is not listening (${cause}). Is Navisworks open? ${HOW_TO}`, "not_connected");
    bridgeFail(`the connection to the Navisworks bridge dropped during ${method} ${path} (${cause})${method === "GET" ? "" : "; the request may have arrived, so check before trying again"}.`, "connection_lost");
  }
  let j; try { j = JSON.parse(text); } catch { j = { error: text.slice(0, 300) }; }
  if (!res.ok) { const s = res.status, code = s === 400 ? "bad_arg" : s === 401 ? "unauthorized" : s === 409 ? "conflict" : "bridge_error";
    bridgeFail(`Navisworks bridge: ${j.error || s}${s === 401 ? " (the bridge file may be from another Navisworks session; restart Navisworks)" : ""}`, code, { status: s, retryable: s === 503 || RETRYABLE[code] }); }
  return j;
}
/**
 * Heartbeat: is the add-in there, and is Navisworks free? Answers in a few seconds whatever Navisworks is doing:
 * when /api/health does not answer in time, /api/ping (no main thread) tells "busy" from "gone".
 */
export async function navisworksStatus(opts = {}) {
  const t0 = Date.now();
  try { const h = await bridgeCall("/api/health", { timeoutMs: opts.timeoutMs || 5000, ...opts }); return { connected: true, answered_ms: Date.now() - t0, busy: !!h.busy, ...h }; }
  catch (e) {
    if (e.code === "timeout") { try { await bridgeCall("/api/ping", { ...opts, timeoutMs: 3000 }); return { connected: true, busy: true, answered_ms: null, reason: "The add-in answers but Navisworks' main thread is busy (an export, a render or a dialog box). Try again in a moment.", code: "busy" }; } catch { /* gone */ } }
    return { connected: false, code: e.code || "not_connected", retryable: e.retryable ?? true, reason: e.message };
  }
}
/** Ask the add-in to export the current selection, then convert it. out_dir must be an absolute folder on the Navisworks PC. */
/** The add-in's simplify settings (navisworks/src/Core/Simplifier.cs) for an export request, only those given. */
export function simplifyBody({ simplify, min_size_m, detail_m, instances, line_width_m } = {}) {
  if (simplify != null && !["none", "light", "strong", "auto"].includes(simplify)) fail("simplify must be none, light, strong or auto");
  for (const [k, v] of Object.entries({ min_size_m, detail_m })) if (v != null && !(Number(v) >= 0 && Number(v) <= 10)) fail(`${k} must be metres between 0 and 10`);
  if (line_width_m != null && !(Number(line_width_m) >= 0.001 && Number(line_width_m) <= 1)) fail("line_width_m must be metres between 0.001 and 1");
  const b = {}; if (line_width_m != null) b.line_width_m = Number(line_width_m); if (simplify != null) b.simplify = simplify; if (min_size_m != null) b.min_size_m = Number(min_size_m); if (detail_m != null) b.detail_m = Number(detail_m); if (instances != null) b.instances = !!instances; return b;
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** GET /api/export/status: running | done | failed | cancelled for a request id (or the running / last export). */
export const exportStatus = ({ request_id } = {}, opts = {}) => bridgeCall(`/api/export/status${request_id ? `?request_id=${encodeURIComponent(request_id)}` : ""}`, { timeoutMs: 15000, ...opts });
/** POST /api/export/cancel: the running export stops at its next item; the previous send in the folder stays. */
export const cancelExport = ({ request_id } = {}, opts = {}) => { if (!request_id) fail("request_id is required (navisworks_export_status gives the running one)"); return bridgeCall("/api/export/cancel", { method: "POST", body: { request_id }, timeoutMs: 15000, ...opts }); };
/** A job record from the bridge -> the export result, or the right error. */
function settled(j, request_id) {
  if (j.state === "done") return { ...(j.result || {}), request_id, state: "done" };
  if (j.state === "cancelled") bridgeFail(`the Navisworks export ${request_id} was cancelled${j.error ? `: ${j.error}` : ""}`, "cancelled", { request_id });
  bridgeFail(`the Navisworks export ${request_id} failed: ${j.error || "no reason given"}`, "bridge_error", { request_id });
}
/**
 * After a timeout or a dropped connection: ask what happened to this request id until it ends. Never sends the export again.
 * Navisworks busy (status times out) is waited out; Navisworks gone, or no record of the request, is an error to report.
 */
async function reconcileExport(request_id, { pollMs = 2000, reconcileMs = 2 * 60 * 60 * 1000, ...opts } = {}) {
  const until = Date.now() + reconcileMs; let polls = 0;
  for (;;) {
    let j; polls++;
    try { j = await exportStatus({ request_id }, opts); }
    catch (e) {
      if (e.status === 404) bridgeFail(`the Navisworks bridge has no record of export ${request_id} (Navisworks restarted, or the add-in is older than this client). Check Navisworks before exporting again.`, "export_unknown", { request_id });
      if (e.code === "not_connected" || e.code === "stale_bridge") bridgeFail(`Navisworks went away while export ${request_id} was running (${e.message}). Start Navisworks and export again.`, e.code, { request_id });
      if (e.code !== "timeout" && e.code !== "connection_lost" && !(e.status === 503)) throw e;
    }
    if (j && j.state && j.state !== "running") return { ...settled(j, request_id), reconciled: true, status_checks: polls };
    if (Date.now() + pollMs > until) bridgeFail(`export ${request_id} is still running after ${Math.round(reconcileMs / 60000)} min; check Navisworks, or cancel it with navisworks_cancel_export`, "timeout", { request_id });
    await sleep(pollMs);
  }
}
/**
 * POST /api/export, safely: a request id (made here unless given), the open document's id from a fresh /api/health as
 * expect_document (a 409 if another file is open by then), and on a timeout or dropped connection a status check, never a
 * second POST. Options: timeoutMs (the POST), pollMs and reconcileMs (the status checks), env.
 */
export async function bridgeExport(body = {}, { timeoutMs = 15 * 60 * 1000, pollMs, reconcileMs, ...opts } = {}) {
  const request_id = body.request_id || randomUUID(); let expect = body.expect_document;
  if (expect === undefined) {
    let h; try { h = await bridgeCall("/api/health", { ...opts, timeoutMs: 15000 }); }
    catch (e) { if (["not_connected", "stale_bridge", "unauthorized"].includes(e.code)) throw e; }
    if (h?.export_running) bridgeFail(`an export is already running in Navisworks (request_id ${h.export_running}); wait for it (navisworks_export_status) or cancel it (navisworks_cancel_export)`, "conflict", { running: h.export_running });
    expect = h?.document_id ?? undefined; // older add-ins do not send one
  }
  let r;
  try { r = await bridgeCall("/api/export", { method: "POST", body: { ...body, request_id, ...(expect ? { expect_document: expect } : {}) }, timeoutMs, ...opts }); }
  catch (e) { if (e.code !== "timeout" && e.code !== "connection_lost") throw Object.assign(e, { request_id }); return reconcileExport(request_id, { pollMs, reconcileMs, ...opts }); }
  if (r.repeated) return r.state === "running" ? reconcileExport(request_id, { pollMs, reconcileMs, ...opts }) : settled(r, request_id);
  return { ...r, request_id };
}
export async function exportSelection({ name, out_dir, include_hidden = false, properties = "basic", convert = true, materials, fragments = false, request_id, ...simp } = {}, opts) {
  if (out_dir && !isAbsolute(out_dir)) fail("out_dir must be an absolute folder on the PC running Navisworks");
  const r = await bridgeExport({ name, out_dir, include_hidden, properties, ...simplifyBody(simp), ...(request_id ? { request_id } : {}) }, opts);
  if (!convert || !r.dir || !existsSync(r.dir)) return { export: r, note: convert ? "The export folder is not visible from here; run navisworks_import on the PC that has it." : undefined };
  return { export: r, import: await importExport(r.dir, { materials, fragments }) };
}

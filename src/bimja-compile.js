// Existing work -> .bimja, so everything already exported can open in the local rendering studio:
//  - an export folder (the Navisworks add-in's model.glb, an OpenUSD conversion, or GLBs from Unreal after a Datasmith import),
//  - GLB / glTF files directly (federated into one .bimja, or one .bimja each with --batch),
//  - a render scene (scene.json, as an IFC import writes) or a viz project folder (its source export when it has one).
// The Navisworks add-in writes .bimja itself (navisworks/src/Core/BimjaWriter.cs); this is for everything else.
import { existsSync, statSync, readFileSync, mkdtempSync, rmSync } from "node:fs"; import { join, resolve, basename } from "node:path"; import { tmpdir } from "node:os";
import { BimjaWriter, isBimja } from "./bimja.js"; import { readExport, exportMeshes, classify, sourceName } from "./navisworks.js"; import { gltfToExport, isGltf } from "./gltf-import.js";
import { gltfToScene } from "./instances.js";
const fail = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };
const isExportDir = (d) => existsSync(join(d, "model.glb")) || existsSync(join(d, "manifest.json"));

/** Element record and properties from a mesh's node extras (what the add-in, USD and glTF imports write). */
export function elementFrom(x = {}, fallbackName = "element") {
  const c = classify(x);
  return { id: String(x.id ?? fallbackName).slice(0, 120), name: String(x.name || fallbackName).slice(0, 200), class: x.class_name || c.ifc_class, ifc_class: c.ifc_class, discipline: c.discipline,
    category: x.category || null, type: x.type || null, layer: x.layer || null, material: x.material || null, source: x.source_file || null, path: Array.isArray(x.parents) ? x.parents.slice(0, 8) : [],
    ...(x.global_id ? { global_id: String(x.global_id) } : {}), ...(x.storey ? { storey: String(x.storey) } : {}), properties: x.properties && typeof x.properties === "object" ? x.properties : null };
}

/** An export folder -> .bimja. Repeated parts stay instances; meshes placed once are stored relative to their corner (and identical ones shared). */
export function compileExport(dir, out, { batch, ...opts } = {}) {
  const ex = readExport(dir); const m = ex.manifest;
  const w = new BimjaWriter({ generator: "BIMja Render compiler", document: m.document || null, source: { from: m.source?.from || "navisworks", file: m.source?.file || null, program: sourceName(m), navisworks: m.source?.navisworks || null },
    origin_offset_m: m.origin_offset_m || [0, 0, 0], batch: { name: m.document?.title || basename(resolve(dir)), ...batch }, simplify: m.simplify || null, warnings: m.warnings || [] });
  const byId = new Map(), protoOf = new Map(); let meshes = 0;
  for (const me of exportMeshes(ex, { instances: true })) {
    const x = me.extras || {}; const id = String(x.id ?? `${me.node}`); let e = byId.get(id);
    if (e === undefined) { e = w.element(elementFrom({ ...x, id }, me.name)); byId.set(id, e); }
    const mat = w.material({ name: me.material && !/^colour /.test(me.material) ? me.material : null, color: me.color, opacity: me.opacity, roughness: me.roughness ?? 0.8, metalness: me.metalness ?? 0 });
    if (me.proto != null) { // glTF frame (+Y up) -> model frame (+Z up): (x, y, z) -> (x, -z, y)
      let p = protoOf.get(me.proto); if (p === undefined) { const g = me.positions, P = new Float32Array(g.length); for (let k = 0; k < g.length; k += 3) { P[k] = g[k]; P[k + 1] = -g[k + 2]; P[k + 2] = g[k + 1]; } p = w.prototype(P, me.indices); protoOf.set(me.proto, p); }
      w.instance(e, p, mat, gltfToScene(me.matrix));
    } else { const g = me.positions, P = new Float32Array(g.length); for (let k = 0; k < g.length; k += 3) { P[k] = g[k]; P[k + 1] = -g[k + 2]; P[k + 2] = g[k + 1]; } w.addMesh(e, P, me.indices, mat); }
    meshes++;
  }
  for (const v of ex.viewpoints) w.viewpoint(v);
  if (!meshes) fail(`${dir}: no triangle meshes to write`);
  return w.save(out, opts);
}

/** A render scene (scene.json or the object) -> .bimja. Polygons are split into triangles; prototypes stay instances. */
export function compileScene(scene, out, { batch, ...opts } = {}) {
  if (typeof scene === "string") scene = JSON.parse(readFileSync(scene, "utf8"));
  if (scene.format !== "bimja-render-scene") fail("not a BIMja render scene (format bimja-render-scene)");
  const w = new BimjaWriter({ generator: "BIMja Render compiler", document: { title: scene.project?.name || scene.project || "model" }, source: { from: scene.source?.from || "scene", file: scene.source?.file || null },
    origin_offset_m: scene.source?.origin_offset_m || [0, 0, 0], batch: { name: scene.project?.name || scene.project || "model", ...batch } });
  const tri = (faces) => { const I = []; for (const f of faces) for (let k = 1; k + 1 < f.length; k++) I.push(f[0], f[k], f[k + 1]); return I; };
  const protos = new Map(); const smat = scene.materials || {};
  for (const el of scene.elements || []) {
    const e = w.element({ id: String(el.id), name: el.name || String(el.id), class: el.ifc_class || null, ifc_class: el.ifc_class || null, discipline: el.discipline || null, category: el.category || null, layer: el.source_layer || el.layer || null,
      material: el.material || null, source: el.source_file || null, path: [], ...(el.storey ? { storey: el.storey } : {}), ...(el.global_id ? { global_id: el.global_id } : {}), properties: el.properties || null });
    for (const part of el.parts || []) {
      const sm = smat[el.render_material] || {}; const mat = w.material({ name: part.material || el.material || null, color: sm.color || el.color || "#bfbfbf", opacity: sm.opacity ?? 1, roughness: sm.roughness ?? 0.8 });
      if (part.proto != null) { let p = protos.get(part.proto); const pr = scene.prototypes?.[part.proto]; if (!pr) continue;
        if (p === undefined) { p = w.prototype(Float32Array.from(pr.verts.flat()), tri(pr.faces)); protos.set(part.proto, p); } w.instance(e, p, mat, part.matrix); }
      else if (part.verts?.length && part.faces?.length) w.addMesh(e, Float32Array.from(part.verts.flat()), tri(part.faces), mat);
    }
  }
  return w.save(out, opts);
}

/**
 * Compile anything this repo can read into .bimja. inputs: one or more of an export folder, a viz project folder, scene.json, .glb/.gltf files.
 * Several GLBs federate into one file (or, with batch_each, one file per GLB named after it, all in one batch set).
 */
export function compileBimja(inputs, out, { batch_each = false, batch, ...opts } = {}) {
  inputs = (Array.isArray(inputs) ? inputs : [inputs]).filter(Boolean).map((f) => resolve(String(f))); if (!inputs.length) fail("an input is required");
  out = resolve(out || fail("an output .bimja path is required")); if (!isBimja(out) && !batch_each) fail("the output must end in .bimja");
  for (const f of inputs) { if (isBimja(f)) fail(`${basename(f)} is already a .bimja file`); if (!existsSync(f)) fail(`not found: ${f}`); }
  const glbs = inputs.filter(isGltf);
  if (glbs.length && glbs.length !== inputs.length) fail("give either GLB files or one folder / scene, not both");
  if (glbs.length) {
    const set = batch?.set || `set-${Date.now().toString(36)}`;
    const one = (files, file, b) => { const tmp = mkdtempSync(join(tmpdir(), "bimja-glb-")); try { gltfToExport(files, tmp, { name: b.name }); return compileExport(tmp, file, { ...opts, batch: b }); } finally { rmSync(tmp, { recursive: true, force: true }); } };
    if (!batch_each) return { files: [one(glbs, out, { name: basename(out, ".bimja"), ...batch, set })] };
    return { files: glbs.map((g, k) => one([g], join(out, `${basename(g).replace(/\.(glb|gltf)$/i, "")}.bimja`), { set, index: k + 1, count: glbs.length, name: basename(g).replace(/\.(glb|gltf)$/i, ""), key: basename(g) })) };
  }
  if (inputs.length !== 1) fail("one folder or scene at a time (several GLB files can be combined)");
  const f = inputs[0];
  if (statSync(f).isFile()) return { files: [compileScene(f, out, { ...opts, batch })] };
  if (isExportDir(f)) return { files: [compileExport(f, out, { ...opts, batch })] };
  if (isExportDir(join(f, "source"))) return { files: [compileExport(join(f, "source"), out, { ...opts, batch })] };
  if (existsSync(join(f, "scene.json"))) { const s = JSON.parse(readFileSync(join(f, "scene.json"), "utf8")); if (Array.isArray(s.elements) && s.elements.length) return { files: [compileScene(s, out, { ...opts, batch })] };
    fail(`${f} is a heavy project without its source export; compile its source export folder (or the GLB files) instead`); }
  return fail(`${f}: not an export folder, viz project or scene.json`);
}

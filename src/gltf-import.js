// glTF / GLB from other programs into BIMja Render projects. This is the route for work that already exists as GLB:
//   Navisworks -> Datasmith (.udatasmith) -> Unreal Engine (Datasmith import) -> File > Export -> glTF (.glb) -> here
// and also GLB from Twinmotion, Blender, Revit exporters or gltf-transform. See docs/GLB-ROUTE.md.
//
// A GLB (or a .gltf with its buffer files) is copied into the project's export folder as models/<name>.glb and listed in
// manifest.json, in the same layout as the Navisworks add-in's export (src/navisworks.js), so everything after that is the
// existing pipeline: scene parts and instances for heavy models, IFC + Fragments parts for the web viewer, Blender scenes,
// automatic cameras. Several GLBs (architecture, structure, services ...) can be federated into one project.
//
// What a GLB from Unreal carries, and what it does not:
//   kept   geometry, each actor as one element named after it (component nodes are named after their actor), the actor
//          tree above it (so a Datasmith import that kept the Navisworks selection tree keeps it here), repeated static
//          meshes and GPU instances as instances, base colours, CineCameras as viewpoints.
//   lost   Navisworks properties (Datasmith keeps them as Unreal metadata, which the glTF exporter does not write), textures
//          (colours come from base colour factors; grey or textured models get materials by component instead).
//   merged meshes: if the Datasmith export merged items (its Merge setting), one mesh holds many items and they can no
//          longer be picked one by one. inspectGltf says so (merged_hint).
import { copyFileSync, existsSync, mkdirSync, openSync, writeSync, readSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep, isAbsolute } from "node:path";
import { openModel, unsupportedExtensions, instanceCount, mat4mul, bigJsonBuffer, parseBigJson, COMPRESSION } from "./glb.js";
import { EXPORT_FORMAT, genericNodeName } from "./navisworks.js";

export const GLTF_EXT = /\.(glb|gltf)$/i;
export const isGltf = (f) => GLTF_EXT.test(String(f || ""));
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const keyOf = (f) => basename(String(f)).replace(GLTF_EXT, "").replace(/[^\w.-]+/g, "-").replace(/^[^\w]+|[^\w]+$/g, "").slice(0, 60) || "model";

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function local(n) {
  if (n.matrix) return n.matrix; const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], [tx, ty, tz] = n.translation || [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0, 2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
}
/** Walk the default scene's node tree: f(node, index, worldMatrix, ancestors). */
function walk(json, f) {
  const nodes = json.nodes || []; const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? nodes.map((_, i) => i).filter((i) => !nodes.some((n) => n.children?.includes(i)));
  const visit = (i, parent, depth, anc) => { if (depth > 256) fail("glTF node tree too deep"); const n = nodes[i]; if (!n) return; const m = mat4mul(parent, local(n)); f(n, i, m, anc);
    for (const c of n.children || []) visit(c, m, depth + 1, [...anc, { node: i, name: n.name || "" }]); };
  for (const r of roots) visit(r, IDENTITY, 0, []);
}
const toHex = (c) => "#" + [0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(1, c?.[i] ?? 0.8)) * 255).toString(16).padStart(2, "0")).join("");

/**
 * What a glTF / GLB holds and whether BIMja Render can use it, from its JSON alone (no mesh data is read):
 * generator, nodes, elements (named mesh owners, GPU instances counted), triangles (as drawn) and triangles_stored, instancing,
 * extensions, unsupported (with the fix), materials, textured_materials, colours_authored, cameras, merged_hint, verdict lines.
 */
export function inspectGltf(file) {
  file = resolve(file || fail("a .glb or .gltf file is required")); if (!isGltf(file)) fail(`${file} is not a .glb or .gltf file`);
  if (!existsSync(file)) fail(`file not found: ${file}`);
  let g; try { g = openModel(file); } catch (e) { if (!/needs the|buffer/.test(e.message)) throw e; return inspectJson(file, readJsonOnly(file)); }
  try { return inspectJson(file, g.json); } finally { g.close(); }
}
// Buffer files a .gltf (or GLB) points to: each must be a file next to the model, never above it or on the web.
function bufferProblems(file, json) {
  const base = dirname(file), out = [];
  for (const [k, b] of (json.buffers || []).entries()) { const uri = b?.uri; if (!uri || /^data:/.test(uri)) continue; let rel; try { rel = decodeURIComponent(uri); } catch { rel = uri; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(rel) || isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) out.push({ extension: `buffer ${k}`, reason: `${uri} must be a file next to the model (no folders above it, no web links)` });
    else if (!existsSync(resolve(base, rel))) out.push({ extension: `buffer ${k}`, reason: `buffer file not found next to the model: ${rel}` }); }
  return out;
}
// The JSON of a file whose required extensions stop openModel, so inspect can still say what it is and what to change.
function readJsonOnly(file) {
  const b = readFileSync(file); if (/\.gltf$/i.test(file)) return parseBigJson(b);
  if (b.length < 20 || b.readUInt32LE(0) !== 0x46546c67) fail("not a binary glTF (.glb) file"); const len = b.readUInt32LE(12); return parseBigJson(b.subarray(20, 20 + len));
}
function inspectJson(file, json) {
  const meshTris = (json.meshes || []).map((m) => (m.primitives || []).reduce((t, p) => { if ((p.mode ?? 4) !== 4 || p.attributes?.POSITION == null) return t;
    const a = json.accessors?.[p.indices ?? p.attributes.POSITION]; return t + Math.floor((a?.count || 0) / 3); }, 0));
  let triangles = 0, meshNodes = 0, gpuNodes = 0, gpuInstances = 0, named = 0, elements = 0; const owners = new Set(); const uses = new Map(); const cameras = []; let largest = 0;
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  walk(json, (n, i, m, anc) => {
    if (n.camera != null && json.cameras?.[n.camera]?.type === "perspective") cameras.push(n.name || `camera ${cameras.length + 1}`);
    if (n.mesh == null) return; const k = instanceCount(json, n); meshNodes++; if (n.extensions?.EXT_mesh_gpu_instancing) { gpuNodes++; gpuInstances += k; }
    const t = meshTris[n.mesh] || 0; triangles += t * k; largest = Math.max(largest, t); uses.set(n.mesh, (uses.get(n.mesh) || 0) + k);
    const chain = [...anc, { node: i, name: n.name }]; const owner = [...chain].reverse().find((c) => !genericNodeName(c.name));
    if (owner) named++; const id = owner ? owner.node : i; if (k > 1) elements += k; else if (!owners.has(id)) { owners.add(id); elements++; }
    for (const p of json.meshes[n.mesh]?.primitives || []) { const a = json.accessors?.[p.attributes?.POSITION]; if (!a?.min || !a?.max || a.normalized) continue; // quantised boxes are in local units
      for (let c = 0; c < 8; c++) { const v = [c & 1 ? a.max[0] : a.min[0], c & 2 ? a.max[1] : a.min[1], c & 4 ? a.max[2] : a.min[2]];
        const w = [0, 1, 2].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r]); for (let r = 0; r < 3; r++) { bounds[r] = Math.min(bounds[r], w[r]); bounds[r + 3] = Math.max(bounds[r + 3], w[r]); } } }
  });
  let stored = 0; for (const [mi] of uses) stored += meshTris[mi] || 0;
  const mats = json.materials || []; const textured = mats.filter((m) => m?.pbrMetallicRoughness?.baseColorTexture || m?.extras?.bimja_textured).length;
  const colours = new Set(mats.filter((m) => !(m?.pbrMetallicRoughness?.baseColorTexture || m?.extras?.bimja_textured)).map((m) => toHex(m?.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1])).filter((c) => c !== "#ffffff" && c !== "#cccccc"));
  const unsupported = [...unsupportedExtensions(json), ...bufferProblems(file, json)]; const gen = String(json.asset?.generator || "");
  // merged: a few huge meshes hold most of the triangles (a Datasmith export with a low Merge level, or "merge all" in an exporter)
  const merged = triangles > 200000 && (owners.size + gpuInstances < 40 || largest > triangles * 0.25);
  const bbox = bounds[0] <= bounds[3] ? bounds.map((v) => Math.round(v * 100) / 100) : null; // glTF frame: metres, y up
  const far = bbox && Math.max(...bbox.map(Math.abs)) > 50000;
  const verdict = [];
  if (unsupported.length) verdict.push(`Cannot read it yet: ${unsupported.map((u) => `${u.extension} (${u.reason})`).join("; ")}.`);
  else verdict.push(`Readable: ${elements.toLocaleString("en-US")} elements, ${triangles.toLocaleString("en-US")} triangles drawn (${stored.toLocaleString("en-US")} stored).`);
  if (merged) verdict.push("Most triangles sit in a few large meshes, so items were merged before export and cannot be picked one by one. For per-item selection, export Datasmith from Navisworks with a deeper Merge level (or use the BIMja add-in's Send scene).");
  if (meshNodes && named / meshNodes < 0.5) verdict.push("Most meshes have no name of their own or above them, so elements will be called after the file. Keep actor names when exporting from Unreal.");
  if (textured) verdict.push(`${textured} material(s) take their colour from a texture, which this route leaves out: those surfaces get materials by component.`);
  if (far) verdict.push("The model sits more than 50 km from the origin: set an Origin near the site in the Datasmith export (or move the scene in Unreal) so geometry keeps its precision.");
  if (triangles > 50_000_000 && stored > triangles * 0.6) verdict.push("Very heavy with little repetition: split the export by discipline or zone (several GLBs federate into one project) and keep each GLB under 2 GB.");
  return { file, format: /\.gltf$/i.test(file) ? "gltf" : "glb", bytes: statSync(file).size, generator: gen || null, from_unreal: /unreal/i.test(gen), nodes: (json.nodes || []).length, mesh_nodes: meshNodes,
    elements, triangles, triangles_stored: stored, instanced_meshes: [...uses.values()].filter((k) => k > 1).length, gpu_instancing: gpuNodes ? { nodes: gpuNodes, instances: gpuInstances } : null,
    extensions_used: json.extensionsUsed || [], extensions_required: json.extensionsRequired || [], unsupported, readable: !unsupported.length,
    materials: mats.length, textured_materials: textured, colours_authored: colours.size >= 2, cameras, merged_hint: merged, bbox_gltf_m: bbox, verdict };
}

// --------------------------------------------------------------- .gltf + buffer files -> one .glb (streamed, textures left out)
/** Write a .gltf and its buffers (files next to it or data: URIs) as one GLB. Images and textures are dropped (not used here). */
export function gltfToGlb(src, out) {
  src = resolve(src); const json = parseBigJson(readFileSync(src)); const base = dirname(src);
  const bad = unsupportedExtensions(json); if (bad.length) fail(`${basename(src)} needs ${bad[0].extension}: ${bad[0].reason}`);
  const sources = (json.buffers || []).map((b, k) => {
    const uri = b.uri || fail(`buffer ${k} has no uri`); const m = /^data:[^;,]*(;base64)?,(.*)$/s.exec(uri);
    if (m) return { mem: m[1] ? Buffer.from(m[2], "base64") : Buffer.from(decodeURIComponent(m[2]), "latin1") };
    let rel; try { rel = decodeURIComponent(uri); } catch { rel = uri; }
    if (/^[a-z][a-z0-9+.-]*:/i.test(rel) || isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) fail(`buffer ${k}: ${uri} must be a file next to the .gltf`);
    const f = resolve(base, rel); if (!f.startsWith(resolve(base) + sep) || !existsSync(f)) fail(`buffer file not found next to the .gltf: ${rel}`); return { file: f, size: statSync(f).size };
  });
  const offsets = []; let total = 0; for (const s of sources) { offsets.push(total); total += Math.ceil((s.mem ? s.mem.length : s.size) / 4) * 4; }
  for (const v of json.bufferViews || []) { v.byteOffset = (v.byteOffset || 0) + offsets[v.buffer ?? 0]; v.buffer = 0; }
  json.buffers = total ? [{ byteLength: total }] : [];
  for (const m of json.materials || []) { const p = m.pbrMetallicRoughness; if (p?.baseColorTexture) { m.extras = { ...(m.extras || {}), bimja_textured: true }; delete p.baseColorTexture; }
    if (p) delete p.metallicRoughnessTexture; delete m.normalTexture; delete m.occlusionTexture; delete m.emissiveTexture; delete m.extensions; }
  delete json.images; delete json.textures; delete json.samplers;
  let js = bigJsonBuffer(json); if (js.length % 4) js = Buffer.concat([js, Buffer.alloc(4 - (js.length % 4), 0x20)]);
  if (12 + 8 + js.length + (total ? 8 + total : 0) > 0xffffffff) fail("the model is over 4 GB, more than one GLB can hold: export it in parts");
  const fd = openSync(out, "w"); const w = (b) => writeSync(fd, b);
  try {
    const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + (total ? 8 + total : 0), 8); w(head);
    const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; }; w(ch(js.length, 0x4e4f534a)); w(js);
    if (total) { w(ch(total, 0x004e4942)); const buf = Buffer.allocUnsafe(1 << 24);
      for (const s of sources) { let len;
        if (s.mem) { w(s.mem); len = s.mem.length; }
        else { const sfd = openSync(s.file, "r"); try { let at = 0; for (;;) { const n = readSync(sfd, buf, 0, buf.length, at); if (!n) break; w(n === buf.length ? buf : buf.subarray(0, n)); at += n; } len = at; } finally { closeSync(sfd); } }
        const pad = (4 - (len % 4)) % 4; if (pad) w(Buffer.alloc(pad)); } }
  } finally { closeSync(fd); }
  return out;
}

// --------------------------------------------------------------- cameras -> viewpoints (the add-in's viewpoints.json format)
// viewpoints.json is in the model frame (metres, z up), with the Navisworks camera convention: quaternion [x, y, z, w] turning a
// camera that looks down -Z with +Y up. A glTF camera uses the same local convention in the glTF frame (y up), and the model
// frame is glTF (x, -z, y), so the model-frame rotation is C . R with C = that axis change.
function quatOf(r) { // r: 3x3 rows
  const t = r[0][0] + r[1][1] + r[2][2]; let q;
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, s / 4]; }
  else if (r[0][0] > r[1][1] && r[0][0] > r[2][2]) { const s = Math.sqrt(1 + r[0][0] - r[1][1] - r[2][2]) * 2; q = [s / 4, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s]; }
  else if (r[1][1] > r[2][2]) { const s = Math.sqrt(1 + r[1][1] - r[0][0] - r[2][2]) * 2; q = [(r[0][1] + r[1][0]) / s, s / 4, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s]; }
  else { const s = Math.sqrt(1 + r[2][2] - r[0][0] - r[1][1]) * 2; q = [(r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, s / 4, (r[1][0] - r[0][1]) / s]; }
  const l = Math.hypot(...q) || 1; return q.map((v) => Math.round((v / l) * 1e6) / 1e6);
}
/** Perspective cameras of a glTF -> [{ name, path, position, rotation, fov_v_deg, projection }] in the model frame. */
export function gltfViewpoints(json, folder) {
  const out = [];
  walk(json, (n, i, m) => {
    const cam = n.camera != null ? json.cameras?.[n.camera] : null; if (!cam || cam.type !== "perspective") return;
    const col = (c) => { const v = [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]]; const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
    const [cx, cy, cz] = [col(0), col(1), col(2)]; const toModel = (v) => [v[0], -v[2], v[1]];
    const [ax, ay, az] = [toModel(cx), toModel(cy), toModel(cz)]; // camera axes in the model frame
    const rows = [[ax[0], ay[0], az[0]], [ax[1], ay[1], az[1]], [ax[2], ay[2], az[2]]];
    const p = toModel([m[12], m[13], m[14]]);
    out.push({ name: n.name || `Camera ${out.length + 1}`, path: folder ? [folder] : [], position: p.map(r4), rotation: quatOf(rows), fov_v_deg: Math.round(((cam.perspective?.yfov ?? 0.8) * 180) / Math.PI * 100) / 100, projection: "perspective" });
  });
  return out;
}

// --------------------------------------------------------------- GLB files -> export folder
/**
 * Put one or more GLB / glTF files into an export folder (outDir/models/<name>.glb + manifest.json + viewpoints.json).
 * opts: { add: keep the models already there and add these (same name replaces), move: rename the files in instead of copying
 *         (uploads), name: project name for the manifest, keys: names to use instead of the file names }.
 * Returns { models: [...per model inspect summary], triangles, elements, viewpoints, colours_authored, warnings }.
 */
export function gltfToExport(files, outDir, { add = false, move = false, name, keys } = {}) {
  files = (Array.isArray(files) ? files : [files]).filter(Boolean).map((f) => resolve(f)); if (!files.length) fail("at least one .glb or .gltf file is required");
  for (const f of files) { if (!isGltf(f)) fail(`${f} is not a .glb or .gltf file`); if (!existsSync(f) || !statSync(f).isFile()) fail(`file not found: ${f}`); }
  outDir = resolve(outDir || fail("an output folder is required")); const modelsDir = join(outDir, "models");
  const manPath = join(outDir, "manifest.json"); const old = existsSync(manPath) ? JSON.parse(readFileSync(manPath, "utf8")) : null;
  if (add && old && old.source?.from !== "gltf") fail("adding a GLB works on projects made from GLB files; this project came from " + (old.source?.from || "Navisworks") + " (import without add to replace it)");
  let models = add && old?.models ? [...old.models] : [];
  if (!add) { rmSync(modelsDir, { recursive: true, force: true }); for (const f of ["model.glb", "manifest.json", "viewpoints.json"]) rmSync(join(outDir, f), { force: true }); }
  mkdirSync(modelsDir, { recursive: true });
  const warnings = []; const done = [];
  files.forEach((f, k) => {
    const info = inspectGltf(f); if (!info.readable) fail(`${basename(f)}: ${info.verdict[0]}`);
    let key = keyOf(keys?.[k] || f); const taken = new Set(models.map((m) => m.key).concat(done.map((d) => d.key))); if (done.some((d) => d.key === key)) { let n = 2; while (taken.has(`${key}-${n}`)) n++; key = `${key}-${n}`; }
    const target = join(modelsDir, `${key}.glb`); rmSync(target, { force: true });
    if (/\.gltf$/i.test(f)) gltfToGlb(f, target); else if (move) { try { renameSync(f, target); } catch { copyFileSync(f, target); rmSync(f, { force: true }); } } else copyFileSync(f, target);
    const entry = { key, name: key, file: `models/${key}.glb`, source_file: basename(f), generator: info.generator, elements: info.elements, triangles: info.triangles, triangles_stored: info.triangles_stored,
      colours_authored: info.colours_authored, textured_materials: info.textured_materials, merged_hint: info.merged_hint, cameras: info.cameras.length };
    models = models.filter((m) => m.key !== key); done.push(entry);
    for (const v of info.verdict.slice(1)) warnings.push(`${key}: ${v}`);
  });
  models = [...models, ...done];
  // viewpoints: every model's perspective cameras, in a folder named after the model (two or more cameras in a folder become a walkthrough)
  const viewpoints = []; for (const m of models) { const g = openModel(join(outDir, m.file)); try { viewpoints.push(...gltfViewpoints(g.json, m.key)); } finally { g.close(); } }
  const sum = (k) => models.reduce((s, m) => s + (m[k] || 0), 0); const colours = models.some((m) => m.colours_authored);
  const manifest = { format: EXPORT_FORMAT, version: 1, source: { from: "gltf", file: models.map((m) => m.source_file).join(", "), generator: [...new Set(models.map((m) => m.generator).filter(Boolean))].join(", ") || null },
    document: { title: name || old?.document?.title || models[0].key }, exported: new Date().toISOString(), units: { source: "metres (glTF)", to_metres: 1 }, origin_offset_m: [0, 0, 0],
    frame: "models/*.glb are glTF (+Y up, metres). viewpoints.json uses the model frame (+Z up, metres): model = glTF (x, -z, y).",
    models, counts: { models: models.length, elements: sum("elements"), triangles: sum("triangles"), triangles_stored: sum("triangles_stored"), viewpoints: viewpoints.length },
    colours_authored: colours, warnings };
  writeFileSync(manPath, JSON.stringify(manifest, null, 1)); writeFileSync(join(outDir, "viewpoints.json"), JSON.stringify({ format: "bimja-navisworks-viewpoints", version: 1, viewpoints }, null, 1));
  return { models: models.map(({ key, source_file, elements, triangles, triangles_stored, merged_hint, textured_materials, cameras }) => ({ key, source_file, elements, triangles, triangles_stored, merged_hint, textured_materials, cameras })),
    added: done.map((d) => d.key), elements: sum("elements"), triangles: sum("triangles"), triangles_stored: sum("triangles_stored"), viewpoints: viewpoints.length, colours_authored: colours, warnings };
}

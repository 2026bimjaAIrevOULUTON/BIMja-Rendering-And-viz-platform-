// Viz projects: a folder that holds a model sent from Navisworks (or any BIMja render scene) plus the viz edits an
// agent or a person makes to it: material overrides, hidden elements, viewpoints, walkthrough paths, a section box and
// named view states. The model can be sent again ("update scene") without losing those edits, because they live in
// viz.json next to the model, never inside it.
//
//   <project>/bimja-project.json   what this is, where the model came from, update history
//   <project>/source/              the latest Navisworks export (model.glb, manifest.json, viewpoints.json) or the IFC it came from
//   <project>/scene.json           the model as a BIMja render scene (rewritten on every update); for a heavy model, the index
//                                  of scene-parts/part-NNN.json (src/heavy.js)
//   <project>/model.ifc, model.frag  the same model for the web viewer (optional)
//   <project>/viz.json             the viz edits (kept across updates)
//   <project>/renders/<state>/     the scene with the edits applied, and the render jobs made from it
//
// Every function here is plain data in, plain data out, so the MCP tools, the CLI and tests share it. MIT licence.
import { cameraAt } from "../studio/lib/shots.js"; import { traceSketch, timeKeys, doorsOnPath } from "./sketch.js"; import { planSvg } from "./plan.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, rmSync } from "node:fs"; import { join, resolve, dirname, basename } from "node:path";
import { readExport, importExport, viewpointCamera } from "./navisworks.js"; import { isUsd, usdToExport } from "./usd.js"; import { isGltf, gltfToExport } from "./gltf-import.js"; import { checkJob, estimate, LOOKS } from "./job.js";
import { ifcToScene } from "./ifc-import.js"; import { fragmentsAvailable, ifcToFragments } from "./fragments.js";
import { autoWalkthrough } from "./walkthrough.js"; import { autoDressing, autoHide, interiorLights } from "./dressing.js";
import { isHeavy, readLightScene, projectIds, projectFragments, clearHeavy, readScenePartsIndex, writeScenePart, SCENE_PARTS_DIR, SCENE_PARTS_FORMAT } from "./heavy.js";
import { applyComponentMaterials } from "./component-materials.js"; import { partBox, expandPart, partFaces, lodScene, cameraPoints } from "./instances.js";

export const PROJECT_FORMAT = "bimja-viz-project"; export const VIZ_FORMAT = "bimja-viz";
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r3 = (n) => Math.round(n * 1000) / 1000; const v3 = (a) => a.map(r3);
const NAME = /^[\w .()-]{1,60}$/; const checkName = (n, what) => (typeof n === "string" && NAME.test(n) ? n : fail(`${what} name must be 1-60 letters, digits, spaces or . _ - ( )`));
const vec = (v, what) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(Number) : fail(`${what} must be [x, y, z] in metres`));

/** Named looks an agent can ask for. Each becomes a render material the Blender worker knows how to shade. */
export const MATERIAL_PRESETS = {
  glass: { name: "glass", color: "#c9d6d9", opacity: 0.3, roughness: 0.05 }, "frosted glass": { name: "frosted glass", color: "#dfe6e8", opacity: 0.6, roughness: 0.4 },
  concrete: { name: "concrete", color: "#a09b93", roughness: 0.85, pattern: "concrete" }, "white render": { name: "white render", color: "#e9e5dd", roughness: 0.85, pattern: "plaster" },
  plaster: { name: "plaster", color: "#d8d2c8", roughness: 0.85, pattern: "plaster" }, brick: { name: "brick", color: "#8a4b36", roughness: 0.8, pattern: "brick" },
  timber: { name: "timber", color: "#8a5f3b", roughness: 0.55, pattern: "timber" }, "dark timber": { name: "dark timber", color: "#4a3322", roughness: 0.5, pattern: "timber" },
  stone: { name: "stone", color: "#b8ae9c", roughness: 0.35, pattern: "stone" }, granite: { name: "granite", color: "#2c2b29", roughness: 0.25, pattern: "granite" },
  steel: { name: "steel", color: "#8c8f93", roughness: 0.3, metalness: 0.9 }, aluminium: { name: "aluminium", color: "#b9bcc0", roughness: 0.35, metalness: 0.9 },
  bronze: { name: "bronze", color: "#7a5a3a", roughness: 0.35, metalness: 0.9 }, "black metal": { name: "black metal", color: "#202124", roughness: 0.4, metalness: 0.8 },
  paving: { name: "paving", color: "#9a948a", roughness: 0.8, pattern: "paving" }, grass: { name: "grass", color: "#56702f", roughness: 0.95, pattern: "grass" },
  white: { name: "white paint", color: "#f2f0eb", roughness: 0.6 }, "clay model": { name: "clay model", color: "#e8e3da", roughness: 0.9 },
};

// ---------------------------------------------------------------- selecting elements
/**
 * A selector picks elements by what they are. Every key given must match (AND); each list matches any of its values.
 *   {ids:[...]} | {ifc_class:"IfcWall" | [..]} | {category:"Walls"} | {discipline:"S"} | {name:"lobby"} (text in the name, or "/regex/")
 *   | {layer:"A-WALL"} | {material:"Concrete"} | {all:true}
 */
export function matches(el, sel) {
  if (!sel || typeof sel !== "object") fail("select must be an object like {ifc_class:'IfcWall'} or {all:true}");
  const keys = Object.keys(sel).filter((k) => sel[k] !== undefined && sel[k] !== null);
  if (!keys.length) fail("select is empty: give ids, ifc_class, category, discipline, name, layer, material or all:true");
  const any = (v, f) => (Array.isArray(v) ? v : [v]).some(f); const ci = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
  const text = (pat, s) => { s = String(s || ""); const m = /^\/(.+)\/([a-z]*)$/.exec(pat); if (m) { try { return new RegExp(m[1], m[2].includes("i") ? m[2] : m[2] + "i").test(s); } catch { fail(`bad pattern ${pat}`); } } return s.toLowerCase().includes(String(pat).toLowerCase()); };
  for (const k of keys) {
    const v = sel[k];
    if (k === "all") { if (v !== true) fail("all must be true"); continue; }
    if (k === "ids") { if (!any(v, (id) => String(id) === String(el.id))) return false; continue; }
    if (k === "ifc_class") { if (!any(v, (c) => ci(c, el.ifc_class) || ci("Ifc" + c, el.ifc_class))) return false; continue; }
    if (k === "category") { if (!any(v, (c) => ci(c, el.category))) return false; continue; }
    if (k === "discipline") { if (!any(v, (c) => ci(c, el.discipline))) return false; continue; }
    if (k === "layer") { if (!any(v, (c) => ci(c, el.layer) || ci(c, el.source_layer))) return false; continue; }
    if (k === "name") { if (!any(v, (p) => text(p, el.name))) return false; continue; }
    if (k === "material") { if (!any(v, (p) => text(p, el.material) || (el.parts || []).some((x) => text(p, x.material)))) return false; continue; }
    fail(`unknown select key ${k} (ids, ifc_class, category, discipline, name, layer, material, all)`);
  }
  return true;
}
/** Throws if a selector is malformed. */
export const checkSelect = (sel) => { matches({ id: "", parts: [] }, sel); return sel; };
export const select = (scene, sel) => scene.elements.filter((e) => matches(e, sel));

/** Box of elements; protos: the scene's prototypes when parts may be instances (src/instances.js). */
export function boxOf(elements, protos) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const e of elements) for (const p of e.parts || []) {
    if (p.proto != null) { const q = partBox(p, protos); for (let i = 0; i < 3; i++) { b[i] = Math.min(b[i], q[i]); b[i + 3] = Math.max(b[i + 3], q[i + 3]); } continue; }
    for (const v of p.verts) for (let i = 0; i < 3; i++) { b[i] = Math.min(b[i], v[i]); b[i + 3] = Math.max(b[i + 3], v[i]); }
  }
  return b[0] <= b[3] ? b : null;
}
/** Site and context elements (discipline or layer L or C, IfcGeographicElement, IfcSite) usually reach far past the building. */
export const isSite = (e) => /^Ifc(GeographicElement|Site)$/i.test(e.ifc_class || "") || ["L", "C"].includes(e.discipline) || ["L", "C"].includes(e.layer);
/** Box to frame or cut around: the selection, leaving out site elements when it also holds anything else. */
export function focusBox(elements) { const core = elements.filter((e) => !isSite(e)); return boxOf(core.length ? core : elements); }

// ---------------------------------------------------------------- project files
const paths = (dir) => ({ dir, project: join(dir, "bimja-project.json"), scene: join(dir, "scene.json"), viz: join(dir, "viz.json"), source: join(dir, "source"), renders: join(dir, "renders") });
export const emptyViz = () => ({ format: VIZ_FORMAT, version: 1, materials: [], visibility: [], viewpoints: {}, paths: {}, section_box: null, view_states: {}, look: "daylight" });

/** The project's scene: the full scene.json, or for a heavy project the light scene from scene-index.ndjson (boxes, no triangles). */
function readScene(p) { return isHeavy(p.dir) ? readLightScene(p.dir) : JSON.parse(readFileSync(p.scene, "utf8")); }
export function loadProject(dir) {
  const p = paths(resolve(dir || fail("project folder is required")));
  if (!existsSync(p.scene)) fail(`no scene.json in ${p.dir}: send a model first (navisworks_send_scene, or viz_project_update with an export folder or a scene file)`);
  const scene = readScene(p);
  const viz = existsSync(p.viz) ? { ...emptyViz(), ...JSON.parse(readFileSync(p.viz, "utf8")) } : emptyViz();
  if (viz.format !== VIZ_FORMAT) fail(`viz.json in ${p.dir} is not a ${VIZ_FORMAT} file`);
  const project = existsSync(p.project) ? JSON.parse(readFileSync(p.project, "utf8")) : { format: PROJECT_FORMAT, version: 1, name: scene.project?.name || "model", updates: [] };
  return { paths: p, scene, viz, project };
}
export const saveViz = (dir, viz) => { writeFileSync(paths(resolve(dir)).viz, JSON.stringify({ ...viz, updated_at: new Date().toISOString() }, null, 1)); return viz; };
/** Load, change viz.json with `f`, save, and return what `f` returned. */
export function editViz(dir, f) { const P = loadProject(dir); const out = f(P.viz, P.scene, P); saveViz(P.paths.dir, P.viz); return out; }

/**
 * Create or update a project from a Navisworks export folder (model.glb + manifest.json + viewpoints.json), an IFC file, an
 * OpenUSD file (.usd, .usda, .usdc, .usdz: converted to an export folder in source/ first, see src/usd.js), one or more GLB /
 * glTF files (from Unreal after a Datasmith import, Twinmotion, Blender ...: federated in source/models/, see src/gltf-import.js;
 * add: true adds them to the GLBs already in the project) or a BIMja render scene file. viz.json is kept; viewpoints and walkthroughs from the source are refreshed, ones made by agents are kept.
 * Returns what changed (elements added, removed, kept) so an agent can say what the update did.
 * USD only: { simplify, min_size_m, detail_m, instances, properties, meters_per_unit, keep_spaces } go to the converter.
 */
export async function updateProject(dir, from, { name, materials, fragments, auto, simplify, min_size_m, detail_m, instances, properties, meters_per_unit, keep_spaces, onProgress, add, move, keys } = {}) {
  const p = paths(resolve(dir || fail("project folder is required"))); mkdirSync(p.dir, { recursive: true });
  const before = existsSync(p.scene) ? new Set(projectIds(p.dir, p.scene)) : null;
  const viz = existsSync(p.viz) ? { ...emptyViz(), ...JSON.parse(readFileSync(p.viz, "utf8")) } : emptyViz();
  const list = (Array.isArray(from) ? from : [from]).filter(Boolean); const gltf = list.length > 0 && list.every(isGltf);
  if (list.length > 1 && !gltf) fail("several files at once work for .glb / .gltf files only"); if (add && !gltf) fail("add works with .glb / .gltf files");
  from = list[0];
  let result, sourceKind; const isIfc = /\.ifc$/i.test(String(from || "")), usd = isUsd(from); auto = auto ?? (isIfc || usd || gltf || undefined); if (!isIfc && !usd && !gltf) fragments = fragments ?? false;
  from = resolve(from || fail("from is required: a Navisworks export folder, an .ifc, .usd or .glb file, or a scene.json"));
  if (/\.ifc$/i.test(from)) {
    // IFC straight in: scene.json for Blender, model.frag for the real-time viewer, the IFC kept in source/
    sourceKind = "ifc"; clearHeavy(p.dir); const bytes = readFileSync(from); const t0 = Date.now(); const im = await ifcToScene(bytes, { name: name || from.split(/[\\/]/).pop().replace(/\.ifc$/i, "") });
    mkdirSync(p.source, { recursive: true }); const src = join(p.source, "model.ifc"); if (resolve(src) !== from) copyFileSync(from, src);
    writeFileSync(p.scene, JSON.stringify(im.scene)); result = { scene: p.scene, elements: im.scene.elements.length, triangles: im.triangles, warnings: im.warnings, ifc: { schema: im.stats.schema, seconds: im.stats.seconds, storeys: im.stats.storeys, materials: im.stats.materials } };
    if (fragments !== false && await fragmentsAvailable()) { const t1 = Date.now(); const frag = await ifcToFragments(bytes); writeFileSync(join(p.dir, "model.frag"), frag); result.fragments = { file: join(p.dir, "model.frag"), bytes: frag.length, seconds: r3((Date.now() - t1) / 1000) }; }
    else if (fragments !== false) result.warnings.push("no model.frag: run `npm install` to add @thatopen/fragments and web-ifc");
    result.ifc.total_seconds = r3((Date.now() - t0) / 1000);
  } else if (from.endsWith(".json")) {
    sourceKind = "scene"; clearHeavy(p.dir); const s = JSON.parse(readFileSync(from, "utf8")); if (!Array.isArray(s.elements)) fail(`${from} is not a BIMja render scene`);
    writeFileSync(p.scene, JSON.stringify(s)); result = { scene: p.scene, elements: s.elements.length, warnings: [] };
  } else {
    let usdSummary = null, gltfSummary = null;
    if (gltf) {
      // GLB / glTF: copied (or moved, for uploads) into source/models/ and federated there; then the same path as Navisworks
      sourceKind = "gltf"; gltfSummary = gltfToExport(list, p.source, { add, move, name, keys });
      fragments = fragments ?? true; materials = materials ?? (gltfSummary.colours_authored ? "model" : "presentation");
      if (!before && viz.auto_materials === undefined && !gltfSummary.colours_authored) viz.auto_materials = true; // grey or textured GLB: materials by component
    } else if (usd) {
      // OpenUSD: converted into an export folder in source/ (the USD itself is not copied: it can be gigabytes), then the same path as Navisworks
      sourceKind = "usd"; mkdirSync(p.source, { recursive: true }); for (const f of ["model.glb", "manifest.json", "viewpoints.json", "models"]) rmSync(join(p.source, f), { force: true, recursive: true });
      usdSummary = await usdToExport(from, p.source, { simplify, min_size_m, detail_m, instances, properties, meters_per_unit, keep_spaces, name, onProgress });
      fragments = fragments ?? true; materials = materials ?? (usdSummary.colours_authored ? "model" : "presentation");
      if (!before && viz.auto_materials === undefined && !usdSummary.colours_authored) viz.auto_materials = true; // grey USD: materials by component (racks, trays, pipes ...)
    } else {
      sourceKind = "navisworks"; const ex = readExport(from);
      if (resolve(ex.dir) !== p.source) { mkdirSync(p.source, { recursive: true }); rmSync(join(p.source, "models"), { recursive: true, force: true });
        for (const f of ["model.glb", "manifest.json", "viewpoints.json"]) { rmSync(join(p.source, f), { force: true }); if (existsSync(join(ex.dir, f))) copyFileSync(join(ex.dir, f), join(p.source, f)); }
        if (ex.models[0].key) { mkdirSync(join(p.source, "models"), { recursive: true }); for (const m of ex.models) copyFileSync(m.file, join(p.source, "models", basename(m.file))); } }
    }
    result = await importExport(p.source, { out: p.dir, materials: materials ?? "model", fragments });
    if (gltfSummary) result.gltf = gltfSummary;
    if (usdSummary) { result.usd = { file: from, items: usdSummary.items, triangles: usdSummary.triangles, triangles_stored: usdSummary.triangles_stored, instanced: usdSummary.instanced, left_out_small: usdSummary.left_out_small, simplify: usdSummary.simplify, viewpoints: usdSummary.viewpoints, colours_authored: usdSummary.colours_authored, seconds: usdSummary.seconds, peak_rss_mb: usdSummary.peak_rss_mb };
    }
    // The source's saved viewpoints and walkthrough folders replace the ones from the last update; the agent's stay.
    const vpSource = sourceKind;
    const fromSource = (v) => v.source === "navisworks" || v.source === "usd" || v.source === "gltf";
    for (const [k, v] of Object.entries(viz.viewpoints)) if (fromSource(v)) delete viz.viewpoints[k];
    for (const [k, v] of Object.entries(viz.paths)) if (fromSource(v)) delete viz.paths[k];
    // Names stay as in Navisworks (characters outside letters, digits, spaces and . _ - ( ) become -); folders of two or more become paths.
    const vps = readExport(p.source).viewpoints; const used = new Set(Object.keys(viz.viewpoints)); const folders = new Map();
    const nice = (n) => { let b = String(n || "view").replace(/[^\w .()-]+/g, "-").trim().slice(0, 56) || "view", k = b; for (let i = 2; used.has(k); i++) k = `${b} ${i}`; used.add(k); return k; };
    for (const vp of vps) { if (vp.projection === "orthographic") continue; const c = viewpointCamera(vp); const n = nice(vp.name);
      viz.viewpoints[n] = { pos: v3(c.pos), target: v3(c.target), fov: r3(c.fov), source: vpSource }; const f = (vp.path || []).join(" / "); if (f) { if (!folders.has(f)) folders.set(f, []); folders.get(f).push(n); } }
    for (const [f, names] of folders) if (names.length >= 2) { const pn = nice(f); setPath(viz, { name: pn, keys: names }); viz.paths[pn].source = vpSource; }
  }
  const scene = readScene(p); const now = scene.elements.map((e) => e.id); const nowSet = new Set(now);
  // a heavy model also gets the automatic cameras, walkthroughs and dressing (Navisworks viewpoints stay), so it can be rendered straight away
  if (auto === undefined && scene.light) auto = true;
  if (!before && (sourceKind === "ifc" || sourceKind === "usd" || sourceKind === "gltf" || scene.light) && viz.look === "daylight") viz.look = "showcase";
  if (auto) { // walkthroughs, viewpoints and dressing worked out from the model; refreshed on every update, edits by people and agents kept
    for (const [k, v] of Object.entries(viz.viewpoints)) if (v.source === "auto") delete viz.viewpoints[k];
    for (const [k, v] of Object.entries(viz.paths)) if (v.source === "auto") delete viz.paths[k];
    const w = autoWalkthrough(scene, { interiorFloors: scene.light ? 0 : 2 }); // heavy models: element boxes are too coarse for interior routes
    for (const [k, v] of Object.entries(w.viewpoints)) if (!viz.viewpoints[k]) viz.viewpoints[k] = v;
    for (const [k, v] of Object.entries(w.paths)) if (!viz.paths[k]) viz.paths[k] = v;
    if (!viz.dressing || viz.dressing.source === "auto") { const cams = [...Object.values(viz.viewpoints), ...Object.values(viz.paths).filter((p) => p.floor_z === undefined).flatMap((p) => p.keys.filter((k) => k && k.pos))].filter((v) => v.pos && v.target); viz.dressing = autoDressing(scene, { cameras: cams, ...(scene.light ? { apron: 0 } : {}) }); const fz = Object.values(w.paths).map((p) => p.floor_z).filter(Number.isFinite); if (fz.length) viz.dressing.rooms = interiorLights(scene, fz, { routes: Object.values(w.paths).filter((p) => p.floor_z !== undefined) }); }
    if (!viz.hide || viz.hide.source === "auto") { const h = autoHide(scene); delete h.count; viz.hide = { ...h, source: "auto" }; }
    result.auto = { viewpoints: Object.keys(w.viewpoints), paths: Object.fromEntries(Object.entries(w.paths).map(([k, v]) => [k, `${v.duration} s`])), notes: w.notes };
  }
  // sketched walkthroughs follow the model: traced again on the new geometry (the old path stays if the sketch no longer traces)
  const retraced = {}; for (const [k, v] of Object.entries(viz.paths)) if (v.source === "sketch" && v.sketch) { try { retraced[k] = setSketchPath(viz, scene, { name: k, ...v.sketch }).duration; } catch (e) { retraced[k] = `kept the old path: ${e.message}`; } }
  if (Object.keys(retraced).length) result.sketches_retraced = retraced;
  const change = before ? { added: now.filter((id) => !before.has(id)).length, removed: [...before].filter((id) => !nowSet.has(id)).length, kept: now.filter((id) => before.has(id)).length } : { added: now.length, removed: 0, kept: 0 };
  const project = existsSync(p.project) ? JSON.parse(readFileSync(p.project, "utf8")) : { format: PROJECT_FORMAT, version: 1, name: name || scene.project?.name || "model", created_at: new Date().toISOString(), updates: [] };
  if (name) project.name = name;
  project.updates = [...(project.updates || []).slice(-19), { at: new Date().toISOString(), from: sourceKind, elements: now.length, ...change }];
  writeFileSync(p.project, JSON.stringify(project, null, 1)); saveViz(p.dir, viz);
  const missing = viz.materials.concat(viz.visibility).filter((r) => r.select?.ids && !r.select.ids.some((id) => nowSet.has(String(id)))).length;
  const warnings = [...(result.warnings || [])]; if (missing) warnings.push(`${missing} viz rule(s) name element ids that are no longer in the model`);
  if (scene.light) warnings.push(`heavy model (${result.triangles} triangles): Fragments written in ${result.fragment_parts ?? 0} part(s) for the web viewer and the render scene in ${result.scene_parts ?? 0} part(s) for Blender; camera tools use element boxes`);
  return { project: p.dir, update: before ? "updated" : "created", ...change, elements: now.length, triangles: result.triangles, heavy: !!result.heavy, fragments: result.fragments || null, fragment_parts: result.fragment_parts ?? null, fragment_bytes: result.fragment_bytes ?? null, seconds: result.seconds ?? null, ifc: result.ifc || null, usd: result.usd || null, gltf: result.gltf || null,
    viewpoints: Object.keys(viz.viewpoints).length, paths: Object.keys(viz.paths).length, auto: result.auto || null, sketches_retraced: result.sketches_retraced || null, warnings, kept_edits: "materials, visibility, section box, view states and agent viewpoints in viz.json" };
}

// ---------------------------------------------------------------- edits (all change a viz object in place)
const stripRules = (list, sel) => list.filter((r) => JSON.stringify(r.select) !== JSON.stringify(sel));

/** Override the material of every element the selector picks. material is a preset name or {color, opacity, roughness, metalness, pattern, name}. */
export function setMaterial(viz, sel, material) {
  checkSelect(sel);
  let m = material;
  if (typeof m === "string") m = MATERIAL_PRESETS[m.toLowerCase()] || fail(`unknown material preset ${m}; presets: ${Object.keys(MATERIAL_PRESETS).join(", ")}`);
  else if (m && typeof m === "object") {
    if (m.preset) m = { ...(MATERIAL_PRESETS[String(m.preset).toLowerCase()] || fail(`unknown preset ${m.preset}`)), ...m }; delete m.preset;
    if (m.color && !/^#[0-9a-f]{6}$/i.test(m.color)) fail("color must be #rrggbb");
    for (const k of ["opacity", "roughness", "metalness"]) if (m[k] !== undefined && !(m[k] >= 0 && m[k] <= 1)) fail(`${k} must be 0 to 1`);
    m = { name: m.name || m.color || "custom", color: m.color || "#cccccc", ...m };
  } else fail("material must be a preset name or an object");
  viz.materials = [...stripRules(viz.materials, sel), { select: sel, material: m }];
  return m;
}
export function clearMaterials(viz, sel) { const n = viz.materials.length; viz.materials = sel ? stripRules(viz.materials, sel) : []; return n - viz.materials.length; }
export function setVisibility(viz, sel, visible) { checkSelect(sel); viz.visibility = [...stripRules(viz.visibility, sel), { select: sel, visible: !!visible }]; }

/**
 * Add or change a viewpoint. Give pos + target (+ fov), or start `from` another viewpoint, `look_at` a selection's
 * centre, and turn it with `orbit` {yaw_deg, pitch_deg, distance_scale} around its target, or move its eye `height`.
 */
export function setViewpoint(viz, scene, { name, pos, target, fov, from, look_at, orbit, height, frame } = {}) {
  checkName(name, "viewpoint");
  const base = from ? viz.viewpoints[from] || fail(`no viewpoint ${from}; viewpoints: ${Object.keys(viz.viewpoints).join(", ") || "none"}`) : viz.viewpoints[name];
  let P = pos ? vec(pos, "pos") : base?.pos, T = target ? vec(target, "target") : base?.target, F = fov ?? base?.fov ?? 50;
  if (look_at) { const b = focusBox(select(scene, look_at)) || fail("look_at selects no elements"); T = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
    if (!P || frame) { const r = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2 || 5; const d = (r / Math.tan(((F / 2) * Math.PI) / 180)) * 1.2; P = [T[0] + d * 0.6, T[1] - d * 0.75, T[2] + d * 0.3]; } }
  if (!P || !T) fail("give pos and target, or from another viewpoint, or look_at a selection");
  if (orbit) {
    const d = [P[0] - T[0], P[1] - T[1], P[2] - T[2]]; let dist = Math.hypot(...d) * (orbit.distance_scale ?? 1);
    let yaw = Math.atan2(d[1], d[0]) + ((orbit.yaw_deg || 0) * Math.PI) / 180; let pitch = Math.asin(Math.max(-1, Math.min(1, d[2] / (Math.hypot(...d) || 1)))) + ((orbit.pitch_deg || 0) * Math.PI) / 180;
    pitch = Math.max(-1.45, Math.min(1.45, pitch)); dist = Math.max(0.3, dist);
    P = [T[0] + dist * Math.cos(pitch) * Math.cos(yaw), T[1] + dist * Math.cos(pitch) * Math.sin(yaw), T[2] + dist * Math.sin(pitch)];
  }
  if (height !== undefined) { const dz = Number(height) - P[2]; P = [P[0], P[1], Number(height)]; if (!look_at) T = [T[0], T[1], T[2] + dz]; }
  if (!(F > 5 && F < 140)) fail("fov must be between 5 and 140 degrees (vertical)");
  viz.viewpoints[name] = { pos: v3(P), target: v3(T), fov: r3(F), source: "agent" }; return { name, ...viz.viewpoints[name] };
}

/**
 * A walkthrough path through viewpoint names and/or cameras {pos, target, fov}. Duration comes from speed (m/s) unless
 * given. A key can also be {viewpoint: name, hold: s} or carry hold: s; with any hold, or pace: true, the keys are timed
 * (steady speed, slower through turns at turn_rate degrees/s, pauses on the holds) instead of spread evenly.
 */
export function setPath(viz, { name, keys, speed = 1.4, duration, ease = "smooth", pace, turn_rate = 40 } = {}) {
  checkName(name, "path"); if (!Array.isArray(keys) || keys.length < 2) fail("a path needs two or more keys (viewpoint names or {pos, target, fov})");
  const holds = keys.map((k, i) => { const h = k && typeof k === "object" ? k.hold : undefined; if (h !== undefined && !(Number(h) >= 0 && Number(h) <= 120)) fail(`key ${i}: hold is seconds (0 to 120)`); return Number(h) || 0; });
  const named = (k) => (typeof k === "string" ? k : k && typeof k === "object" && typeof k.viewpoint === "string" ? k.viewpoint : null);
  const cams = keys.map((k, i) => (named(k) ? viz.viewpoints[named(k)] || fail(`key ${i}: no viewpoint ${named(k)}`) : { pos: vec(k?.pos, `key ${i} pos`), target: vec(k?.target, `key ${i} target`), fov: k.fov ?? 50 }));
  let dist = 0; for (let i = 1; i < cams.length; i++) dist += Math.hypot(...[0, 1, 2].map((c) => cams[i].pos[c] - cams[i - 1].pos[c]));
  const from = keys.map(named).filter(Boolean);
  if (pace || holds.some((h) => h > 0)) { // timed keys: the flow between viewpoints
    let T = timeKeys(cams, { speed, turn_rate, holds });
    if (duration !== undefined) { if (!(duration > 0 && duration <= 600)) fail("duration must be 0 to 600 seconds"); const hold = holds.reduce((a, b) => a + b, 0); const move = T.duration - hold; if (duration <= hold + 0.5) fail(`duration must be longer than the holds (${hold} s)`);
      const k = (duration - hold) / move; let t = 0, prev = 0; T = { duration: r3(duration), keys: T.keys.map((key, i) => { if (i) t += (key.t - prev) * k; prev = key.t + (key.hold || 0); const out = { ...key, t: r3(t) }; t += key.hold || 0; return out; }) }; }
    if (T.duration > 600) fail(`this pace makes a ${T.duration} s walk; the limit is 600 s (raise speed or give duration)`);
    viz.paths[name] = { keys: T.keys, duration: T.duration, ease, from_viewpoints: from, source: "agent" };
    return { name, duration: T.duration, length_m: r3(dist), keys: cams.length, timed: true, holds: holds.filter((h) => h > 0).length };
  }
  const d = duration ?? Math.round(Math.min(600, Math.max(dist / speed, 2 * (cams.length - 1), 3)) * 10) / 10;
  if (!(d > 0 && d <= 600)) fail("duration must be 0 to 600 seconds");
  viz.paths[name] = { keys: cams.map((c) => ({ pos: v3(c.pos), target: v3(c.target), fov: r3(c.fov) })), duration: d, ease, from_viewpoints: from, source: "agent" };
  return { name, duration: d, length_m: r3(dist), keys: cams.length };
}

/**
 * A walkthrough from a sketch: a rough line over the plan (and/or stops at viewpoints) traced into a camera path that
 * keeps clear of walls, goes through doors, glides, looks ahead and pauses at the stops (src/sketch.js). The sketch is
 * kept with the path, so the path is traced again when the model is updated. save: false only traces (a preview).
 */
export function setSketchPath(viz, scene, { name, save = true, ...opts } = {}) {
  checkName(name, "path"); const r = traceSketch(scene, opts, viz.viewpoints);
  if (r.duration > 600) fail(`this sketch makes a ${r.duration} s walk; the limit is 600 s (raise speed or shorten the line)`);
  const sketch = Object.fromEntries(Object.entries(opts).filter(([k, v]) => v !== undefined && SKETCH_KEYS.includes(k)));
  const doors = opts.mode === "fly" ? [] : doorsOnPath(scene, r.keys, r.duration, cameraAt); if (doors.length) r.report.doors_left_out = doors.length;
  const path = { keys: r.keys, duration: r.duration, ease: "smooth", source: "sketch", sketch, length_m: r.report.length_m, ...(opts.mode !== "fly" && r.report.indoors_share > 0.6 ? { floor_z: r.report.floor_z } : {}), ...(doors.length ? { open_doors: doors } : {}) };
  if (save) viz.paths[name] = path;
  return { name, saved: !!save, duration: r.duration, length_m: r.report.length_m, keys: r.keys.length, report: r.report, plan: r.plan, path };
}
const SKETCH_KEYS = ["points", "mode", "level", "floor_z", "eye_height", "height", "speed", "turn_rate", "key_spacing", "look_ahead", "pitch_deg", "fov", "clearance", "smoothing", "stops", "look_at"];

/** Section box: {min, max}, or around a selection with padding (m), or {clear:true}. */
export function setSectionBox(viz, scene, { min, max, around, padding = 0.5, clear } = {}) {
  if (clear) { viz.section_box = null; return null; }
  let b; if (around) { b = focusBox(select(scene, around)) || fail("around selects no elements"); b = [b[0] - padding, b[1] - padding, b[2] - padding, b[3] + padding, b[4] + padding, b[5] + padding]; }
  else { const a = vec(min, "min"), z = vec(max, "max"); b = [...a, ...z]; }
  if (!(b[0] < b[3] && b[1] < b[4] && b[2] < b[5])) fail("section box min must be below max on every axis");
  viz.section_box = { min: v3(b.slice(0, 3)), max: v3(b.slice(3)) }; return viz.section_box;
}

/** Save the current materials, visibility and section box (and a viewpoint or path) under a name; apply one back later. */
export function saveViewState(viz, { name, viewpoint, path, look } = {}) {
  checkName(name, "view state");
  if (viewpoint && !viz.viewpoints[viewpoint]) fail(`no viewpoint ${viewpoint}`); if (path && !viz.paths[path]) fail(`no path ${path}`);
  if (look && typeof look === "string" && !LOOKS[look]) fail(`look must be one of ${Object.keys(LOOKS).join(", ")}`);
  viz.view_states[name] = structuredClone({ materials: viz.materials, visibility: viz.visibility, section_box: viz.section_box, viewpoint: viewpoint || null, path: path || null, look: look || viz.look, saved_at: new Date().toISOString() });
  return { name, materials: viz.materials.length, visibility: viz.visibility.length, section_box: !!viz.section_box, viewpoint: viewpoint || null, path: path || null };
}
export function applyViewState(viz, name) {
  const s = viz.view_states[name] || fail(`no view state ${name}; states: ${Object.keys(viz.view_states).join(", ") || "none"}`);
  Object.assign(viz, structuredClone({ materials: s.materials, visibility: s.visibility, section_box: s.section_box })); if (s.look) viz.look = s.look; return s;
}
export function removeNamed(viz, kind, name) {
  const key = { viewpoint: "viewpoints", path: "paths", view_state: "view_states" }[kind] || fail("kind must be viewpoint, path or view_state");
  if (!viz[key][name]) fail(`no ${kind} ${name}`); delete viz[key][name]; return { removed: `${kind} ${name}` };
}

// ---------------------------------------------------------------- applying the edits to the model
/** Cut triangles to an axis-aligned box (Sutherland-Hodgman per plane). Cut faces are left open, like a section box in a viewer. */
export function clipFaces(verts, faces, box) {
  const out = [], idx = new Map(); const key = (v) => v.map((n) => n.toFixed(6)).join(",");
  const add = (v) => { const k = key(v); if (!idx.has(k)) { idx.set(k, out.length); out.push(v); } return idx.get(k); };
  const planes = [[0, box[0], 1], [1, box[1], 1], [2, box[2], 1], [0, box[3], -1], [1, box[4], -1], [2, box[5], -1]];
  const tris = []; for (const f of faces) for (let i = 1; i + 1 < f.length; i++) tris.push([verts[f[0]], verts[f[i]], verts[f[i + 1]]]);
  const outFaces = [];
  for (const t of tris) {
    if (t.every((v) => v[0] >= box[0] && v[1] >= box[1] && v[2] >= box[2] && v[0] <= box[3] && v[1] <= box[4] && v[2] <= box[5])) { outFaces.push(t.map(add)); continue; }
    let poly = t;
    for (const [ax, at, s] of planes) {
      if (!poly.length) break; const next = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length]; const da = (a[ax] - at) * s, db = (b[ax] - at) * s;
        if (da >= 0) next.push(a);
        if ((da >= 0) !== (db >= 0)) { const k = da / (da - db); next.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]); }
      }
      poly = next;
    }
    for (let i = 1; i + 1 < poly.length; i++) { const f = [add(poly[0]), add(poly[i]), add(poly[i + 1])]; if (f[0] !== f[1] && f[1] !== f[2] && f[0] !== f[2]) outFaces.push(f); }
  }
  return { verts: out, faces: outFaces };
}

/** The scene with viz edits applied: hidden elements removed, materials overridden, the section box cut. inPlace edits the given scene (no copy). */
export function applyViz(scene, viz, { inPlace = false } = {}) {
  const s = inPlace ? scene : structuredClone(scene); s.materials = { ...(s.materials || {}) }; const stats = { hidden: 0, restyled: 0, cut: 0, removed_by_section: 0 };
  const visible = (e) => { let v = true; for (const r of viz.visibility || []) if (matches(e, r.select)) v = r.visible; return v; };
  const before = s.elements.length; s.elements = s.elements.filter(visible); stats.hidden = before - s.elements.length;
  (viz.materials || []).forEach((r, i) => { s.materials[`viz-${i}`] = r.material; });
  for (const e of s.elements) {
    let m = -1; (viz.materials || []).forEach((r, i) => { if (matches(e, r.select)) m = i; });
    if (m >= 0) { e.render_material = `viz-${m}`; e.color = viz.materials[m].material.color; for (const p of e.parts) p.material = null; delete e.layer; stats.restyled++; }
  }
  const sb = viz.section_box;
  if (sb) {
    const box = [...sb.min, ...sb.max]; const kept = [];
    for (const e of s.elements) {
      const eb = boxOf([e], s.prototypes); if (!eb) continue;
      if (eb[3] < box[0] || eb[4] < box[1] || eb[5] < box[2] || eb[0] > box[3] || eb[1] > box[4] || eb[2] > box[5]) { stats.removed_by_section++; continue; }
      if (eb[0] >= box[0] && eb[1] >= box[1] && eb[2] >= box[2] && eb[3] <= box[3] && eb[4] <= box[4] && eb[5] <= box[5]) { kept.push(e); continue; }
      e.parts = e.parts.map((p0) => { const p = expandPart(p0, s.prototypes); return { ...p, ...clipFaces(p.verts, p.faces, box) }; }).filter((p) => p.faces.length);
      if (e.parts.length) { kept.push(e); stats.cut++; } else stats.removed_by_section++;
    }
    s.elements = kept;
  }
  s.viz = { applied_at: new Date().toISOString(), ...stats, section_box: sb || null };
  return { scene: s, stats };
}

/**
 * Write renders/<state>/scene.json with the edits applied and the render jobs for it: one stills job (the chosen
 * viewpoints), one video job per walkthrough path, and an optional panorama from a viewpoint. state is a saved view
 * state name, or omitted for the current edits.
 */
export function renderJobs(dir, { state, viewpoints, paths: pathNames, panorama, look, quality = "draft", width, height, fps = 24, auto_materials, lod } = {}) {
  const P = loadProject(dir); const viz = structuredClone(P.viz); let s = null;
  if (state) { s = applyViewState(viz, state); if (!viewpoints && s.viewpoint) viewpoints = [s.viewpoint]; if (!pathNames && s.path) pathNames = [s.path]; }
  const folder = join(P.paths.renders, state ? checkName(state, "view state").replace(/\s+/g, "-") : "current"); mkdirSync(join(folder, "jobs"), { recursive: true });
  const heavy = !!P.scene.light; const autoMat = auto_materials ?? viz.auto_materials ?? heavy; let sceneFile = join(folder, "scene.json"), elements, stats, triangles = null, materialsBy = null;
  let lodStats = null, inst = {};
  if (heavy) { // level of detail from where the cameras of these jobs stand (all viewpoints and paths when none are named)
    const vn = viewpoints || Object.keys(viz.viewpoints), pn = pathNames || Object.keys(viz.paths);
    const pano = typeof panorama === "string" ? [viz.viewpoints[panorama]] : panorama ? [viz.viewpoints[vn[0]]] : [];
    const cameras = cameraPoints([...vn.map((n) => viz.viewpoints[n]), ...pano], pn.map((n) => viz.paths[n]));
    let instances, prototype_triangles; ({ elements, stats, triangles, materialsBy, lod: lodStats, instances, prototype_triangles } = writeHeavyRenderScene(P, viz, folder, { autoMat, cameras, lod: lod ?? viz.lod ?? true }));
    if (instances) inst = { instances, prototype_triangles }; }
  else {
    if (autoMat) materialsBy = applyComponentMaterials(P.scene).by_material;
    const r = applyViz(P.scene, viz, { inPlace: true }); stats = r.stats; elements = r.scene.elements.length; if (elements) writeFileSync(sceneFile, JSON.stringify(r.scene));
  }
  if (!elements) fail("nothing left to render: every element is hidden or outside the section box");
  const L = look || viz.look || (heavy ? "showcase" : "daylight"); const shotName = (n) => n.replace(/[^\w.-]+/g, "-").slice(0, 60) || "shot";
  const vpNames = viewpoints || Object.keys(viz.viewpoints); const pNames = pathNames || Object.keys(viz.paths);
  for (const n of [...vpNames, ...(typeof panorama === "string" ? [panorama] : [])]) if (!viz.viewpoints[n]) fail(`no viewpoint ${n}`);
  for (const n of pNames) if (!viz.paths[n]) fail(`no path ${n}`);
  const jobs = {}; const extra = { ...(viz.dressing ? { dressing: strip(viz.dressing) } : {}), ...(viz.hide ? { hide: strip(viz.hide) } : {}) };
  if (heavy) { const b = P.scene.bbox || boxOf(P.scene.elements); if (b) extra.dressing = { ground_z: r3(b[2]), ...(extra.dressing || {}), ground_size: Math.max(extra.dressing?.ground_size || 0, 800, Math.ceil(Math.max(b[3] - b[0], b[4] - b[1]) * 4)) }; }
  // interiors lit by ceiling lights and windows need about one stop more exposure than the sunny exterior
  const lookFor = (v) => (v?.floor_z !== undefined && typeof L === "string" && LOOKS[L] ? { base: L, exposure: (LOOKS[L].exposure || 0) + 1.3 } : L);
  const stills = (key, names) => { if (names.length) jobs[key] = { name: `${shotName(P.project.name)}-${key}`, scene: sceneFile, look: lookFor(viz.viewpoints[names[0]]), ...extra, output: { kind: "stills", width: width || 1920, height: height || 1080, quality }, shots: names.map((n) => ({ kind: "still", name: shotName(n), ...pick(viz.viewpoints[n]) })) }; };
  stills("stills", vpNames.filter((n) => viz.viewpoints[n].floor_z === undefined)); stills("stills-interior", vpNames.filter((n) => viz.viewpoints[n].floor_z !== undefined));
  for (const n of pNames) { const p = viz.paths[n]; const doors = p.open_doors?.length ? { hide: { ...(extra.hide || {}), ids: [...(extra.hide?.ids || []), ...p.open_doors] } } : {};
    jobs[`walk-${shotName(n)}`] = { name: `${shotName(P.project.name)}-${shotName(n)}`, scene: sceneFile, look: lookFor(p), ...extra, ...doors, output: { kind: "video", width: width || 1280, height: height || 720, fps, quality }, shots: [{ kind: "path", name: shotName(n), duration: p.duration, ease: p.ease || "smooth", keys: p.keys }] }; }
  if (panorama) { const v = viz.viewpoints[typeof panorama === "string" ? panorama : vpNames[0]] || fail("panorama needs a viewpoint"); jobs.panorama = { name: `${shotName(P.project.name)}-panorama`, scene: sceneFile, look: L, ...extra, output: { kind: "panorama", width: 4096, height: 2048, quality }, shots: [{ kind: "panorama", name: "panorama", pos: v.pos }] }; }
  if (!Object.keys(jobs).length) fail("no viewpoints or paths to render: add one with viz_set_viewpoint or viz_set_path");
  const files = {}, frames = {};
  for (const [k, j] of Object.entries(jobs)) { checkJob(structuredClone(j)); files[k] = join(folder, "jobs", `${k}.json`); writeFileSync(files[k], JSON.stringify(j, null, 1)); const e = estimate(j); frames[k] = { frames: e.frames, cpu_minutes: e.cpu_minutes }; }
  return { project: P.paths.dir, state: state || null, scene: sceneFile, elements, ...(triangles != null ? { triangles } : {}), heavy, ...stats, ...inst, ...(lodStats ? { lod: lodStats } : {}), look: L, materials_by_component: materialsBy, jobs: files, estimate: frames, next: "render_start with a job file's contents (or bimja-render render <job.json>), then render_wait" };
}
/**
 * A heavy project's render scene: each scene part read in turn, given materials by component (autoMat) and the viz edits,
 * and written to <folder>/scene-parts/, with <folder>/scene.json as their index. One part is in memory at a time, so any
 * size of model can be prepared; parts wholly outside the section box are skipped without being read.
 */
function writeHeavyRenderScene(P, viz, folder, { autoMat, cameras, lod }) {
  const idx = readScenePartsIndex(P.paths.scene); const out = join(folder, SCENE_PARTS_DIR); rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  const stats = { hidden: 0, restyled: 0, cut: 0, removed_by_section: 0 }; const parts = [], materials = { ...(idx.materials || {}) }, by = {}; let elements = 0, triangles = 0, protoTris = 0, instances = 0;
  const lodStats = { parts: 0, lightened: 0, removed: 0, triangles_before: 0, triangles_after: 0 };
  const sb = viz.section_box; const outside = (b) => sb && b && (b[3] < sb.min[0] || b[4] < sb.min[1] || b[5] < sb.min[2] || b[0] > sb.max[0] || b[1] > sb.max[1] || b[2] > sb.max[2]);
  for (const p of idx.parts) {
    if (outside(p.bbox)) { stats.removed_by_section += p.elements; continue; }
    const s = JSON.parse(readFileSync(p.path, "utf8"));
    if (autoMat) for (const [k, n] of Object.entries(applyComponentMaterials(s).by_material)) by[k] = (by[k] || 0) + n;
    const r = applyViz(s, viz, { inPlace: true }); for (const k of Object.keys(stats)) stats[k] += r.stats[k];
    if (lod && cameras?.length) { const l = lodScene(s, cameras, typeof lod === "object" ? lod : {}); for (const k of Object.keys(lodStats)) lodStats[k] += l[k]; }
    if (!s.elements.length) continue; Object.assign(materials, s.materials);
    let t = 0; for (const e of s.elements) for (const q of e.parts) t += partFaces(q, s.prototypes);
    if (s.prototypes) { for (const pr of Object.values(s.prototypes)) protoTris += pr.faces.length; for (const e of s.elements) for (const q of e.parts) if (q.proto != null) instances++; }
    const file = `part-${String(parts.length + 1).padStart(3, "0")}.json`; writeScenePart(join(out, file), s, s.elements);
    parts.push({ file: `${SCENE_PARTS_DIR}/${file}`, elements: s.elements.length, triangles: t, bbox: p.bbox }); elements += s.elements.length; triangles += t;
  }
  const { parts: _p, elements: _e, triangles: _t, materials: _m, format, version, ...head } = idx;
  writeFileSync(join(folder, "scene.json"), JSON.stringify({ format: SCENE_PARTS_FORMAT, version: 1, elements, triangles, bbox: idx.bbox, parts, ...head, materials, viz: { applied_at: new Date().toISOString(), ...stats, section_box: sb || null } }, null, 1));
  return { elements, stats, triangles, materialsBy: autoMat ? by : null, lod: lod && cameras?.length ? lodStats : null, ...(instances ? { instances, prototype_triangles: protoTris } : {}) };
}
const pick = (v) => ({ pos: v.pos, target: v.target, fov: v.fov });
const strip = ({ source, ...rest }) => rest;

/** A short description of a project for an agent: what's in the model and what has been set up. */
export function projectSummary(dir) {
  const P = loadProject(dir); const by = (k) => { const m = {}; for (const e of P.scene.elements) { const v = e[k] || "(none)"; m[v] = (m[v] || 0) + 1; } return m; };
  const b = boxOf(P.scene.elements);
  return { project: P.paths.dir, name: P.project.name, elements: P.scene.elements.length, bbox: b && v3(b), by_class: by("ifc_class"), by_category: by("category"), by_discipline: by("discipline"),
    last_update: (P.project.updates || []).slice(-1)[0] || null, fragments: (() => { const f = projectFragments(P.paths.dir); return f ? f.file || f.index : null; })(), fragment_parts: projectFragments(P.paths.dir)?.parts ?? null, heavy: !!P.scene.light,
    viz: { materials: P.viz.materials, visibility: P.viz.visibility, section_box: P.viz.section_box, look: P.viz.look, viewpoints: Object.keys(P.viz.viewpoints), paths: Object.fromEntries(Object.entries(P.viz.paths).map(([k, v]) => [k, { duration: v.duration, keys: v.keys.length, source: v.source }])), view_states: Object.keys(P.viz.view_states) },
    levels: (P.scene.levels || []).map((l) => ({ name: l.name || l.id, z: l.z ?? (typeof l.elevation === "number" ? l.elevation / 1000 : null) })), presets: Object.keys(MATERIAL_PRESETS) };
}

/**
 * Trace a sketch in a project (see src/sketch.js). save: false only previews it (nothing is written). The answer leaves
 * the camera keys out (they are in viz.json once saved) and keeps the traced plan line for drawing.
 */
export function sketchProject(dir, args = {}) {
  const P = loadProject(dir); const r = setSketchPath(P.viz, P.scene, args); if (r.saved) saveViz(P.paths.dir, P.viz);
  const { path, ...out } = r; return out;
}

/** Plan drawing (SVG) of one floor of a project, with its viewpoints and paths; written to out when given. */
export function planProject(dir, { out, ...opts } = {}) {
  const P = loadProject(dir); const r = planSvg(P.scene, P.viz, opts);
  if (out) { mkdirSync(dirname(resolve(out)), { recursive: true }); writeFileSync(out, r.svg); const { svg, ...rest } = r; return { file: out, ...rest }; }
  return r;
}

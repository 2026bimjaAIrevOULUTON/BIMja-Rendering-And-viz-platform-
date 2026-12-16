// IFC in: any IFC2x3 / IFC4 / IFC4x3 file -> a BIMja render scene (for Blender) and, separately, Fragments (for the
// real-time viewer). Geometry comes from web-ifc (MPL-2.0, optional dependency), streamed element by element so large
// models do not need the whole mesh set in memory at once.
//
// What comes across: every product with body geometry (IfcSpace and IfcOpeningElement left out), its IFC class, name,
// GlobalId, storey, associated material name and style colour. Render materials (glass, concrete, brick, steel,
// timber, ...) are guessed from the material name and IFC class, in English and Dutch/German words, so the path-traced
// output has real materials without manual setup; viz_set_material overrides any of it.
import { createRequire } from "node:module"; import { dirname } from "node:path";

const require = createRequire(import.meta.url);
let lib;
async function load() {
  if (lib) return lib;
  try { const W = await import("web-ifc"); lib = { W: W.default?.IfcAPI ? W.default : W, wasm: dirname(require.resolve("web-ifc")) + "/" }; }
  catch (e) { lib = { error: `IFC import needs the optional package web-ifc: run \`npm install\` in the BIMja Render folder (${e.code || e.message})` }; }
  return lib;
}
export async function ifcImportAvailable() { return !(await load()).error; }

const r4 = (n) => Math.round(n * 1e4) / 1e4;
const hex = (c) => "#" + [c.x, c.y, c.z].map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0")).join("");
const val = (a) => (a && typeof a === "object" && "value" in a ? a.value : a);
const cls = (name) => name.replace(/^IFC/, "Ifc").replace(/(?<=^Ifc)([A-Z]+)$/, (m) => m.charAt(0) + m.slice(1).toLowerCase());

/** Render material guessed from a material name, IFC class and colour: {name, color, opacity, roughness, metalness, pattern, transmission}. */
export function renderMaterialFor({ material = "", ifcClass = "", color = "#bfbfbf", opacity = 1 } = {}) {
  const n = `${material} ${ifcClass}`.toLowerCase(); const m = { name: material || ifcClass || "model", color, opacity: r4(opacity), roughness: 0.7, metalness: 0 };
  const has = (...w) => w.some((x) => n.includes(x));
  if (opacity < 0.95 || has("glass", "glaz", "glas ", "glas_", "vitr", "beglazing")) return { ...m, pattern: "glass", transmission: 1, roughness: 0.03 };
  if (has("brick", "baksteen", "metsel", "masonry", "ziegel", "klinker")) return { ...m, pattern: "brick" };
  if (has("concrete", "beton", "screed", "dekvloer", "cement")) return { ...m, pattern: "concrete", roughness: 0.82 };
  if (has("steel", "staal", "stahl", "metal", "alumin", "zinc", "zink", "iron", "ijzer", "chrome", "rvs", "stainless")) return { ...m, metalness: 0.85, roughness: 0.32 };
  if (has("timber", "wood", "hout", "holz", "oak", "eiken", "pine", "plywood", "multiplex", "osb", "parquet", "parket")) return { ...m, pattern: "timber", roughness: 0.55 };
  if (has("plaster", "gips", "stuc", "putz", "render", "paint", "verf", "drywall")) return { ...m, pattern: "plaster", roughness: 0.85 };
  if (has("granite", "marble", "marmer", "stone", "steen", "natuursteen", "tile", "tegel", "ceramic", "keramiek")) return { ...m, pattern: "stone", roughness: 0.35 };
  if (has("grass", "gras", "soil", "grond", "planting", "lawn")) return { ...m, pattern: "grass" };
  if (has("ifcrailing", "ifcmember") && !has("wood", "hout")) return { ...m, metalness: 0.6, roughness: 0.4 };
  if (has("ifcslab", "ifcfooting", "ifcpile", "ifccolumn", "ifcbeam")) return { ...m, pattern: "concrete", roughness: 0.82 };
  if (has("ifcwall")) return { ...m, pattern: "plaster", roughness: 0.85 };
  return m;
}

/** Discipline from the IFC class, so viz selectors like {discipline:"structure"} work on imported models. */
export function disciplineOf(c) {
  if (/Beam|Column|Footing|Pile|Slab|Reinforc|Tendon/.test(c)) return "structure";
  if (/Duct|Pipe|Cable|Flow|Distribution|Terminal|Fitting|Valve|Pump|Fan|Boiler|Chiller|Light|Sanitary|Energy/.test(c)) return "mep";
  if (/Geographic|Civil|Earthworks|Road|Pavement|Course|Kerb/.test(c)) return "site";
  return "architecture";
}

/**
 * IFC bytes -> {scene, triangles, bbox, warnings, stats}. Coordinates are moved so the model sits near the origin
 * (large georeferenced coordinates break float precision in renderers); the offset is kept in scene.source.
 * opts: { name, file, onProgress(done, total) }
 */
export async function ifcToScene(bytes, { name, file = null, onProgress } = {}) {
  const { W, wasm, error } = await load(); if (error) throw Object.assign(new Error(error), { code: "missing_dependency" });
  const api = new W.IfcAPI(); api.SetWasmPath(wasm, true); await api.Init();
  const t0 = Date.now(); const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const id = api.OpenModel(data, { COORDINATE_TO_ORIGIN: true, CIRCLE_SEGMENTS: 16 });
  if (id < 0) throw Object.assign(new Error("web-ifc could not open this file (is it an IFC STEP file?)"), { code: "bad_arg" });
  try {
    const schema = api.GetModelSchema(id); const warnings = [];
    const line = (eid) => { try { return api.GetLine(id, eid, false); } catch { return null; } };
    const ids = (t) => { const v = api.GetLineIDsWithType(id, t, true); const out = []; for (let i = 0; i < v.size(); i++) out.push(v.get(i)); return out; };
    const refs = (a) => (Array.isArray(a) ? a : a ? [a] : []).map(val).filter((x) => typeof x === "number");

    // storeys and what they contain (directly, or through an aggregate like a stair or curtain wall)
    const levels = []; const storeyOf = new Map(); const parent = new Map();
    for (const s of ids(W.IFCBUILDINGSTOREY)) { const L = line(s); levels.push({ id: s, name: val(L?.Name) || `Storey ${levels.length + 1}`, elevation_raw: Number(val(L?.Elevation)) || 0 }); }
    for (const r of ids(W.IFCRELCONTAINEDINSPATIALSTRUCTURE)) { const L = line(r); const st = val(L?.RelatingStructure); for (const e of refs(L?.RelatedElements)) storeyOf.set(e, st); }
    for (const r of ids(W.IFCRELAGGREGATES)) { const L = line(r); const p = val(L?.RelatingObject); for (const e of refs(L?.RelatedObjects)) parent.set(e, p); }
    const storeyName = new Map(levels.map((l) => [l.id, l.name]));
    const findStorey = (e) => { for (let k = e, n = 0; k != null && n < 8; k = parent.get(k), n++) { if (storeyName.has(k)) return k; if (storeyOf.has(k)) return storeyOf.get(k); } return null; };

    // material names, directly on the element or on its type
    const matName = new Map(); const memo = new Map();
    const nameOfMaterial = (m, depth = 0) => {
      if (m == null || depth > 4) return null; if (memo.has(m)) return memo.get(m); const L = line(m); let n = null;
      if (L) { const t = api.GetNameFromTypeCode(L.type);
        if (t === "IFCMATERIAL") n = val(L.Name);
        else if (t === "IFCMATERIALLAYERSETUSAGE") n = nameOfMaterial(val(L.ForLayerSet), depth + 1);
        else if (t === "IFCMATERIALLAYERSET") { const layers = refs(L.MaterialLayers).map(line).filter(Boolean); layers.sort((a, b) => (Number(val(b.LayerThickness)) || 0) - (Number(val(a.LayerThickness)) || 0));
          n = val(L.LayerSetName) || (layers[0] && nameOfMaterial(val(layers[0].Material), depth + 1)); }
        else if (t === "IFCMATERIALLIST") n = nameOfMaterial(refs(L.Materials)[0], depth + 1);
        else if (t === "IFCMATERIALCONSTITUENTSET") n = val(L.Name) || nameOfMaterial(val(line(refs(L.MaterialConstituents)[0])?.Material), depth + 1);
        else if (t === "IFCMATERIALPROFILESETUSAGE") n = nameOfMaterial(val(L.ForProfileSet), depth + 1);
        else if (t === "IFCMATERIALPROFILESET") n = val(L.Name) || nameOfMaterial(val(line(refs(L.MaterialProfiles)[0])?.Material), depth + 1);
        else n = val(L.Name) || null; }
      memo.set(m, n); return n; };
    for (const r of ids(W.IFCRELASSOCIATESMATERIAL)) { const L = line(r); const n = nameOfMaterial(val(L?.RelatingMaterial)); if (n) for (const e of refs(L?.RelatedObjects)) matName.set(e, String(n)); }
    for (const r of ids(W.IFCRELDEFINESBYTYPE)) { const L = line(r); const n = matName.get(val(L?.RelatingType)); if (n) for (const e of refs(L?.RelatedObjects)) if (!matName.has(e)) matName.set(e, n); }

    const skip = new Set([W.IFCSPACE, W.IFCOPENINGELEMENT, W.IFCSITE].filter(Boolean));
    const scene = { format: "bimja-render-scene", version: 1, project: name || "IFC model", units: "m", up: "z", levels: [], materials: {}, elements: [],
      source: { from: "ifc", file, schema, origin_offset_m: [0, 0, 0], note: "Presentation geometry read from IFC by BIMja Render (web-ifc). Not a survey or engineering output." } };
    const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; let triangles = 0, products = 0, skipped = 0;
    const els = new Map();
    api.StreamAllMeshes(id, (mesh, index, total) => {
      const eid = mesh.expressID; const L = line(eid); const type = L?.type;
      if (skip.has(type)) { skipped++; return; }
      const ifcClass = cls(api.GetNameFromTypeCode(type) || "IFCBUILDINGELEMENTPROXY"); const mname = matName.get(eid) || null;
      let el = els.get(eid);
      for (let g = 0; g < mesh.geometries.size(); g++) {
        const pg = mesh.geometries.get(g); if (pg.geomType != null && pg.geomType !== 0) continue;
        const geom = api.GetGeometry(id, pg.geometryExpressID);
        const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize()); const ix = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
        const T = pg.flatTransformation; const n = v.length / 6; const verts = new Array(n);
        for (let k = 0; k < n; k++) { const x = v[k * 6], y = v[k * 6 + 1], z = v[k * 6 + 2];
          // web-ifc is y-up (column-major 4x4); BIMja scenes are z-up: (x, y, z) -> (x, -z, y)
          const X = T[0] * x + T[4] * y + T[8] * z + T[12], Y = T[1] * x + T[5] * y + T[9] * z + T[13], Z = T[2] * x + T[6] * y + T[10] * z + T[14];
          const p = [r4(X), r4(-Z), r4(Y)]; verts[k] = p; for (let c = 0; c < 3; c++) { if (p[c] < bbox[c]) bbox[c] = p[c]; if (p[c] > bbox[c + 3]) bbox[c + 3] = p[c]; } }
        const faces = new Array(ix.length / 3); for (let k = 0; k < faces.length; k++) faces[k] = [ix[k * 3], ix[k * 3 + 1], ix[k * 3 + 2]];
        geom.delete(); if (!faces.length) continue; triangles += faces.length;
        const color = pg.hasColor === false ? "#c8c8c8" : hex(pg.color); const opacity = Math.max(0.05, Math.min(1, pg.color.w ?? 1));
        const rm = renderMaterialFor({ material: mname || "", ifcClass, color, opacity }); const mid = `ifc-${(mname || ifcClass).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}-${color.slice(1)}${opacity < 1 ? `-t${Math.round(opacity * 100)}` : ""}`;
        if (!scene.materials[mid]) scene.materials[mid] = rm;
        if (!el) { const st = findStorey(eid); el = { id: val(L?.GlobalId) || `ifc${eid}`, express_id: eid, name: String(val(L?.Name) || ifcClass).slice(0, 200), ifc_class: ifcClass, discipline: disciplineOf(ifcClass),
          category: val(L?.ObjectType) || null, material: mname, storey: st != null ? storeyName.get(st) : null, render_material: mid, color, parts: [] }; els.set(eid, el); scene.elements.push(el); products++; }
        el.parts.push({ material: mname, render_material: mid, verts, faces });
      }
      if (onProgress && (index % 200 === 0 || index === total - 1)) onProgress(index + 1, total);
    });
    // storey elevations in the scene frame: the lowest point of each storey's elements is the best guess after the origin shift
    const lowest = new Map(); for (const e of scene.elements) { if (!e.storey) continue; let z = Infinity; for (const p of e.parts) for (const v of p.verts) if (v[2] < z) z = v[2]; if (z < (lowest.get(e.storey) ?? Infinity)) lowest.set(e.storey, z); }
    const slabTop = new Map(); for (const e of scene.elements) { if (!e.storey || !/Slab/.test(e.ifc_class)) continue; let z = -Infinity; for (const p of e.parts) for (const v of p.verts) if (v[2] > z) z = v[2]; const cur = slabTop.get(e.storey); if (cur == null || z < cur) slabTop.set(e.storey, z); }
    scene.levels = levels.filter((l) => lowest.has(l.name)).map((l) => ({ name: l.name, z: r4(slabTop.get(l.name) ?? lowest.get(l.name)) })).sort((a, b) => a.z - b.z);
    try { const m = api.GetCoordinationMatrix(id); if (m?.length === 16) scene.source.origin_offset_m = [r4(-m[12]), r4(m[14]), r4(-m[13])]; } catch { /* older web-ifc */ }
    if (!scene.elements.length) warnings.push("no body geometry found in this IFC");
    const span = bbox[3] - bbox[0] + bbox[4] - bbox[1]; if (span > 20000) warnings.push(`the model spans ${Math.round(span)} m: check the IFC units`);
    return { scene, triangles, bbox: scene.elements.length ? bbox.map((n) => Math.round(n * 100) / 100) : null, warnings,
      stats: { schema, products, skipped_spaces_openings: skipped, triangles, materials: Object.keys(scene.materials).length, storeys: scene.levels.length, seconds: Math.round((Date.now() - t0) / 100) / 10 } };
  } finally { api.CloseModel(id); }
}

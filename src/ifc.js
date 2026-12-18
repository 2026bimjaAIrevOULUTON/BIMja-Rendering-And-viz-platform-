// Write a BIMja render scene as a small IFC4 file: one triangulated (tessellated) body per element, its colour,
// its IFC class, and a property set with where it came from. Reference geometry for viewing, not a design model:
// there are no walls with layers, openings or quantities, only the shapes Navisworks showed.
// The IFC is the input That Open Company's IfcImporter turns into Fragments (src/fragments.js).
import { createHash } from "node:crypto"; import { expandPart } from "./instances.js";

const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
/** A stable 22-character IFC GlobalId from any string (the same element always gets the same id). */
export function ifcGuid(seed) { let n = BigInt("0x" + createHash("sha1").update(String(seed)).digest("hex").slice(0, 32)); const c = new Array(22);
  for (let i = 21; i >= 0; i--) { c[i] = B64[Number(n & 63n)]; n >>= 6n; } return c.join(""); }
/** STEP string: quotes doubled, backslashes doubled, anything outside printable ASCII as \X2\...\X0\. */
export const stepStr = (s) => "'" + String(s ?? "").replace(/\\/g, "\\\\").replace(/'/g, "''").replace(/[^\x20-\x7e]+/g, (m) => "\\X2\\" + [...m].map((ch) => { const cp = ch.codePointAt(0); return cp > 0xffff ? "" : cp.toString(16).toUpperCase().padStart(4, "0"); }).join("") + "\\X0\\") + "'";
/** STEP real: always has a decimal point, never an exponent, 0.1 mm resolution. */
export const stepNum = (n) => { const r = Math.round(n * 1e4) / 1e4; if (Object.is(r, -0) || r === 0) return "0."; const s = r.toFixed(4).replace(/0+$/, ""); return s; };

// IFC4 classes this writer knows, with how many attributes follow the 8 every IfcElement has (PredefinedType and so on).
const CLASSES = { IfcWall: 1, IfcSlab: 1, IfcRoof: 1, IfcCovering: 1, IfcCurtainWall: 1, IfcPlate: 1, IfcMember: 1, IfcBeam: 1, IfcColumn: 1, IfcStair: 1, IfcRamp: 1, IfcRailing: 1,
  IfcFooting: 1, IfcFurniture: 1, IfcDuctSegment: 1, IfcPipeSegment: 1, IfcCableCarrierSegment: 1, IfcLightFixture: 1, IfcGeographicElement: 1, IfcBuildingElementProxy: 1, IfcDoor: 5, IfcWindow: 5 };

/**
 * Scene -> IFC4 text. Geometry stays in the scene frame (metres, z up). Faces with more than 3 corners are fanned into triangles.
 * opts: { name, source: { file, origin_offset_m } }
 */
export function sceneToIfc(scene, { name = scene.project || "BIMja Render model", source = scene.source || {} } = {}) {
  const L = []; let id = 0; const add = (s) => { L.push(`#${++id}=${s};`); return `#${id}`; };
  const seed = (k) => ifcGuid(`${source.file || name}|${k}`); const label = source.from === "usd" ? "OpenUSD" : "Navisworks";
  const origin = add("IFCCARTESIANPOINT((0.,0.,0.))"), z = add("IFCDIRECTION((0.,0.,1.))"), x = add("IFCDIRECTION((1.,0.,0.))"), axis = add(`IFCAXIS2PLACEMENT3D(${origin},${z},${x})`);
  const ctx = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${axis},$)`), body = add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);
  const units = [".LENGTHUNIT.,$,.METRE.", ".AREAUNIT.,$,.SQUARE_METRE.", ".VOLUMEUNIT.,$,.CUBIC_METRE.", ".PLANEANGLEUNIT.,$,.RADIAN."].map((u) => add(`IFCSIUNIT(*,${u})`));
  const project = add(`IFCPROJECT('${seed("project")}',$,${stepStr(name)},${stepStr(`Reference geometry exported from ${label} by BIMja Render`)},$,$,$,(${ctx}),${add(`IFCUNITASSIGNMENT((${units.join(",")}))`)})`);
  const sitePl = add(`IFCLOCALPLACEMENT($,${axis})`), site = add(`IFCSITE('${seed("site")}',$,'Site',$,$,${sitePl},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bldPl = add(`IFCLOCALPLACEMENT(${sitePl},${axis})`), bld = add(`IFCBUILDING('${seed("building")}',$,${stepStr(name)},$,$,${bldPl},$,$,.ELEMENT.,$,$,$)`);
  const stPl = add(`IFCLOCALPLACEMENT(${bldPl},${axis})`), storey = add(`IFCBUILDINGSTOREY('${seed("storey")}',$,${stepStr(`${label} selection`)},$,$,${stPl},$,$,.ELEMENT.,0.)`);
  add(`IFCRELAGGREGATES('${seed("agg1")}',$,$,$,${project},(${site}))`); add(`IFCRELAGGREGATES('${seed("agg2")}',$,$,$,${site},(${bld}))`); add(`IFCRELAGGREGATES('${seed("agg3")}',$,$,$,${bld},(${storey}))`);
  const styles = new Map(); const style = (hex, opacity) => { const k = `${hex}|${opacity}`; if (styles.has(k)) return styles.get(k); const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const s = add(`IFCSURFACESTYLE(${stepStr(hex)},.BOTH.,(${add(`IFCSURFACESTYLESHADING(${add(`IFCCOLOURRGB($,${stepNum(r)},${stepNum(g)},${stepNum(b)})`)},${stepNum(1 - opacity)})`)}))`); styles.set(k, s); return s; };
  const usedGuids = new Set([seed("project"), seed("site"), seed("building"), seed("storey")]); const props0 = (pairs) => pairs.some(([, v]) => v != null && v !== "");
  const elements = []; let triangles = 0; const protos = scene.prototypes || {}; const maps = new Map();
  // A repeated part (one prototype part, see src/instances.js) is written once as an IfcRepresentationMap and placed by an IfcMappedItem.
  const faceSet = (verts, faces) => { const tri = []; for (const f of faces) for (let k = 1; k + 1 < f.length; k++) tri.push([f[0] + 1, f[k] + 1, f[k + 1] + 1]);
    const list = add(`IFCCARTESIANPOINTLIST3D((${verts.map((v) => `(${v.map(stepNum).join(",")})`).join(",")}))`); return { fs: add(`IFCTRIANGULATEDFACESET(${list},$,$,(${tri.map((t) => `(${t.join(",")})`).join(",")}),$)`), n: tri.length }; };
  const colourOf = (e) => { const mat = scene.materials?.[e.render_material] || {}; const hex = /^#[0-9a-f]{6}$/i.test(e.color || mat.color || "") ? (e.color || mat.color) : "#bfbfbf"; return [hex.toLowerCase(), mat.opacity ?? 1]; };
  const dir = (a, b, c) => add(`IFCDIRECTION((${stepNum(a)},${stepNum(b)},${stepNum(c)}))`);
  for (const e of scene.elements || []) {
    const pts = [], tri = [];
    if (e.parts?.length === 1 && e.parts[0].proto != null && protos[e.parts[0].proto]) {
      const p = e.parts[0], pr = protos[p.proto], [hex, op] = colourOf(e), key = `${p.proto}|${hex}|${op}`; let mp = maps.get(key);
      if (!mp) { const { fs, n } = faceSet(pr.verts, pr.faces); add(`IFCSTYLEDITEM(${fs},(${style(hex, op)}),$)`);
        mp = { map: add(`IFCREPRESENTATIONMAP(${axis},${add(`IFCSHAPEREPRESENTATION(${body},'Body','Tessellation',(${fs}))`)})`), n }; maps.set(key, mp); }
      const m = p.matrix; const op3 = add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D(${dir(m[0], m[4], m[8])},${dir(m[1], m[5], m[9])},${add(`IFCCARTESIANPOINT((${stepNum(m[3])},${stepNum(m[7])},${stepNum(m[11])}))`)},1.,${dir(m[2], m[6], m[10])})`);
      triangles += mp.n;
      const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${body},'Body','MappedRepresentation',(${add(`IFCMAPPEDITEM(${mp.map},${op3})`)}))`)}))`);
      elements.push(product(e, shape)); continue;
    }
    for (const p0 of e.parts || []) { const p = expandPart(p0, protos); const o = pts.length; for (const v of p.verts) pts.push(v); for (const f of p.faces) for (let k = 1; k + 1 < f.length; k++) tri.push([f[0] + o + 1, f[k] + o + 1, f[k + 1] + o + 1]); }
    if (!tri.length) continue; triangles += tri.length;
    const list = add(`IFCCARTESIANPOINTLIST3D((${pts.map((v) => `(${v.map(stepNum).join(",")})`).join(",")}))`);
    const faces = add(`IFCTRIANGULATEDFACESET(${list},$,$,(${tri.map((t) => `(${t.join(",")})`).join(",")}),$)`);
    const mat = scene.materials?.[e.render_material] || {}; const hex = /^#[0-9a-f]{6}$/i.test(e.color || mat.color || "") ? (e.color || mat.color) : "#bfbfbf";
    add(`IFCSTYLEDITEM(${faces},(${style(hex.toLowerCase(), mat.opacity ?? 1)}),$)`);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${body},'Body','Tessellation',(${faces}))`)}))`);
    elements.push(product(e, shape));
  }
  function product(e, shape) {
    const cls = CLASSES[e.ifc_class] ? e.ifc_class : "IfcBuildingElementProxy"; const extra = Array(CLASSES[cls]).fill("$").join(",");
    // The source's own GlobalId is kept when it is a valid, not yet used IFC GlobalId, so the web viewer and the source agree on ids.
    let guid = typeof e.global_id === "string" && /^[0-9A-Za-z_$]{22}$/.test(e.global_id) && !usedGuids.has(e.global_id) ? e.global_id : seed(`el|${e.id}`); usedGuids.add(guid);
    const el = add(`${cls.toUpperCase()}('${guid}',$,${stepStr(e.name || e.id)},$,${stepStr(e.category || "")},${add(`IFCLOCALPLACEMENT(${stPl},${axis})`)},${shape},${stepStr(e.id)},${extra})`);
    const single = (k, v) => add(`IFCPROPERTYSINGLEVALUE(${stepStr(k)},$,IFCLABEL(${stepStr(String(v).slice(0, 255))}),$)`);
    const pset = (psName, pairs, key) => { const props = pairs.filter(([, v]) => v != null && v !== "" && typeof v !== "object").map(([k, v]) => single(k, v));
      if (props.length) add(`IFCRELDEFINESBYPROPERTIES('${seed(`rel|${key}|${e.id}`)}',$,$,$,(${el}),${add(`IFCPROPERTYSET('${seed(`ps|${key}|${e.id}`)}',$,${stepStr(psName)},$,(${props.join(",")}))`)})`); };
    const src = [["Source id", e.id], [`${label} category`, e.category], [`${label} layer`, e.source_layer], ["Source file", e.source_file], ["Storey", e.storey], ["Source path", e.source_path]];
    if (props0(src)) { const ps = src.filter(([, v]) => v != null && v !== "").map(([k, v]) => single(k, v));
      add(`IFCRELDEFINESBYPROPERTIES('${seed(`rel|${e.id}`)}',$,$,$,(${el}),${add(`IFCPROPERTYSET('${seed(`ps|${e.id}`)}',$,'BIMja_Source',$,(${ps.join(",")}))`)})`); }
    // The source's own property sets (USD ifc:pset:* attributes, Navisworks property tabs), capped so one item can't flood the file.
    if (e.properties && typeof e.properties === "object") { const flat = [];
      Object.entries(e.properties).slice(0, 40).forEach(([ps, vals], i) => { if (vals && typeof vals === "object") pset(String(ps).slice(0, 255), Object.entries(vals).slice(0, 200), `p${i}`); else flat.push([ps, vals]); });
      if (flat.length) pset("Properties", flat.slice(0, 200), "flat"); }
    return el;
  }
  if (elements.length) add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${seed("contained")}',$,$,$,(${elements.join(",")}),${storey})`);
  const stamp = new Date().toISOString().slice(0, 19);
  const text = ["ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    `FILE_NAME(${stepStr(`${name}.ifc`)},'${stamp}',(''),(''),'BIMja Render','BIMja Render','');`, "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;", ...L, "ENDSEC;", "END-ISO-10303-21;", ""].join("\n");
  return { text, elements: elements.length, triangles };
}

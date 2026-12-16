// Presentation materials by component: what an element is (its Navisworks or Revit category, IFC class, name, layer and
// material name) -> a render material, so a model straight from Navisworks renders with asphalt roads, glass, steel,
// concrete and planting rather than its review colours. Presentation only: the model itself is never changed.
//
// The element's material name is tested first (MATERIAL_RULES), then the component rules in order against each text;
// the first match wins. Glass comes before walls (curtain walls) and roads
// before slabs. People and agents can still restyle anything afterwards with viz_set_material, which wins.
import { MATERIAL_PRESETS } from "./viz.js";

export const COMPONENT_PRESETS = {
  asphalt: { name: "asphalt", color: "#3a3b3d", roughness: 0.92, pattern: "concrete" },
  "road marking": { name: "road marking", color: "#e9e6dc", roughness: 0.7 },
  "metal roof": { name: "metal roof", color: "#6d7378", roughness: 0.45, metalness: 0.6 },
  "metal cladding": { name: "metal cladding", color: "#c3c6c8", roughness: 0.4, metalness: 0.7 },
  galvanised: { name: "galvanised steel", color: "#b2b6b9", roughness: 0.35, metalness: 0.85 },
  "painted pipe": { name: "painted pipe", color: "#8f9aa1", roughness: 0.45, metalness: 0.4 },
  equipment: { name: "equipment", color: "#d6d9dc", roughness: 0.5, metalness: 0.25 },
  water: { name: "water", color: "#1d2c33", roughness: 0.02 },
  marble: { name: "marble", color: "#e8e4dc", roughness: 0.22 },
  sandstone: { name: "sandstone", color: "#c9a77c", roughness: 0.82, pattern: "stone" },
  copper: { name: "copper", color: "#b06f4a", roughness: 0.35, metalness: 0.9 },
};

/** A material name that says what the surface is made of wins over the component rules ("Steel, Paint Finish" on a door). */
export const MATERIAL_RULES = [
  [/glass|glaz/i, "glass"], [/marble/i, "marble"], [/sandstone/i, "sandstone"], [/granite/i, "granite"], [/\bstone|limestone|slate/i, "stone"],
  [/brick|masonry/i, "brick"], [/concrete|cement|precast|screed/i, "concrete"], [/asphalt|tarmac|bitumen/i, "asphalt"],
  [/timber|wood|oak|pine|plywood|veneer/i, "timber"], [/alumin/i, "aluminium"], [/galvani[sz]ed/i, "galvanised"], [/bronze|brass/i, "bronze"], [/copper/i, "copper"],
  [/steel|iron|metal/i, "steel"], [/plaster|gypsum|render|paint/i, "white render"], [/grass|turf|lawn|soil|earth/i, "grass"], [/water/i, "water"],
];

/** [regex, preset name]: preset names come from MATERIAL_PRESETS or COMPONENT_PRESETS. */
export const COMPONENT_RULES = [
  [/water|pond|pool/i, "water"],
  [/road ?mark|line ?mark|lane ?mark|zebra/i, "road marking"],
  [/\broad|carriageway|asphalt|tarmac|bitumen|highway|driveway|parking|car ?park/i, "asphalt"],
  [/kerb|curb/i, "concrete"],
  [/footpath|sidewalk|pavement|paving|paver|hardscape|plaza/i, "paving"],
  [/mullion|transom|window frame|door frame/i, "aluminium"],
  [/glass|glaz|curtain ?(wall|panel)|curtainwall|window|skylight|IfcWindow|IfcCurtainWall/i, "glass"],
  [/railing|handrail|balustrade|guardrail|IfcRailing/i, "black metal"],
  [/door|IfcDoor/i, "timber"],
  [/roof|IfcRoof/i, "metal roof"],
  [/cladding|facade|façade|louvre|louver/i, "metal cladding"],
  [/duct|air terminal|cable tray|conduit|IfcDuct|IfcCableCarrier/i, "galvanised"],
  [/pipe|plumbing|sprinkler|valve|fitting|IfcPipe/i, "painted pipe"],
  [/generator|chiller|transformer|switchgear|\bups\b|\bahu\b|crah|crac|\bracks?\b|cabinet|pump|\btanks?\b|equipment/i, "equipment"],
  [/steel|structural framing|beam|joist|girder|truss|purlin|brac|IfcBeam|IfcMember/i, "steel"],
  [/brick|masonry/i, "brick"],
  [/topograph|toposolid|terrain|grass|lawn|landscape|planting|tree|shrub|IfcGeographicElement/i, "grass"],
  [/furniture|casework|furnishing|seating|IfcFurni/i, "timber"],
  [/ceiling|IfcCovering/i, "white"],
  [/column|IfcColumn/i, "concrete"],
  [/floor|slab|deck|foundation|footing|pile|stair|ramp|IfcSlab|IfcFooting|IfcStair|IfcRamp/i, "concrete"],
  [/concrete|precast/i, "concrete"],
  [/wall|partition|IfcWall/i, "white render"],
];

const preset = (n) => COMPONENT_PRESETS[n] || MATERIAL_PRESETS[n];
/** The preset name for an element, or null when nothing matches. materialName: the name of its current render material, if any. */
export function componentPreset(el, materialName) {
  for (const m of [el.material, materialName]) if (typeof m === "string" && !/^navisworks colour/i.test(m)) for (const [re, name] of MATERIAL_RULES) if (re.test(m)) return name;
  const texts = [el.category, el.name, el.ifc_class, el.source_layer, el.layer, el.material].filter((t) => typeof t === "string" && t);
  for (const t of texts) for (const [re, name] of COMPONENT_RULES) if (re.test(t)) return name;
  return null;
}

/**
 * Give every element of a scene (in place) a presentation material by component. Elements nothing matches keep their own
 * colour. Returns { styled, by_material: { preset: count } }.
 */
export function applyComponentMaterials(scene) {
  scene.materials = scene.materials || {}; const by = {}; let styled = 0;
  for (const e of scene.elements) {
    const n = componentPreset(e, scene.materials[e.render_material]?.name); if (!n) continue; const mid = `auto-${n.replace(/\s+/g, "-")}`;
    if (!scene.materials[mid]) scene.materials[mid] = { ...preset(n) };
    e.render_material = mid; e.color = scene.materials[mid].color; delete e.layer;
    for (const p of e.parts) if (p.material !== "Water") p.material = null;
    by[n] = (by[n] || 0) + 1; styled++;
  }
  return { styled, by_material: by };
}

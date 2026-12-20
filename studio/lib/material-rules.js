// Presentation materials shared by Node (src/viz.js, src/component-materials.js: Blender renders) and the browser
// (studio/lib/render-materials.js: the rendering studio), so both pick the same look for the same element.
// Pure data and one function: no Node or DOM APIs.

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

/** More presentation materials, for what an element is (component rules below). */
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

/** A preset by name (MATERIAL_PRESETS or COMPONENT_PRESETS). */
export const presetByName = (n) => COMPONENT_PRESETS[n] || MATERIAL_PRESETS[n] || null;

/**
 * The preset name for an element, or null when nothing matches: its material name first (MATERIAL_RULES), then what it is
 * (COMPONENT_RULES) against its category, name, class, layer and material. Works on render-scene elements and .bimja elements.
 */
export function presetForElement(el, materialName) {
  for (const m of [el.material, materialName]) if (typeof m === "string" && !/^(navisworks )?colour/i.test(m)) for (const [re, name] of MATERIAL_RULES) if (re.test(m)) return name;
  const texts = [el.category, el.name, el.ifc_class, el.class, el.source_layer, el.layer, el.material].filter((t) => typeof t === "string" && t);
  for (const t of texts) for (const [re, name] of COMPONENT_RULES) if (re.test(t)) return name;
  return null;
}

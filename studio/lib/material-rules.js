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

// ---------------------------------------------------------------- the rendering studio's material library (browser only)
// Everything below is used by the rendering studio (render.html) alone: the Blender renders keep the presets above.
const S = (group, color, roughness, more = {}) => ({ group, color, roughness, ...more });
/** More library materials for the rendering studio, by name. group: where the picker lists it. pattern: a texture drawn on this PC. */
export const STUDIO_PRESETS = {
  // sitework
  "wet asphalt": S("Sitework", "#232427", 0.22, { pattern: "asphalt", clearcoat: 0.7 }), "worn asphalt": S("Sitework", "#5a5b5e", 0.95, { pattern: "asphalt" }),
  "yellow road marking": S("Sitework", "#e2b215", 0.7), gravel: S("Sitework", "#9c968c", 0.95, { pattern: "gravel" }), "pea gravel": S("Sitework", "#b8a98f", 0.95, { pattern: "gravel" }),
  sand: S("Sitework", "#d7c49a", 0.98, { pattern: "sand" }), soil: S("Sitework", "#5b4636", 0.98, { pattern: "soil" }), mulch: S("Sitework", "#4a3527", 0.98, { pattern: "soil" }),
  "dry grass": S("Sitework", "#9a9150", 0.95, { pattern: "grass" }), meadow: S("Sitework", "#6f8a3a", 0.95, { pattern: "grass" }), "artificial turf": S("Sitework", "#3f7d2d", 0.9, { pattern: "grass" }),
  cobblestone: S("Sitework", "#7d7a74", 0.8, { pattern: "cobble" }), "block paving red": S("Sitework", "#9b5a45", 0.85, { pattern: "block" }), "block paving grey": S("Sitework", "#8e8d89", 0.85, { pattern: "block" }),
  "concrete pavers": S("Sitework", "#b3aea4", 0.8, { pattern: "paving" }), "rubber surface": S("Sitework", "#b5482f", 0.95, { pattern: "asphalt" }), "sports court": S("Sitework", "#3f7a54", 0.7),
  // concrete
  "smooth concrete": S("Concrete", "#b4b0a8", 0.6, { pattern: "plaster" }), "dark concrete": S("Concrete", "#6b6964", 0.85, { pattern: "concrete" }), "white concrete": S("Concrete", "#dcd9d2", 0.8, { pattern: "concrete" }),
  "polished concrete": S("Concrete", "#9d9a94", 0.18, { pattern: "concrete", clearcoat: 0.5 }), "precast panels": S("Concrete", "#c2beb6", 0.75, { pattern: "panels" }),
  "board-formed concrete": S("Concrete", "#a39e96", 0.85, { pattern: "planks" }), "concrete block": S("Concrete", "#a8a49c", 0.9, { pattern: "block" }),
  // masonry
  "red brick": S("Masonry", "#9c4a35", 0.85, { pattern: "brick" }), "buff brick": S("Masonry", "#c9a877", 0.85, { pattern: "brick" }), "dark brick": S("Masonry", "#4b3a35", 0.8, { pattern: "brick" }),
  "white brick": S("Masonry", "#e2ddd3", 0.85, { pattern: "brick" }), "grey brick": S("Masonry", "#8a8782", 0.85, { pattern: "brick" }), stucco: S("Masonry", "#cfc8ba", 0.9, { pattern: "plaster" }),
  "sand render": S("Masonry", "#d9c7a3", 0.88, { pattern: "plaster" }), "terracotta render": S("Masonry", "#c27b55", 0.88, { pattern: "plaster" }),
  // stone
  limestone: S("Stone", "#d6ccb6", 0.6, { pattern: "stone" }), travertine: S("Stone", "#d8c9ac", 0.45, { pattern: "stone" }), slate: S("Stone", "#4a4f55", 0.55, { pattern: "slate" }), basalt: S("Stone", "#3c3d3f", 0.6, { pattern: "stone" }),
  "black marble": S("Stone", "#1c1c1e", 0.12, { pattern: "granite", clearcoat: 1 }), "polished granite": S("Stone", "#3a3a3c", 0.12, { pattern: "granite", clearcoat: 0.8 }),
  terrazzo: S("Stone", "#cfc9bf", 0.25, { pattern: "granite", clearcoat: 0.4 }), "rubble wall": S("Stone", "#9a9285", 0.9, { pattern: "cobble" }),
  // metal
  "stainless steel": S("Metal", "#c7cacc", 0.28, { metalness: 1, pattern: "brushed" }), "brushed aluminium": S("Metal", "#c4c7ca", 0.36, { metalness: 1, pattern: "brushed" }),
  chrome: S("Metal", "#e6e8ea", 0.04, { metalness: 1 }), "polished brass": S("Metal", "#c9a04e", 0.15, { metalness: 1 }), gold: S("Metal", "#d4af37", 0.2, { metalness: 1 }),
  "aged copper": S("Metal", "#4f8f7f", 0.65, { metalness: 0.5, pattern: "rust" }), "corten steel": S("Metal", "#8a4a2b", 0.88, { metalness: 0.3, pattern: "rust" }), zinc: S("Metal", "#8d949a", 0.45, { metalness: 0.8 }),
  "cast iron": S("Metal", "#2e2f31", 0.6, { metalness: 0.8 }), "anodised bronze": S("Metal", "#5a4a3c", 0.35, { metalness: 0.9 }), "anodised black": S("Metal", "#1b1c1e", 0.35, { metalness: 0.9 }),
  "painted steel": S("Metal", "#e8e8e6", 0.4, { metalness: 0.3 }), "painted steel red": S("Metal", "#b3261e", 0.4, { metalness: 0.3 }), "painted steel blue": S("Metal", "#2c5f9e", 0.4, { metalness: 0.3 }),
  "painted steel yellow": S("Metal", "#e0b01c", 0.4, { metalness: 0.3 }), "painted steel green": S("Metal", "#3e7a4a", 0.4, { metalness: 0.3 }),
  // roofing and cladding
  "standing seam roof": S("Roofing and cladding", "#6d7378", 0.45, { metalness: 0.6, pattern: "seams" }), "standing seam zinc": S("Roofing and cladding", "#8d949a", 0.45, { metalness: 0.8, pattern: "seams" }),
  "corrugated metal": S("Roofing and cladding", "#aeb3b6", 0.4, { metalness: 0.7, pattern: "corrugated" }), "clay roof tiles": S("Roofing and cladding", "#a8553a", 0.8, { pattern: "rooftile" }),
  "concrete roof tiles": S("Roofing and cladding", "#6f6b66", 0.85, { pattern: "rooftile" }), "slate roof": S("Roofing and cladding", "#474c52", 0.6, { pattern: "slate" }),
  "green roof": S("Roofing and cladding", "#5d7a3a", 0.95, { pattern: "grass" }), "bitumen membrane": S("Roofing and cladding", "#2b2c2e", 0.9, { pattern: "asphalt" }), "white membrane": S("Roofing and cladding", "#e6e6e2", 0.6),
  "timber cladding": S("Roofing and cladding", "#9a6b42", 0.6, { pattern: "planks" }), "dark timber cladding": S("Roofing and cladding", "#3b2a1f", 0.6, { pattern: "planks" }),
  "composite panels": S("Roofing and cladding", "#c9ccce", 0.35, { metalness: 0.5, pattern: "panels" }), "fibre cement panels": S("Roofing and cladding", "#a9a8a3", 0.8, { pattern: "panels" }),
  "terracotta cladding": S("Roofing and cladding", "#b5633f", 0.75, { pattern: "panels" }),
  // glass
  "clear glass": S("Glass", "#e4eef0", 0.02, { opacity: 0.18 }), "blue tinted glass": S("Glass", "#7fa8c9", 0.04, { opacity: 0.38 }), "green tinted glass": S("Glass", "#8fbfa6", 0.04, { opacity: 0.38 }),
  "bronze tinted glass": S("Glass", "#8a6f55", 0.04, { opacity: 0.42 }), "grey tinted glass": S("Glass", "#6f777d", 0.04, { opacity: 0.42 }), "dark glass": S("Glass", "#1f2a30", 0.04, { opacity: 0.6 }),
  "mirror glass": S("Glass", "#cfd8dc", 0.03, { metalness: 1 }), "spandrel glass": S("Glass", "#2f3a40", 0.08, { clearcoat: 1 }),
  // paint
  "off-white paint": S("Paint", "#ece7dc", 0.6), "light grey paint": S("Paint", "#c9cbcc", 0.6), "grey paint": S("Paint", "#8e9194", 0.6), "dark grey paint": S("Paint", "#4a4d50", 0.6), "black paint": S("Paint", "#1c1c1d", 0.6),
  "red paint": S("Paint", "#b3261e", 0.55), "safety yellow paint": S("Paint", "#f2c200", 0.55), "blue paint": S("Paint", "#2c5f9e", 0.55), "green paint": S("Paint", "#3e7a4a", 0.55), "orange paint": S("Paint", "#e2711d", 0.55),
  "gloss white": S("Paint", "#f4f4f2", 0.15, { clearcoat: 0.8 }), "gloss black": S("Paint", "#101011", 0.1, { clearcoat: 1 }), "car paint red": S("Paint", "#9e1b1b", 0.25, { metalness: 0.5, clearcoat: 1 }),
  "car paint silver": S("Paint", "#b8bcc0", 0.25, { metalness: 0.7, clearcoat: 1 }),
  // plastic and rubber
  "white plastic": S("Plastic", "#eeeeec", 0.35), "grey plastic": S("Plastic", "#8c8f92", 0.4), "black plastic": S("Plastic", "#1a1a1b", 0.4), rubber: S("Plastic", "#222223", 0.9),
  "pvc": S("Plastic", "#d9d6cc", 0.4), polycarbonate: S("Plastic", "#dfe9ec", 0.2, { opacity: 0.45 }),
  // wood
  oak: S("Wood", "#b08a5b", 0.55, { pattern: "timber" }), "white oak": S("Wood", "#cdb894", 0.55, { pattern: "timber" }), walnut: S("Wood", "#5a3d2b", 0.5, { pattern: "timber" }), pine: S("Wood", "#d9b98a", 0.6, { pattern: "timber" }),
  teak: S("Wood", "#9a6a3c", 0.5, { pattern: "timber" }), plywood: S("Wood", "#d2b48c", 0.65, { pattern: "timber" }), "weathered timber": S("Wood", "#8b8780", 0.85, { pattern: "planks" }),
  "timber decking": S("Wood", "#8f6642", 0.65, { pattern: "planks" }), "timber flooring": S("Wood", "#a5774a", 0.35, { pattern: "planks", clearcoat: 0.3 }),
  // flooring
  "white ceramic tiles": S("Flooring", "#eceae4", 0.18, { pattern: "tiles", clearcoat: 0.6 }), "grey ceramic tiles": S("Flooring", "#9a9c9c", 0.25, { pattern: "tiles", clearcoat: 0.4 }),
  "dark ceramic tiles": S("Flooring", "#3d3f41", 0.25, { pattern: "tiles", clearcoat: 0.4 }), "grey carpet": S("Flooring", "#6f7276", 1, { pattern: "fabric", sheen: 0.6 }), "blue carpet": S("Flooring", "#3d4f6b", 1, { pattern: "fabric", sheen: 0.6 }),
  "beige carpet": S("Flooring", "#b8a88f", 1, { pattern: "fabric", sheen: 0.6 }), "vinyl flooring": S("Flooring", "#b9b3a6", 0.4), "epoxy floor": S("Flooring", "#8f9396", 0.14, { clearcoat: 0.8 }),
  "raised floor panels": S("Flooring", "#b5b8ba", 0.45, { pattern: "panels", tile: 0.6 }), "rubber flooring": S("Flooring", "#3a3b3d", 0.8),
  // liquid
  "pool water": S("Liquid", "#3fa7c4", 0.02, { opacity: 0.75 }), "shallow water": S("Liquid", "#4f7f86", 0.03, { opacity: 0.7 }),
  // equipment and services
  "dark equipment": S("Equipment and services", "#3a3d40", 0.5, { metalness: 0.4 }), "server rack": S("Equipment and services", "#151617", 0.45, { metalness: 0.6 }),
  "insulation foil": S("Equipment and services", "#c9cdd0", 0.3, { metalness: 1 }), "red pipe": S("Equipment and services", "#b3261e", 0.4, { metalness: 0.3 }),
  "blue pipe": S("Equipment and services", "#2c5f9e", 0.4, { metalness: 0.3 }), "green pipe": S("Equipment and services", "#3e7a4a", 0.4, { metalness: 0.3 }),
  "yellow pipe": S("Equipment and services", "#e0b01c", 0.4, { metalness: 0.3 }), "grey fabric": S("Equipment and services", "#7c7f83", 1, { pattern: "fabric", sheen: 0.5 }),
};
for (const [k, v] of Object.entries(STUDIO_PRESETS)) v.name = k;

/** Where the picker lists the presets shared with the Blender renders. */
const SHARED_GROUPS = {
  glass: "Glass", "frosted glass": "Glass", concrete: "Concrete", "white render": "Masonry", plaster: "Masonry", brick: "Masonry", timber: "Wood", "dark timber": "Wood", stone: "Stone", granite: "Stone",
  steel: "Metal", aluminium: "Metal", bronze: "Metal", "black metal": "Metal", paving: "Sitework", grass: "Sitework", white: "Paint", "clay model": "Paint", asphalt: "Sitework", "road marking": "Sitework",
  "metal roof": "Roofing and cladding", "metal cladding": "Roofing and cladding", galvanised: "Metal", "painted pipe": "Equipment and services", equipment: "Equipment and services", water: "Liquid", marble: "Stone",
  sandstone: "Stone", copper: "Metal",
};
export const MATERIAL_GROUPS = ["Sitework", "Concrete", "Masonry", "Stone", "Metal", "Roofing and cladding", "Glass", "Paint", "Plastic", "Wood", "Flooring", "Liquid", "Equipment and services"];
/** Every library material of the rendering studio by name: the shared presets first (their order is kept: material ids depend on it), then the studio's own. */
export const STUDIO_LIBRARY = { ...MATERIAL_PRESETS, ...COMPONENT_PRESETS, ...STUDIO_PRESETS };
export const groupOf = (name) => STUDIO_PRESETS[name]?.group || SHARED_GROUPS[name] || "Other";

/**
 * A Navisworks or Autodesk material name ("Asphalt - Wet", "Glass - Clear", "Steel - Galvanized", "Paint - Yellow") to the
 * library material that looks like it. keep: the name says the kind of surface but not its colour (a paint, a plastic, a
 * tile), so the model's own colour is kept and only the finish comes from the library.
 * [test on the name, library material, keep the model's colour]: the first match wins, so the specific ones come first.
 */
const NAME_LOOKS = [
  [/mirror/i, "mirror glass"], [/spandrel/i, "spandrel glass"],
  [/(glass|glaz).*(frost|etch|transluc|obscur|satin)|(frost|etch|transluc|obscur)\w*\W+(glass|glaz)/i, "frosted glass"],
  [/(glass|glaz).*blue|blue\W+(glass|glaz)/i, "blue tinted glass"], [/(glass|glaz).*green|green\W+(glass|glaz)/i, "green tinted glass"], [/(glass|glaz).*(bronze|brown)/i, "bronze tinted glass"],
  [/(glass|glaz).*(gr[ae]y|smoke)/i, "grey tinted glass"], [/(glass|glaz).*(dark|black)/i, "dark glass"], [/(glass|glaz).*clear|clear\W+(glass|glaz)/i, "clear glass"], [/glass|glaz/i, "glass"],
  [/polycarbonate|acrylic|perspex|plexi/i, "polycarbonate"],
  [/(asphalt|tarmac|bitumen|blacktop).*wet|wet\W+(asphalt|tarmac)/i, "wet asphalt"], [/(asphalt|tarmac|blacktop).*(worn|old|crack|light|faded)/i, "worn asphalt"], [/membrane|epdm|\btpo\b|roofing felt/i, "bitumen membrane"],
  [/asphalt|tarmac|bitumen|blacktop/i, "asphalt"],
  [/gravel|crushed|ballast|aggregate|pebble/i, "gravel"], [/cobble|\bsetts?\b/i, "cobblestone"], [/sandstone/i, "sandstone"], [/\bsand\b/i, "sand"], [/mulch|bark/i, "mulch"], [/soil|earth|dirt|\bmud\b/i, "soil"],
  [/(grass|turf|lawn).*(artificial|synthetic)|(artificial|synthetic)\W+(grass|turf)|astro ?turf/i, "artificial turf"], [/(grass|turf|lawn).*dry|dry\W+grass/i, "dry grass"], [/grass|turf|lawn/i, "grass"],
  [/pool/i, "pool water"], [/water/i, "water"],
  [/standing seam/i, "standing seam roof"], [/corrugat/i, "corrugated metal"], [/roof\w*\W+.*tile|tile\w*\W+.*roof|clay tile|shingle/i, "clay roof tiles"],
  [/(concrete|cement).*polish|polish\w*\W+concrete/i, "polished concrete"], [/(concrete|cement).*(block|cmu|masonry unit)|\bcmu\b|blockwork/i, "concrete block"], [/(concrete).*(paver|paving)/i, "concrete pavers"],
  [/precast|(concrete).*panel/i, "precast panels"], [/(concrete).*(board|formwork)/i, "board-formed concrete"], [/(concrete).*(smooth|fair)/i, "smooth concrete"], [/(concrete).*(dark|charcoal|black)/i, "dark concrete"],
  [/(concrete).*white/i, "white concrete"], [/concrete|cement|cast-in-place|screed/i, "concrete"],
  [/(brick).*(buff|yellow|cream|sand)/i, "buff brick"], [/(brick).*(dark|black|blue|engineering)/i, "dark brick"], [/(brick).*white/i, "white brick"], [/(brick).*gr[ae]y/i, "grey brick"], [/(brick).*red/i, "red brick"], [/brick|masonry/i, "brick"],
  [/(marble).*black|black\W+marble/i, "black marble"], [/marble/i, "marble"], [/(granite).*polish|polish\w*\W+granite/i, "polished granite"], [/granite/i, "granite"], [/limestone/i, "limestone"], [/travertine/i, "travertine"],
  [/slate/i, "slate"], [/basalt/i, "basalt"], [/terrazzo/i, "terrazzo"], [/\bstone|\brock\b/i, "stone"],
  [/stainless|inox/i, "stainless steel"], [/chrome/i, "chrome"], [/corten|cor-ten|weathering steel|\brust/i, "corten steel"], [/galvani[sz]ed|galvalume/i, "galvanised"],
  [/(alumin\w*).*(anodi[sz]ed).*(black|dark)/i, "anodised black"], [/(alumin\w*).*bronze/i, "anodised bronze"], [/(alumin\w*).*brush|brush\w*\W+alumin/i, "brushed aluminium"], [/alumin/i, "aluminium"],
  [/brass/i, "polished brass"], [/bronze/i, "bronze"], [/(copper).*(patina|aged|verdigris|oxid)/i, "aged copper"], [/copper/i, "copper"], [/zinc/i, "zinc"], [/\bgold\b/i, "gold"], [/cast iron|wrought/i, "cast iron"],
  [/(steel|iron|metal).*(paint|coat|powder|enamel|primer)|(paint|coat)\w*\W+(steel|metal)/i, "painted steel", true], [/steel|iron|metal/i, "steel"],
  [/ceramic|porcelain|\btiles?\b|mosaic/i, "white ceramic tiles", true], [/carpet|\brug\b/i, "grey carpet", true], [/vinyl|linoleum|\blino\b/i, "vinyl flooring", true], [/epoxy|resin/i, "epoxy floor", true],
  [/rubber|neoprene/i, "rubber"], [/fabric|textile|cloth|upholster|canvas/i, "grey fabric", true],
  [/\boak\b/i, "oak"], [/walnut/i, "walnut"], [/pine|spruce|\bfir\b|softwood/i, "pine"], [/teak|mahogany|cherry|cedar/i, "teak"], [/plywood|\bosb\b|\bmdf\b|chipboard/i, "plywood"], [/deck/i, "timber decking"],
  [/(timber|wood).*dark|dark\W+(timber|wood)/i, "dark timber"], [/timber|wood|lumber|veneer|bamboo|glulam|\bclt\b/i, "timber"],
  [/plaster|gypsum|drywall|stucco|render/i, "plaster", true], [/insulation|\bfoil\b/i, "insulation foil"],
  [/(paint|lacquer|enamel).*gloss|gloss\w*\W+(paint|lacquer|enamel)/i, "gloss white", true], [/paint|lacquer|enamel|coating|\bfinish\b/i, "white", true],
  [/plastic|\bpvc\b|polymer|nylon|hdpe|\babs\b|laminate/i, "white plastic", true],
];
/** Is this a material name Navisworks made up from a colour (no real name)? */
export const isColourName = (name) => typeof name !== "string" || !name.trim() || /^((navisworks )?colou?r\b|material \d+$|#[0-9a-f]{3,8}$)/i.test(name.trim());
/** The library look for a Navisworks or Autodesk material name: { preset, keep } or null when the name says nothing. */
export function lookForName(name) {
  if (isColourName(name)) return null; if (STUDIO_LIBRARY[name.trim().toLowerCase()]) return { preset: name.trim().toLowerCase(), keep: false };
  for (const [re, preset, keep] of NAME_LOOKS) if (re.test(name)) return { preset, keep: !!keep };
  return null;
}
const FILE_NODE = /\.(nw[dcf]|ifc|rvt|rfa|dwg|dgn|dxf|skp|fbx|3ds|ifczip|stp|step|glb|gltf|bimja)$/i;
/**
 * The automatic library material of an element in the rendering studio, or null: what it is by its category, name, class
 * and layer (COMPONENT_RULES), else by the branches of the model tree above it, nearest first ("Roads", "Landscape",
 * "Curtain wall"). The names of the model files themselves are not used: a file holds too many kinds of things.
 * The material name is not looked at here: a material with a telling name is drawn as itself, with the library's look (lookForName).
 */
export function studioPresetForElement(el) {
  const texts = [el.category, el.name, el.ifc_class, el.class, el.source_layer, el.layer].filter((t) => typeof t === "string" && t);
  for (const t of texts) for (const [re, name] of COMPONENT_RULES) if (re.test(t)) return name;
  if (Array.isArray(el.path)) for (const t of el.path) if (typeof t === "string" && t && !FILE_NODE.test(t.trim())) for (const [re, name] of COMPONENT_RULES) if (re.test(t)) return name;
  return null;
}

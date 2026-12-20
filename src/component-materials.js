// Presentation materials by component: what an element is (its Navisworks or Revit category, IFC class, name, layer and
// material name) -> a render material, so a model straight from Navisworks renders with asphalt roads, glass, steel,
// concrete and planting rather than its review colours. Presentation only: the model itself is never changed.
//
// The element's material name is tested first (MATERIAL_RULES), then the component rules in order against each text;
// the first match wins. Glass comes before walls (curtain walls) and roads
// before slabs. People and agents can still restyle anything afterwards with viz_set_material, which wins.
import { MATERIAL_PRESETS } from "./viz.js";

export { COMPONENT_PRESETS, MATERIAL_RULES, COMPONENT_RULES } from "../studio/lib/material-rules.js";
import { COMPONENT_PRESETS, MATERIAL_RULES, COMPONENT_RULES } from "../studio/lib/material-rules.js"; // shared with the rendering studio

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

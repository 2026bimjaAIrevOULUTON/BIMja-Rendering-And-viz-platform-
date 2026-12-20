// Which material and visibility each element gets in the rendering studio: rules and automatic materials, as pure functions
// (no three.js), so `npm test` checks them (tests/bimja-studio.mjs). render-materials.js turns the ids into three.js materials.
import { MATERIAL_PRESETS, COMPONENT_PRESETS, presetForElement } from "./material-rules.js";

export const LIBRARY_BASE = 1_000_000;
export const LIBRARY = Object.keys({ ...MATERIAL_PRESETS, ...COMPONENT_PRESETS });
export const libraryId = (name) => { const i = LIBRARY.indexOf(name); return i < 0 ? -1 : LIBRARY_BASE + i; };

// ---------------------------------------------------------------- rules
export const RULE_FIELDS = { material: "Navisworks material", category: "Category", class: "Class", layer: "Layer", name: "Name", source: "Source file", batch: "Batch", all: "Everything" };
/** Does a rule's match pick this element? { field, text } (text: part of the value, case ignored; "*" or field "all": everything). */
export function ruleMatches(rule, el, model, fileMaterialName) {
  if (rule.field === "all" || rule.text === "*") return true; const t = String(rule.text || "").toLowerCase(); if (!t) return false;
  const v = rule.field === "batch" ? model.manifest.batch?.name : rule.field === "material" ? el.material || fileMaterialName : rule.field === "class" ? el.class || el.ifc_class : el[rule.field];
  return typeof v === "string" && v.toLowerCase().includes(t);
}
/**
 * Per element of a model: the material id to draw it with (-1 = its own colour) and whether it is hidden.
 * state: { auto: boolean, rules: [{ field, text, material, change }], hide: [{ field, text }] }. Later rules win; rules win over auto.
 * changes: rules with a colour or roughness change get their own material id (registered through register(name, change) -> id).
 */
export function resolveModel(model, elements, state, register = (name) => libraryId(name)) {
  const n = elements.length, material = new Int32Array(n).fill(-1), hidden = new Uint8Array(n); const fileMats = model.manifest.materials || [];
  const autoIds = new Map(); const ruleIds = state.rules.map((r) => register(r.material, r.change));
  for (let e = 0; e < n; e++) { const el = elements[e]; if (!el) continue;
    if (state.auto) { const p = presetForElement(el); if (p) { let id = autoIds.get(p); if (id === undefined) autoIds.set(p, (id = register(p))); material[e] = id; } }
    for (let k = state.rules.length - 1; k >= 0; k--) if (ruleMatches(state.rules[k], el, model, null)) { material[e] = ruleIds[k]; break; }
    for (const h of state.hide) if (ruleMatches(h, el, model, null)) { hidden[e] = 1; break; } }
  return { material, hidden, fileMaterials: fileMats.length };
}

// Which material and visibility each element gets in the rendering studio: rules and automatic materials, as pure functions
// (no three.js), so `npm test` checks them (tests/bimja-studio.mjs). render-materials.js turns the ids into three.js materials.
import { MATERIAL_PRESETS, COMPONENT_PRESETS, presetForElement } from "./material-rules.js"; import { treeKey } from "./model-tree.js";

export const LIBRARY_BASE = 1_000_000;
export const LIBRARY = Object.keys({ ...MATERIAL_PRESETS, ...COMPONENT_PRESETS });
export const libraryId = (name) => { const i = LIBRARY.indexOf(name); return i < 0 ? -1 : LIBRARY_BASE + i; };

// ---------------------------------------------------------------- rules
export const RULE_FIELDS = { material: "Navisworks material", category: "Category", class: "Class", layer: "Layer", name: "Name", source: "Source file", batch: "Batch", tree: "Tree branch", id: "Element id", all: "Everything" };
/** Does a rule's match pick this element? { field, text } (text: part of the value, case ignored; "*" or field "all": everything). */
export function ruleMatches(rule, el, model, fileMaterialName) {
  if (rule.field === "all" || rule.text === "*") return true; const t = String(rule.text || "").toLowerCase(); if (!t) return false;
  if (rule.field === "tree") { if (rule.model && rule.model !== (model.manifest.batch?.name || model.name)) return false; const k = treeKey(el).toLowerCase(); return k === t || k.startsWith(`${t} / `); } // a branch of the model tree, and everything under it
  if (rule.field === "id") return String(el.id ?? "").toLowerCase() === t && (!rule.model || rule.model === (model.manifest.batch?.name || model.name));
  const v = rule.field === "batch" ? model.manifest.batch?.name : rule.field === "material" ? el.material || fileMaterialName : rule.field === "class" ? el.class || el.ifc_class : el[rule.field];
  return typeof v === "string" && v.toLowerCase().includes(t);
}
/** The name a file material is known by in the material editor: the Navisworks material name, or "colour #rrggbb". */
export const fileMaterialName = (m, i) => (m && typeof m.name === "string" && m.name ? m.name : `material ${i}`);

/**
 * Per element of a model: what to draw it with and whether it is hidden.
 * state: { auto: boolean, rules: [{ field, text, material, change }], hide: [{ field, text }], only: [{ field, text }], edits: { [material name]: {...} } }.
 *  - material: Int32Array, the material id a rule gives the element (-1 = none). Later rules win.
 *  - auto: Int32Array, the library material the element gets by what it is (-1 = none), when state.auto is on.
 *  - keep: Uint8Array per file material, 1 = this material was edited in the material editor, so it is drawn as edited and automatic materials leave it alone.
 * Order when drawing (bimja-worker.js): a rule, else an edited file material, else the automatic material, else the file's own.
 * changes: rules with a colour or roughness change get their own material id (registered through register(name, change) -> id).
 */
export function resolveModel(model, elements, state, register = (name) => libraryId(name)) {
  const n = elements.length, material = new Int32Array(n).fill(-1), auto = new Int32Array(n).fill(-1), hidden = new Uint8Array(n); const fileMats = model.manifest.materials || [];
  const autoIds = new Map(); const rules = state.rules || [], hide = state.hide || [], only = state.only || []; const ruleIds = rules.map((r) => register(r.material, r.change));
  const edits = state.edits || {}; const keep = new Uint8Array(fileMats.length); fileMats.forEach((m, i) => { if (edits[fileMaterialName(m, i)]) keep[i] = 1; });
  const memo = new Map(); // elements of one kind get one answer: a heavy model has far fewer kinds than elements
  for (let e = 0; e < n; e++) { const el = elements[e]; if (!el) continue;
    if (state.auto) { const k = `${el.material}\u0001${el.category}\u0001${el.name}\u0001${el.class || el.ifc_class}\u0001${el.layer}`; let p = memo.get(k); if (p === undefined) memo.set(k, (p = presetForElement(el) || null));
      if (p) { let id = autoIds.get(p); if (id === undefined) autoIds.set(p, (id = register(p))); auto[e] = id; } }
    for (let k = rules.length - 1; k >= 0; k--) if (ruleMatches(rules[k], el, model, null)) { material[e] = ruleIds[k]; break; }
    for (const h of hide) if (ruleMatches(h, el, model, null)) { hidden[e] = 1; break; }
    if (only.length && !hidden[e] && !only.some((o) => ruleMatches(o, el, model, null))) hidden[e] = 1; } // "Only this" in the model tree: everything else is hidden
  return { material, auto, keep, hidden, fileMaterials: fileMats.length, autoPresets: [...autoIds.keys()] };
}

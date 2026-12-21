// Which material and visibility each element gets in the rendering studio: rules and automatic materials, as pure functions
// (no three.js), so `npm test` checks them (tests/bimja-studio.mjs). render-materials.js turns the ids into three.js materials.
import { STUDIO_LIBRARY, lookForName, studioPresetForElement } from "./material-rules.js"; import { treeKey } from "./model-tree.js"; import { serviceField } from "./services.js";

export const LIBRARY_BASE = 1_000_000;
export const LIBRARY = Object.keys(STUDIO_LIBRARY); // the presets shared with the Blender renders first, in their old order: a material's id is its place here
export const libraryId = (name) => { const i = LIBRARY.indexOf(name); return i < 0 ? -1 : LIBRARY_BASE + i; };

// ---------------------------------------------------------------- rules
export const RULE_FIELDS = { material: "Navisworks material", category: "Category", class: "Class", layer: "Layer", name: "Name", source: "Source file", batch: "Batch", tree: "Tree branch", service: "Engineering service", discipline: "Discipline", system: "System (layer or branch of the service)", id: "Element id", all: "Everything" };
/** Does a rule's match pick this element? { field, text } (text: part of the value, case ignored; "*" or field "all": everything). */
export function ruleMatches(rule, el, model, fileMaterialName) {
  if (rule.model) { const mf = model.manifest || {}; if (rule.model !== (mf.batch?.name || model.name) && rule.model !== mf.document?.title && rule.model !== String(model.name || "").replace(/\.bimja$/i, "")) return false; } // a rule made for one model (from a selection), named as the studio names it
  if (rule.field === "all" || rule.text === "*") return true; const t = String(rule.text || "").toLowerCase(); if (!t) return false;
  if (rule.field === "tree") { const k = treeKey(el).toLowerCase(); if (rule.item != null) return k === t && String(el.name ?? "").toLowerCase() === String(rule.item).toLowerCase(); return k === t || k.startsWith(`${t} / `); } // a branch of the model tree and everything under it, or (item) the elements of that name directly in it
  if (rule.field === "id") return String(el.id ?? "").toLowerCase() === t;
  if (rule.field === "service" || rule.field === "discipline" || rule.field === "system") { const v = serviceField(rule.field, el); return t === "unclassified" ? !v : v.toLowerCase().includes(t); } /* read from the element's layer, tree, name and source file (services.js); "unclassified": the elements with none */
  const v = rule.field === "batch" ? model.manifest.batch?.name : rule.field === "material" ? el.material || fileMaterialName : rule.field === "class" ? el.class || el.ifc_class : el[rule.field];
  return typeof v === "string" && v.toLowerCase().includes(t);
}
/** The name a file material is known by in the material editor: the Navisworks material name, or "colour #rrggbb". */
export const fileMaterialName = (m, i) => (m && typeof m.name === "string" && m.name ? m.name : `material ${i}`);

/**
 * Material assignments read from Navisworks (Sync from Navisworks), ready to look up for one model: which branch of the
 * tree, or which item in it, carries which Autodesk material now. list: [{ tree: "File / Layer / Node", item?, material, at }].
 * A model exported after an assignment was read is newer than it, so the assignment is left out. Returns (el) -> assignment | null, or null.
 */
export function navLookup(list, model) {
  const created = Date.parse(model.manifest?.created) || 0; const branches = new Map(), items = new Map();
  for (const a of list || []) { if (!a || typeof a.tree !== "string" || !a.material) continue; if (created && a.at && created >= a.at) continue; const k = a.tree.toLowerCase(); if (a.item != null) items.set(`${k}\u0001${String(a.item).toLowerCase()}`, a); else branches.set(k, a); }
  if (!branches.size && !items.size) return null; const memo = new Map();
  return (el) => { const p = Array.isArray(el.path) ? el.path : []; const pk = p.join("\u0001"); let r = memo.get(pk);
    if (!r) { let key = "", best = null; for (let i = p.length - 1; i >= 0; i--) { key = (key ? `${key} / ` : "") + String(p[i] ?? "").toLowerCase(); const b = branches.get(key); if (b) best = b; } memo.set(pk, (r = { key, best })); } // the nearest branch above the element wins, as in Navisworks
    return (items.size && items.get(`${r.key}\u0001${String(el.name ?? "").toLowerCase()}`)) || r.best; };
}

/**
 * Per element of a model: what to draw it with and whether it is hidden.
 * state: { auto: boolean, rules: [{ field, text, material, change }], nav: [assignments from Navisworks], hide: [{ field, text }], only: [{ field, text }], edits: { [material name]: {...} } }.
 *  - material: Int32Array, the material id a rule gives the element, else the one Navisworks assigned since the export (-1 = none). Later rules win.
 *  - auto: Int32Array, the library material the element gets by what it is (-1 = none), when state.auto is on. autoPresets: the ones that are drawn.
 *  - keep: Uint8Array per file material, 1 = drawn as itself: it was edited in the material editor, or (automatic materials on) its
 *    name says what it is ("Asphalt - Wet"), so it gets the library's look under its own name (render-materials.js).
 * Order when drawing (bimja-worker.js): a rule, else Navisworks' assignment, else a kept file material, else the automatic material, else the file's own.
 * register(name, change) -> id: rules with a colour or roughness change get their own material id. navId(material name) -> id of
 * the material an assignment from Navisworks is drawn with (-1: leave the element as it is).
 * counts: how many elements got their material from where: { rule, nav, named, auto, plain }.
 */
export function resolveModel(model, elements, state, register = (name) => libraryId(name), navId = (name) => { const l = lookForName(name); return l ? libraryId(l.preset) : -1; }) {
  const n = elements.length, material = new Int32Array(n).fill(-1), auto = new Int32Array(n).fill(-1), hidden = new Uint8Array(n); const fileMats = model.manifest.materials || [];
  const autoIds = new Map(); const rules = state.rules || [], hide = state.hide || [], only = state.only || []; const ruleIds = rules.map((r) => register(r.material, r.change));
  const edits = state.edits || {}; const keep = new Uint8Array(fileMats.length); const named = new Map(); // material name -> does its name give it a library look?
  const isNamed = (name) => { let v = named.get(name); if (v === undefined) named.set(name, (v = !!state.auto && !!lookForName(name))); return v; };
  fileMats.forEach((m, i) => { const name = fileMaterialName(m, i); if (edits[name] || isNamed(name)) keep[i] = 1; });
  const nav = navLookup(state.nav, model); const navIds = new Map(); const counts = { rule: 0, nav: 0, named: 0, auto: 0, plain: 0 }; const autoUsed = new Set(); // automatic materials that are drawn (not under a rule or an assignment)
  const memo = new Map(); // elements of one kind get one answer: a heavy model has far fewer kinds than elements
  for (let e = 0; e < n; e++) { const el = elements[e]; if (!el) continue;
    if (state.auto) { const k = `${el.category}\u0001${el.name}\u0001${el.class || el.ifc_class}\u0001${el.layer}\u0001${Array.isArray(el.path) ? el.path.join("\u0002") : ""}`; let p = memo.get(k); if (p === undefined) memo.set(k, (p = studioPresetForElement(el) || null));
      if (p) { let id = autoIds.get(p); if (id === undefined) autoIds.set(p, (id = register(p))); auto[e] = id; } }
    const before = counts.auto;
    for (let k = rules.length - 1; k >= 0; k--) if (ruleMatches(rules[k], el, model, null)) { material[e] = ruleIds[k]; break; }
    if (material[e] >= 0) counts.rule++;
    else { const a = nav ? nav(el) : null; let id = -1; if (a && a.material !== el.material) { id = navIds.get(a.material); if (id === undefined) navIds.set(a.material, (id = navId(a.material))); }
      if (id >= 0) { material[e] = id; counts.nav++; } else if (typeof el.material === "string" && (edits[el.material] || isNamed(el.material))) counts.named++; else if (auto[e] >= 0) counts.auto++; else counts.plain++; }
    if (counts.auto > before) autoUsed.add(auto[e]);
    for (const h of hide) if (ruleMatches(h, el, model, null)) { hidden[e] = 1; break; }
    if (only.length && !hidden[e] && !only.some((o) => ruleMatches(o, el, model, null))) hidden[e] = 1; } // "Only this" in the model tree: everything else is hidden
  return { material, auto, keep, hidden, fileMaterials: fileMats.length, autoPresets: [...autoIds.keys()].filter((k) => autoUsed.has(autoIds.get(k))), navMaterials: [...navIds.keys()].filter((k) => navIds.get(k) >= 0), counts };
}

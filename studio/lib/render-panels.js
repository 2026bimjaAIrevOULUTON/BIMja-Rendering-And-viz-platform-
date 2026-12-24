// The rendering studio's workspaces (render.html): the material editor, Photo (JPG and PNG images) and Video (MP4), with
// light, camera, results and projects. Works on whatever render-studio.js has open. No AI: every action is a control here.
import * as THREE from "three";
import { useFrame, runtime, state, renderer, camera, composer, sun, sky, materialHooks, frameHooks, selection, select, selectItems, setSun, aim, currentView, listViews, allViews, tickedViews, fitShadow, prepareFinal, resize, dirty, shadowDirty, api, agentInfo, controls, openSources, removeModel, librarySource, packageSource, modelName, info, esc, setGround, setDisplay, restyle, aimSun, holdRefine, shadowsOn } from "./render-studio.js";
import { softFor, pixelShift } from "./display-styles.js";
import { LIBRARY, LIBRARY_BASE, libraryId, libraryMaterial, resolveModel, RULE_FIELDS, TEXTURES, setEdits, refreshMaterial, appearanceOf, baseOf, setSynced, syncApplies, setNamedLooks, fileBase, lookOf, swatchOf, editFor } from "./render-materials.js";
import { fileMaterialName, navLookup } from "./material-resolve.js";
import { MATERIAL_GROUPS, groupOf, lookForName, isColourName } from "./material-rules.js";
import { treeKey } from "./model-tree.js";
import { viewpointCamera } from "./bimja-decode.js";
import { Mp4Recorder, mp4Support } from "./video-encode.js";
import { walkTimes, cameraAtTime as cameraAt, pathReport, retimeKeys, reverseKeys, moveKeys } from "./walk-path.js";

const $ = (id) => document.getElementById(id);
const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);
const run = (f) => async (...a) => { try { await f(...a); } catch (e) { info(e.message); busy(null); console.warn(e); } };

// ---------------------------------------------------------------- workspaces: Materials, Photo, Video, Interior, Timeline (the last two: render-interior.js)
export function setWorkspace(mode) {
  if (!["materials", "photo", "video", "interior", "annotate", "film"].includes(mode)) mode = "materials"; document.body.dataset.mode = mode; state.workspace = mode;
  for (const b of document.querySelectorAll(".modes [data-mode]")) b.setAttribute("aria-selected", String(b.dataset.mode === mode));
  for (const p of document.querySelectorAll("[data-modes]")) p.hidden = !p.dataset.modes.split(" ").includes(mode);
  $("matEdit").hidden = mode !== "materials" || !editing; if (mode === "video") listWalks(); try { localStorage.setItem("bimja-studio:workspace", mode); } catch {} document.dispatchEvent(new CustomEvent("bimja:workspace", { detail: { mode } })); dirty();
}
for (const b of document.querySelectorAll(".modes [data-mode]")) b.onclick = () => setWorkspace(b.dataset.mode);

// ---------------------------------------------------------------- materials
state.materials = { auto: true, rules: [], nav: [], hide: [], only: [], edits: {} };
const custom = []; const customKey = new Map(); // library materials with a change (a rule's colour) or under another name (a material Navisworks assigned) get their own id from 2,000,000
function register(name, change, label) { const ch = change && Object.keys(change).length ? change : null; if (!ch && !label) return libraryId(name); const k = `${name}|${JSON.stringify(ch || {})}|${label || ""}`; let id = customKey.get(k);
  if (id === undefined) { id = 2_000_000 + custom.length; custom.push({ name, change: ch || {}, label: label || null }); customKey.set(k, id); } return id; }
/** The material an assignment from Navisworks is drawn with: the library's look for its name under its Navisworks name, else the colour Navisworks has for it. */
function navId(name) { const l = lookForName(name); const src = state.materials.synced?.[name]?.base; const own = src ? { color: src.color, opacity: src.opacity ?? 1 } : null;
  if (l && (state.materials.auto || !own)) return register(l.preset, l.keep && own ? own : {}, name); // Navisworks colours: the colour Navisworks has for it, not the library's look
  return own ? register("white", { ...own, roughness: 0.7 }, name) : -1; }
/** The name the material editor knows a material id by. */
const idName = (id) => (id >= 2_000_000 ? custom[id - 2_000_000]?.label || custom[id - 2_000_000]?.name : LIBRARY[id - LIBRARY_BASE]) || null;
materialHooks.library = (id) => (id >= 2_000_000 ? (custom[id - 2_000_000] ? libraryMaterial(custom[id - 2_000_000].name, custom[id - 2_000_000].change, custom[id - 2_000_000].label) : null) : LIBRARY[id - LIBRARY_BASE] ? libraryMaterial(LIBRARY[id - LIBRARY_BASE]) : null);
for (const [k, v] of Object.entries(RULE_FIELDS)) $("ruleField").append(new Option(v, k));
/** Fill a <select> with the library, grouped like the picker. */
function libraryOptions(sel, first) { if (first != null) sel.append(new Option(first, "")); for (const g of [...MATERIAL_GROUPS, "Other"]) { const names = LIBRARY.filter((n) => groupOf(n) === g); if (!names.length) continue; const og = document.createElement("optgroup"); og.label = g; for (const n of names) og.append(new Option(n, n)); sel.append(og); } }
libraryOptions($("ruleMat"));
let applying = null; const resolved = new Map(); let usedLibrary = [], usedNav = []; let counts = { rule: 0, nav: 0, named: 0, auto: 0, plain: 0 }; // model -> the last resolve; library and Navisworks-assigned materials in use; where the elements got their material from
/** Re-apply materials and hiding to every open model (detail cells rebuild; the whole-model overview covers the gap). */
export function applyMaterials() { const p = applyNow(); latestApply = p; return p; } // a call that a newer one overtakes ends when the newer one has applied
/** Apply, and say whether this call was still the newest when it ended: a message about an overtaken call would cover the newer one's. */
async function applyMine() { const p = applyMaterials(); await p; return p === latestApply; }
let latestApply = null;
async function applyNow() {
  if (applying) { clearTimeout(applying.timer); applying.skip(); } const skipped = await new Promise((r) => { applying = { timer: setTimeout(() => r(false), 120), skip: () => r(true) }; }); if (skipped) return latestApply; applying = null; const used = new Set(state.materials.rules.map((r) => r.material)); const nav = new Set(); const c = { rule: 0, nav: 0, named: 0, auto: 0, plain: 0 };
  setNamedLooks(state.materials.auto);
  for (const m of [...resolved.keys()]) if (!runtime.models.includes(m)) resolved.delete(m);
  for (const m of runtime.models) { const els = await runtime.elements(m); const r = resolveModel(m, els, state.materials, register, navId); resolved.set(m, r); for (const p of r.autoPresets) used.add(p); for (const p of r.navMaterials) nav.add(p); for (const k of Object.keys(c)) c[k] += r.counts[k];
    runtime.setOverrides(m, { material: r.material, auto: r.auto, keep: r.keep, hidden: r.hidden }); }
  usedLibrary = [...used]; usedNav = [...nav]; counts = c; listMaterials(); showSelected(); dirty(); saveLocal();
}
setEdits(state.materials.edits, dirty);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** What the materials on screen come from, in one sentence. */
function countsText() {
  const c = counts, total = c.rule + c.nav + c.named + c.auto + c.plain; if (!total) return ""; const bits = [];
  if (c.named) bits.push(`${c.named.toLocaleString()} by their Navisworks material name`); if (c.auto) bits.push(`${c.auto.toLocaleString()} by what they are`); if (c.nav) bits.push(`${c.nav.toLocaleString()} from the last sync with Navisworks`); if (c.rule) bits.push(`${c.rule.toLocaleString()} set by you`);
  if (!state.materials.auto) return `Navisworks colours: ${plural(total, "part")} as in Navisworks${c.rule + c.nav ? ` (${[c.nav ? `${c.nav.toLocaleString()} from the last sync` : "", c.rule ? `${c.rule.toLocaleString()} set by you` : ""].filter(Boolean).join(", ")})` : ""}. Press Automatic materials for library materials.`;
  return `Automatic materials: ${(total - c.plain).toLocaleString()} of ${plural(total, "part")} have a library material${bits.length ? ` (${bits.join(", ")})` : ""}.${c.plain ? ` ${c.plain.toLocaleString()} keep their Navisworks colour: nothing in their name, material or tree branch says what they are. Select them and press Change material.` : ""}`;
}

// ---- the material editor: every material of the open models, and the library materials in use
let editing = null; // the material name in the editor
function materialEntries() {
  const map = new Map(); const edits = state.materials.edits;
  for (const name of usedNav) map.set(name, { name, kind: "navisworks", base: baseOf(name) || { color: state.materials.synced?.[name]?.base.color || "#bfbfbf" } });
  for (const name of usedLibrary) if (!map.has(name)) map.set(name, { name, kind: "library", base: baseOf(name) || { color: "#bfbfbf" } });
  for (const m of runtime.models) (m.manifest.materials || []).forEach((src, i) => { const name = fileMaterialName(src, i); if (!map.has(name)) map.set(name, { name, kind: "model", base: baseOf(name) || fileBase(name, { color: src.color || "#bfbfbf", opacity: src.opacity ?? 1, roughness: src.roughness ?? 0.8, metalness: src.metalness ?? 0, created: Date.parse(m.manifest.created) || 0 }) }); });
  for (const name of Object.keys(edits)) if (!map.has(name)) map.set(name, { name, kind: LIBRARY.includes(name) ? "library" : "model", base: baseOf(name) || { color: "#bfbfbf" } });
  const order = { navisworks: 0, model: 1, library: 2 }; return [...map.values()].sort((a, b) => order[a.kind] - order[b.kind] || (isColourName(a.name) ? 1 : 0) - (isColourName(b.name) ? 1 : 0)); // named materials before plain colours
}
const KIND = { navisworks: "Assigned in Navisworks since the export", model: "Materials from the model", library: "Library materials in use" };
function listMaterials() {
  const box = $("matList"); box.textContent = ""; const f = $("matFilter").value.trim().toLowerCase(); const all = materialEntries(); const edits = state.materials.edits; let group = null;
  $("matNote").textContent = !runtime.models.length ? "" : countsText();
  $("matAuto").classList.toggle("on", !!state.materials.auto); $("matPlain").classList.toggle("on", !state.materials.auto); $("matAuto").setAttribute("aria-pressed", String(!!state.materials.auto)); $("matPlain").setAttribute("aria-pressed", String(!state.materials.auto));
  if (!all.length) { box.innerHTML = "<p class='hint'>Open a model to see its materials.</p>"; return; }
  for (const x of all) { if (f && !x.name.toLowerCase().includes(f) && !String(x.base.look || "").includes(f)) continue;
    if (x.kind !== group) { group = x.kind; const h = document.createElement("small"); h.className = "folder"; h.textContent = KIND[group]; box.append(h); }
    const a = appearanceOf(x.base, editFor(edits, x.name, x.base)); const d = document.createElement("div"); d.className = `item${editing === x.name ? " on" : ""}`; const looks = edits[x.name]?.preset || (edits[x.name] ? null : x.base.look);
    d.innerHTML = `<span class="swatch pic" style="background-image:url(${swatchOf(a, 32)})"></span><span class="grow" title="${esc(x.name)}${looks ? ` (drawn as ${esc(looks)})` : ""}">${esc(x.name)}</span>${edits[x.name] ? "<small>edited</small>" : looks && looks !== x.name ? `<small>${esc(looks)}</small>` : a.opacity < 0.95 ? "<small>glass</small>" : ""}`;
    d.onclick = () => editMaterial(x.name); box.append(d); }
}
$("matFilter").oninput = listMaterials;
libraryOptions($("mePreset"), "(as it is in the model)");
for (const t of ["none", ...TEXTURES, "image"]) $("meTexture").append(new Option(t === "none" ? "No texture" : t === "image" ? "Picture" : t[0].toUpperCase() + t.slice(1), t));
/** Open a material in the editor. */
export function editMaterial(name) {
  editing = name; const base = baseOf(name) || materialEntries().find((x) => x.name === name)?.base || { color: "#bfbfbf" }; const e = state.materials.edits[name]; const a = appearanceOf(base, editFor(state.materials.edits, name, base));
  $("matEdit").hidden = document.body.dataset.mode !== "materials"; $("meName").textContent = name; $("mePreset").value = e?.preset || ""; $("meColor").value = new THREE.Color(a.color).getHexString().replace(/^/, "#");
  $("meSwatch").style.backgroundImage = `url(${swatchOf(a, 96)})`; const looks = e?.preset || (e ? null : base.look);
  $("meLooks").textContent = looks && looks !== name ? `Drawn as the library's "${looks}"${!e && base.keptColour ? " in the model's colour" : ""}. Every part with this material changes with it.` : "Every part drawn with this material changes with it.";
  $("meOpacity").value = a.opacity; $("meOpacityOut").textContent = `${Math.round(a.opacity * 100)}%`; $("meTexture").value = a.texture; $("meTexture").querySelector("option[value=image]").hidden = !a.image;
  $("meTile").value = a.tile || 2; $("meTileOut").textContent = a.texture === "none" ? "" : `${Number(a.tile || 2).toFixed(1)} m`; $("meTile").disabled = a.texture === "none";
  $("meRough").value = a.roughness; $("meRoughOut").textContent = Number(a.roughness).toFixed(2); $("meMetal").value = a.metalness; $("meMetalOut").textContent = Number(a.metalness).toFixed(2);
  $("meCoat").value = a.clearcoat; $("meCoatOut").textContent = Number(a.clearcoat).toFixed(2);
  const said = state.materials.navInfo?.[name] || runtime.models.map((m) => m.manifest.material_info?.[name]).find(Boolean); const rows = said && typeof said === "object" ? Object.entries(said).slice(0, 60) : []; // what Navisworks says about it: from the last sync, else from the export
  $("meNav").hidden = !rows.length; $("meNavRows").innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(typeof v === "object" ? JSON.stringify(v) : v)}</dd>`).join("");
  listMaterials();
}
/** Change the material in the editor: values are merged into its edit (null removes a value); a first edit of one of the model's materials rebuilds the cells once. */
function changeMaterial(change, { replace = false } = {}) {
  if (!editing) return; const edits = state.materials.edits; const had = !!edits[editing]; const e = replace ? { ...change } : { ...(editFor(edits, editing, baseOf(editing)) || {}), ...change }; // a first edit starts from what is on screen for (const k of Object.keys(e)) if (e[k] == null) delete e[k];
  if (Object.keys(e).length) edits[editing] = e; else delete edits[editing]; refreshMaterial(editing); restyle(); // the white and line styles draw glass differently from solid parts
  if (had !== !!edits[editing]) applyMaterials(); else { saveLocal(); } editMaterial(editing);
}
$("mePreset").onchange = (e) => changeMaterial(e.target.value ? { preset: e.target.value } : {}, { replace: true });
$("mePick").onclick = run(async () => { if (!editing) return; const p = await pickMaterial({ title: `Library material for ${editing}`, hint: "Every part drawn with this material gets the look you pick. You can still change its colour, texture and finish afterwards." }); if (p) changeMaterial({ preset: p.name }, { replace: true }); });
$("meColor").oninput = (e) => changeMaterial({ color: e.target.value });
$("meOpacity").oninput = (e) => changeMaterial({ opacity: Number(e.target.value) });
$("meTexture").onchange = (e) => changeMaterial({ texture: e.target.value });
$("meTile").oninput = (e) => changeMaterial({ tile: Number(e.target.value) });
$("meRough").oninput = (e) => changeMaterial({ roughness: Number(e.target.value) });
$("meMetal").oninput = (e) => changeMaterial({ metalness: Number(e.target.value) });
$("meCoat").oninput = (e) => changeMaterial({ clearcoat: Number(e.target.value) });
$("meReset").onclick = () => changeMaterial({}, { replace: true });
$("meImage").onchange = run(async (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f || !editing) return; const bmp = await createImageBitmap(f); const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  changeMaterial({ image: c.toDataURL("image/jpeg", 0.85), texture: "image", color: "#ffffff", tile: state.materials.edits[editing]?.tile || 2 }); });
$("meSelect").onclick = run(async () => { if (!editing) return; const items = []; let n = 0; // in every open model
  for (const m of runtime.models) { const els = await runtime.elements(m); const list = [];
    for (let e = 0; e < els.length; e++) { const el = els[e]; if (!el) continue; if (drawnWith(m, e, el) === editing) list.push(e); }
    if (list.length) { items.push({ model: m, elements: list, label: `Material: ${editing}`, from: "material", material: editing }); n += list.length; } }
  if (items.length) { await selectItems(items, { from: "material" }); info(`${n.toLocaleString()} elements use ${editing}${items.length > 1 ? ` in ${items.length} models` : runtime.models.length > 1 ? ` in ${modelName(items[0].model)}` : ""}.`); return; }
  info("This export does not say which elements use that colour. Export again with the current add-in to get material names."); });
$("matAuto").onclick = run(async () => { state.materials.auto = true; $("autoMat").checked = true; if (await applyMine()) info(countsText()); });
$("matPlain").onclick = run(async () => { state.materials.auto = false; $("autoMat").checked = false; if (await applyMine()) info("Showing the colours from Navisworks. Your own edits and changes are kept."); });
$("autoMat").onchange = (e) => { state.materials.auto = e.target.checked; applyMaterials(); };

// ---- Sync from Navisworks: the materials as they are now in the open Navisworks model (through the add-in)
/**
 * Read Navisworks' materials and use them here: a colour that changed there since the export is taken over, and an Autodesk
 * material assigned to a branch or an item since the export is drawn here under its Navisworks name, with the library's look
 * when the name says what it is. Navisworks reads what is selected there, else what was exported, else the whole model.
 * quiet: after Send / Update (no message unless something changed; no error when Navisworks is not connected).
 */
export async function syncFromNavisworks({ quiet = false } = {}) {
  if (!quiet) info("Asking Navisworks for its materials..."); let r;
  try { r = await (await api("/render-studio/navisworks-materials?scope=auto")).json(); } catch (e) { if (quiet) return null; throw e; }
  let n = 0, known = 0; const at = Date.now();
  // the open models' materials by name, as exported (read from the files, so it does not matter which cells have streamed in yet)
  const mine = new Map(); for (const m of runtime.models) (m.manifest.materials || []).forEach((src, i) => { const name = fileMaterialName(src, i); if (!mine.has(name)) mine.set(name, []); mine.get(name).push({ color: src.color || "#bfbfbf", opacity: src.opacity ?? 1, created: Date.parse(m.manifest.created) || 0 }); });
  const S = { ...(state.materials.synced || {}) }; const info2 = { ...(state.materials.navInfo || {}) };
  // a material of this model is changed only when Navisworks no longer has its colour under that name (it was changed there since the export)
  for (const m of r.materials || []) { if (!m?.name) continue; const base = { color: m.color, opacity: m.opacity ?? 1 }; const now = [...(m.colours?.length ? m.colours : []).map((v) => ({ color: v.color, opacity: v.opacity ?? 1 })), base]; const next = { base, now, at };
    if (m.info && typeof m.info === "object" && Object.keys(m.info).length) info2[m.name] = m.info; // the rows of Navisworks' Autodesk Material tab: { property: value }
    const list = mine.get(m.name); if (list) { known++; if (list.some((b) => syncApplies(next, b))) n++; } S[m.name] = next; }
  // the Autodesk materials on branches and items: kept where a part of an open model has another material in its file
  const rows = (r.assignments || []).filter((a) => a && typeof a.tree === "string" && a.material).map((a) => ({ tree: a.tree, ...(a.item != null ? { item: String(a.item) } : {}), material: String(a.material), at }));
  const keyOf = (a) => `${a.tree.toLowerCase()}\u0001${a.item != null ? a.item.toLowerCase() : "\u0002"}`; const hit = new Map(); let parts = 0;
  for (const m of runtime.models) { const look = navLookup(rows, { manifest: {} }); if (!look) break; const els = await runtime.elements(m); for (const el of els) { if (!el) continue; const a = look(el); if (a && a.material !== el.material) { hit.set(keyOf(a), a); parts++; } } }
  // a full read of the whole model replaces what was known. Any other read replaces the branches it reports, and forgets what it covered
  // and no longer reports (a material taken off a branch in Navisworks): the add-in names the branches it read (covered).
  const whole = r.scope === "all" && !r.partial && !r.assignments_truncated; const reported = new Set(rows.map(keyOf));
  const roots = !whole && r.covered_complete && !r.assignments_truncated && Array.isArray(r.covered) ? r.covered.filter((c) => typeof c === "string" && c).map((c) => c.toLowerCase()) : [];
  const under = (a) => { const full = (a.item != null ? `${a.tree} / ${a.item}` : a.tree).toLowerCase(); return roots.some((c) => full === c || full.startsWith(`${c} / `)); };
  const old = whole ? [] : (state.materials.nav || []).filter((a) => !reported.has(keyOf(a)) && !under(a));
  const before = (state.materials.nav || []).length; state.materials.nav = [...old, ...hit.values()]; state.materials.synced = S; state.materials.navInfo = info2; setSynced(S);
  const assigned = [...new Set([...hit.values()].map((a) => a.material))]; if (hit.size || before) await applyMaterials(); else { listMaterials(); dirty(); saveLocal(); }
  const read = (r.materials || []).length; const where = r.scope_note ? `, from ${r.scope_note}` : ""; const tail = r.partial ? ` ${r.note || "Navisworks stopped reading early: select less there and sync again."}` : "";
  if (quiet && !n && !hit.size) return r;
  const got = hit.size ? ` ${plural(parts, "part")} got ${assigned.length === 1 ? `the material ${assigned[0]}` : `${assigned.length} materials`} assigned in Navisworks since the export${assigned.length > 1 ? ` (${assigned.slice(0, 4).join(", ")}${assigned.length > 4 ? "..." : ""})` : ""}.` : "";
  info(!read ? `Navisworks has no materials on these items${r.scope_note ? ` (${r.scope_note})` : ""}.${tail}`
    : n ? `Synced from Navisworks: ${n} material${n === 1 ? "" : "s"} changed there since the export and updated here (${read} read${where}).${got} Your own edits stay on top.${state.materials.auto && !hit.size ? " Materials with a telling name keep the library's look: press Navisworks colours to see the model's own." : ""}${tail}`
    : hit.size ? `Synced from Navisworks:${got} ${plural(read, "material")} read${where}.${tail}`
    : known ? `In sync: the ${plural(known, "material")} of this model that Navisworks read ${known === 1 ? "matches" : "match"} (${read} read${where}).${r.autodesk_material_nodes === 0 ? " Navisworks reports no Autodesk materials on these items: they carry colours only." : ""}${tail}`
    : `Navisworks sent ${plural(read, "material")}${where}, none with a name this model uses. Press Send / Update in Navisworks so the names line up.${tail}`);
  return r;
}
$("matSync").onclick = run(() => syncFromNavisworks());

// ---- the library picker: every library material as a picture, by group, with a search
let pickDone = null; let pickGroup = "All";
/** Let the person pick a library material. scope: { selection: text, material: text } adds the choice between the selection only and every part with the material. Resolves { name, scope } or null. */
export function pickMaterial({ title = "Material library", hint = "", scope = null } = {}) {
  const dlg = $("matPick"); if (pickDone) pickDone(null); $("mpTitle").textContent = title; $("mpFor").textContent = hint; $("mpScopeRow").hidden = !scope;
  if (scope) { $("mpScopeSel").textContent = scope.selection; $("mpScopeMat").textContent = scope.material; dlg.querySelector("input[name=mpScope][value=selection]").checked = true; }
  $("mpFind").value = ""; drawPicker(); dlg.showModal(); $("mpFind").focus();
  return new Promise((done) => { pickDone = (v) => { pickDone = null; if (dlg.open) dlg.close(); done(v); }; });
}
let pickJob = 0;
function drawPicker() {
  const f = $("mpFind").value.trim().toLowerCase(); const chips = $("mpGroups"); chips.textContent = "";
  for (const g of ["All", ...MATERIAL_GROUPS]) { const b = document.createElement("button"); b.type = "button"; b.className = `chip${g === pickGroup ? " on" : ""}`; b.textContent = g; b.onclick = () => { pickGroup = g; drawPicker(); }; chips.append(b); }
  const grid = $("mpGrid"); grid.textContent = ""; const names = LIBRARY.filter((n) => (f ? n.includes(f) || groupOf(n).toLowerCase().includes(f) : pickGroup === "All" || groupOf(n) === pickGroup));
  const order = new Map(MATERIAL_GROUPS.map((g, i) => [g, i])); names.sort((a, b) => (order.get(groupOf(a)) ?? 99) - (order.get(groupOf(b)) ?? 99));
  if (!names.length) { grid.innerHTML = "<p class='hint'>No library material has that name. Pick the nearest one, then change its colour and finish in the material editor.</p>"; return; }
  const cards = names.map((n) => { const b = document.createElement("button"); b.type = "button"; b.className = "mp-card"; b.dataset.name = n; b.title = `${n} (${groupOf(n)})`; b.innerHTML = `<span class="mp-pic"></span><span class="mp-name">${esc(n)}</span>`;
    b.onclick = () => pickDone?.({ name: n, scope: $("mpScopeRow").hidden ? null : $("matPick").querySelector("input[name=mpScope]:checked").value }); grid.append(b); return b; });
  const job = ++pickJob; let k = 0; const step = () => { if (job !== pickJob) return; const until = performance.now() + 12; while (k < cards.length && performance.now() < until) { cards[k].firstChild.style.backgroundImage = `url(${swatchOf(lookOf(cards[k].dataset.name), 96)})`; k++; } if (k < cards.length) setTimeout(step, 0); }; step(); // the pictures are drawn a few at a time, so the dialog opens at once
}
$("mpFind").oninput = drawPicker; $("mpClose").onclick = () => pickDone?.(null); $("matPick").addEventListener("close", () => pickDone?.(null));
$("matLibrary").onclick = run(async () => { const d = lastSelected; if (d?.elements?.length) { await changeSelected(); return; } const p = await pickMaterial({ hint: "Nothing is selected: this only shows the library. Select a part in the view or a branch in the model tree first, then press Change material." }); if (p) info(`Select a part or a branch first, then press Change material to give it ${p.name}.`); });

// ---- the selection: change its material (a library material for just this part or branch) or edit the material it is drawn with
let lastSelected = null; let selectedMaterial = null;
/** The name of the material an element is drawn with, as the material editor lists it (or null when the file does not say). */
function drawnWith(model, e, rec) {
  const r = resolved.get(model); const M = state.materials; if (r && r.material[e] >= 0) return idName(r.material[e]);
  if (typeof rec?.material === "string" && (M.edits[rec.material] || (M.auto && lookForName(rec.material)))) return rec.material;
  if (r && r.auto[e] >= 0) return idName(r.auto[e]); return typeof rec?.material === "string" && rec.material ? rec.material : null;
}
const modelKey = (m) => m.manifest.batch?.name || m.name;
/** A selected part as a material rule's match: one element by its id (or its place in the tree), a tree branch, a whole model; null when it is neither. */
function itemMatch(d) {
  if (!d?.model || !d.elements?.length || d.from === "material") return null; const model = modelKey(d.model);
  if (d.elements.length === 1) { const r = d.record || {}; if (r.id != null && r.id !== "") return { field: "id", text: String(r.id), model }; const k = treeKey(r); return k ? { field: "tree", text: k, item: String(r.name ?? ""), model } : null; }
  if (d.branch != null) return d.branch ? { field: "tree", text: d.branch, model } : { field: "all", text: "*", model };
  return null;
}
/** The selected parts (one, or several after Ctrl-click or Shift-click). */
const partsOf = (d) => (d?.items?.length ? d.items : d?.elements?.length ? [d] : []);
/** The whole selection as matches, one per part; null when some part cannot be matched (then only its material as a whole can change). */
function selectionMatches(d) { const out = []; for (const it of partsOf(d)) { const m = itemMatch(it); if (!m) return null; if (!out.some((x) => sameMatch(x, m))) out.push(m); } return out.length ? out : null; }
const sameMatch = (a, b) => a.field === b.field && a.text === b.text && (a.model || "") === (b.model || "") && (a.item ?? null) === (b.item ?? null);
const countOf = (d) => { const parts = partsOf(d); return parts.length === 1 ? parts[0].elements.length : parts.reduce((n, it) => n + it.elements.length, 0); };
function showSelected() {
  const d = lastSelected; const parts = partsOf(d), has = parts.length > 0, one = parts.length === 1 ? parts[0] : null, single = !!one && one.elements.length === 1; selectedMaterial = null;
  if (single) { const r = resolved.get(one.model); const ruled = r && r.material[one.element] >= 0 ? idName(r.material[one.element]) : null; // a change of yours or an assignment from Navisworks; else the material the click hit; else what the file says
    selectedMaterial = d.from === "material" ? d.material : ruled || d.under || drawnWith(one.model, one.element, one.record) || null; }
  else if (has && d.from === "material") selectedMaterial = d.material;
  const matches = has ? selectionMatches(d) : null; const rules = matches ? matches.map((m) => state.materials.rules.findLast?.((r) => sameMatch(r, m))) : []; const mine = rules.length && rules.every(Boolean) && rules.every((r) => r.material === rules[0].material) ? rules[0] : null;
  $("selChange").disabled = !has; $("selEditMat").disabled = !selectedMaterial; $("selEditMat").textContent = selectedMaterial ? `Edit material: ${selectedMaterial}` : "Edit material"; $("selReset").hidden = !rules.some(Boolean);
  const these = parts.length > 1 ? `these ${parts.length.toLocaleString()} parts` : single ? "this part" : "this branch";
  $("selMat").textContent = !has ? "Select a part in the view or a branch in the model tree, then change or edit its material. Ctrl-click selects several." : mine ? `You gave ${these} the material ${mine.material}.` : selectedMaterial ? `Drawn with ${selectedMaterial}.` : parts.length > 1 ? `${parts.length.toLocaleString()} parts selected (${countOf(d).toLocaleString()} elements): Change material gives them all one material.` : one.elements.length > 1 ? `${one.elements.length.toLocaleString()} parts selected: Change material gives them all one material.` : "";
}
document.addEventListener("bimja:selected", (e) => { const d = (lastSelected = e.detail);
  if (d?.elements?.length === 1 && partsOf(d).length === 1) { const r = resolved.get(d.model); d.under = r && r.material[d.element] >= 0 && idName(r.material[d.element]) === d.material ? null : d.material; } // the material under a change of yours is not what the click hit
  showSelected(); });
/** Change material: pick from the library for what is selected (one part, or every selected part at once). */
async function changeSelected() {
  const d = lastSelected; const parts = partsOf(d); if (!parts.length) { info("Select a part in the view or a branch in the model tree first."); return; } setWorkspace("materials");
  const matches = selectionMatches(d); const mat = selectedMaterial; const count = countOf(d), one = parts.length === 1 ? parts[0] : null;
  const what = !one ? `Only these ${parts.length.toLocaleString()} selected parts` : count === 1 ? `Only this part (${one.record?.name || "the selected element"})` : `Only these ${count.toLocaleString()} parts${one.branch ? ` (${one.branch.split(" / ").pop()})` : ""}`;
  const p = await pickMaterial({ title: "Change material", hint: matches ? (one ? "" : `One material for the ${parts.length.toLocaleString()} selected parts (${count.toLocaleString()} elements).`) : `Every part drawn with ${mat} gets the look you pick.`, scope: matches && mat && one ? { selection: what, material: `Every part drawn with ${mat}` } : null }); if (!p) return;
  if (!matches || p.scope === "material") { if (!mat) { info("This selection has no single material to change. Select parts in the view, or branches in the model tree."); return; } editing = mat; changeMaterial({ preset: p.name }, { replace: true }); info(`${mat} now looks like ${p.name}, on every part drawn with it.`); return; }
  const M = state.materials; M.rules = M.rules.filter((r) => !matches.some((m) => sameMatch(r, m))); for (const m of matches) M.rules.push({ ...m, material: p.name }); listRules(); await applyMaterials();
  info(`${count === 1 ? "This part" : !one ? `The ${parts.length.toLocaleString()} selected parts (${count.toLocaleString()} elements)` : `${count.toLocaleString()} parts`} now ${count === 1 ? "has" : "have"} the material ${p.name}. Press Edit material to fine-tune it, or Undo change to go back.`);
}
$("selChange").onclick = run(changeSelected);
$("selEditMat").onclick = () => { if (selectedMaterial) { setWorkspace("materials"); editMaterial(selectedMaterial); $("matEdit").scrollIntoView({ block: "nearest" }); } };
$("selReset").onclick = run(async () => { const matches = selectionMatches(lastSelected); if (!matches) return; const M = state.materials; M.rules = M.rules.filter((r) => !matches.some((m) => sameMatch(r, m))); listRules(); if (await applyMine()) info("The material change on this selection was removed."); });

// ---- rules (advanced): pick elements by a field, give them a library material or hide them
function listRules() {
  const box = $("rules"); box.textContent = ""; const hb = $("hides"); hb.textContent = ""; const M = state.materials; const what = (r) => `${RULE_FIELDS[r.field] || r.field}${r.field === "all" ? "" : r.field === "tree" || r.field === "id" ? `: ${r.text}` : ` contains "${r.text}"`}`;
  M.rules.forEach((r, i) => { const d = document.createElement("div"); d.className = "item"; const c = r.change?.color || appearanceOf(baseOf(r.material) || {}, M.edits?.[r.material]).color;
    d.innerHTML = `<span class="swatch" style="background:${esc(c)}"></span><span class="grow" title="${esc(what(r))}">${esc(what(r))} → ${esc(r.material)}</span><button class="x" title="Remove">✕</button>`;
    d.querySelector(".x").onclick = () => { M.rules.splice(i, 1); listRules(); applyMaterials(); }; box.append(d); });
  const hidden = (list, label) => list.forEach((h, i) => { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow" title="${esc(what(h))}">${label}: ${esc(what(h))}</span><button class="x" title="Show again">✕</button>`;
    d.querySelector(".x").onclick = () => { list.splice(i, 1); listRules(); applyMaterials(); }; hb.append(d); });
  hidden(M.hide, "Hidden"); hidden((M.only ??= []), "Only");
}
/** After a change to the material rules or the hide lists made elsewhere (commands): lists drawn again, materials applied. */
export function rulesChanged() { listRules(); return applyMaterials(); }
const newMatch = () => ({ field: $("ruleField").value, text: $("ruleText").value.trim() || ($("ruleField").value === "all" ? "*" : "") });
$("ruleAdd").onclick = () => { const m = newMatch(); if (!m.text) { info("Type what the value contains, or * for everything."); return; } state.materials.rules.push({ ...m, material: $("ruleMat").value, ...($("ruleUseColor").checked ? { change: { color: $("ruleColor").value } } : {}) }); listRules(); applyMaterials(); };
$("hideAdd").onclick = () => { const m = newMatch(); if (!m.text) return; state.materials.hide.push(m); listRules(); applyMaterials(); };
$("ruleFromSel").onclick = () => { const r = lastSelected?.record; if (!r) { info("Click an element first."); return; } const field = r.category ? "category" : r.class ? "class" : "name"; $("ruleField").value = field; $("ruleText").value = r[field]; $("rulesBox").open = true; };
document.addEventListener("bimja:rules", () => { listRules(); applyMaterials(); }); // the model tree hid or showed something

// ---------------------------------------------------------------- light and environment
const LIGHT = {
  "Clear day": { hour: 11, haze: 3, exposure: 1, sunPow: 1, fill: 1, fog: false },
  "Soft morning": { hour: 8.5, haze: 6, exposure: 1.1, sunPow: 0.8, fill: 1.2, fog: true },
  "Golden hour": { hour: 18.1, haze: 8, exposure: 1.15, sunPow: 1.1, fill: 0.7, fog: true },
  Overcast: { hour: 12, haze: 18, exposure: 1.25, sunPow: 0.15, fill: 1.8, fog: true },
  Dusk: { hour: 19.2, haze: 10, exposure: 1.7, sunPow: 0.35, fill: 0.5, fog: false },
  "Studio soft": { hour: 13, haze: 2, exposure: 1.1, sunPow: 0.45, fill: 1.7, fog: false }, // an even light with a gentle sun: for the white model and for judging materials
};
Object.assign(state.light, { exposure: 1, haze: 4, bloom: false, fog: false, ground: "grass", preset: null });
/**
 * Set the light: any of { hour, haze, exposure, sunPow, fill, fog, bloom, ground, preset }. preset names the choice it came
 * from (shown on the bar over the model); a change of the time or of a slider makes it a light of the person's own.
 * The exposure, the glow, the haze and the ground are drawn by the display style (render-studio.js, applyDisplay).
 */
export function setLight(o = {}) {
  const own = ["hour", "haze", "exposure", "sunPow", "fill", "fog"].some((k) => k in o) && !("preset" in o); Object.assign(state.light, o); const L = state.light; if (own) L.preset = null; if (L.preset && !LIGHT[L.preset]) L.preset = null;
  sky.material.uniforms.turbidity.value = L.haze;
  setGround(L.ground === "none" ? null : libraryMaterial(L.ground === "grass" ? "grass" : L.ground === "paving" ? "paving" : L.ground === "asphalt" ? "asphalt" : "concrete")); // also draws with the new light (applyDisplay)
  $("lightQuick").value = L.preset || "";
  for (const [id, k, fmt] of [["exposure", "exposure", (v) => v.toFixed(2)], ["sunPow", "sunPow", (v) => `${Math.round(v * 100)}%`], ["haze", "haze", (v) => v.toFixed(1)], ["fill", "fill", (v) => `${Math.round(v * 100)}%`]]) { $(id).value = L[k]; $(`${id}Out`).textContent = fmt(Number(L[k])); }
  $("bloom").checked = !!L.bloom; $("fog").checked = !!L.fog; $("groundType").value = L.ground;
  setSun(o.hour != null ? { hour: o.hour } : {}); if (o.hour != null) $("time").value = o.hour; saveLocal();
}
$("lightQuick").append(new Option("Light: your own", ""));
for (const [name, p] of Object.entries(LIGHT)) { const b = document.createElement("button"); b.textContent = name; b.onclick = () => setLight({ ...p, preset: name }); $("lightPresets").append(b); $("lightQuick").append(new Option(`Light: ${name}`, name)); }
$("lightQuick").onchange = (e) => { if (LIGHT[e.target.value]) setLight({ ...LIGHT[e.target.value], preset: e.target.value }); else e.target.value = state.light.preset || ""; };
for (const id of ["exposure", "sunPow", "haze", "fill"]) $(id).oninput = (e) => setLight({ [id]: Number(e.target.value) });
$("bloom").onchange = (e) => setLight({ bloom: e.target.checked }); $("fog").onchange = (e) => setLight({ fog: e.target.checked }); $("groundType").onchange = (e) => setLight({ ground: e.target.value });
for (const [id, key] of [["time", "hour"], ["day", "day"]]) $(id).oninput = (e) => { setSun({ [key]: Number(e.target.value) }); if (key === "hour") { state.light.preset = null; $("lightQuick").value = ""; } saveLocal(); };
$("lat").onchange = (e) => { setSun({ lat: Number(e.target.value) }); saveLocal(); }; $("north").onchange = (e) => { setSun({ north: Number(e.target.value) }); saveLocal(); };
const showFov = () => { $("fov").value = Math.round(camera.fov); $("fovOut").textContent = `${Math.round(camera.fov)}° (${Math.round(12 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))} mm)`; };
$("fov").oninput = (e) => { camera.fov = Number(e.target.value); camera.updateProjectionMatrix(); showFov(); dirty(); }; showFov();

// ---------------------------------------------------------------- Video: stops on a strip under the view, the camera moves from one to the next
// A video ("walk") is a list of keys: { position, target, fov, d: seconds from the stop before, cut: jump here instead of moving, thumb }.
state.walks = []; let walkSel = -1, playing = null;
/** The camera of a video at time t (seconds). Older saves time their keys with t; both work (walk-path.js). */
export const cameraAtTime = (walk, t) => cameraAt(walk, t);
const touch = (w) => { delete w._curves; delete w._times; };
const duration = (w) => walkTimes(w).at(-1) || 0;
const secs = () => Math.max(0.5, Number($("keySecs").value) || 4);
/** What must not be in a picture that is kept (a thumbnail saved with the project): { hide: () => true when it took something out, show: () => {} }. Google's tiles of the live globe are for looking only. */
export const keepHooks = [];
function thumb() { const hid = keepHooks.filter((h) => h.hide()); try { if (hid.length) composer.render(); /* the view again, without what may not be kept */ const c = document.createElement("canvas"); c.width = 160; c.height = 90; const s = renderer.domElement; const k = Math.max(160 / s.width, 90 / s.height); c.getContext("2d").drawImage(s, (160 - s.width * k) / 2, (90 - s.height * k) / 2, s.width * k, s.height * k); return c.toDataURL("image/jpeg", 0.6); } catch { return null; } finally { for (const h of hid) h.show(); if (hid.length) dirty(); } }
function listWalks() {
  const sel = $("walkSel"); sel.textContent = ""; state.walks.forEach((w, i) => sel.append(new Option(`${w.name} (${duration(w).toFixed(1)} s)`, String(i)))); if (walkSel >= state.walks.length) walkSel = state.walks.length - 1; if (walkSel < 0 && state.walks.length) walkSel = 0; sel.value = String(walkSel);
  const box = $("tlKeys"); box.textContent = ""; const w = state.walks[walkSel]; document.dispatchEvent(new CustomEvent("bimja:walks")); /* the timeline marks clips whose video changed */
  $("walkStats").textContent = w && w.keys.length > 1 ? walkLine(w) : ""; if (w && w.keys.length > 1 && document.activeElement !== $("walkLen")) $("walkLen").value = String(Number(duration(w).toFixed(1)));
  if (w && w.keys.length > 240) { box.innerHTML = `<p class="hint">${w.keys.length.toLocaleString()} stops along a drawn path: too many to show one by one. Set length, Reverse and Duplicate work on the whole path (Video panel).</p>`; $("tlTotal").textContent = `${w.keys.length.toLocaleString()} stops · ${duration(w).toFixed(1)} s`; return; }
  if (!w || !w.keys.length) { box.innerHTML = "<p class='hint'>Move to a view and press <b>＋ Add view</b>. Add the next view the same way: the camera travels between them. <b>From views</b> uses your saved and Navisworks viewpoints.</p>"; $("tlTotal").textContent = ""; return; }
  const T = walkTimes(w);
  w.keys.forEach((k, i) => { const d = document.createElement("div"); d.className = "tl-key"; d.dataset.i = String(i);
    d.innerHTML = `${i ? `<div class="tl-gap"><button class="tl-cut" title="${k.cut ? "Cut: the picture jumps to this view. Click for a smooth move." : "Smooth move to this view. Click for a cut."}">${k.cut ? "✂" : "⟶"}</button><input type="number" min="0.2" step="0.5" value="${Number((T[i] - T[i - 1]).toFixed(2))}" title="Seconds from the view before"><small>s</small></div>` : ""}
      <div class="tl-card" title="Go to this view"><div class="tl-thumb"${k.thumb ? ` style="background-image:url(${k.thumb})"` : ""}></div><span>${i + 1}</span><button class="x" title="Remove this view">✕</button><button class="tl-up" title="Replace with the view on screen">⟳</button></div>`;
    d.querySelector(".tl-card").onclick = () => aim(k);
    d.querySelector(".x").onclick = (e) => { e.stopPropagation(); if (i === 0 && w.keys[1]) delete w.keys[1].cut; w.keys.splice(i, 1); touch(w); listWalks(); saveLocal(); };
    d.querySelector(".tl-up").onclick = (e) => { e.stopPropagation(); Object.assign(k, currentView(), { thumb: thumb() }); touch(w); listWalks(); saveLocal(); };
    if (i) { d.querySelector("input").onchange = (e) => { setGap(w, i, Math.max(0.2, Number(e.target.value) || secs())); touch(w); listWalks(); saveLocal(); }; d.querySelector(".tl-cut").onclick = () => { k.cut = !k.cut; touch(w); listWalks(); saveLocal(); }; }
    box.append(d); });
  $("tlTotal").textContent = `${w.keys.length} views · ${duration(w).toFixed(1)} s`;
}
/** Set the seconds between key i-1 and key i (keys saved with absolute times are converted to gaps first). */
function setGap(w, i, s) { const T = walkTimes(w); w.keys.forEach((k, n) => { k.d = n ? T[n] - T[n - 1] : 0; delete k.t; }); w.keys[i].d = s; }
/** A video in a line: metres, time, average speed, and for a drawn walk what was drawn. */
function walkLine(w) { const r = pathReport(w), t = r.seconds >= 120 ? `${Math.floor(r.seconds / 60)} min ${Math.round(r.seconds % 60)} s` : `${r.seconds.toFixed(1)} s`; return `${r.length_m.toLocaleString(undefined, { maximumFractionDigits: 1 })} m in ${t}: ${r.average_speed_m_per_s.toFixed(1)} m/s on average.${r.drawn?.length_m != null ? ` Drawn ${r.drawn.length_m.toFixed(1)} m, steadied ${r.added_by_steadying_m >= 0 ? "+" : ""}${r.added_by_steadying_m.toFixed(1)} m.` : ""}`; }
/** A ready-made camera move (walk-path.js, moveKeys) from a start view, as a new video. name: default the move's name with a number. */
export function addMove(kind, { start = currentView(), amount, seconds = 8, name } = {}) { const keys = moveKeys(kind, start, { amount, seconds }); let n = name; if (!n) { const base = kind[0].toUpperCase() + kind.slice(1); let i = 1; while (state.walks.some((w) => w.name.toLowerCase() === `${base} ${i}`.toLowerCase())) i++; n = `${base} ${i}`; } return addWalk({ name: n, keys }); }
$("moveMake").onclick = () => { try { const raw = $("moveAmount").value.trim(); const w = addMove($("moveKind").value, { amount: raw === "" ? undefined : Number(raw), seconds: Number($("moveSecs").value) || 8 }); info(`${w.name}: ${walkLine(w)} Press Play to see it.`); } catch (e) { info(e.message.replace(/^./, (c) => c.toUpperCase())); } };
/** A video's stops were changed from outside this file: forget what was worked out from the old ones, list it again, keep it. */
export function walkEdited(w) { touch(w); listWalks(); saveLocal(); }
/** Fit a video into `seconds`, run it backwards, or copy it under a new name. Each returns the video. */
export function retimeWalk(w, seconds) { w.keys = retimeKeys(w.keys, seconds); if (w.interior) { w.interior.timing = "film length"; w.interior.seconds = seconds; } touch(w); listWalks(); saveLocal(); return w; }
export function reverseWalk(w) { w.keys = reverseKeys(w.keys); touch(w); listWalks(); saveLocal(); return w; }
export function copyWalk(w, name) { let n = name; if (!n) { let i = 2; while (state.walks.some((x) => x.name.toLowerCase() === `${w.name} ${i}`.toLowerCase())) i++; n = `${w.name} ${i}`; } const c = { ...JSON.parse(JSON.stringify(w)), name: n }; state.walks.push(c); walkSel = state.walks.length - 1; listWalks(); saveLocal(); return c; }
$("walkLenSet").onclick = () => { const w = state.walks[walkSel], s = Number($("walkLen").value); if (!w || w.keys.length < 2) { info("This video has no camera path yet."); return; } if (!(s >= 1 && s <= 7200)) { info("Give the length in seconds, from 1 to 7,200."); return; } const was = duration(w), stops = w.keys.length; retimeWalk(w, s); info(`${w.name} now runs ${duration(w).toFixed(1)} s (was ${was.toFixed(1)} s) along the same path.${w.keys.length < stops ? ` ${(stops - w.keys.length).toLocaleString()} of its ${stops.toLocaleString()} stops were closer together than the camera needs and were left out.` : ""}`); };
$("walkRev").onclick = () => { const w = state.walks[walkSel]; if (!w || w.keys.length < 2) return; reverseWalk(w); aim(w.keys[0]); info(`${w.name} now runs backwards: it starts where it ended.`); };
$("walkDup").onclick = () => { const w = state.walks[walkSel]; if (!w) return; const c = copyWalk(w); info(`${c.name} is a copy of ${w.name}.`); };
/** The video chosen in the Video workspace, or undefined. */
export const currentWalk = () => state.walks[walkSel];
/** Add a video made elsewhere (an interior walk) to the list and choose it. */
export function addWalk(walk) { const i = state.walks.findIndex((w) => w.name === walk.name); if (i >= 0) state.walks[i] = walk; else state.walks.push(walk); walkSel = i >= 0 ? i : state.walks.length - 1; listWalks(); saveLocal(); return walk; }
export function removeWalk(walk) { const i = state.walks.indexOf(walk); if (i < 0) return; state.walks.splice(i, 1); walkSel = state.walks.length - 1; listWalks(); saveLocal(); }
/** A small picture of the view on screen (for a card on a strip). */
export const viewThumb = () => thumb();
function ensureWalk() { if (walkSel < 0 || !state.walks[walkSel]) { state.walks.push({ name: `Video ${state.walks.length + 1}`, keys: [] }); walkSel = state.walks.length - 1; } return state.walks[walkSel]; }
$("walkSel").onchange = (e) => { walkSel = Number(e.target.value); listWalks(); };
$("walkNew").onclick = () => { const name = (prompt("Name for the video", `Video ${state.walks.length + 1}`) || "").trim(); if (!name) return; state.walks.push({ name, keys: [] }); walkSel = state.walks.length - 1; listWalks(); saveLocal(); };
$("walkDel").onclick = () => { if (walkSel < 0) return; state.walks.splice(walkSel, 1); walkSel = state.walks.length - 1; listWalks(); saveLocal(); };
$("tlAdd").onclick = () => { const w = ensureWalk(); w.keys.push({ ...currentView(), d: w.keys.length ? secs() : 0, thumb: thumb() }); touch(w); listWalks(); saveLocal(); $("tlKeys").scrollLeft = 1e6; };
$("tlFromViews").onclick = () => { const ticked = allViews().filter((v) => tickedViews.has(`${v.folder}/${v.name}`)); const views = ticked.length >= 2 ? ticked : allViews(); if (views.length < 2) { info("Two views or more are needed: save views, or export viewpoints from Navisworks."); return; }
  state.walks.push({ name: ticked.length >= 2 ? "Ticked views" : "All views", keys: views.map((v, i) => ({ position: v.view.position, target: v.view.target, fov: v.view.fov, d: i ? secs() : 0 })) }); walkSel = state.walks.length - 1; listWalks(); saveLocal(); info(`A video through ${views.length} views${ticked.length >= 2 ? " (the ticked ones)" : ""}. Tick views in the Views list to choose which.`); };
$("tlOrbit").onclick = () => { const v = currentView(); const c = v.target, p = v.position; const r = Math.hypot(p[0] - c[0], p[1] - c[1]) || 30; const a0 = Math.atan2(p[1] - c[1], p[0] - c[0]); const steps = 12, total = Math.max(12, secs() * 6);
  state.walks.push({ name: "Orbit", keys: Array.from({ length: steps + 1 }, (_, i) => { const a = a0 + (i / steps) * Math.PI * 2; return { position: [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), p[2]], target: c, fov: v.fov, d: i ? total / steps : 0 }; }) }); walkSel = state.walks.length - 1; listWalks(); saveLocal(); };
/** Which moment is on screen or being rendered: { video, video_t, clip, clip_t, intro, dt } (annotations that belong to a video or a clip show by it). */
export const shot = { now: {} };
export function stopPlay() { if (playing) shot.now = {}; playing = null; $("tlPlay").textContent = "▶ Play"; for (const d of $("tlKeys").querySelectorAll(".tl-key.now")) d.classList.remove("now"); }
/* Playing has its own clock (seconds into the video), so it can be paused, moved to a time and run faster or slower. */
function showPlay() { const t = playing.pos, c = cameraAt(playing.w, t); camera.position.copy(toThree(c.position)); controls.target.copy(toThree(c.target)); camera.lookAt(controls.target); camera.fov = c.fov; camera.updateProjectionMatrix(); shot.now = { video: playing.w.name, video_t: t };
  let i = 0; while (i < playing.T.length - 1 && t >= playing.T[i + 1]) i++; for (const d of $("tlKeys").children) d.classList?.toggle("now", Number(d.dataset.i) === i); playing.dirty = true; }
/** What is playing in the Video workspace: { playing: "video", name, at_seconds, seconds, paused, speed }, or null. */
export const playState = () => (playing ? { playing: "video", name: playing.w.name, at_seconds: Number(playing.pos.toFixed(2)), seconds: Number(playing.T.at(-1).toFixed(2)), paused: playing.paused, speed: playing.speed } : null);
/** Play a video in the view from `from` seconds at `speed` times its pace; `paused` holds it there. */
export function playWalk(w, { from = 0, speed = 1, paused = false } = {}) { stopPlay(); const T = walkTimes(w); playing = { w, T, pos: Math.max(0, Math.min(T.at(-1), Number(from) || 0)), speed: Number(speed) || 1, paused: !!paused, last: performance.now() }; $("tlPlay").textContent = "■ Stop"; showPlay(); return playState(); }
/** Pause or resume, move to a time, change the speed of the video that plays. Null when none plays. */
export function setPlay({ paused, seconds, speed } = {}) { if (!playing) return null; if (speed != null) playing.speed = Number(speed) || 1; if (seconds != null) playing.pos = Math.max(0, Math.min(playing.T.at(-1), Number(seconds) || 0)); if (paused != null) playing.paused = !!paused; playing.last = performance.now(); showPlay(); return playState(); }
$("tlPlay").onclick = () => { if (playing) { stopPlay(); return; } const w = state.walks[walkSel]; if (!w || w.keys.length < 2) { info("A video needs two views or more."); return; } playWalk(w); };
frameHooks.push((now) => { if (!playing) return false; if (playing.paused) { const d = playing.dirty; playing.dirty = false; return !!d; /* a paused video leaves the camera to the person */ } playing.pos += ((now - playing.last) / 1000) * playing.speed; playing.last = now; if (playing.pos >= playing.T.at(-1)) { playing.pos = playing.T.at(-1); showPlay(); stopPlay(); return true; } showPlay(); return true; });

// ---------------------------------------------------------------- rendering: images and videos, made and saved on this PC
const base = () => agentInfo().base, auth = () => (agentInfo().token ? { Authorization: `Bearer ${agentInfo().token}` } : {});
const outLink = (u) => `${base()}${u}${agentInfo().token ? `?token=${encodeURIComponent(agentInfo().token)}` : ""}`;
let cancelled = false;
export function busy(text) { let o = document.querySelector(".rs-busy"); if (!text) { o?.remove(); return; } if (!o) { o = document.createElement("div"); o.className = "rs-busy"; document.querySelector(".rs-view").append(o); } o.textContent = text; }
/**
 * One frame at width x height in the display style on screen, with `samples` passes averaged. Each pass is shifted a little
 * inside its pixels (clean edges) and lit from another point of the sun's disc (the soft shadow edge of a real sun: Display,
 * Shadow softness). Returns a canvas. The passes are averaged by the browser's own compositing (pass k is drawn over the sum
 * at 1/k), so 4K frames stay quick.
 */
/** Things to get ready before a final picture is drawn at its size, and to put back after it: { before: async () => {}, after: () => {} } (the live globe waits for its map pictures). */
export const finalHooks = [];
/** Drawings that belong in the finished picture (annotations): (g, width, height) => void, called with the camera at the picture's own shape. What a render leaves out is said by renderWith. */
export const stampHooks = []; export const renderWith = { annotations: null };
const withAnnotations = async (want, fn) => { const was = renderWith.annotations; renderWith.annotations = want ?? null; try { return await fn(); } finally { renderWith.annotations = was; } };
export async function renderFrame(width, height, samples) {
  const prev = { pr: renderer.getPixelRatio(), aspect: camera.aspect }; const max = renderer.capabilities.maxTextureSize;
  if (width > max || height > max) throw new Error(`this graphics card draws at most ${max} pixels a side`);
  holdRefine(true); renderer.setPixelRatio(1); composer.setPixelRatio(1); renderer.setSize(width, height, false); composer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix(); fitShadow(); prepareFinal();
  const out = document.createElement("canvas"); out.width = width; out.height = height; const g = out.getContext("2d"); const soft = softFor(state.display.soft, samples);
  try {
    for (const h of finalHooks) await h.before?.();
    for (let s = 0; s < samples; s++) { const [jx, jy] = samples > 1 ? pixelShift(s + 1) : [0, 0];
      if (s && soft > 0 && shadowsOn()) { aimSun(s, soft); sun.shadow.needsUpdate = true; } // only where the style draws shadows: X-ray has none, so its shadow map is not drawn again
      camera.setViewOffset(width, height, jx, jy, width, height); composer.render(); g.globalAlpha = 1 / (s + 1); g.drawImage(renderer.domElement, 0, 0, width, height);
      if (s % 4 === 3) await new Promise((r) => setTimeout(r, 0)); }
    g.globalAlpha = 1; camera.clearViewOffset(); for (const h of stampHooks) h(g, width, height);
    if (state.credits?.length) { const px = Math.max(10, Math.round(height / 72)); g.font = `${px}px system-ui, sans-serif`; const lines = [""]; for (const word of state.credits.join(" · ").split(" ")) { const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word; if (lines.at(-1) && g.measureText(next).width > width - px * 3) lines.push(word); else lines[lines.length - 1] = next; } const w = Math.max(...lines.map((l) => g.measureText(l).width)) + px, h = px * (0.25 + 1.25 * lines.length); g.fillStyle = "rgba(255,255,255,.72)"; g.fillRect(width - w - px * 0.5, height - px * 0.4 - h, w, h); g.fillStyle = "#1b2027"; g.textBaseline = "middle"; lines.forEach((l, i) => g.fillText(l, width - w, height - px * 0.4 - h + px * (0.75 + 1.25 * i))); } /* map data and pictures are shown with their credit, also in what is rendered */
    return out;
  } finally { for (const h of finalHooks) try { h.after?.(); } catch { /* the picture is done either way */ } camera.clearViewOffset(); aimSun(); shadowDirty(); renderer.setPixelRatio(prev.pr); composer.setPixelRatio(prev.pr); camera.aspect = prev.aspect; resize(); holdRefine(false); }
}
const toBlob = (c, format) => new Promise((ok) => (format === "jpg" ? c.toBlob(ok, "image/jpeg", 0.95) : c.toBlob(ok, "image/png")));
const sizeOf = (id) => $(id).value.split("x").map(Number);
function download(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
/** Save a rendered file in the renders folder of this PC (through the studio server). Returns { file, url, bytes } or null when there is no server. */
async function saveOnPc(blob, name, ext) { try { const r = await fetch(`${base()}/api/render-studio/file?name=${encodeURIComponent(name)}&ext=${ext}`, { method: "POST", headers: { "Content-Type": blob.type || "application/octet-stream", ...auth() }, body: blob }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`); return await r.json(); } catch (e) { console.warn("save on this PC", e); return null; } }
/**
 * Render an image of the current view (or opts.view): format "jpg" or "png". Waits until every cell this camera needs is in
 * full detail. Saved in the renders folder on this PC; without the studio server it downloads in the browser.
 */
export const renderStill = ({ annotations, ...o } = {}) => withAnnotations(annotations, () => still(o));
async function still({ width, height, samples, save = true, name = "image", view, format } = {}) {
  [width, height] = width ? [width, height] : sizeOf("outSize"); samples ??= Number($("samples").value); format = format === "jpeg" ? "jpg" : format || $("imgFormat").value;
  if (view) aim(view); busy("Loading detail for this view..."); runtime.setFinal(true); try { const prev = camera.aspect; camera.aspect = width / height; camera.updateProjectionMatrix(); let settled; try { settled = await runtime.settle(120000); } finally { camera.aspect = prev; camera.updateProjectionMatrix(); } /* the cells the picture's own shape shows */
    busy(`Rendering ${width} × ${height}, ${samples} samples...`);
    const c = await renderFrame(width, height, samples); const ready = { ...runtime.readiness(), settled }; const blob = await toBlob(c, format); let saved = null;
    if (save) { saved = await saveOnPc(blob, name, format); if (!saved) download(blob, `${name}.${format}`); addOutput(`${name}.${format}`, saved, blob, c, readyNote(ready)); }
    return { width, height, format, bytes: blob.size, saved, scene: ready };
  } finally { runtime.setFinal(false); busy(null); }
}
/** What to tell the person when a rendered picture did not have every part in view in full detail; "" when it had. */
export function readyNote(r) { if (!r || (r.complete && r.settled !== false)) return ""; const left = r.in_view - r.detail;
  return r.failed ? `${r.failed} part${r.failed === 1 ? "" : "s"} did not load and ${r.failed === 1 ? "is" : "are"} drawn simplified` : r.settled === false && r.loading ? `detail was still loading for ${r.loading} part${r.loading === 1 ? "" : "s"}` : left > 0 ? `${left} of ${r.in_view} parts in view drawn simplified: raise the detail budget in Display for full detail` : ""; }
/**
 * Render a video to a real MP4 (H.264). The browser on this PC encodes it (video-encode.js): no FFmpeg needed. A browser
 * without an H.264 encoder falls back to FFmpeg on this PC (frames are sent to the studio server), and without FFmpeg the
 * frames are kept as PNG files.
 */
export const renderVideo = ({ annotations, ...o } = {}) => withAnnotations(annotations, () => video(o));
async function video({ walk = state.walks[walkSel], fps = Number($("fps").value), width, height, samples, name, quality = $("vidQuality").value } = {}) {
  if (!walk || walk.keys.length < 2) throw new Error("a video needs two views or more: add them in the strip under the model"); [width, height] = width ? [width, height] : sizeOf("vidSize");
  stopPlay(); return renderFrames({ name: name || walk.name, seconds: duration(walk), fps, width, height, samples, quality, frame: (f) => { shot.now = { video: walk.name, video_t: f / fps, dt: f ? 1 / fps : 0 }; aim(cameraAt(walk, f / fps)); } }).finally(() => { shot.now = {}; });
}
/**
 * Render frames into one MP4: the loop behind a video and a film. frame(f, { width, height, samples }) sets up frame f (the
 * camera, and whatever else changes); when it returns a canvas that is the frame, otherwise the view is rendered once every
 * cell it needs is in detail.
 */
export async function renderFrames({ name, seconds, fps, width, height, samples, quality = "high", frame }) {
  samples ??= quality === "best" ? 8 : quality === "high" ? 4 : 2; const dur = seconds;
  const frames = Math.max(2, Math.round(dur * fps) + 1); cancelled = false; $("progress").hidden = $("cancel").hidden = false; $("progress").value = 0;
  const here = await mp4Support(width, height, fps, quality); let rec = null, session = null; const t0 = performance.now(); const scene = { frames_incomplete: 0, failed: 0, worst: { in_view: 0, detail: 0, simplified: 0, loading: 0, failed: 0, complete: true } }; /* how complete the frames were */
  const note = () => (scene.frames_incomplete ? `${scene.frames_incomplete} of ${frames} frames: ${readyNote({ ...scene.worst, settled: true }) || "not every part in full detail"}` : "");
  try {
    if (here) rec = await Mp4Recorder.start({ width, height, fps, quality });
    else { session = await (await fetch(`${base()}/api/render-studio/video`, { method: "POST", headers: { "Content-Type": "application/json", ...auth() }, body: JSON.stringify({ name, fps }) })).json(); if (!session.session) throw new Error(session.error || "this browser cannot write MP4 itself, and the studio server did not start a video"); }
    let lastFrame = null; runtime.setFinal(true);
    for (let f = 0; f < frames; f++) { if (cancelled) throw new Error("Video cancelled."); busy(`Frame ${f + 1} of ${frames}: loading detail...`); let c = await frame(f, { width, height, samples });
      const left = f ? ((performance.now() - t0) / f) * (frames - f) / 1000 : 0; busy(`Frame ${f + 1} of ${frames}${f ? ` · about ${left > 90 ? `${Math.round(left / 60)} min` : `${Math.round(left)} s`} left` : ""}`);
      if (!c) { await runtime.settle(30000); c = await renderFrame(width, height, samples); } lastFrame = c; $("progress").value = (f + 1) / frames;
      { const r = runtime.readiness(); if (!r.complete) { scene.frames_incomplete++; if (r.in_view - r.detail > scene.worst.in_view - scene.worst.detail) scene.worst = r; } scene.failed = Math.max(scene.failed, r.failed); }
      if (rec) await rec.add(c); else { const r = await fetch(`${base()}/api/render-studio/video/${session.session}/frame/${f + 1}`, { method: "POST", headers: { "Content-Type": "image/png", ...auth() }, body: await toBlob(c, "png") }); if (!r.ok) throw new Error((await r.json()).error); } }
    if (rec) { busy("Writing the MP4..."); const v = await rec.finish(); rec = null; const saved = await saveOnPc(v.blob, name, "mp4"); if (!saved) download(v.blob, `${name}.mp4`); addOutput(`${name}.mp4`, saved, v.blob, lastFrame, [`${dur.toFixed(1)} s`, note()].filter(Boolean).join(" · "));
      return { frames, fps, width, height, encoded: true, how: "browser", codec: v.codec, bytes: v.bytes, duration_s: v.duration_s, ...(saved || {}), scene }; }
    busy("Joining the frames into a video..."); const e = await (await fetch(`${base()}/api/render-studio/video/${session.session}/encode`, { method: "POST", headers: auth() })).json();
    if (e.encoded) addOutput(`${name}.mp4`, e, null, lastFrame, `${dur.toFixed(1)} s`); else { addOutput(`${name}: frames`, null, null, lastFrame, `${e.frames} PNG frames in ${e.folder}`); info(e.note); }
    return { frames, fps, width, height, how: "ffmpeg", ...e, scene };
  } finally { runtime.setFinal(false); rec?.cancel(); busy(null); $("progress").hidden = $("cancel").hidden = true; }
}
/** A result in the Results list: a small picture, a link that opens it, its size, and a download button. */
function addOutput(label, saved, blob, canvas, note) {
  const box = $("outputs"); box.querySelector(".hint")?.remove(); const d = document.createElement("div"); d.className = "item out"; const href = saved?.url ? outLink(saved.url) : blob ? URL.createObjectURL(blob) : null; const bytes = saved?.bytes ?? blob?.size;
  let pic = ""; if (canvas) { try { const t = document.createElement("canvas"); t.width = 96; t.height = Math.max(1, Math.round((96 * canvas.height) / canvas.width)); t.getContext("2d").drawImage(canvas, 0, 0, t.width, t.height); pic = `<img alt="" src="${t.toDataURL("image/jpeg", 0.7)}">`; } catch {} }
  d.innerHTML = `${pic}<span class="grow">${href ? `<a target="_blank" rel="noopener" href="${esc(href)}">${esc(label)}</a>` : esc(label)}<small>${[note, bytes ? `${(bytes / 1e6).toFixed(1)} MB` : "", saved?.file ? "saved on this PC" : blob ? "downloaded" : ""].filter(Boolean).map(esc).join(" · ")}</small></span>${blob ? "<button class='btn small' title='Download a copy'>⤓</button>" : ""}`;
  if (blob) d.querySelector("button").onclick = () => download(blob, label); box.prepend(d); if (saved?.file) info(`Saved ${saved.file}`);
}
$("renderStill").onclick = run(() => renderStill({ name: fileName() }));
$("renderViews").onclick = run(async () => { const views = allViews().filter((v) => tickedViews.has(`${v.folder}/${v.name}`)); if (!views.length) { info("Tick the views to render in the Views list (left), then press this again."); document.getElementById("secViews").open = true; return; }
  cancelled = false; $("cancel").hidden = false; try { for (const [i, v] of views.entries()) { if (cancelled) break; info(`View ${i + 1} of ${views.length}: ${v.name}`); await renderStill({ name: v.name.replace(/[^\w .()-]+/g, "-"), view: v.view }); } } finally { $("cancel").hidden = true; } info(cancelled ? "Stopped." : `${views.length} images rendered.`); });
$("renderVideo").onclick = run(async () => { const r = await renderVideo(); if (r.encoded) info(`Video ready: ${r.frames} frames, ${(r.bytes / 1e6).toFixed(1)} MB${r.file ? `, saved ${r.file}` : ""}.`); });
$("cancel").onclick = () => { cancelled = true; };
$("samples").oninput = (e) => { $("samplesOut").textContent = e.target.value; }; $("samplesOut").textContent = $("samples").value;
const fileName = () => (runtime.models.length ? `${($("title").textContent || "image").replace(/[^\w .()-]+/g, "-").slice(0, 40)}` : "image");
(async () => { let s = null; try { s = await (await api("/render-studio/status")).json(); } catch {} const mp4 = await mp4Support(1920, 1080, 30);
  $("saveNote").textContent = s ? `Results are saved in ${s.renders}.` : "Not connected to the studio server: results download in this browser.";
  $("vidNote").textContent = mp4 ? "MP4 (H.264) is written by this browser: nothing else to install. Add views in the strip under the model." : s?.ffmpeg ? "This browser has no H.264 encoder: FFmpeg on this PC joins the frames into the MP4." : "This browser has no H.264 encoder and FFmpeg is not installed: use Edge or Chrome for MP4, or frames are kept as PNG files."; })();

// ---------------------------------------------------------------- projects (saved on this PC) and the last state per set of models
const FORMAT = "bimja-studio-scene";
/** Other workspaces keep their part of a scene here: { save: () => fields of the scene, load: (scene) => void } (render-interior.js: the section box, the film). */
export const sceneParts = [];
export function sceneState() { return { ...Object.assign({}, ...sceneParts.map((p) => p.save())), format: FORMAT, version: 2, files: runtime.models.map((m) => ({ name: m.name, size: m.source.size, batch: m.manifest.batch, ...(m.source.library ? { library: m.source.library } : {}) })), workspace: state.workspace, camera: currentView(), sun: state.sun, light: state.light, display: state.display, materials: state.materials, frame: runtime.origin || null, views: state.views, walks: state.walks.map(({ name, keys, interior }) => ({ name, keys, ...(interior ? { interior } : {}) })) }; }
export function useScene(s) {
  stopPlay(); for (const p of sceneParts) p.quiet?.(); // a preview that is playing ends first: it would put back the look from before over the saved one
  if (s.format !== FORMAT) throw new Error("not a studio project"); Object.assign(state.sun, s.sun || {}); const M = { auto: true, rules: [], nav: [], hide: [], only: [], edits: {}, ...(s.materials || {}) }; for (const k of Object.keys(state.materials)) delete state.materials[k]; Object.assign(state.materials, M); setEdits(state.materials.edits, dirty); setSynced(state.materials.synced);
  state.views = s.views || []; state.walks = s.walks || []; walkSel = state.walks.length - 1; editing = null; $("matEdit").hidden = true;
  $("autoMat").checked = state.materials.auto; $("time").value = state.sun.hour; $("day").value = state.sun.day; $("lat").value = state.sun.lat; $("north").value = state.sun.north;
  setDisplay(s.display || {}, { replace: true, quiet: true }); // a project saved before the display styles opens as Realistic: the picture it had
  setLight({ preset: null, ...(s.light || {}) }); listRules(); listWalks(); listViews(); useFrame(s.frame); /* the frame the views, videos and section box were saved in */ if (s.camera) aim(s.camera); showFov(); applyMaterials();
  for (const p of sceneParts) p.load(s); document.dispatchEvent(new CustomEvent("bimja:scene")); // a project saved before these existed: no section box, an empty timeline
}
const localKey = () => runtime.models.length ? `bimja-studio:${runtime.models.map((m) => m.manifest.batch?.set || m.name).sort().join("|")}` : null;
/** Told after every change that is kept (render-history.js: undo). */
export const changeHooks = [];
/** The parts of a scene that undo puts back here; only those given change. The camera stays. Returns when the materials are on. */
export async function restoreParts({ materials, views, walks, light, sun, display } = {}) {
  if (display) setDisplay(display, { replace: true, quiet: true }); if (sun) { Object.assign(state.sun, sun); $("time").value = sun.hour; $("day").value = sun.day; $("lat").value = sun.lat; $("north").value = sun.north; setSun(); } if (light) { for (const k of Object.keys(state.light)) if (!(k in light)) delete state.light[k]; setLight(light); if (sun) setSun(sun); }
  if (views) { state.views = views; listViews(); } if (walks) { stopPlay(); state.walks = walks; if (walkSel >= walks.length) walkSel = walks.length - 1; listWalks(); }
  if (materials) { for (const k of Object.keys(state.materials)) delete state.materials[k]; Object.assign(state.materials, materials); setEdits(state.materials.edits, dirty); setSynced(state.materials.synced); $("autoMat").checked = state.materials.auto; editing = null; $("matEdit").hidden = true; listRules(); await applyMaterials(); }
}
let saveTimer = null; export function saveLocal() { const k = localKey(); if (!k) return; for (const h of changeHooks) h(); clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(k, JSON.stringify(sceneState())); } catch { /* storage full (large texture pictures): the project file still holds everything */ } }, 400); }
document.addEventListener("bimja:views", saveLocal); document.addEventListener("bimja:display", saveLocal);
let pendingScene = null; // a project being opened: applied when its models are open
document.addEventListener("bimja:opened", (ev) => {
  if (pendingScene) { const s = pendingScene; pendingScene = null; useScene(s); return; }
  if (ev.detail?.added) { applyMaterials(); listWalks(); return; } // a model was added or removed: everything set so far stays
  forgetAppFile(); /* other models were opened in place of the project's: Save must not write over its file */
  const k = localKey(); let s = null; try { s = JSON.parse(localStorage.getItem(k)); } catch {} if (s) { useScene(s); info("Restored this model's last studio settings."); } else { setLight({}); applyMaterials(); } });
document.addEventListener("bimja:closed", () => { resolved.clear(); usedLibrary = []; editing = null; $("matEdit").hidden = true; listMaterials(); });
/** Open a saved project: its models from the Library when they are still there, then everything set in it. */
export async function openProject(name) {
  const s = await (await api(`/render-studio/scenes/${encodeURIComponent(name)}`)).json(); $("sceneName").value = name; forgetAppFile(); let lib = []; try { lib = (await (await api("/bimja")).json()).files; } catch {}
  const want = (s.files || []).map((f) => lib.find((x) => x.id === f.library) || lib.find((x) => x.name === f.name && (!f.size || x.size === f.size)) || null); const found = want.filter(Boolean); const missing = (s.files || []).filter((f, i) => !want[i]).map((f) => f.name);
  const open = runtime.models.map((m) => m.name).sort().join("|"), need = (s.files || []).map((f) => f.name).sort().join("|");
  if (found.length && open !== need) { pendingScene = s; try { await openSources(found.map((f) => librarySource(f.id, f.name, f.size)), { replace: true }); } finally { pendingScene = null; } } else useScene(s);
  if (s.workspace) setWorkspace(s.workspace);
  info(missing.length && open !== need ? `Project "${name}" opened. Not in the Library on this PC: ${missing.join(", ")}. Add them with the Add button.` : `Project "${name}" opened.`);
}
/** Open a saved project; when none of that name is saved yet, open these files and keep the name, so Save project stores under it (the Navisworks Project button). */
export async function openProjectOr(name, sources = []) {
  let saved = true; try { const r = await (await api("/render-studio/scenes")).json(); saved = r.scenes.some((x) => x.name === name); } catch { /* an older server: just try */ }
  if (saved) return openProject(name);
  if (sources.length) await openSources(sources, { replace: true });
  $("sceneName").value = name; state.project = name; info(`Project "${name}": nothing saved in the studio yet. Set materials, light and views, then press Save project.`);
}
async function listScenes() { const box = $("scenes"); try { const r = await (await api("/render-studio/scenes")).json(); box.textContent = ""; if (!r.scenes.length) box.innerHTML = "<p class='hint'>No projects saved yet.</p>";
  for (const s of r.scenes) { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow">${esc(s.name)}</span><small>${new Date(s.modified).toLocaleString()}</small>`; d.onclick = run(async () => { $("projects").close(); await openProject(s.name); }); box.append(d); } } catch (e) { box.innerHTML = `<p class="hint">${esc(e.message)}</p>`; } }
export async function saveProject(name) { await api(`/render-studio/scenes/${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sceneState()) }); state.project = name; info(`Project "${name}" saved on this PC.`); }
$("tbProjects").onclick = () => { $("projects").showModal(); listScenes(); showAppFile(); listRecent(); }; $("projClose").onclick = () => $("projects").close();
$("sceneSave").onclick = run(async () => { const name = $("sceneName").value.trim(); if (!name) { info("Name the project first."); $("sceneName").focus(); return; } await saveProject(name); listScenes(); });
$("tbSave").onclick = run(async () => { if (!runtime.models.length) { info("Open a model first."); return; } if (appFile.path) return saveProjectFile(appFile.path); if (state.project) return saveProject(state.project); showAppFile(); listRecent(); $("sceneName").value ||= ($("title").textContent || "Project").replace(/[^\w .()-]+/g, "-").replace(/^[^\w]+/, "").slice(0, 60); $("projects").showModal(); listScenes(); $("sceneName").focus(); });

// ---------------------------------------------------------------- a whole project as one file (.bimjaapp)
// Every open model and everything set in the studio, in one file the person keeps where they like and can move to another PC. Written and read by the server (src/studio-project.js).
export const appFile = { path: "", id: "", name: "", revision: 0, bytes: 0, saved: "", not_embedded: [] };
const appPost = async (sub, body) => (await api("/render-studio/app/" + sub, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
const sizeText = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB");
const baseName = (p) => String(p).split(/[\\/]/).pop().replace(/\.bimjaapp$/i, "");
/** Where each open model comes from: the Library (a file on this PC), an open project file, or a file picked in the browser (which cannot be put in a project file). */
export const projectModels = () => runtime.models.map((m) => ({ name: m.name, batch: m.manifest.batch, size: m.source.size, ...(m.source.package ? { package: m.source.package, index: m.source.index } : m.source.library ? { library: m.source.library } : {}) }));
function showAppFile() { const n = $("appNote"); if (!n) return; if (!appFile.path) { n.textContent = "One file with every open model and everything set in it. Keep it in any folder, copy it to another PC, open it there without the exported files."; return; }
  n.textContent = appFile.path + " · revision " + appFile.revision + " · " + sizeText(appFile.bytes) + (appFile.saved ? " · saved " + new Date(appFile.saved).toLocaleString() : "") + (appFile.not_embedded.length ? " · NOT in the file: " + appFile.not_embedded.map((x) => x.name).join(", ") + " (opened by picking the file: open from the Library instead)" : ""); $("appPath").value = appFile.path; }
/** Save the whole project as one file. Another project already at that path is refused (code "exists") unless overwrite. */
export async function saveProjectFile(path, { overwrite = false, embedded_only = false, media = [], keep_media = true, name = "" } = {}) {
  const id = appFile.id || [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join(""); info("Saving the project file...");
  const r = await appPost("save", { path, name: name || (appFile.path === path ? appFile.name : "") || baseName(path), scene: { ...sceneState(), project_id: id }, models: projectModels(), media, keep_media, overwrite, embedded_only });
  runtime.models.forEach((m, i) => { if (m.source.package && r.placed[i] != null) { m.source.package = r.package; m.source.index = r.placed[i]; } }); /* models read from a project file are read from the new one from now on */
  Object.assign(appFile, { path: r.file, id: r.id, name: r.name, revision: r.revision, bytes: r.bytes, saved: new Date().toISOString(), not_embedded: r.not_embedded || [] }); state.project = null; showAppFile(); listRecent();
  info("Project saved: " + r.file + " (revision " + r.revision + ", " + sizeText(r.bytes) + ", " + r.models + " model" + (r.models === 1 ? "" : "s") + " inside" + (r.not_embedded?.length ? "; " + r.not_embedded.length + " not inside" : "") + ")."); return r; }
/** Open a project file: its models are read from inside it, then everything set in it is applied. */
export async function openProjectFile(path) {
  const r = await appPost("open", { path }); const sources = r.models.map((m) => packageSource(r.package, m.index, m.name, m.size)); const { project_id, ...s } = r.scene;
  if (sources.length) { pendingScene = s; try { await openSources(sources, { replace: true }); } finally { pendingScene = null; } } else { for (const m of [...runtime.models]) removeModel(m); useScene(s); }
  if (s.workspace) setWorkspace(s.workspace); const miss = r.manifest.not_embedded || [];
  Object.assign(appFile, { path: r.file, id: r.manifest.id, name: r.manifest.name, revision: r.manifest.revision, bytes: r.bytes, saved: r.manifest.saved, not_embedded: miss }); state.project = null; $("sceneName").value = ""; showAppFile(); listRecent();
  info("Project \"" + r.manifest.name + "\" opened from " + r.file + " (revision " + r.manifest.revision + ")." + (miss.length ? " Not in the file: " + miss.map((x) => x.name).join(", ") + ". Add them with the Add button." : "")); return r; }
export const appInspect = (path) => appPost("inspect", { path }), appValidate = (path, deep) => appPost("validate", { path, deep }), appRecover = (path) => appPost("recover", { path });
export const appRecent = async () => (await (await api("/render-studio/app/recent")).json()).projects;
async function listRecent() { const box = $("appRecent"); if (!box) return; try { const list = await appRecent(); box.textContent = "";
  for (const p of list.slice(0, 8)) { const d = document.createElement("div"); d.className = "item"; d.innerHTML = "<span class=\"grow\">" + esc(p.name || baseName(p.path)) + " <small>" + esc(p.path) + "</small></span><small>" + (p.exists ? "revision " + p.revision + " · " + sizeText(p.bytes || 0) : "not found there now") + "</small>"; if (p.exists) d.onclick = run(async () => { $("projects").close(); await openProjectFile(p.path); }); box.append(d); } } catch { box.textContent = ""; } }
const appPathTyped = () => { let p = $("appPath").value.trim().replace(/^"|"$/g, ""); if (!p) { info("Type where to keep the file, for example C:\\Projects\\Campus.bimjaapp, or press Browse."); $("appPath").focus(); return ""; } if (!/\.bimjaapp$/i.test(p)) p += ".bimjaapp"; $("appPath").value = p; return p; };
$("appBrowse").onclick = run(async () => { const r = await appPost("pick", { mode: "save", suggested: appFile.name || state.project || ($("title").textContent || "Project").slice(0, 60) }); if (!r.supported) { info("Type the file's full path (the folder window is only there on Windows)."); $("appPath").focus(); return; } if (r.path) $("appPath").value = r.path; });
$("appSave").onclick = run(async () => { if (!runtime.models.length) { info("Open a model first."); return; } const p = appPathTyped(); if (!p) return; $("appReplace").hidden = true;
  try { await saveProjectFile(p); } catch (e) { if (e.code !== "exists" && e.code !== "model_missing") throw e; $("appNote").textContent = e.message; $("appReplace").hidden = false; $("appReplace").onclick = run(async () => { $("appReplace").hidden = true; await saveProjectFile(p, { overwrite: true }); }); } });
$("appOpen").onclick = run(async () => { const p = appPathTyped(); if (!p) return; $("projects").close(); await openProjectFile(p); });
function forgetAppFile() { Object.assign(appFile, { path: "", id: "", name: "", revision: 0, bytes: 0, saved: "", not_embedded: [] }); showAppFile(); } /* another project, or a new scene: Save must not write over the file that was open */
document.addEventListener("bimja:closed", forgetAppFile);

listRules(); listWalks(); listMaterials();
{ let w = null; try { w = localStorage.getItem("bimja-studio:workspace"); } catch {} setWorkspace(new URLSearchParams(location.search).get("mode") || w || "materials"); }
// ?project=<name>[&open=<file names or library ids>]: open this saved project at start; when it is not saved yet, open those files under that name (the Navisworks Project button)
{ const q = new URLSearchParams(location.search); const project = q.get("project");
  if (project) (async () => { let sources = []; const want = (q.get("open") || "").split(",").filter(Boolean);
    if (want.length) { try { const lib = (await (await api("/bimja")).json()).files; const seen = new Set(); sources = lib.filter((f) => (want.includes(f.id) || want.includes(f.name)) && !seen.has(f.name) && seen.add(f.name)).map((f) => librarySource(f.id, f.name, f.size)); } catch { /* no Library: the saved project still opens */ } }
    await openProjectOr(project, sources); })().catch((e) => info(e.message)); }
window.bimjaRender = { stampHooks, renderStill, renderVideo, renderFrames, cameraAtTime, applyMaterials, setLight, setDisplay, useScene, sceneState, openProject, saveProjectFile, openProjectFile, appFile, setWorkspace, editMaterial, pickMaterial, syncFromNavisworks, state, LIGHT };

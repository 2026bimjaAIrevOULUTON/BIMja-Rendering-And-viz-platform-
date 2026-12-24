// Ready-made setups for the rendering studio (first pack: data centres, skills/data-centre/setups.json). A setup is data, not
// code: steps such as "paint the racks server rack" or "show only the data hall" that are turned here into a command file
// (studio/lib/commands.js) from the names in the open model (categories, classes, layers, file materials, tree branches). The
// command file then goes through the same path as every other: the studio shows the plan (dry run) and changes nothing until
// the person presses Run. A newer pack fetched from the repository (src/skills-online.js) replaces the bundled one only after
// the person has seen it and confirmed it; it is checked here before it is used, and it can only name commands of the list below.
// MIT licence, see LICENSE.
import { readFileSync, existsSync } from "node:fs"; import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url";
import { CLASSES } from "./navisworks-scene.js"; import { COMMAND_FORMAT, COMMAND_VERSION, checkWorkflow } from "../studio/lib/commands.js"; import { LIBRARY } from "../studio/lib/material-resolve.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SETUPS_FORMAT = "bimja-setups", BUNDLED_SETUPS = join(ROOT, "skills", "data-centre", "setups.json");
/** Commands a setup may name in a plain "do" step: views, looks and the timeline. No renders, no projects, no site or map requests (those send data out). */
export const SETUP_COMMANDS = ["material.mode", "material.reset", "display.set", "light.set", "camera.frame", "section.clear", "visibility.set", "timeline.clear", "message", "playback.stop"];
const STEP_KINDS = ["do", "paint", "hide", "only", "section", "frame", "view", "move", "clip", "note"];
const CLIP_FIELDS = ["video", "name", "in", "fade", "linked"]; /* a clip step can only ever become timeline.add: its own fields are copied one by one, so a "do" inside it is refused, never obeyed */
const clipAction = (c = {}) => { const out = { do: "timeline.add" }; for (const k of CLIP_FIELDS) if (c[k] !== undefined) out[k] = c[k]; return out; };
const MAX_SELECTS = 40; // selects per class: a model with many matching tree branches still gives a short plan

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const isStr = (v, max = 200) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const ids = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

/** Check a setups file (bundled or fetched). Returns a list of problems; an empty list means it can be used. */
export function validateSetups(pack) {
  const out = [], p = (path, message) => out.push({ path, message });
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return [{ path: "", message: "a setups file is a JSON object" }];
  if (pack.format !== SETUPS_FORMAT) p("format", `must be "${SETUPS_FORMAT}"`); if (pack.version !== 1) p("version", "this app reads version 1");
  if (!isStr(pack.pack, 60) || !/^[a-z0-9-]+$/.test(pack.pack)) p("pack", "a short id (a-z, 0-9, -)"); if (!isStr(pack.pack_version, 20) || !/^\d+\.\d+\.\d+$/.test(pack.pack_version)) p("pack_version", "x.y.z");
  const known = new Set(CLASSES.map((c) => c.id));
  for (const [i, c] of (Array.isArray(pack.classes) ? pack.classes : []).entries()) { if (!isStr(c?.id, 40) || !/^[a-z0-9_]+$/.test(c.id)) p(`classes[${i}].id`, "a short id (a-z, 0-9, _)"); const plain = (l) => Array.isArray(l) && l.length && l.length <= 60 && l.every((k) => isStr(k, 60) && !/[\\()[\]{}|*+?^$]/.test(k)); if (!plain(c?.kw)) p(`classes[${i}].kw`, "1 to 60 plain words or phrases"); else if (c.not != null && !plain(c.not)) p(`classes[${i}].not`, "1 to 60 plain words or phrases"); else known.add(c.id); }
  if (!Array.isArray(pack.setups) || !pack.setups.length || pack.setups.length > 60) { p("setups", "1 to 60 setups"); return out; }
  const seen = new Set();
  for (const [i, s] of pack.setups.entries()) {
    const at = `setups[${i}]`; if (!isStr(s?.id, 60) || !/^[a-z0-9-]+$/.test(s.id)) { p(`${at}.id`, "a short id (a-z, 0-9, -)"); continue; } if (seen.has(s.id)) p(`${at}.id`, "used twice"); seen.add(s.id);
    if (!isStr(s.title, 80)) p(`${at}.title`, "text"); if (!isStr(s.purpose, 600)) p(`${at}.purpose`, "text");
    if (!Array.isArray(s.phrases) || !s.phrases.every((x) => isStr(x, 60))) p(`${at}.phrases`, "a list of short phrases");
    for (const k of ["legend", "checks"]) if (s[k] != null && (!Array.isArray(s[k]) || !s[k].every((x) => isStr(x, 400)))) p(`${at}.${k}`, "a list of lines");
    for (const k of ["needs_one_of"]) for (const c of ids(s[k])) if (!known.has(c)) p(`${at}.${k}`, `unknown class "${c}"`);
    if (s.run_first != null && !pack.setups.some((x) => x?.id === s.run_first)) p(`${at}.run_first`, "names no setup of this file");
    if (!Array.isArray(s.steps) || !s.steps.length || s.steps.length > 120) { p(`${at}.steps`, "1 to 120 steps"); continue; }
    for (const [j, st] of s.steps.entries()) {
      const sp = `${at}.steps[${j}]`, kind = STEP_KINDS.find((k) => st?.[k] != null); if (!kind) { p(sp, `a step is one of: ${STEP_KINDS.join(", ")}`); continue; }
      const cls = (v, f) => { const list = ids(v); if (!list.length) p(`${sp}.${f}`, "names one class or more"); for (const c of list) if (!known.has(c)) p(`${sp}.${f}`, `unknown class "${c}"`); };
      if (kind === "do") { if (!SETUP_COMMANDS.includes(st.do)) p(`${sp}.do`, `a setup may use: ${SETUP_COMMANDS.join(", ")}`); else { const c = checkWorkflow([st]); if (!c.ok) p(sp, c.errors.map((e) => `${e.path} ${e.message}`.trim()).join("; ")); } }
      else if (kind === "paint") { cls(st.paint, "paint"); if (!LIBRARY.includes(st.material)) p(`${sp}.material`, `not in the studio's library: "${st.material}"`); if (st.color != null && !/^#[0-9a-fA-F]{6}$/.test(st.color)) p(`${sp}.color`, "#rrggbb"); }
      else if (kind === "hide" || kind === "only" || kind === "frame") cls(st[kind], kind);
      else if (kind === "section") { cls(st.section, "section"); if (st.margin != null && !(Number.isFinite(st.margin) && st.margin >= 0 && st.margin <= 50)) p(`${sp}.margin`, "0 to 50 metres"); }
      else if (kind === "view") { if (!isStr(st.view, 80)) p(`${sp}.view`, "a view name"); }
      else if (kind === "note") { if (!isStr(st.note, 500)) p(`${sp}.note`, "text"); }
      else if (kind === "move") { const m = st.move; if (!isStr(m?.name, 80)) p(`${sp}.move.name`, "a video name"); if (m?.around != null) cls(m.around, "move.around"); const c = checkWorkflow([{ do: "video.move", name: m?.name || "x", kind: m?.kind, ...(m?.amount != null ? { amount: m.amount } : {}), ...(m?.seconds != null ? { seconds: m.seconds } : {}) }]); if (!c.ok) p(`${sp}.move`, c.errors.map((e) => `${e.path} ${e.message}`.trim()).join("; ")); }
      else if (kind === "clip") { const extraKeys = Object.keys(st.clip || {}).filter((k) => !CLIP_FIELDS.includes(k)); if (extraKeys.length) p(`${sp}.clip`, `only ${CLIP_FIELDS.join(", ")} (not ${extraKeys.join(", ")})`); const c = checkWorkflow([clipAction(st.clip)]); if (!c.ok) p(`${sp}.clip`, c.errors.map((e) => `${e.path} ${e.message}`.trim()).join("; ")); }
      for (const r of ids(st.required)) if (!known.has(r)) p(`${sp}.required`, `unknown class "${r}"`);
    }
  }
  return out;
}

let installedSource = null; /** Set by src/skills-online.js: () => the installed (newer) setups pack as text, or null. */
export function setInstalledSetupsSource(fn) { installedSource = fn; }
/** The setups pack in use: a confirmed newer one fetched from the repository, else the one shipped with the app. { pack, from }. */
export function loadSetups() {
  const bundled = JSON.parse(readFileSync(BUNDLED_SETUPS, "utf8"));
  try { const t = installedSource?.("setups-data-centre"); if (t) { const p = JSON.parse(t); if (!validateSetups(p).length && newer(p.pack_version, bundled.pack_version)) return { pack: p, from: "updated from the repository" }; } } catch { /* the bundled pack */ }
  return { pack: bundled, from: "shipped with the app" };
}
export const newer = (a, b) => { const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

/** The classes a pack knows: the recognition classes of the Navisworks tools plus the pack's own. */
function classesOf(pack) {
  const all = new Map(CLASSES.map((c) => [c.id, { id: c.id, label: c.label, kw: c.kw }])); for (const c of pack.classes || []) all.set(c.id, { id: c.id, label: c.label || all.get(c.id)?.label || c.id, kw: c.kw, not: c.not || [] });
  const rx = (list) => new RegExp(`(^|[^a-z0-9])(${list.map((k) => k.replace(/[.\\/-]/g, (ch) => `\\${ch}`)).join("|")})([^a-z0-9]|$)`, "i");
  for (const c of all.values()) { const yes = rx(c.kw), no = c.not?.length ? rx(c.not) : null; c.rx = { test: (t) => yes.test(t) && !(no && no.test(t)) }; } return all;
}

/**
 * Where each class is in the open model (the studio's scene.context): selects by category, class, layer or file material whose
 * value names the class, else tree branches (the highest branch that names it). Returns Map(class id -> { selects, elements, by }).
 */
export function findClasses(context, pack) {
  const classes = classesOf(pack), out = new Map(), models = Array.isArray(context?.models) ? context.models : [];
  for (const c of classes.values()) {
    const sel = new Map(); let elements = 0; const by = new Set();
    for (const m of models) for (const [field, key] of [["category", "categories"], ["class", "classes"], ["layer", "layers"], ["material", "file_materials"]]) for (const [v, n] of Object.entries(m[key] || {})) { if (!v || v === "(none)" || !c.rx.test(v)) continue; const k = `${field}\u0000${v}`; if (!sel.has(k)) { sel.set(k, { [field]: v }); elements += n; by.add(`${field} "${v}"`); } }
    if (!sel.size) { const taken = []; for (const m of models) for (const t of (m.tree || []).slice().sort((a, b) => a.branch.split(" / ").length - b.branch.split(" / ").length)) { const leaf = t.branch.split(" / ").pop(); if (!c.rx.test(leaf) || taken.some((x) => t.branch.startsWith(`${x} / `))) continue; taken.push(t.branch); sel.set(`tree\u0000${t.branch}`, { tree: t.branch }); elements += t.elements || 0; by.add(`branch "${leaf}"`); } }
    if (sel.size) out.set(c.id, { selects: [...sel.values()].slice(0, MAX_SELECTS), elements, by: [...by].slice(0, 6), label: c.label });
  }
  return out;
}

const listOf = (found, list) => list.flatMap((c) => found.get(c)?.selects || []);
const label = (pack, id) => classesOf(pack).get(id)?.label || id;

/**
 * A setup -> a command file for the open model. Returns { ok, setup, workflow, found: [{ class, label, elements, by }], missing: [labels],
 * skipped: [why], say } or { ok: false, say } when the model has nothing the setup is about.
 */
export function buildSetup(id, context, { pack = loadSetups().pack, from } = {}) {
  const s = pack.setups.find((x) => x.id === id) || fail(`no setup "${id}" (setups: ${pack.setups.map((x) => x.id).join(", ")})`);
  if (!Array.isArray(context?.models) || !context.models.length) return { ok: false, setup: s.id, say: `${s.title}: open the model first. No model is open in the studio.` };
  const found = findClasses(context, pack), actions = [], skipped = [], used = new Set(), missing = new Set();
  const need = (list, what) => { const have = ids(list).filter((c) => found.has(c)); for (const c of ids(list)) (found.has(c) ? used : missing).add(c); if (!have.length) skipped.push(`${what}: nothing of ${ids(list).map((c) => label(pack, c)).join(", ")} found`); return have; };
  if (s.needs_one_of && !ids(s.needs_one_of).some((c) => found.has(c))) return { ok: false, setup: s.id, say: `${s.title}: the open model has none of ${ids(s.needs_one_of).map((c) => label(pack, c)).join(", ")} under a category, class, layer or tree branch I can read, so this setup has nothing to show. Name them in the model (for example a category or layer called "Chillers"), or select them in the tree and use material.set.` };
  for (const st of s.steps) {
    const req = ids(st.required).filter((c) => !found.has(c)); if (req.length) { return { ok: false, setup: s.id, say: `${s.title} needs ${req.map((c) => label(pack, c)).join(", ")}, and the open model has none I can find by category, class, layer or tree branch.` }; }
    if (st.do) actions.push({ ...st });
    else if (st.note) actions.push({ do: "message", text: st.note });
    else if (st.view) actions.push({ do: "view.save", name: st.view });
    else if (st.paint) { const have = need(st.paint, `paint ${st.material}`); if (have.length) actions.push({ do: "material.set", select: listOf(found, have), material: st.material, ...(st.color ? { color: st.color } : {}), note: `${have.map((c) => label(pack, c)).join(", ")}` }); }
    else if (st.hide) { const have = ids(st.hide).filter((c) => found.has(c)); if (have.length) actions.push({ do: "visibility.set", show: "hide", select: listOf(found, have), note: `hide ${have.map((c) => label(pack, c)).join(", ")}` }); }
    else if (st.only) { const have = need(st.only, "show only"); if (have.length) actions.push({ do: "visibility.set", show: "only", select: listOf(found, have), note: `only ${have.map((c) => label(pack, c)).join(", ")}` }); }
    else if (st.section) { const have = need(st.section, "section box"); if (have.length) actions.push({ do: "section.set", select: listOf(found, have), ...(st.margin != null ? { margin: st.margin } : {}) }); }
    else if (st.frame) { const have = need(st.frame, "frame"); actions.push(have.length ? { do: "camera.frame", select: listOf(found, have) } : { do: "camera.frame" }); }
    else if (st.move) { const m = st.move, around = m.around ? need(m.around, `video ${m.name}`) : []; if (m.around && !around.length) continue; actions.push(around.length ? { do: "camera.frame", select: listOf(found, around) } : { do: "camera.frame" }); /* each chapter starts framed on its parts, not wherever the last one ended */ actions.push({ do: "video.move", name: m.name, kind: m.kind, ...(m.amount != null ? { amount: m.amount } : {}), ...(m.seconds != null ? { seconds: m.seconds } : {}), ...(around.length ? { select: listOf(found, around) } : {}) }); }
    else if (st.clip) { if (!actions.some((a) => a.do === "video.move" && a.name === st.clip.video)) continue; actions.push(clipAction(st.clip)); }
  }
  /* a section step whose chapter was left out would cut the next chapter: drop a section.set that is not followed by a video before the next section change */
  for (let i = actions.length - 1; i >= 0; i--) if (actions[i].do === "section.set" && s.id === "dc-demo-film") { const next = actions.slice(i + 1).find((a) => a.do === "video.move" || a.do === "section.set" || a.do === "section.clear"); if (!next || next.do !== "video.move") actions.splice(i, 1); }
  const workflow = { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: s.title, actions };
  const c = checkWorkflow(workflow); if (!c.ok) return { ok: false, setup: s.id, say: `${s.title}: the plan did not pass the checks (${c.errors.slice(0, 3).map((e) => `${e.path} ${e.message}`.trim()).join("; ")}).`, errors: c.errors };
  const foundList = [...used].map((cid) => ({ class: cid, label: found.get(cid).label, elements: found.get(cid).elements, by: found.get(cid).by }));
  const missingList = [...missing].filter((x) => !used.has(x)).map((x) => label(pack, x));
  const say = [`${s.title}: ${s.purpose}`, foundList.length ? `Found: ${foundList.map((f) => `${f.label} (${f.elements})`).join(", ")}.` : "", missingList.length ? `Not in the model, left out: ${missingList.join(", ")}.` : "",
    s.run_first ? `Run "${pack.setups.find((x) => x.id === s.run_first)?.title || s.run_first}" first for its materials.` : "", s.legend?.length ? `Legend: ${s.legend.join("; ")}.` : "", s.checks?.length ? `Check before issuing: ${s.checks.join(" ")}` : ""].filter(Boolean).join("\n");
  return { ok: true, setup: s.id, title: s.title, workflow: c.workflow, found: foundList, missing: missingList, skipped, legend: s.legend || [], checks: s.checks || [], run_first: s.run_first || null, pack: `${pack.pack} ${pack.pack_version}${from ? ` (${from})` : ""}`, say };
}

/** The setups for a list or a tool: id, title, purpose, phrases, legend, checks. */
export function listSetups() { const { pack, from } = loadSetups(); return { pack: pack.pack, pack_version: pack.pack_version, from, title: pack.title, about: pack.about, setups: pack.setups.map((s) => ({ id: s.id, title: s.title, purpose: s.purpose, say: s.phrases[0], legend: s.legend || [], checks: s.checks || [], ...(s.run_first ? { run_first: s.run_first } : {}) })) }; }

const norm = (t) => ` ${String(t).toLowerCase().replace(/\bset up\b/g, "setup").replace(/datacent(re|er)/g, "data centre").replace(/data center/g, "data centre").replace(/[^a-z0-9]+/g, " ").trim()} `;
const FILLER = new Set("a an the me us our my show setup up view views look looks style please now for of with and in on data centre center dc campus building model whole full ready made preset".split(" ")); /* no edit verbs (make, set, hide, ...) or colours: "hide cooling" and "make cooling red" go on to their own handlers */
/** The setup a chat message asks for, or null. The longest phrase that appears wins ("hot and cold aisles" before "aisle"). */
export function setupFor(text, pack = loadSetups().pack) {
  const t = norm(text); let best = null;
  for (const s of pack.setups) for (const ph of s.phrases) { const p = norm(ph); if (t.includes(p) && (!best || p.length > best.len)) best = { id: s.id, len: p.length, p, title: new Set(norm(s.title).split(" ")) }; }
  if (!best) return null; /* only when the message asks for the setup itself ("show me the hot and cold aisles"), not for an edit that mentions it ("make the cooling pipes red") */
  const rest = t.replace(best.p, " ").split(" ").filter((w) => w && !FILLER.has(w) && !best.title.has(w)); /* words of its own title count as asking for it: "section through the data hall" */ return rest.length === 0 ? best.id : null;
}

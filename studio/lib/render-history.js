// Undo and redo in the rendering studio, for everything that is set in it: materials, views, videos, the timeline, the
// section box, light, display, the site and the annotations (history.js keeps the steps). The camera stays where the person
// put it, and models that were opened or closed are not undone. MIT licence, see LICENSE.
import { state, runtime, info } from "./render-studio.js";
import { changeHooks, restoreParts, saveLocal, sceneState } from "./render-panels.js"; import { restoreInterior } from "./render-interior.js"; import { restoreAnnotations } from "./render-annotate.js"; import { History } from "./history.js";

const $ = (id) => document.getElementById(id), WAIT = 350, history = new History();
const NAMES = { materials: "materials", views: "views", walks: "videos", film: "timeline", section: "section box", light: "light", sun: "sun", display: "display style", site: "site location", annotations: "annotations", annotate: "annotations shown" };
const take = () => { const s = sceneState(), out = {}; for (const k of Object.keys(NAMES)) out[k] = JSON.stringify(s[k] ?? null, (key, v) => (key.startsWith("_") ? undefined : v)); /* _times, _curves: worked out again */ return out; };
let timer = null, busy = false, group = 0, groupLabel = null, settling = true;
const count = (t) => { const v = JSON.parse(t); return Array.isArray(v) ? v.length : Array.isArray(v?.clips) ? v.clips.length : null; };
/** What a step did, in a few words: "add annotations", "materials, light". */
const label = (parts, a, b) => parts.map((k) => { const n = count(a[k] || "null"), m = count(b[k] || "null"); return n != null && m != null && n !== m ? `${m > n ? "add" : "remove"} ${NAMES[k]}` : NAMES[k]; }).join(", ");
function show() { const h = history.list(); for (const [id, word, key, list] of [["tbUndo", "Undo", "Ctrl+Z", h.undo], ["tbRedo", "Redo", "Ctrl+Y", h.redo]]) { $(id).disabled = !list.length; $(id).dataset.tip = `${word}${list[0] ? `: ${list[0]}` : ""} (${key})`; } }
function keep() { clearTimeout(timer); timer = null; if (busy || !runtime.models.length) return; if (settling) { settling = false; history.clear(take()); } else history.push(take(), groupLabel ? `${groupLabel}` : label); show(); }
changeHooks.push(() => { if (busy || group) return; clearTimeout(timer); timer = setTimeout(keep, WAIT); });
/** Another scene (a project, other models): what came before cannot be undone into it. */
const restart = () => { settling = true; history.clear(null); show(); clearTimeout(timer); timer = setTimeout(keep, WAIT * 2); };
document.addEventListener("bimja:scene", restart); document.addEventListener("bimja:opened", (e) => { if (!e.detail?.added) restart(); }); document.addEventListener("bimja:closed", () => { settling = true; history.clear(null); show(); });
/** The actions of one command file are one step. Returns the function that ends the group. */
export function groupHistory(name) { if (timer || settling) keep(); group++; let open = true; return () => { if (!open) return; open = false; if (--group) return; groupLabel = name; try { keep(); } finally { groupLabel = null; } }; }
async function step(way) {
  if (busy) return null; if (timer || group) keep(); const s = history[way](); if (!s) return null; busy = true;
  try { const v = Object.fromEntries(s.parts.map((k) => [k, JSON.parse(s.state[k])])); if (v.film || "section" in v || "site" in v) restoreInterior({ film: v.film, ...("section" in v ? { section: v.section } : {}), ...("site" in v ? { site: v.site } : {}) }); if (v.annotations || v.annotate) restoreAnnotations(v.annotations || state.annotations, v.annotate); await restoreParts(v); saveLocal(); /* the browser's copy too, or a reload brings back what was undone; still busy, so it is no step of its own */ }
  finally { busy = false; clearTimeout(timer); timer = null; history.now = take(); show(); }
  return s.label;
}
export const undoStep = () => step("undo"), redoStep = () => step("redo"), historyState = () => { if (timer && !busy && !group) keep(); return history.list(); };
const say = (word, fn) => async () => { try { const l = await fn(); info(l ? `${word}: ${l}.` : `Nothing to ${word === "Undone" ? "undo" : "redo"}.`); } catch (e) { info(e.message); } };
$("tbUndo").onclick = say("Undone", undoStep); $("tbRedo").onclick = say("Redone", redoStep);
addEventListener("keydown", (e) => { if (!(e.ctrlKey || e.metaKey) || e.altKey || e.target.closest?.("input:not([type=range]):not([type=checkbox]):not([type=color]), textarea, dialog")) return; const k = e.key.toLowerCase(); if (k === "z" && !e.shiftKey) { e.preventDefault(); $("tbUndo").onclick(); } else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); $("tbRedo").onclick(); } });
show(); window.bimjaHistory = { undo: undoStep, redo: redoStep, state: historyState };

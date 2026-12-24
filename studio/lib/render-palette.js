// Find anything in the rendering studio (Ctrl+K), as in the BIMja platform app: workspaces, buttons, display styles, light,
// saved views, videos and every JSON command. A command that needs nothing more runs at once; one that needs fields opens
// in the Commands dialog, filled in as far as it can be, with its dry run. "?" lists the keyboard shortcuts. MIT licence, see LICENSE.
import { info, esc, state, allViews, aim, setDisplay } from "./render-studio.js"; import { STYLES } from "./display-styles.js"; import { setWorkspace, setLight, playWalk } from "./render-panels.js"; import { runCommands } from "./render-commands.js"; import { COMMANDS, COMMAND_FORMAT, COMMAND_VERSION } from "./commands.js";

const $ = (id) => document.getElementById(id), dlg = $("palette"); let shown = [], at = 0;
/** How well a text answers what was typed: every word must be in it; a match at the start of a word counts more. 0: not at all. */
export function matchScore(text, query) { const t = text.toLowerCase(); let s = 1; for (const w of query.toLowerCase().split(/\s+/).filter(Boolean)) { const i = t.indexOf(w); if (i < 0) return 0; s += (i === 0 ? 3 : /[^a-z0-9]/.test(t[i - 1]) ? 2 : 0.5) + w.length / t.length; } return s; }
const sample = (name, p) => (p.enum ? p.enum[0] : p.type === "number" ? p.minimum > 0 ? p.minimum : 0 : p.type === "boolean" ? true : p.type === "array" ? (/x, y, z/.test(p.description || "") ? [0, 0, 0] : []) : p.type === "object" ? {} : name === "select" ? { category: "Walls" } : "...");
/** A command as JSON to fill in: the fields it needs, with stand-ins. */
export const template = (c) => ({ do: c.name, ...Object.fromEntries((c.schema.required || []).map((k) => [k, sample(k, c.schema.properties[k])])), ...(c.schema.properties.select && !(c.schema.required || []).includes("select") && /^(visibility|section|annotation\.add)/.test(c.name) ? { select: { category: "Walls" } } : {}), ...(c.name === "annotation.add" ? { text: "..." } : {}) });
const asFile = (a) => JSON.stringify({ format: COMMAND_FORMAT, version: COMMAND_VERSION, actions: [a] }, null, 1);
const AT_ONCE = new Set(["camera.frame", "visibility.show_all", "section.clear", "timeline.clear", "annotation.auto", "annotation.list", "playback.pause", "playback.resume", "playback.stop", "scene.diagnostics", "history.undo", "history.redo", "material.services"]);
async function runNow(a) { const r = await runCommands([a]); const row = r.actions[0]; info(row?.ok ? `${row.text}${row.warnings?.length ? ` Note: ${row.warnings.slice(0, 2).join("; ")}.` : ""}` : row?.error || r.errors[0]?.message || "It did not run."); }
function openAsJson(a) { $("cmdText").value = asFile(a); $("tbCommands").click(); }
function entries() {
  const out = [], add = (label, kind, run, more = "") => out.push({ label, kind, run, find: `${label} ${more} ${kind}` });
  for (const b of document.querySelectorAll(".modes [data-mode]")) add(b.textContent.trim(), "workspace", () => setWorkspace(b.dataset.mode), b.dataset.tip);
  for (const b of document.querySelectorAll(".toolbar .tool")) if (b.id !== "tbPalette" && !b.disabled) add(b.getAttribute("aria-label"), "button", () => (b.querySelector("input") || b).click(), b.dataset.tip);
  for (const [k, s] of Object.entries(STYLES)) add(`Display: ${s.name}`, "display style", () => setDisplay({ style: k }), s.tip);
  for (const b of $("lightPresets").children) add(`Light: ${b.textContent}`, "light", () => b.click());
  for (const v of allViews().slice(0, 1000)) add(`Go to ${v.name}`, v.saved ? "view" : "Navisworks viewpoint", () => aim(v.view));
  for (const w of state.walks) if (w.keys.length > 1) add(`Play ${w.name}`, "video", () => { setWorkspace("video"); playWalk(w); });
  for (const b of document.querySelectorAll(".rs-right section .btn[id], .timeline .btn[id]")) { const s = b.closest("[data-modes]"), mode = s?.dataset.modes.split(" ")[0]; if (!mode || b.disabled || b.closest("[hidden]:not([data-modes])")) continue; const name = b.textContent.trim(); if (name.length < 3) continue; add(name, document.querySelector(`.modes [data-mode="${mode}"]`)?.textContent.trim() || "", () => { if (!s.dataset.modes.split(" ").includes(state.workspace)) setWorkspace(mode); b.closest("details")?.setAttribute("open", ""); b.scrollIntoView({ block: "center" }); if (b.tagName === "LABEL") b.querySelector("input")?.click(); else b.click(); }, b.dataset.tip); }
  add("Show everything again", "command", () => runNow({ do: "visibility.set", show: "all" }), "visibility.set unhide all");
  for (const c of COMMANDS) add(c.name, "JSON command", () => { const a = template(c); return AT_ONCE.has(c.name) ? runNow(a) : openAsJson(a); }, c.description);
  add("Keyboard shortcuts", "help", showKeys, "? keys help"); return out;
}
let all = [];
function draw() {
  const q = $("palFind").value.trim(), box = $("palList"); shown = (q ? all.map((e) => ({ e, s: matchScore(e.label, q) * 3 || matchScore(e.find, q) })).filter((x) => x.s).sort((a, b) => b.s - a.s).map((x) => x.e) : all).slice(0, 60); at = Math.min(at, Math.max(0, shown.length - 1)); box.textContent = "";
  if (q) shown.push({ label: `Ask the chat: "${q}"`, kind: "chat", run: () => askChat(q) });
  shown.forEach((e, i) => { const d = document.createElement("div"); d.className = "item"; d.setAttribute("role", "option"); d.setAttribute("aria-selected", String(i === at)); d.innerHTML = `<span class="grow">${esc(e.label)}</span><small>${esc(e.kind)}</small>`; d.onclick = () => pick(i); box.append(d); });
  box.children[at]?.scrollIntoView({ block: "nearest" });
}
function askChat(q) { const c = window.bimjaChat; if (!c) { $("tbChat").click(); return; } c.open(true); c.send(q); }
async function pick(i) { const e = shown[i]; if (!e) return; dlg.close(); try { await e.run(); } catch (x) { info(x.message); } }
export function openPalette(text = "") { if (dlg.open) { dlg.close(); return; } for (const d of document.querySelectorAll("dialog[open]")) d.close(); all = entries(); at = 0; $("palFind").value = text; draw(); dlg.showModal(); $("palFind").focus(); }
$("palFind").oninput = () => { at = 0; draw(); };
$("palFind").addEventListener("keydown", (e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(1, shown.length); for (const [i, d] of [...$("palList").children].entries()) d.setAttribute("aria-selected", String(i === at)); $("palList").children[at]?.scrollIntoView({ block: "nearest" }); } else if (e.key === "Enter") { e.preventDefault(); pick(at); } });
dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
const KEYS = [["Ctrl+K", "Find a command, a view, a video or a setting"], ["Ctrl+Z, Ctrl+Y", "Undo, redo"], ["Ctrl+S", "Save the project"], ["Ctrl+J", "Open or close the chat"], ["?", "This list"], ["1 to 5", "Display styles: realistic, white, hidden line, illustration, X-ray"], ["Esc", "Clear the selection, or leave the annotation tool"], ["Enter", "Annotate: finish an area or a route"], ["Delete", "Annotate: remove the chosen annotation"], ["Drag, wheel, middle button", "Turn around the point under the pointer, zoom to it, pan"], ["W A S D, Q E, Shift", "Fly and Walk: move, down and up, faster"], ["Ctrl-click, Shift-click", "Select several parts, a range in the model tree"]];
function showKeys() { $("keysList").innerHTML = KEYS.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join(""); if (!$("shortcuts").open) $("shortcuts").showModal(); }
$("keysClose").onclick = () => $("shortcuts").close(); $("tbPalette").onclick = () => openPalette();
addEventListener("keydown", (e) => { const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey, k = e.key.toLowerCase(); if (mod && k === "k") { e.preventDefault(); openPalette(); } else if (mod && k === "j") { e.preventDefault(); $("tbChat").click(); } else if (mod && k === "s") { e.preventDefault(); $("tbSave").click(); } else if (e.key === "?" && !e.target.closest?.("input, select, textarea, dialog")) { e.preventDefault(); showKeys(); } });
window.bimjaPalette = { open: openPalette, entries, matchScore, template };

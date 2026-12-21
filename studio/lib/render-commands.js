// Commands in the rendering studio: import a JSON command file (commands.js), see what it would do, run it, and keep the
// receipt. The same runner answers command files that an assistant sends through the studio server on this PC
// (src/studio-commands.js: MCP tools render_studio_*), and it saves and loads camera paths as files. Nothing here reaches
// outside this PC. MIT licence, see LICENSE.
import * as THREE from "three";
import { info, esc, api, state, runtime, camera, aim, currentView, allViews, listViews, frameAll, frameBox, setMode, setSection, setSun, setDisplay, selectItems, clearSelection, openSources, removeModel, modelName, librarySource, renderer, perfNow } from "./render-studio.js";
import { walkEdited, retimeWalk, reverseWalk, copyWalk, applyMaterials, rulesChanged, setLight, addWalk, removeWalk, currentWalk, renderStill, renderVideo, openProject, saveProject, saveLocal, viewThumb, busy, stopPlay, readyNote } from "./render-panels.js";
import { addClip, renderFilm, clipState, updateClip, renameSource, refreshFilm } from "./render-interior.js";
import { LIBRARY, ruleMatches } from "./render-materials.js"; import { walkTimes, pathReport, retimeKeys, reverseKeys, walkSig, editKeys } from "./walk-path.js"; import { growBox, normalizeBox, clipSeconds } from "./film.js";
import { COMMAND_FORMAT, RECEIPT_FORMAT, CONTEXT_FORMAT, COMMAND_VERSION, checkWorkflow, selectMatches, catalogue, pathFile, keysFromCommand, checkPath, commandNamed } from "./commands.js";

const $ = (id) => document.getElementById(id);
const boxOf = (b) => ({ min: [b.min.x, -b.max.z, b.min.y], max: [b.max.x, -b.min.z, b.max.y] }); // a box in three's frame, in the model frame (metres, z up)
const r3 = (p) => p.map((v) => Number(Number(v).toFixed(3)));
const fail = (m) => { throw new Error(m); };
const sameMatch = (a, b) => a.field === b.field && a.text === b.text && (a.model || "") === (b.model || "");
const says = (m) => `${m.field === "all" ? "everything" : `${m.field} "${m.text}"`}${m.model ? ` in ${m.model}` : ""}`;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const duration = (w) => walkTimes(w).at(-1) || 0;
// A dry run changes nothing, so what its earlier actions would have made is kept here, for the actions after them: { videos, views, gone (videos removed), clips, scene (true once the open models change) }.
const newPlan = () => ({ videos: new Map(), views: new Map(), gone: new Set(), viewsGone: new Set(), clips: null, scene: false });
const videoNamed = (name, plan) => { const k = String(name).toLowerCase(); return plan?.videos.get(k) || (plan?.gone.has(k) ? null : state.walks.find((w) => w.name.toLowerCase() === k)) || fail(`no video "${name}"${state.walks.length ? ` (videos: ${state.walks.map((w) => w.name).join(", ")})` : " (no video yet: make one with video.add)"}`); };
const needModel = () => { if (!runtime.models.length) fail("no model is open: open one first (models.open, project.open, or the Open button)"); };

/** The elements a select picks, per open model: { parts: [{ model, elements }], count, warnings }. Throws when it picks nothing. */
async function resolve(sel) {
  needModel(); const matches = selectMatches(sel), byModel = new Map(), warnings = [];
  for (const m of matches) { if (m.model && !runtime.models.some((x) => ruleMatches({ field: "all", model: m.model }, {}, x))) fail(`no open model is called "${m.model}" (open: ${runtime.models.map(modelName).join(", ")})`);
    const hit = [];
    for (const model of runtime.models) { const els = await runtime.elements(model); let n = 0, set = byModel.get(model); for (let e = 0; e < els.length; e++) if (ruleMatches(m, els[e], model)) { if (!set) byModel.set(model, (set = new Set())); set.add(e); n++; } if (n) hit.push(modelName(model)); }
    if (!hit.length) fail(`no element matches ${says(m)}`);
    if (hit.length > 1 && !m.model && m.field !== "all") warnings.push(`${says(m)} matches in ${hit.length} models (${hit.join(", ")}): add "model" to pick one`); }
  const parts = [...byModel].map(([model, set]) => ({ model, elements: [...set] }));
  return { matches, parts, count: parts.reduce((n, p) => n + p.elements.length, 0), warnings };
}
async function boxOfParts(parts) { const all = new THREE.Box3(); for (const p of parts) { const b = await runtime.elementsBox(p.model, p.elements.slice(0, 50000)); if (b) all.union(b); } return all.isEmpty() ? null : all; }
const libraryName = (name) => LIBRARY.find((n) => n.toLowerCase() === String(name).toLowerCase()) || fail(`no library material "${name}"${(() => { const near = LIBRARY.filter((n) => n.toLowerCase().includes(String(name).toLowerCase().split(" ")[0])).slice(0, 8); return near.length ? ` (close: ${near.join(", ")})` : " (the names are in scene.context, materials.library)"; })()}`);
const viewNamed = (name, plan) => { const key = String(name).toLowerCase(); const made = plan?.views.get(key); if (made) return { view: made, warnings: [] }; if (plan?.viewsGone.has(key)) fail(`no view "${name}": an earlier action removes it`); const hits = allViews().filter((v) => v.name.toLowerCase() === String(name).toLowerCase()); if (!hits.length) fail(`no view "${name}"${allViews().length ? ` (views: ${allViews().slice(0, 40).map((v) => v.name).join(", ")})` : " (no view saved yet)"}`); return { view: hits[0].view, warnings: hits.length > 1 ? [`${hits.length} views are called "${name}": the first is used`] : [] }; };

/** What is open, as JSON an assistant can plan from. */
export async function sceneContext({ tree_depth = 0 } = {}) {
  const models = []; for (const m of runtime.models) { const els = await runtime.elements(m); const count = (f) => { const c = new Map(); for (const e of els) { const v = f(e); if (typeof v === "string" && v) c.set(v, (c.get(v) || 0) + 1); } return Object.fromEntries([...c].sort((a, b) => b[1] - a[1]).slice(0, 60)); };
    const one = { name: modelName(m), file: m.name, shown: m.group.visible, elements: els.length, triangles: m.manifest.stats?.triangles_placed ?? null, categories: count((e) => e.category), classes: count((e) => e.class || e.ifc_class), layers: count((e) => e.layer), file_materials: count((e) => e.material) };
    if (tree_depth > 0) { const c = new Map(); for (const e of els) { if (!Array.isArray(e.path)) continue; const p = [...e.path].reverse(); for (let d = 1; d <= Math.min(tree_depth, p.length); d++) { const k = p.slice(0, d).join(" / "); c.set(k, (c.get(k) || 0) + 1); } } one.tree = [...c].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 1500).map(([branch, n]) => ({ branch, elements: n })); if (c.size > 1500) one.tree_cut = `${c.size} branches: the first 1,500 are listed, ask with a smaller tree_depth`; }
    models.push(one); }
  const M = state.materials;
  return { format: CONTEXT_FORMAT, version: COMMAND_VERSION, project: state.project || null, units: "metres, z up, as the studio shows the models", models, bounds: runtime.models.length ? (({ min, max }) => ({ min: r3(min), max: r3(max) }))(boxOf(state.modelBox)) : null,
    camera: (({ position, target, fov }) => ({ position: r3(position), target: r3(target), fov: Math.round(fov) }))(currentView()),
    views: allViews().slice(0, 500).map((v) => ({ name: v.name, ...(v.folder ? { folder: v.folder } : {}), from: v.saved ? "studio" : "navisworks", position: r3(v.view.position), target: r3(v.view.target), fov: Math.round(v.view.fov || 50) })),
    videos: state.walks.map((w) => ({ name: w.name, revision: walkSig(w.keys), stops: w.keys.length, seconds: Number(duration(w).toFixed(2)), ...(w.interior ? { interior: true } : {}) })),
    timeline: (state.film?.clips || []).map((c) => ({ ...(c.id ? { id: c.id } : {}), name: c.name, kind: c.kind, seconds: Number(clipSeconds(c).toFixed(2)), in: c.in, ...(c.source ? { video: c.source.video, video_revision: c.source.revision, linked: !!c.linked, against_video: clipState(c) } : {}) })),
    materials: { automatic: !!M.auto, changes: M.rules.map((r) => ({ field: r.field, text: r.text, ...(r.model ? { model: r.model } : {}), material: r.material, ...(r.change?.color ? { color: r.change.color } : {}) })), hidden: M.hide, only: M.only || [], library: [...LIBRARY] },
    light: { ...state.light }, sun: { ...state.sun }, display: { style: state.display.style, outlines: !!state.display.outlines?.on }, section: state.section || null };
}

/** Measured figures of the running studio (scene.diagnostics). Nothing here is estimated: a figure the browser does not give is null. */
export function diagnostics() {
  const s = runtime.stats, r = runtime.readiness(), p = perfNow(), mem = performance.memory, info3 = renderer.info; const total = runtime.models.reduce((n, m) => n + (m.manifest.stats?.triangles_placed || 0), 0);
  const clips = state.film?.clips || []; let at = 0;
  return { format: "bimja-studio-diagnostics", version: COMMAND_VERSION, app: "BIMja Rendering Studio", models: runtime.models.length, units: "metres", up: "z", frame: { origin_offset_m: runtime.origin || null, note: "every model is drawn relative to this point of the first model, so large shared coordinates keep their precision" },
    geometry: { triangles_in_models: total, triangles_in_detail: s.triangles, triangles_in_overview: s.overview, cells: s.cells, cells_in_detail: s.detail, cells_loading: s.loading, cells_failed: s.failed || 0, budget_triangles: runtime.budget, budget_keeps_up_to: Math.round(runtime.budget * 1.3), over_budget: s.triangles > runtime.budget,
      budget_rule: "New detail is loaded only while the total stays under the budget (the nearest part is always loaded). Detail that is already loaded is kept until the total passes 1.3 times the budget, so moving back and forth reloads nothing. A figure between the budget and 1.3 times the budget is therefore expected." },
    view: { ...r, frame_ms: Number(p.frame_ms.toFixed(1)), frames_a_second: Number((1000 / Math.max(1, p.frame_ms)).toFixed(1)), camera_moving: p.moving, drawn_smaller_to_keep_up: p.reduced, quality: p.quality, draw_calls_last_frame: info3.render.calls, triangles_drawn_last_frame: info3.render.triangles, gpu_geometries: info3.memory.geometries, gpu_textures: info3.memory.textures,
      adaptive: "while the camera moves the picture skips ambient occlusion and refinement, and is drawn smaller when a frame takes over 45 ms; a photo or video render always uses the chosen quality and waits for the parts in view" },
    memory: { js_heap_mb: mem ? Math.round(mem.usedJSHeapSize / 1048576) : null, js_heap_limit_mb: mem ? Math.round(mem.jsHeapSizeLimit / 1048576) : null, gpu_mb: null, note: "browsers do not report GPU memory" },
    videos: state.walks.filter((w) => w.keys.length > 1).map(pathReport),
    timeline: { seconds: Number(clips.reduce((t, c) => t + clipSeconds(c), 0).toFixed(2)), clips: clips.map((c) => { const sec = clipSeconds(c), w = c.source && state.walks.find((x) => x.name === c.source.video); const row = { ...(c.id ? { id: c.id } : {}), name: c.name, kind: c.kind, starts_s: Number(at.toFixed(2)), seconds: Number(sec.toFixed(2)), ...(c.source ? { video: c.source.video, video_revision: c.source.revision, linked: !!c.linked, against_video: clipState(c), ...(w ? { video_seconds_now: Number(duration(w).toFixed(2)) } : {}) } : { against_video: "no video behind this clip" }) }; at += sec; return row; }), note: "starts_s ignores the overlap of fades" } };
}

// ---- the commands. Each: async (action, { dry }) -> { text, ...result, warnings? }; with dry nothing changes, but names and selects are resolved.
const RUN = {
  "scene.context": async (a) => ({ text: "Scene context read.", context: await sceneContext(a) }),
  "scene.diagnostics": async () => { const d = diagnostics(); return { text: `Diagnostics: ${(d.geometry.triangles_in_detail / 1e6).toFixed(1)}M triangles in detail (budget ${(d.geometry.budget_triangles / 1e6).toFixed(0)}M), ${d.geometry.cells_in_detail} of ${d.geometry.cells} parts, ${d.view.frame_ms} ms a frame.`, diagnostics: d, warnings: d.geometry.cells_failed ? [`${d.geometry.cells_failed} part(s) of a model did not load`] : [] }; },
  message: async (a, { dry }) => { if (!dry) info(a.text); return { text: `Note: ${a.text}` }; },
  "models.open": async (a, { dry, plan }) => { const lib = (await (await api("/bimja")).json()).files; const want = a.files.map((n) => lib.find((f) => f.name.toLowerCase() === n.toLowerCase() || f.id === n) || fail(`"${n}" is not in the Library on this PC${lib.length ? ` (there: ${lib.slice(0, 30).map((f) => f.name).join(", ")})` : " (the Library is empty: export from Navisworks first)"}`));
    if (dry) plan.scene = true; else await openSources(want.map((f) => librarySource(f.id, f.name, f.size)), { replace: !!a.replace }); return { text: `${a.replace ? "Open" : "Add"} ${want.map((f) => f.name).join(", ")}.`, files: want.map((f) => f.name) }; },
  "models.remove": async (a, { dry, plan }) => { const m = runtime.models.find((x) => ruleMatches({ field: "all", model: a.model }, {}, x)) || fail(`no open model is called "${a.model}"`); if (dry) plan.scene = true; else removeModel(m); return { text: `Remove ${modelName(m)}.` }; },
  "project.open": async (a, { dry, plan }) => { const list = (await (await api("/render-studio/scenes")).json()).scenes; const hit = list.find((s) => s.name.toLowerCase() === a.name.toLowerCase()) || fail(`no project "${a.name}" on this PC${list.length ? ` (projects: ${list.map((s) => s.name).join(", ")})` : ""}`); if (dry) plan.scene = true; else await openProject(hit.name); return { text: `Open project ${hit.name}.` }; },
  "project.save": async (a, { dry }) => { needModel(); if (!/^[\w][\w .()-]{0,79}$/.test(a.name)) fail("project name: letters, digits, spaces, . ( ) - _"); if (!dry) await saveProject(a.name); return { text: `Save project ${a.name}.` }; },
  "camera.set": async (a, { dry }) => { if (!dry) aim({ position: a.position, target: a.target, fov: a.fov || camera.fov }); return { text: "Move the camera." }; },
  "camera.frame": async (a, { dry }) => { needModel(); if (!a.select) { if (!dry) frameAll(); return { text: "Look at the whole model." }; } const r = await resolve(a.select); const b = await boxOfParts(r.parts) || fail("the selected elements have no size to look at"); if (!dry) frameBox(b); return { text: `Look at ${plural(r.count, "element")}.`, elements: r.count, warnings: r.warnings }; },
  "camera.mode": async (a, { dry }) => { if (!dry) document.querySelector(`[data-nav="${a.mode}"]`)?.click() ?? setMode(a.mode); return { text: `Navigation: ${a.mode}.` }; },
  "view.save": async (a, { dry, plan }) => { needModel(); const v = a.position ? { position: a.position, target: a.target, fov: a.fov || 50 } : { ...currentView(), ...(a.fov ? { fov: a.fov } : {}) }; const i = state.views.findIndex((x) => x.name.toLowerCase() === a.name.toLowerCase());
    if (dry) { plan.views.set(a.name.toLowerCase(), v); plan.viewsGone.delete(a.name.toLowerCase()); } else { if (i >= 0) state.views[i] = { name: a.name, ...v }; else state.views.push({ name: a.name, ...v }); listViews(); document.dispatchEvent(new CustomEvent("bimja:views")); } return { text: `${i >= 0 ? "Replace" : "Save"} view ${a.name}.`, replaced: i >= 0 }; },
  "view.go": async (a, { dry, plan }) => { const { view, warnings } = viewNamed(a.name, plan); if (!dry) aim(view); return { text: `Go to view ${a.name}.`, warnings }; },
  "view.remove": async (a, { dry, plan }) => { const key = a.name.toLowerCase(); const i = state.views.findIndex((x) => x.name.toLowerCase() === key); const planned = dry && plan.views.has(key); if ((i < 0 && !planned) || (dry && plan.viewsGone.has(key))) fail(`no view "${a.name}" saved in the studio`); if (dry) { plan.views.delete(key); plan.viewsGone.add(key); } else { state.views.splice(i, 1); listViews(); document.dispatchEvent(new CustomEvent("bimja:views")); } return { text: `Remove view ${a.name}.` }; },
  select: async (a, { dry }) => { if (!a.select) { if (!dry) clearSelection(); return { text: "Clear the selection." }; } const r = await resolve(a.select); if (!dry) await selectItems(r.parts.map((p) => ({ model: p.model, elements: p.elements, label: plural(p.elements.length, "element") })), { from: "commands" }); return { text: `Select ${plural(r.count, "element")}.`, elements: r.count, warnings: r.warnings }; },
  "visibility.set": async (a, { dry }) => { const M = state.materials; M.only ??= [];
    if (a.show === "all") { const n = M.hide.length + M.only.length; if (!dry) { M.hide = []; M.only = []; await rulesChanged(); } return { text: "Show everything again.", removed: n }; }
    const r = await resolve(a.select);
    if (!dry) { if (a.show === "hide") for (const m of r.matches) { if (!M.hide.some((h) => sameMatch(h, m))) M.hide.push(m); } else if (a.show === "only") M.only = r.matches; else { M.hide = M.hide.filter((h) => !r.matches.some((m) => sameMatch(h, m))); M.only = M.only.filter((h) => !r.matches.some((m) => sameMatch(h, m))); } await rulesChanged(); }
    return { text: `${a.show === "hide" ? "Hide" : a.show === "only" ? "Show only" : "Show again"} ${plural(r.count, "element")}.`, elements: r.count, warnings: r.warnings }; },
  "material.set": async (a, { dry }) => { const material = libraryName(a.material); const r = await resolve(a.select); const M = state.materials;
    if (!dry) { M.rules = M.rules.filter((x) => !r.matches.some((m) => sameMatch(x, m))); for (const m of r.matches) M.rules.push({ ...m, material, ...(a.color ? { change: { color: a.color } } : {}) }); await rulesChanged(); }
    return { text: `${material}${a.color ? ` (${a.color})` : ""} on ${plural(r.count, "element")}.`, elements: r.count, material, warnings: r.warnings }; },
  "material.reset": async (a, { dry }) => { const M = state.materials; const hits = a.all === true ? M.rules : (() => { const ms = selectMatches(a.select); return M.rules.filter((x) => ms.some((m) => sameMatch(x, m))); })();
    if (!dry && hits.length) { M.rules = M.rules.filter((x) => !hits.includes(x)); await rulesChanged(); } return { text: `Remove ${plural(hits.length, "material change")}.`, removed: hits.length, warnings: hits.length ? [] : ["no material change was made with this select: nothing to undo"] }; },
  "material.mode": async (a, { dry }) => { if (!dry) { state.materials.auto = a.automatic; $("autoMat").checked = a.automatic; await applyMaterials(); } return { text: a.automatic ? "Automatic materials." : "Navisworks colours." }; },
  "light.set": async (a, { dry }) => { const { preset, latitude, north, day, sun, glow, distance_haze, ...rest } = a; delete rest.do; delete rest.note; const o = { ...rest, ...(sun != null ? { sunPow: sun } : {}), ...(glow != null ? { bloom: glow } : {}), ...(distance_haze != null ? { fog: distance_haze } : {}) };
    if (!dry) { if (preset) [...$("lightQuick").options].some((x) => x.value === preset) ? ($("lightQuick").value = preset, $("lightQuick").onchange({ target: $("lightQuick") })) : fail(`no light preset "${preset}"`); if (Object.keys(o).length) setLight(o);
      const s = { ...(day != null ? { day } : {}), ...(latitude != null ? { lat: latitude } : {}), ...(north != null ? { north } : {}) }; if (Object.keys(s).length) { setSun(s); if (day != null) $("day").value = day; if (latitude != null) $("lat").value = latitude; if (north != null) $("north").value = north; saveLocal(); } }
    return { text: `Light: ${[preset, ...Object.keys(rest), ...["day", "latitude", "north", "sun", "glow", "distance_haze"].filter((k) => a[k] != null)].filter(Boolean).join(", ") || "no change"}.` }; },
  "display.set": async (a, { dry }) => { if (!dry) setDisplay({ ...(a.style ? { style: a.style } : {}), ...(a.outlines != null ? { outlines: { on: a.outlines } } : {}) }); return { text: `Display: ${[a.style, a.outlines != null ? `outlines ${a.outlines ? "on" : "off"}` : null].filter(Boolean).join(", ") || "no change"}.` }; },
  "section.set": async (a, { dry }) => { needModel(); let b, extra = {}; if (a.box) b = normalizeBox(a.box) || fail("the box has no size"); else { const r = await resolve(a.select); const b3 = await boxOfParts(r.parts) || fail("the selected elements have no size to put a box around"); b = growBox(boxOf(b3), a.margin ?? 0.3); extra = { elements: r.count, warnings: r.warnings }; }
    if (!dry) { setSection(b); saveLocal(); } return { text: "Section box on.", box: { min: r3(b.min), max: r3(b.max) }, ...extra }; },
  "section.clear": async (a, { dry }) => { if (!dry) { setSection(null); saveLocal(); } return { text: "Section box off." }; },
  "video.add": async (a, { dry, plan }) => { needModel(); const warnings = []; const keys = a.keys ? keysFromCommand(a) : a.views.map((n, i) => { const { view, warnings: w } = viewNamed(n, plan); warnings.push(...w); return { position: [...view.position], target: [...view.target], fov: view.fov || 50, d: i ? a.seconds ?? 4 : 0 }; });
    const fitted = a.duration ? retimeKeys(keys, a.duration) : keys; if (a.duration) keys.splice(0, keys.length, ...fitted);
    const c = checkPath(keys, { bounds: boxOf(state.modelBox) }); const old = state.walks.find((w) => w.name.toLowerCase() === a.name.toLowerCase()); const replaced = !!old; /* names are matched without case everywhere, so "approach" replaces "Approach" and keeps its spelling */ if (dry) { plan.videos.set(a.name.toLowerCase(), { name: a.name, keys }); plan.gone.delete(a.name.toLowerCase()); } else { stopPlay(); addWalk({ name: old ? old.name : a.name, keys }); }
    return { text: `${replaced ? "Replace" : "Make"} video ${a.name}: ${plural(keys.length, "stop")}, ${c.seconds.toFixed(1)} s.`, ...c, replaced, warnings: [...warnings, ...c.warnings] }; },
  "video.check": async (a, { plan }) => { const w = videoNamed(a.name, plan); const T = walkTimes(w); const keys = w.keys.map((k, i) => ({ ...k, d: i ? T[i] - T[i - 1] : 0 })); const c = checkPath(keys, { fps: a.fps || 30, bounds: boxOf(state.modelBox), section: w.interior?.box || null }); /* only a walk made inside a section box is held to it */
    const rep = pathReport(w); if (c.seconds > 300) c.warnings.push(`${c.seconds.toFixed(0)} s is long for a film (${c.frames.toLocaleString()} frames): video.set with duration fits the same path into the seconds you want`);
    return { text: `Video ${w.name}: ${rep.length_m.toLocaleString()} m in ${c.seconds.toFixed(1)} s (${rep.average_speed_m_per_s} m/s on average), ${c.frames.toLocaleString()} frames at ${c.fps} a second, fastest move ${c.fastest_m_per_s} m/s.`, ...c, path: rep, ...(a.keys ? { path_file: pathFile(w, T) } : {}) }; },
  "video.set": async (a, { dry, plan }) => { const w = videoNamed(a.name, plan); if (w.keys.length < 2) fail(`video "${w.name}" has fewer than two stops`); const was = duration(w), stops = w.keys.length; const taken = a.rename && a.rename.toLowerCase() !== w.name.toLowerCase() && (plan?.videos.has(a.rename.toLowerCase()) || state.walks.some((x) => x.name.toLowerCase() === a.rename.toLowerCase())); if (taken) fail(`a video called "${a.rename}" is already there`);
    let keys = w.keys; if (a.reverse) keys = reverseKeys(keys); if (a.duration) keys = retimeKeys(keys, a.duration); const name = a.rename || w.name;
    if (dry) { if (name !== w.name) { plan.videos.delete(w.name.toLowerCase()); plan.gone.add(w.name.toLowerCase()); plan.gone.delete(name.toLowerCase()); } plan.videos.set(name.toLowerCase(), { ...w, name, keys }); }
    else { stopPlay(); if (a.reverse) reverseWalk(w); if (a.duration) retimeWalk(w, a.duration); if (name !== w.name) { const old = w.name; w.name = name; addWalk(w); renameSource(old, name); } }
    const now = walkTimes({ keys }).at(-1) || 0; return { text: `Video ${name}: ${[a.reverse ? "runs backwards" : "", a.duration ? `${now.toFixed(1)} s (was ${was.toFixed(1)} s) along the same path` : "", a.rename ? `renamed from ${a.name}` : ""].filter(Boolean).join(", ")}.`, seconds: Number(now.toFixed(3)), was_seconds: Number(was.toFixed(3)), stops: keys.length, stops_left_out: stops - keys.length, path: pathReport({ ...w, name, keys }) }; },
  "video.edit": async (a, { dry, plan }) => { const w = videoNamed(a.name, plan); let keys; const op = a.set ? { set: a.set } : a.insert != null && a.insert !== false ? { insert: a.insert === true ? null : a.insert } : a.remove ? { remove: true } : a.to != null ? { to: a.to } : null;
    try { if (op) keys = editKeys(w.keys, { stop: a.stop, ...op }); else { keys = editKeys(w.keys, { stop: a.stop, duplicate: true }); keys[Math.round(a.stop)].d = a.hold; } } catch (e) { fail(`video "${w.name}": ${e.message}`); }
    if (dry) plan.videos.set(w.name.toLowerCase(), { ...w, keys }); else { stopPlay(); w.keys = keys; walkEdited(w); }
    const what = a.set ? `stop ${a.stop} changed (${Object.keys(a.set).join(", ")})` : op?.insert !== undefined ? `a new stop after stop ${a.stop}` : a.remove ? `stop ${a.stop} removed` : a.to != null ? `stop ${a.stop} moved to place ${a.to}` : `the camera holds ${a.hold} s at stop ${a.stop}`; const now = walkTimes({ keys }).at(-1) || 0;
    return { text: `Video ${w.name}: ${what}. ${plural(keys.length, "stop")}, ${now.toFixed(1)} s.`, stops: keys.length, seconds: Number(now.toFixed(3)), path: pathReport({ ...w, keys }) }; },
  "video.copy": async (a, { dry, plan }) => { const w = videoNamed(a.name, plan); let name = a.as; const has = (n) => plan?.videos.has(n.toLowerCase()) || (!plan?.gone.has(n.toLowerCase()) && state.walks.some((x) => x.name.toLowerCase() === n.toLowerCase())); if (name && has(name)) fail(`a video called "${name}" is already there`); if (!name) { let i = 2; while (has(`${w.name} ${i}`)) i++; name = `${w.name} ${i}`; }
    if (dry) { plan.videos.set(name.toLowerCase(), { ...w, name }); plan.gone.delete(name.toLowerCase()); } else copyWalk(w, name); return { text: `Video ${name} is a copy of ${w.name}.`, name }; },
  "video.remove": async (a, { dry, plan }) => { const w = videoNamed(a.name, plan); if (dry) { plan.videos.delete(w.name.toLowerCase()); plan.gone.add(w.name.toLowerCase()); } else { stopPlay(); removeWalk(w); } return { text: `Remove video ${w.name}.` }; },
  "timeline.add": async (a, { dry, plan }) => { const w = videoNamed(a.video, plan); if (w.keys.length < 2) fail(`video "${w.name}" has fewer than two stops`); const T = walkTimes(w); const box = w.interior ? w.interior.box : state.section;
    const clip = { name: a.name || w.name, kind: w.interior ? "interior" : "video", keys: w.keys.map((k, i) => ({ position: [...k.position], target: [...k.target], fov: k.fov || 50, d: i ? T[i] - T[i - 1] : 0, ...(k.cut ? { cut: true } : {}) })), section: box ? { from: null, to: box } : null, style: state.display.style, in: a.in || "cut", fade: a.fade ?? 1, thumb: w.keys[0]?.thumb || null, source: { video: w.name, revision: walkSig(w.keys) }, linked: a.linked === true };
    const had = dry ? plan.clips ?? (state.film?.clips.length || 0) : state.film?.clips.length || 0; if (dry) plan.clips = had + 1; else addClip(clip); return { text: `Clip ${clip.name} on the timeline (${duration(w).toFixed(1)} s).`, clips: had + 1 }; },
  "timeline.update": async (a, { dry }) => { const clips = state.film?.clips || []; const which = a.clip ? clips.filter((c) => c.name.toLowerCase() === a.clip.toLowerCase()) : clips.filter((c) => clipState(c) === "changed"); if (a.clip && !which.length) fail(`no clip "${a.clip}" on the timeline${clips.length ? ` (clips: ${clips.map((c) => c.name).join(", ")})` : ""}`);
    const warnings = which.filter((c) => clipState(c) === "gone" || clipState(c) === null).map((c) => `clip ${c.name} has no video to follow${c.source ? ` (${c.source.video} was removed)` : ""}`); const can = which.filter((c) => clipState(c) === "changed"); if (!dry) { for (const c of can) updateClip(c); if (can.length) { refreshFilm(); saveLocal(); } }
    return { text: can.length ? `Bring ${plural(can.length, "clip")} up to date with ${can.length === 1 ? "its video" : "their videos"}: ${can.map((c) => c.name).join(", ")}.` : "Every clip already matches its video.", updated: can.length, warnings }; },
  "timeline.clear": async (a, { dry, plan }) => { const n = dry ? plan.clips ?? (state.film?.clips.length || 0) : state.film?.clips.length || 0; if (dry) plan.clips = 0; else if (n) $("filmClear").click(); return { text: `Take ${plural(n, "clip")} off the timeline.`, removed: n }; },
  "render.photo": async (a, { dry, plan }) => { needModel(); const v = a.view ? viewNamed(a.view, plan) : null; const width = a.width || 1920, height = a.height || 1080, format = a.format || "jpg";
    if (dry) return { text: `Render a ${width} × ${height} ${format.toUpperCase()}${a.view ? ` of view ${a.view}` : ""}.`, width, height, format, warnings: v?.warnings }; const r = await renderStill({ width, height, samples: a.samples || 8, name: a.name || a.view || "image", view: v?.view, format });
    return { text: `Image rendered: ${width} × ${height} ${format.toUpperCase()}${r.saved?.file ? `, saved ${r.saved.file}` : ", downloaded by the browser"}.`, width, height, format, bytes: r.bytes, file: r.saved?.file || null, url: r.saved?.url || null, scene: r.scene, warnings: [...(v?.warnings || []), readyNote(r.scene)].filter(Boolean) }; },
  "render.video": async (a, { dry, plan }) => { needModel(); const w = videoNamed(a.video, plan); if (w.keys.length < 2) fail(`video "${w.name}" has fewer than two stops`); const width = a.width || 1920, height = a.height || 1080, fps = a.fps || 30, seconds = duration(w), frames = Math.max(2, Math.round(seconds * fps) + 1);
    if (dry) return { text: `Render video ${w.name}: ${frames.toLocaleString()} frames (${seconds.toFixed(1)} s at ${fps} a second), ${width} × ${height}.`, frames, fps, width, height, seconds }; const r = await renderVideo({ walk: w, fps, width, height, name: a.name || w.name, quality: a.quality || "high" });
    return { text: r.encoded ? `Video rendered: ${r.frames.toLocaleString()} frames${r.file ? `, saved ${r.file}` : ""}.` : `Frames rendered, but no MP4 was written: ${r.note || "no encoder"}.`, seconds, ...outOf(r) }; },
  "render.film": async (a, { dry, plan }) => { needModel(); const clips = state.film?.clips || []; if (!(dry ? plan.clips ?? clips.length : clips.length)) fail("the timeline is empty: add clips with timeline.add"); const width = a.width || 1920, height = a.height || 1080, fps = a.fps || 30;
    if (dry) return { text: `Render the film: ${plural(plan.clips ?? clips.length, "clip")}, ${width} × ${height} at ${fps} a second.`, clips: clips.length, fps, width, height }; const r = await renderFilm({ name: a.name || "Film", fps, width, height, quality: a.quality || "high" });
    return { text: r.encoded ? `Film rendered: ${r.frames.toLocaleString()} frames${r.file ? `, saved ${r.file}` : ""}.` : `Frames rendered, but no MP4 was written: ${r.note || "no encoder"}.`, clips: clips.length, ...outOf(r) }; },
};
const outOf = (r) => ({ encoded: !!r.encoded, frames: r.frames, fps: r.fps, width: r.width, height: r.height, codec: r.codec || (r.encoded ? "H.264" : null), container: r.encoded ? "mp4" : null, bytes: r.bytes ?? null, duration_s: r.duration_s ?? null, file: r.file || null, url: r.url || null, folder: r.folder || null, ...(r.scene ? { scene: r.scene, warnings: r.scene.frames_incomplete ? [`${r.scene.frames_incomplete} of ${r.frames} frames did not have every part in view in full detail${readyNote({ ...r.scene.worst, settled: true }) ? ` (${readyNote({ ...r.scene.worst, settled: true })})` : ""}`] : [] } : {}) });

let running = null;
/** Is a command file running? (its receipt so far) */
export const runningCommands = () => running;
/**
 * Check a command file and run it (dry: only say what it would do; nothing changes). Returns the receipt:
 * { format, id, name, dry_run, ok, status: "done" | "failed" | "cancelled" | "invalid", started, finished, seconds, actions: [{ index, do, ok, text, seconds, ...result, warnings, error }], outputs, errors }.
 * progress(receipt) is called after every action.
 */
export async function runCommands(input, { dry = false, id = null, progress = null } = {}) {
  const c = checkWorkflow(input); const t0 = Date.now(); const receipt = { format: RECEIPT_FORMAT, version: COMMAND_VERSION, id: id || `r${t0.toString(36)}`, name: c.name, dry_run: dry, ok: false, status: "invalid", started: new Date(t0).toISOString(), finished: null, seconds: 0, actions: [], outputs: [], errors: c.errors };
  const end = (status) => { receipt.status = status; receipt.ok = status === "done"; receipt.finished = new Date().toISOString(); receipt.seconds = Number(((Date.now() - t0) / 1000).toFixed(2)); return receipt; };
  if (!c.ok) return end("invalid");
  if (running && !dry) { receipt.errors = [{ action: null, path: "", message: "another command file is running in the studio: wait for it, or cancel it" }]; return end("failed"); }
  if (!dry) running = receipt; receipt.status = "running"; let failed = false; const plan = dry ? newPlan() : null;
  try {
    for (const [i, a] of c.workflow.actions.entries()) { const t = performance.now(); const row = { index: i, do: a.do, ...(a.note ? { note: a.note } : {}), ok: false }; receipt.actions.push(row);
      if (receipt.cancel) { row.error = "cancelled before it started"; row.skipped = true; continue; }
      if (failed && !c.continue_on_error) { row.error = "not run: an action before it failed"; row.skipped = true; continue; }
      try { const { warnings, ...res } = await RUN[a.do](a, { dry, plan }); Object.assign(row, res, { ok: true }); if (res.seconds != null) row.video_seconds = res.seconds; /* row.seconds is the time the action took; the length of a video it reports is video_seconds */ if (warnings?.length) row.warnings = warnings; if (res.file || res.url) receipt.outputs.push({ action: i, file: res.file || null, url: res.url || null, bytes: res.bytes ?? null }); }
      catch (e) { if (plan?.scene) { Object.assign(row, { ok: true, text: "Not checked: an action before this one opens or removes models.", warnings: [`could not be checked against the models open now: ${e.message}`] }); row.seconds = 0; continue; } /* a dry run cannot open the models an earlier action asks for */ row.error = e.message; failed = true; if (/cancelled/i.test(e.message)) receipt.cancel = true; busy(null); }
      row.seconds = Number(((performance.now() - t) / 1000).toFixed(2)); if (!dry) progress?.(receipt); }
  } finally { if (running === receipt) running = null; }
  const cancelled = !!receipt.cancel; delete receipt.cancel; return end(cancelled ? "cancelled" : failed ? "failed" : "done");
}
/** Stop the command file that is running: the render under way is cancelled, the actions after it are not run. */
export function cancelCommands() { if (!running) return false; running.cancel = true; if (!$("cancel").hidden) $("cancel").click(); return true; }

// ---- files: download JSON, read a chosen file
function download(obj, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
const fileSafe = (s) => String(s || "bimja").replace(/[^\w .()-]+/g, "-").slice(0, 60);
const readFile = (input) => new Promise((ok) => { const f = input.files?.[0]; input.value = ""; if (!f) return ok(null); const r = new FileReader(); r.onload = () => ok({ name: f.name, text: String(r.result) }); r.onerror = () => ok(null); r.readAsText(f); });

// ---- the camera path as a file (Video workspace): Save path writes a command file with one video.add, Load path reads it back (in any project)
$("tlSavePath").onclick = () => { const w = currentWalk(); if (!w || w.keys.length < 2) { info("A camera path needs two views or more: add them in the strip first."); return; } download(pathFile(w, walkTimes(w)), `${fileSafe(w.name)}.bimja-path.json`); info(`Camera path "${w.name}" saved as a file by the browser (Downloads). Load path brings it back, in this project or another.`); };
$("tlLoadPath").onchange = async (e) => { const f = await readFile(e.target); if (!f) return; const c = checkWorkflow(f.text);
  if (!c.ok) { info(`${f.name} is not a camera path: ${c.errors[0].message}${c.errors[0].path ? ` (${c.errors[0].path})` : ""}.`); return; }
  if (c.workflow.actions.some((a) => a.do !== "video.add")) { showDialog(f.text, f.name); return; } // more than camera paths: shown first, run from the dialog
  const r = await runCommands(c.workflow); const bad = r.actions.find((a) => !a.ok); info(bad ? `${f.name}: ${bad.error}` : `${r.actions.map((a) => a.text).join(" ")}${r.actions.some((a) => a.warnings?.length) ? ` Note: ${r.actions.flatMap((a) => a.warnings || []).slice(0, 3).join("; ")}.` : ""}`); };

// ---- the dialog: paste or import a command file, see what it would do, run it, keep the receipt
let lastReceipt = null, checked = null;
function draw(receipt, { ran = false } = {}) {
  const box = $("cmdList"); box.textContent = ""; lastReceipt = receipt; $("cmdReceipt").disabled = !receipt;
  if (!receipt) { $("cmdSummary").textContent = ""; return; }
  for (const e of receipt.errors.filter((x) => x.action == null)) { const d = document.createElement("div"); d.className = "item cmd bad"; d.innerHTML = `<span class="mark">✕</span><span class="grow">${esc(e.path ? `${e.path}: ` : "")}${esc(e.message)}</span>`; box.append(d); }
  const byAction = new Map(); for (const e of receipt.errors) if (e.action != null) byAction.set(e.action, [...(byAction.get(e.action) || []), `${e.path ? `${e.path} ` : ""}${e.message}`]);
  const rows = receipt.actions.length ? receipt.actions : [...byAction.keys()].map((i) => ({ index: i, do: receipt.errors.find((e) => e.action === i)?.do }));
  for (const a of rows) { const errs = byAction.get(a.index) || (a.error ? [a.error] : []); const d = document.createElement("div"); d.className = `item cmd ${errs.length ? (a.skipped ? "skip" : "bad") : a.warnings?.length ? "warn" : "ok"}`;
    d.innerHTML = `<span class="mark">${errs.length ? (a.skipped ? "–" : "✕") : a.warnings?.length ? "!" : "✓"}</span><span class="grow"><b>${a.index + 1}. ${esc(a.do || "?")}</b> ${esc(errs.length ? errs.join("; ") : a.text || "")}${a.warnings?.length ? `<small>${esc(a.warnings.join("; "))}</small>` : ""}${a.note ? `<small>${esc(a.note)}</small>` : ""}</span>${ran && a.seconds != null ? `<small>${a.seconds} s</small>` : ""}`; box.append(d); }
  const n = receipt.actions.length, bad = receipt.actions.filter((a) => !a.ok).length + receipt.errors.filter((e) => e.action == null).length, warn = receipt.actions.filter((a) => a.warnings?.length).length;
  $("cmdSummary").textContent = receipt.status === "invalid" ? `Not a valid command file: ${plural(receipt.errors.length, "problem")}. Nothing was run.` : ran ? `${receipt.status === "done" ? "Done" : receipt.status === "cancelled" ? "Cancelled" : "Stopped at a failure"}: ${n - bad} of ${plural(n, "action")} ran in ${receipt.seconds} s${receipt.outputs.length ? `, ${plural(receipt.outputs.length, "file")} saved` : ""}.` : bad ? `${plural(bad, "action")} cannot run as written. Nothing was changed.` : `Ready: ${plural(n, "action")}${warn ? `, ${warn} with a note to read` : ""}. Nothing was changed yet.`;
}
async function preview() { const text = $("cmdText").value.trim(); checked = null; $("cmdRun").disabled = true; if (!text) { draw(null); return; } const r = await runCommands(text, { dry: true }); draw(r); if (r.status === "done") { checked = text; $("cmdRun").disabled = false; } }
function showDialog(text, name) { if (text != null) $("cmdText").value = text; $("cmdFileName").textContent = name || ""; if (!$("commands").open) $("commands").showModal(); preview().catch((e) => info(e.message)); }
$("tbCommands").onclick = () => showDialog(null, $("cmdFileName").textContent);
$("cmdClose").onclick = () => $("commands").close();
$("cmdFile").onchange = async (e) => { const f = await readFile(e.target); if (f) showDialog(f.text, f.name); };
$("cmdText").onchange = () => { $("cmdFileName").textContent = ""; preview().catch((e) => info(e.message)); };
$("cmdCheck").onclick = () => preview().catch((e) => info(e.message));
$("cmdRun").onclick = async () => { if (!checked) return; $("cmdRun").disabled = true; $("commands").close(); info("Running the command file..."); const r = await runCommands(checked, { progress: (p) => info(`Command file: action ${p.actions.length} of ${checkWorkflow(checked).actions.length} done.`) }); draw(r, { ran: true }); $("commands").showModal(); info($("cmdSummary").textContent); };
$("cmdReceipt").onclick = () => { if (lastReceipt) download(lastReceipt, `${fileSafe(lastReceipt.name || "commands")}.receipt.json`); };
$("cmdContext").onclick = async () => { try { download(await sceneContext({ tree_depth: 3 }), `${fileSafe($("title").textContent || "scene")}.context.json`); info("Scene context saved as a file by the browser: give it to the assistant that writes the command file."); } catch (e) { info(e.message); } };
$("cmdCatalogue").onclick = () => download(catalogue(), "bimja-studio-commands.json");

// ---- command files from an assistant, through the studio server on this PC (render-live.js passes the server's messages on)
const post = (body) => api("/render-studio/commands/result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
document.addEventListener("bimja:server", async (e) => { const m = e.detail;
  if (m.type === "commands-cancel") { if (running?.id === m.id || !m.id) cancelCommands(); return; }
  if (m.type !== "commands" || !m.id) return;
  let r; try { if (!m.dry_run) info(`Running a command file from the assistant${m.workflow?.name ? `: ${m.workflow.name}` : ""}...`); r = await runCommands(m.workflow, { dry: !!m.dry_run, id: m.id, progress: (p) => post({ id: m.id, done: false, receipt: p }) }); }
  catch (err) { r = { format: RECEIPT_FORMAT, version: COMMAND_VERSION, id: m.id, ok: false, status: "failed", dry_run: !!m.dry_run, actions: [], outputs: [], errors: [{ action: null, path: "", message: err.message }] }; }
  if (!m.dry_run) { draw(r, { ran: true }); info(`Command file from the assistant: ${$("cmdSummary").textContent}`); } await post({ id: m.id, done: true, receipt: r }); });

window.bimjaCommands = { diagnostics, run: runCommands, check: checkWorkflow, context: sceneContext, catalogue, cancel: cancelCommands, running: runningCommands, format: COMMAND_FORMAT, command: commandNamed };

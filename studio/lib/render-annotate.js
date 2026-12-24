// Annotations in the rendering studio: the Annotate workspace, the drawing over the view, and the same drawing in photos,
// videos and films (annotations.js has the maths and the drawing). An annotation is a point of the model, not a sticker on
// the picture: it follows the camera, and it is saved with the project. Nothing in the model file is changed and nothing is
// sent anywhere. MIT licence, see LICENSE.
import * as THREE from "three";
import { state, runtime, camera, controls, info, esc, frameHooks, clickHooks, selection, pointUnder, allViews, modelName, dirty } from "./render-studio.js";
import { sceneParts, saveLocal, stampHooks, renderWith, shot, currentWalk } from "./render-panels.js";
import { KINDS, COLORS, PLACES, POINTS, SIZES, normalizeAnnotation, drawAnnotations, layoutProblems, strength, wordsOf, measured, planArea, routeLength, metres } from "./annotations.js";
import { serviceOf, disciplineOf } from "./services.js"; import { rayBox } from "./film.js";

const $ = (id) => document.getElementById(id), over = $("annOver");
const fromThree = (v) => [v.x, -v.z, v.y], toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);
const r3 = (p) => p.map((v) => Number(Number(v).toFixed(3))), cap = (s) => s.replace(/^./, (c) => c.toUpperCase());
const NAMES = { label: "Label", pin: "Pin", dimension: "Dimension", area: "Area", route: "Route", title: "Title" };
const HINTS = { label: "Click a place on the model. The label takes the name of the part unless you typed a text.", pin: "Click each place in turn: the pins number themselves.", dimension: "Click the two ends.", area: "Click the corners one after another. Enter or a double click closes the area.", route: "Click along the way. Enter or a double click ends the route.", title: "" };
state.annotations = []; state.annotate = { show: true, in_renders: true };
let changes = 0, chosen = null /* the annotation being edited */, tool = null, draft = [], hover = null, drag = null, drawn = [];
const keep = () => { changes++; list(); saveLocal(); };

// ---------------------------------------------------------------- the list of annotations (also what the commands work on: render-commands.js)
export const annotationNamed = (name) => state.annotations.find((a) => a.name.toLowerCase() === String(name).toLowerCase()) || (() => { throw new Error(`no annotation "${name}"${state.annotations.length ? ` (annotations: ${state.annotations.slice(0, 60).map((a) => a.name).join(", ")})` : " (none yet)"}`); })();
const freeName = (base) => { let i = 1; while (state.annotations.some((a) => a.name.toLowerCase() === `${base} ${i}`.toLowerCase())) i++; return `${base} ${i}`; };
export const nextPin = () => state.annotations.reduce((n, a) => Math.max(n, a.kind === "pin" ? a.number || 0 : 0), 0) + 1;
/** An annotation ready to be added: its name, its number and every field checked. Changes nothing. */
export function prepareAnnotation(a) { const kind = a.kind || "label"; return normalizeAnnotation({ ...a, kind, name: a.name || freeName(NAMES[kind] || "Annotation"), ...(kind === "pin" && a.number == null ? { number: nextPin() } : {}) }); }
/** Add an annotation; one of the same name is replaced in its place. */
export function addAnnotation(a) { const n = prepareAnnotation(a), i = state.annotations.findIndex((x) => x.name.toLowerCase() === n.name.toLowerCase()); if (i >= 0) state.annotations[i] = n; else state.annotations.push(n); motion.clear(); keep(); return n; }
/** Change fields of an annotation. The whole of it is checked before anything changes. */
export function setAnnotation(a, change) { const n = normalizeAnnotation({ ...a, ...change }); if (n.name.toLowerCase() !== a.name.toLowerCase() && state.annotations.some((x) => x !== a && x.name.toLowerCase() === n.name.toLowerCase())) throw new Error(`there is an annotation "${n.name}" already`);
  const i = state.annotations.indexOf(a); state.annotations[i] = n; if (chosen === a) chosen = n; motion.clear(); keep(); return n; }
export function removeAnnotations(which) { const gone = new Set(which); state.annotations = state.annotations.filter((a) => !gone.has(a)); if (gone.has(chosen)) chosen = null; motion.clear(); keep(); return gone.size; }
/** Whether annotations show over the view, and whether renders draw them. */
export function styleAnnotations({ show, in_renders } = {}) { if (show != null) state.annotate.show = !!show; if (in_renders != null) state.annotate.in_renders = !!in_renders; keep(); return { ...state.annotate }; }
/** One annotation as JSON to read back. */
export function annotationOut(a) { const w = wordsOf(a); return { name: a.name, kind: a.kind, ...(a.kind === "pin" ? { number: a.number } : {}), text: a.text, ...(w.text !== a.text ? { shows: w.text } : {}), ...(a.detail ? { detail: a.detail } : {}), ...(a.points.length ? { points: a.points.map(r3) } : { place: a.place }),
  ...(a.kind === "dimension" ? { measure: a.measure, length_m: Number(measured(a).toFixed(3)) } : a.kind === "area" ? { area_m2: Number(planArea(a.points).toFixed(2)) } : a.kind === "route" ? { length_m: Number(routeLength(a.points).toFixed(2)) } : {}), color: a.color, size: a.size, offset: a.offset, behind: a.behind, visible: a.visible, when: a.when, ...(a.select ? { select: a.select } : {}) }; }

// ---------------------------------------------------------------- drawing: over the view, and into what is rendered
const _m = new THREE.Vector3();
/** The camera as annotations.js wants it, in the model's frame. */
function cam() { const e = camera.matrixWorld.elements, axis = (i, s = 1) => fromThree(_m.set(e[i] * s, e[i + 1] * s, e[i + 2] * s)); return { position: fromThree(_m.set(e[12], e[13], e[14])), right: axis(0), up: axis(4), forward: axis(8, -1), fov: camera.fov, aspect: camera.aspect }; }
/** The saved view the camera stands in, or null: annotations that belong to a view show there and in what is rendered from there. */
function viewHere() {
  if (!state.annotations.some((a) => a.when?.view)) return null; const p = fromThree(camera.position), d = fromThree(camera.getWorldDirection(_m)); const reach = 0.02 + state.modelBox.getSize(new THREE.Vector3()).length() * 2e-4;
  for (const { name, view: v } of allViews()) { if (!v || Math.hypot(...v.position.map((x, i) => x - p[i])) > reach) continue; const t = v.target.map((x, i) => x - v.position[i]), l = Math.hypot(...t) || 1; if (t.reduce((s, x, i) => s + (x / l) * d[i], 0) > 0.9998 && Math.abs((v.fov || 50) - camera.fov) < 1) return name; }
  return null;
}
const nowShown = (editing = false) => ({ ...shot.now, view: viewHere(), editing });
const ray = new THREE.Raycaster(), _d = new THREE.Vector3();
/** Does the model stand between the camera and the annotation's point? (for behind: fade, hide) */
function hiddenBehind(a) { const p = toThree(a.points[0]), far = p.distanceTo(camera.position); if (far < 0.2) return false; ray.set(camera.position, _d.subVectors(p, camera.position).normalize()); ray.near = 0; ray.far = Infinity;
  if (state.section) { const io = rayBox(fromThree(ray.ray.origin), fromThree(ray.ray.direction), state.section); if (!io) return false; ray.near = io[0]; ray.far = io[1]; } const hit = runtime.pick(ray, { quick: true }); return !!hit && hit.distance < far - Math.max(0.08, far * 0.004); }
const motion = new Map(); /* where labels stood in the frame before: in the view, and per video or clip while rendering */ const rendering = new Map(); let lastRender = null;
stampHooks.push((g, W, H) => { lastRender = null;
  if (!(renderWith.annotations ?? state.annotate.in_renders) || !state.annotations.length) return; const now = nowShown(), key = now.clip || now.video || "", moving = now.dt != null; if (!moving || !now.dt) rendering.clear(); let memory = null; if (moving) { memory = rendering.get(key); if (!memory) rendering.set(key, (memory = new Map())); }
  const out = drawAnnotations(g, W, H, cam(), state.annotations, { now, section: state.section, hidden: hiddenBehind, memory, dt: now.dt || 0 }); lastRender = { width: W, height: H, drawn: out.map((d) => ({ name: d.name, kind: d.kind })), problems: layoutProblems(out, W, H) };
});
/** What the last rendered picture shows of the annotations: { drawn, problems }, or null when it has none. */
export const annotationsRendered = () => lastRender;
/** How the annotations come out in a picture of this size from the camera as it is (or a view's): nothing is drawn on screen. */
export function annotationLayout({ width = 1920, height = 1080, view = null } = {}) {
  const c = document.createElement("canvas"); c.width = c.height = 1; const g = c.getContext("2d"), was = { p: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov, aspect: camera.aspect };
  try { if (view) { camera.position.copy(toThree(view.position)); camera.lookAt(toThree(view.target)); camera.fov = view.fov || 50; } camera.aspect = width / height; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    const out = drawAnnotations(g, width, height, cam(), state.annotations, { now: { ...(view ? {} : shot.now), view: viewHere() }, section: state.section, hidden: hiddenBehind }); return { width, height, shown: out.map((d) => ({ name: d.name, ...(d.anchor ? { at_pixel: d.anchor.map(Math.round) } : {}), ...(d.box ? { box: [d.box.x, d.box.y, d.box.w, d.box.h].map(Math.round) } : {}) })), not_in_picture: state.annotations.filter((a) => !out.some((d) => d.name === a.name)).map((a) => a.name), problems: layoutProblems(out, width, height) }; }
  finally { camera.position.copy(was.p); camera.quaternion.copy(was.q); camera.fov = was.fov; camera.aspect = was.aspect; camera.updateProjectionMatrix(); camera.updateMatrixWorld(); }
}
const editing = () => state.workspace === "annotate";
let before = "", drawnAt = 0, settle = 0;
function drawOver(now) {
  const on = runtime.models.length > 0 && (state.annotate.show || editing()) && (state.annotations.length > 0 || draft.length > 0) && !document.querySelector(".rs-busy"); if (over.hidden === on) over.hidden = !on; if (!on) { before = ""; drawn = []; return; }
  const r = over.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), W = Math.max(2, Math.round(r.width * dpr)), H = Math.max(2, Math.round(r.height * dpr)); const s = shot.now;
  const sign = [camera.matrixWorld.elements.map((v) => v.toFixed(4)).join(), camera.fov, W, H, changes, chosen?.name, editing(), s.video, s.video_t, s.clip, s.clip_t, state.section ? JSON.stringify(state.section) : "", runtime.stats.detail].join("|");
  if (sign !== before) { before = sign; settle = now + 900; /* labels that move to a freer place take a moment */ } else if (now > settle) return;
  if (over.width !== W || over.height !== H) { over.width = W; over.height = H; } const g = over.getContext("2d"); g.clearRect(0, 0, W, H); const dt = Math.min(0.1, (now - drawnAt) / 1000); drawnAt = now;
  const scale = Math.max(1, (0.74 * dpr) / Math.sqrt((W * H) / (1920 * 1080))); // never smaller than about 15 pixels: a picture rendered in Full HD has them smaller against the model than a small window shows them
  const avoid = ["info", "hud", "film", "timeline"].map($).concat(document.querySelector(".viewbar")).filter((el) => el && !el.hidden && el.offsetWidth && el.textContent.trim()).map((el) => { const q = el.getBoundingClientRect(); return { x: (q.left - r.left) * dpr, y: (q.top - r.top) * dpr, w: q.width * dpr, h: q.height * dpr }; });
  const c = cam(); drawn = drawAnnotations(g, W, H, c, state.annotations, { now: nowShown(editing()), scale, section: state.section, hidden: drag ? null : hiddenBehind, selected: editing() ? chosen?.name : null, memory: motion, dt, avoid });
  drawn.forEach((d) => { d.k = dpr; });
  if (draft.length) { const pts = hover ? [...draft, hover] : draft, kind = tool === "area" && pts.length < 3 ? "route" : tool; if (pts.length >= POINTS[kind][0]) try { drawAnnotations(g, W, H, c, [normalizeAnnotation({ name: "draft", kind, points: pts, text: kind === "dimension" ? "" : " ", measure: $("annMeasure").value, color: COLORS[tool] })], { scale }); } catch { /* two points on one spot */ }
    g.fillStyle = "#ffffff"; g.strokeStyle = "rgba(10,14,20,.8)"; g.lineWidth = 1.5 * dpr; for (const p of draft) { const v = toThree(p).project(camera); if (v.z > 1) continue; g.beginPath(); g.arc((v.x * 0.5 + 0.5) * W, (0.5 - v.y * 0.5) * H, 4 * dpr, 0, 7); g.fill(); g.stroke(); } }
}
frameHooks.push((now) => { drawOver(now); return false; });
controls.addEventListener("start", () => { if (shot.now.clip && !window.bimjaInterior?.filmState()) shot.now = {}; }); // the person looks around from a clip's first picture: that moment is over

// ---------------------------------------------------------------- drawing them by hand
/** The point of the model under the pointer, with the part it is on: { point, name } or null. Only what the section box shows. */
function placeUnder(e) {
  const r = $("view").getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera); ray.near = 0; ray.far = Infinity;
  if (state.section) { const io = rayBox(fromThree(ray.ray.origin), fromThree(ray.ray.direction), state.section); if (!io) return null; ray.near = io[0]; ray.far = io[1]; }
  const hit = runtime.pick(ray); if (hit) return { point: r3(fromThree(hit.point)), hit }; const p = state.section ? null : pointUnder(e.clientX, e.clientY); return p ? { point: r3(fromThree(p)), hit: null } : null;
}
export function setTool(t) { tool = t && KINDS.includes(t) ? t : null; draft = []; hover = null; changes++; for (const b of document.querySelectorAll("[data-ann]")) b.setAttribute("aria-pressed", String(b.dataset.ann === tool)); $("annHint").textContent = tool ? HINTS[tool] : "Pick a tool, then click in the view. You can still drag to turn the model. Drag a label to move it."; $("annMeasureRow").hidden = tool !== "dimension"; $("view").style.cursor = tool ? "crosshair" : ""; }
const makeName = () => ({ color: undefined, text: $("annText").value.trim(), detail: $("annDetail").value.trim() });
function finish() {
  if (!tool || !draft.length) return; const kind = tool; if (draft.length < POINTS[kind][0]) { info(`${NAMES[kind]}: ${POINTS[kind][0]} points or more.`); return; } const t = makeName();
  try { chosen = addAnnotation({ kind, points: draft, text: t.text || (kind === "area" ? "Area" : kind === "route" ? "Route" : ""), detail: t.detail || (kind === "area" ? "{area}" : kind === "route" ? "{length}" : ""), measure: $("annMeasure").value }); info(`${chosen.name} added.`); clearTyped(); } catch (e) { info(cap(e.message)); }
  draft = []; hover = null; keep(); edit();
}
const clearTyped = () => { $("annText").value = ""; $("annDetail").value = ""; };
clickHooks.push((e) => {
  if (!editing()) return false; if (!tool) { const d = under(e); if (d) { choose(annotationNamed(d.name)); return true; } return false; }
  const at = placeUnder(e); if (!at) { info("Nothing there: click a part of the model."); return true; } const last = draft.at(-1); if (last && Math.hypot(...last.map((v, i) => v - at.point[i])) < 1e-3) return true;
  if (tool === "label" || tool === "pin") { const kind = tool, t = makeName(), put = (name) => { try { chosen = addAnnotation({ kind, points: [at.point], text: t.text || (kind === "label" ? name || "Label" : ""), detail: t.detail }); clearTyped(); info(`${chosen.name} added. Drag it to move it.`); edit(); } catch (x) { info(cap(x.message)); } };
    if (at.hit && !t.text) runtime.elements(at.hit.model).then((els) => put(els[at.hit.element]?.name)).catch(() => put("")); else put(""); return true; }
  draft.push(at.point); changes++; if (tool === "dimension" && draft.length === 2) finish(); return true;
});
$("view").addEventListener("dblclick", () => { if (tool === "area" || tool === "route") finish(); });
let hoverAt = 0; $("view").addEventListener("pointermove", (e) => { if (!editing() || !draft.length || e.buttons) return; const now = performance.now(); if (now - hoverAt < 60) return; hoverAt = now; const p = pointUnder(e.clientX, e.clientY); hover = p ? r3(fromThree(p)) : null; changes++; });
document.addEventListener("keydown", (e) => { if (!editing() || e.target.closest?.("input, select, textarea, dialog")) return;
  if (e.key === "Enter" && draft.length) { e.preventDefault(); finish(); } else if (e.key === "Escape" && (draft.length || tool)) { e.stopImmediatePropagation(); if (draft.length) { draft = []; hover = null; changes++; } else setTool(null); } else if (e.key === "Escape" && chosen) choose(null); else if ((e.key === "Delete" || e.key === "Backspace") && chosen) { const n = chosen.name; removeAnnotations([chosen]); edit(); info(`${n} removed.`); } }, true);
/** The annotation whose words are under the pointer. */
function under(e) { const r = over.getBoundingClientRect(); for (const d of [...drawn].reverse()) { const x = (e.clientX - r.left) * d.k, y = (e.clientY - r.top) * d.k; if (d.box && x >= d.box.x && x <= d.box.x + d.box.w && y >= d.box.y && y <= d.box.y + d.box.h) return d; if (d.kind === "pin" && Math.hypot(d.anchor[0] - x, d.anchor[1] - y) < 16 * d.k) return d; } return null; }
document.querySelector(".rs-view").addEventListener("pointerdown", (e) => { if (e.button !== 0 || !editing() || tool || e.target !== $("view")) return; const d = under(e); if (!d) return; e.stopPropagation(); e.preventDefault(); /* the view does not turn while a label is held */ const a = annotationNamed(d.name); choose(a); drag = { a, d, x: e.clientX, y: e.clientY, moved: false }; }, true);
addEventListener("pointermove", (e) => { if (!drag) return; const { a, d } = drag, r = over.getBoundingClientRect(), k = d.k; if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return; drag.moved = true;
  if (a.kind === "title") { const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, col = x < 0.33 ? "-left" : x > 0.67 ? "-right" : ""; a.place = y > 0.36 && y < 0.64 && !col ? "centre" : `${y < 0.5 ? "top" : "bottom"}${col}`; }
  else if (d.box) { const cx = d.box.x + d.box.w / 2 + (e.clientX - drag.x) * k, cy = d.box.y + d.box.h / 2 + (e.clientY - drag.y) * k; a.offset = [(cx - d.anchor[0]) / over.height, (cy - d.anchor[1]) / over.height].map((v) => Number(Math.max(-2, Math.min(2, v)).toFixed(4))); }
  changes++; });
const drop = () => { if (!drag) return; const moved = drag.moved; drag = null; if (moved) { keep(); edit(); } }; addEventListener("pointerup", drop); addEventListener("pointercancel", drop);

// ---------------------------------------------------------------- labels made from the model itself
/** The name of the group an element belongs to. */
export const GROUPS = ["model", "service", "discipline", "system", "category", "class", "layer"];
const groupOf = (by, el, model) => by === "model" ? modelName(model) : by === "service" ? serviceOf(el)?.name : by === "discipline" ? disciplineOf(el) : by === "system" ? serviceOf(el)?.system : by === "class" ? el.class || el.ifc_class : el[by];
/**
 * Labels for what the camera sees, one for each group of parts (service, category, model...): each points at a part of its
 * group that is in the picture and not behind another. Returns { labels, not_seen, more }; nothing is added yet.
 */
export async function autoLabels({ by = "category", max = 8, view = null, prefix = "", count = false } = {}) {
  if (!runtime.models.length) throw new Error("open a model first"); await runtime.settle(20000); const from = view ? view.position : fromThree(camera.position), groups = new Map(); const c = camera.clone(); c.aspect = 16 / 9;
  if (view) { c.position.copy(toThree(view.position)); c.lookAt(toThree(view.target)); c.fov = view.fov || 50; } c.updateProjectionMatrix(); c.updateMatrixWorld(); const S = state.section, v = new THREE.Vector3(), shown = (b) => !S || b.every((x, i) => (i < 3 ? x <= S.max[i] : x >= S.min[i - 3]));
  for (const model of runtime.models) { if (!model.group.visible) continue; const s = model.group.position, els = await runtime.elements(model);
    els.forEach((el, e) => { if (!el?.bbox) return; const name = groupOf(by, el, model); if (name == null || String(name).trim() === "") return; let g = groups.get(String(name)); if (!g) groups.set(String(name), (g = { name: String(name), parts: 0, best: [] })); g.parts++;
      const b = el.bbox.map((x, i) => x + [s.x, s.y, s.z][i % 3]); if (!shown(b)) return; const mid = [0, 1, 2].map((i) => (b[i] + b[i + 3]) / 2), size = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
      v.copy(toThree(mid)).project(c); if (v.z >= 1 || Math.abs(v.x) > 0.88 || Math.abs(v.y) > 0.86) return; const far = Math.hypot(...mid.map((x, i) => x - from[i])); const score = (Math.min(1, size / Math.max(0.5, far)) + 0.02) * (1.25 - 0.5 * Math.hypot(v.x, v.y)); g.best.push({ score, b, mid, model, e }); if (g.best.length > 64) { g.best.sort((p, q) => q.score - p.score); g.best.length = 24; } }); }
  const eye = toThree(from), labels = [], unseen = []; const order = [...groups.values()].sort((p, q) => q.parts - p.parts);
  for (const g of order) { if (labels.length >= max) break; g.best.sort((p, q) => q.score - p.score); let at = null;
    for (const p of g.best.slice(0, 10)) { for (const q of [[p.mid[0], p.mid[1], p.b[5]], p.mid]) { ray.set(eye, _d.subVectors(toThree(q), eye).normalize()); ray.near = 0; ray.far = Infinity; if (S) { const io = rayBox(fromThree(ray.ray.origin), fromThree(ray.ray.direction), S); if (!io) continue; ray.near = io[0]; ray.far = io[1]; }
      const hit = runtime.pick(ray, { quick: true }); if (hit && hit.model === p.model && hit.element === p.e) { at = r3(fromThree(hit.point)); break; } } if (at) break; }
    if (at) labels.push({ name: `${prefix}${g.name}`.slice(0, 80), kind: "label", text: g.name, detail: count ? `${g.parts.toLocaleString("en")} part${g.parts === 1 ? "" : "s"}` : "", points: [at] }); else unseen.push(g.name); }
  return { labels, not_seen: unseen, more: Math.max(0, order.length - labels.length - unseen.length), groups: order.length };
}
/** Where a label for these elements goes: the middle of the top of their box, or (centre) the middle of the box. */
export async function anchorOf(parts, where = "top") { const all = new THREE.Box3(); for (const p of parts) { const b = await runtime.elementsBox(p.model, p.elements.slice(0, 50000)); if (b) all.union(b); } if (all.isEmpty()) return null; const m = all.getCenter(new THREE.Vector3()); if (where === "top") m.y = all.max.y; return r3(fromThree(m)); }

// ---------------------------------------------------------------- the panel
function choose(a) { chosen = a; changes++; list(); edit(); }
function whenText(a) { const w = a.when; if (!w) return ""; const t = w.from != null || w.to != null ? ` ${w.from ?? 0} to ${w.to ?? "end"}${w.to != null ? " s" : ""}` : ""; return w.view ? `view ${w.view}` : w.video ? `video ${w.video}${t}` : `clip ${w.clip}${t}`; }
function list() {
  const box = $("annList"); $("annShow").checked = state.annotate.show; $("annRenders").checked = state.annotate.in_renders; $("annCount").textContent = state.annotations.length ? `${state.annotations.length}` : ""; box.textContent = ""; if (!state.annotations.length) { box.innerHTML = "<p class='hint'>Nothing yet.</p>"; return; }
  for (const a of state.annotations.slice(0, 300)) { const d = document.createElement("div"); d.className = `item${a === chosen ? " on" : ""}`; const w = wordsOf(a); d.innerHTML = `<span class="swatch" style="background:${esc(a.color)}"></span><span class="grow" title="${esc(a.name)}">${a.kind === "pin" ? `${a.number}. ` : ""}${esc(w.text || a.name)} <small>${esc([NAMES[a.kind].toLowerCase(), whenText(a)].filter(Boolean).join(" · "))}</small></span><button class="x" title="${a.visible ? "Hide" : "Show"}">${a.visible ? "◉" : "○"}</button><button class="x" title="Remove">✕</button>`;
    const [eye, del] = d.querySelectorAll("button"); eye.onclick = (e) => { e.stopPropagation(); setAnnotation(a, { visible: !a.visible }); }; del.onclick = (e) => { e.stopPropagation(); removeAnnotations([a]); edit(); }; d.onclick = () => choose(a === chosen ? null : a); box.append(d); }
}
function edit() {
  const a = chosen; $("annEdit").hidden = !a || !editing(); if (!a) return; const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; }; $("annEditName").textContent = `${NAMES[a.kind]}: ${a.name}`; set("aeText", a.text); set("aeDetail", a.detail); set("aeColor", a.color); set("aeSize", a.size); set("aeBehind", a.behind); set("aePlace", a.place); set("aeMeasure", a.measure); set("aeNumber", a.number ?? "");
  for (const [id, on] of [["aePlaceRow", a.kind === "title"], ["aeMeasureRow", a.kind === "dimension"], ["aeNumberRow", a.kind === "pin"], ["aeBehindRow", a.kind !== "title"], ["aeFree", !!a.offset]]) $(id).hidden = !on;
  const s = $("aeWhen"); s.textContent = ""; const opt = (label, v) => s.append(new Option(label, v)); opt("Always (not in the site intro)", ""); const has = new Set(); const add = (k, n) => { const v = `${k}:${n}`; if (!has.has(v)) { has.add(v); opt(`Only in ${k} ${n}`, v); } }; for (const v of allViews().slice(0, 200)) add("view", v.name); for (const w of state.walks) add("video", w.name); for (const c of state.film?.clips || []) add("clip", c.name);
  const k = a.when && ["view", "video", "clip"].find((x) => a.when[x]); if (k) { add(k, a.when[k]); s.value = `${k}:${a.when[k]}`; } $("aeTimes").hidden = !k || k === "view"; set("aeFrom", a.when?.from ?? ""); set("aeTo", a.when?.to ?? "");
}
const change = (c) => { if (!chosen) return; try { setAnnotation(chosen, c); edit(); } catch (e) { info(cap(e.message)); edit(); } };
for (const b of document.querySelectorAll("[data-ann]")) b.onclick = () => { if (b.dataset.ann !== "title") { setTool(tool === b.dataset.ann ? null : b.dataset.ann); return; }
  setTool(null); const t = makeName(); if (!t.text) { info("Type the title's text first, then press Title."); $("annText").focus(); return; } chosen = addAnnotation({ kind: "title", text: t.text, detail: t.detail }); clearTyped(); edit(); };
for (const [id, key] of [["aeText", "text"], ["aeDetail", "detail"], ["aeSize", "size"], ["aeBehind", "behind"], ["aePlace", "place"], ["aeMeasure", "measure"]]) $(id).addEventListener("change", (e) => change({ [key]: e.target.value }));
$("aeColor").addEventListener("change", (e) => change({ color: e.target.value })); $("aeNumber").addEventListener("change", (e) => change({ number: Number(e.target.value) || nextPin() })); $("aeFree").onclick = () => change({ offset: null });
const readWhen = () => { const v = $("aeWhen").value; if (!v) return null; const i = v.indexOf(":"), k = v.slice(0, i), w = { [k]: v.slice(i + 1) }; if (k !== "view") for (const [id, f] of [["aeFrom", "from"], ["aeTo", "to"]]) if ($(id).value !== "") w[f] = Number($(id).value); return w; };
for (const id of ["aeWhen", "aeFrom", "aeTo"]) $(id).addEventListener("change", () => change({ when: readWhen() }));
$("aeRemove").onclick = () => { if (chosen) { removeAnnotations([chosen]); edit(); } };
$("annShow").onchange = (e) => styleAnnotations({ show: e.target.checked }); $("annRenders").onchange = (e) => styleAnnotations({ in_renders: e.target.checked });
$("annClear").onclick = () => { if (!state.annotations.length) return; const n = state.annotations.length; removeAnnotations(state.annotations); edit(); info(`${n} annotation${n === 1 ? "" : "s"} removed.`); };
$("annSel").onclick = async () => { try { if (!selection.items.length) { info("Select a part first: click it in the view or in the model tree."); return; } const p = await anchorOf(selection.items.map((i) => ({ model: i.model, elements: i.elements }))); if (!p) throw new Error("the selected parts have no size"); const last = selection.items.at(-1), t = makeName();
  chosen = addAnnotation({ kind: "label", points: [p], text: t.text || last.record?.name || (last.branch || "").split(" / ").pop() || "Label", detail: t.detail }); clearTyped(); edit(); } catch (e) { info(cap(e.message)); } };
$("annAuto").onclick = async () => { try { const r = await autoLabels({ by: $("annBy").value, max: 8 }); for (const l of r.labels) addAnnotation(l); info(r.labels.length ? `${r.labels.length} label${r.labels.length === 1 ? "" : "s"} for what is in view${r.not_seen.length ? `; hidden from here: ${r.not_seen.slice(0, 6).join(", ")}` : ""}.` : "Nothing of that kind can be seen from here: try another grouping or another view."); } catch (e) { info(cap(e.message)); } };
for (const g of GROUPS) $("annBy").append(new Option(cap(g), g)); $("annBy").value = "category";
for (const p of PLACES) $("aePlace").append(new Option(cap(p.replace("-", " ")), p)); for (const z of Object.keys(SIZES)) $("aeSize").append(new Option(cap(z), z));

// ---------------------------------------------------------------- with the scene: saved in projects, restored with the model
sceneParts.push({ save: () => ({ annotations: state.annotations.map((a) => ({ ...a })), annotate: { ...state.annotate } }),
  load: (s) => { state.annotations = []; for (const a of Array.isArray(s.annotations) ? s.annotations : []) try { state.annotations.push(normalizeAnnotation(a)); } catch (e) { console.warn("annotation", a?.name, e.message); } state.annotate = { show: s.annotate?.show !== false, in_renders: s.annotate?.in_renders !== false }; chosen = null; setTool(null); motion.clear(); changes++; list(); edit(); } });
/** Undo: put the annotations back as they were. */
export function restoreAnnotations(annotations, annotate) { const name = chosen?.name; state.annotations = annotations.map((a) => normalizeAnnotation(a)); if (annotate) state.annotate = { ...annotate }; chosen = state.annotations.find((a) => a.name === name) || null; motion.clear(); changes++; list(); edit(); }
document.addEventListener("bimja:closed", () => { state.annotations = []; chosen = null; setTool(null); changes++; list(); edit(); });
document.addEventListener("bimja:workspace", () => { if (!editing()) setTool(null); changes++; edit(); });
for (const ev of ["bimja:views", "bimja:walks"]) document.addEventListener(ev, () => { changes++; if (editing()) edit(); });
setTool(null); list(); edit();
window.bimjaAnnotate = { add: addAnnotation, set: setAnnotation, remove: removeAnnotations, named: annotationNamed, layout: annotationLayout, auto: autoLabels, tool: setTool, finish, choose, drawn: () => drawn, rendered: annotationsRendered, style: styleAnnotations, strength };

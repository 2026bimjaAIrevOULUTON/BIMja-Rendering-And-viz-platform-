// The Interior and Timeline workspaces of the rendering studio.
//
// Interior   a section box (only what is inside it is drawn), the list of what is in the box, and a walk: the floor is shown
//            from above, cut at eye height; a line clicked over it is steadied (film.js: clear of walls, around columns,
//            through doors, smoothed, paced like a person walking) and becomes a video like any other.
// Timeline   clips one after another: videos, interior walks and moves into a section. Each clip keeps its camera move, its
//            section box and its display style. The film plays in the view and renders as one MP4 (cuts and fades).
//
// The arithmetic is in film.js (tested in Node); the section box itself is cut in render-studio.js (setSection).
import * as THREE from "three";
import { runtime, state, renderer, scene, camera, sky, ground, controls, clipPlanes, dirty, aim, currentView, selection, select, info, esc, frameHooks, setSection, setDisplay, modelName } from "./render-studio.js";
import { walkSig, sliceKeys } from "./walk-path.js";
import { shot, renderWith, setWorkspace, stopPlay, busy, renderFrame, renderFrames, sceneParts, saveLocal, currentWalk, addWalk, removeWalk, viewThumb } from "./render-panels.js";
import { elementsByModel } from "./model-tree.js";
import { setGlobe } from "./render-globe.js"; import { introKeys, checkSite } from "./globe.js"; import { alignSite } from "./geo.js";
import { rayBox, normalizeBox, growBox, assetsInBox, steadyPath, pacePath, clipSeconds, filmLayout, filmAt, clipSection, clipCamera } from "./film.js";

const $ = (id) => document.getElementById(id);
const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);
const run = (f) => async (...a) => { try { await f(...a); } catch (e) { info(e.message); busy(null); console.warn(e); } };
const boxOf = (b) => ({ min: [b.min.x, -b.max.z, b.min.y], max: [b.max.x, -b.min.z, b.max.y] }); // a box in three's frame, in the model frame (metres, z up)
const modelBounds = () => boxOf(state.modelBox);
const sameBox = (a, b) => (!a && !b) || (!!a && !!b && a.min.every((v, i) => Math.abs(v - b.min[i]) < 1e-6) && a.max.every((v, i) => Math.abs(v - b.max[i]) < 1e-6));
let quiet = 0; // while a film plays or renders, the section box changes every frame: the panels do not follow
const cut = (box) => { if (!sameBox(box, state.section)) setSection(box); };

// ---------------------------------------------------------------- section box
const SIDES = [["X from", "min", 0], ["X to", "max", 0], ["Y from", "min", 1], ["Y to", "max", 1], ["Bottom", "min", 2], ["Top", "max", 2]];
const sides = SIDES.map(([label, end, axis]) => { const l = document.createElement("label"); l.textContent = label; const r = document.createElement("input"); r.type = "range"; r.step = "0.05"; r.setAttribute("aria-label", `Section box: ${label}`); const o = document.createElement("output"); $("secSides").append(l, r, o);
  r.oninput = () => { const b = state.section; if (!b) return; const v = Number(r.value), other = end === "min" ? "max" : "min"; const box = { min: [...b.min], max: [...b.max] }; box[end][axis] = end === "min" ? Math.min(v, b[other][axis] - 0.2) : Math.max(v, b[other][axis] + 0.2); setSection(box); saveLocal(); };
  return { r, o, end, axis }; });
function showSection() {
  const b = state.section, all = growBox(modelBounds(), 1); $("secSides").setAttribute("aria-disabled", String(!b));
  for (const s of sides) { s.r.min = String(Math.floor(all.min[s.axis] * 20) / 20); s.r.max = String(Math.ceil(all.max[s.axis] * 20) / 20); const v = (b || all)[s.end][s.axis]; s.r.value = String(v); s.o.textContent = b ? `${v.toFixed(2)} m` : ""; }
  $("secNote").hidden = !!b; $("secOff").disabled = !b;
}
/** A box around the selection, with a little room around it; the floor level follows its underside. */
async function fitToSelection() {
  if (!selection.items.length) { info("Select a room, a floor or a branch in the model tree first (or click a part; Ctrl-click for several), then press Fit to selection."); return; }
  const b3 = new THREE.Box3(); let count = 0; for (const [m, list] of elementsByModel(selection.items)) { count += list.length; const one = await runtime.elementsBox(m, list.slice(0, 50000)); if (one) b3.union(one); } if (b3.isEmpty()) { info("The selection has no size to fit a box to."); return; }
  const b = growBox(boxOf(b3), [0.3, 0.3, 0.05]); setSection(b); $("floorZ").value = b.min[2].toFixed(2); saveLocal(); info(`Section box around ${count.toLocaleString()} selected part${count === 1 ? "" : "s"}.`);
}
$("secSel").onclick = run(fitToSelection);
$("secAll").onclick = () => { if (!runtime.models.length) return; const b = growBox(modelBounds(), 0.5); setSection(b); $("floorZ").value = modelBounds().min[2].toFixed(2); saveLocal(); info("Section box around the whole model: move its sides in."); };
$("secOff").onclick = () => { setSection(null); saveLocal(); info("Section box off: the whole model is drawn."); };

// ---------------------------------------------------------------- what is in the box
let assetTimer = null;
async function listAssets() {
  const box = state.section, el = $("assets"); if (!box || !runtime.models.length) { el.innerHTML = "<p class='hint'>With a section box on, this lists what is inside it. Click a line to select those parts.</p>"; return; }
  const rows = []; let total = 0; for (const m of runtime.models) { if (!m.group.visible) continue; const p = m.group.position; const r = assetsInBox(await runtime.elements(m), box, [p.x, p.y, p.z]); total += r.total; for (const g of r.groups) rows.push({ model: m, ...g }); }
  if (!sameBox(box, state.section)) return; rows.sort((a, b) => b.count - a.count); el.textContent = ""; const many = runtime.models.length > 1;
  const head = document.createElement("p"); head.className = "hint"; head.textContent = total ? `${total.toLocaleString()} parts in the box, by what they are. Click a line to select them.` : "Nothing is inside this box."; el.append(head);
  for (const g of rows.slice(0, 80)) { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow" title="${esc(g.label)}">${esc(g.label)}${many ? ` <small>${esc(modelName(g.model))}</small>` : ""}</span><small>${g.count.toLocaleString()}</small>`;
    d.onclick = () => { select(g.model, g.elements, { label: g.label, from: "interior" }); info(`${g.count.toLocaleString()} × ${g.label} selected. Materials shows and changes what they are made of; the model tree hides them.`); }; el.append(d); }
  if (rows.length > 80) { const more = document.createElement("p"); more.className = "hint"; more.textContent = `and ${rows.length - 80} more kinds`; el.append(more); }
}
document.addEventListener("bimja:section", () => { if (quiet) return; showSection(); clearTimeout(assetTimer); assetTimer = setTimeout(() => listAssets().catch((e) => console.warn(e)), 250); });

// ---------------------------------------------------------------- the floor seen from above: the plan a walk is drawn on
const depthMat = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide }); depthMat.clippingPlanes = clipPlanes; // how high each thing is, seen from above
const solidMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }); solidMat.clippingPlanes = clipPlanes; // anything at all: what stands in the way
/**
 * Draw the model from above, cut to a slab between two heights, with one material. Returns { w, h, px: RGBA bytes, rows from the south }.
 * lean: [x, y] tilts the look by that much per metre of height. Straight from above an upright face is seen edge on and leaves
 * no trace, and a wall cut open at the top is hollow; leaning a little, the faces of walls and columns show.
 */
function fromAbove(area, zLow, zHigh, w, h, material, lean = [0, 0]) {
  const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true }); const cam = new THREE.OrthographicCamera(-(area.max[0] - area.min[0]) / 2, (area.max[0] - area.min[0]) / 2, (area.max[1] - area.min[1]) / 2, -(area.max[1] - area.min[1]) / 2, 0.05, zHigh - zLow + 0.1);
  cam.position.copy(toThree([(area.min[0] + area.max[0]) / 2 + lean[0] * (zHigh + 0.05 - zLow), (area.min[1] + area.max[1]) / 2 + lean[1] * (zHigh + 0.05 - zLow), zHigh + 0.05])); cam.up.set(0, 0, -1); cam.lookAt(toThree([(area.min[0] + area.max[0]) / 2, (area.min[1] + area.max[1]) / 2, zLow])); cam.updateMatrixWorld(true);
  const keep = { section: state.section, target: renderer.getRenderTarget(), color: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), bg: scene.background, over: scene.overrideMaterial, auto: renderer.autoClear, sky: sky.visible, ground: ground.visible, hi: runtime.highlightMaterial.visible };
  const px = new Uint8Array(w * h * 4); quiet++;
  try { setSection({ min: [area.min[0], area.min[1], zLow], max: [area.max[0], area.max[1], zHigh] }); sky.visible = ground.visible = runtime.highlightMaterial.visible = false; scene.background = null; scene.overrideMaterial = material;
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.autoClear = true; renderer.clear(); renderer.render(scene, cam); renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
  } finally { scene.overrideMaterial = keep.over; scene.background = keep.bg; sky.visible = keep.sky; ground.visible = keep.ground; runtime.highlightMaterial.visible = keep.hi; renderer.setRenderTarget(keep.target); renderer.setClearColor(keep.color, keep.alpha); renderer.autoClear = keep.auto; setSection(keep.section); quiet--; rt.dispose(); dirty(); }
  return { w, h, px };
}
/**
 * The plan of a floor: { area, floor, cell, grid: what stands in the way between knee and head height (film.js), image: a
 * canvas with the plan drawn (walls dark, floor light) }. The floor level is read from the model: the height most of the
 * area lies at, within a metre of the level given.
 */
export async function capturePlan({ area = state.section || growBox(modelBounds(), 0.5), floor = Number($("floorZ").value), eye = Number($("eyeH").value) || 1.6 } = {}) {
  if (!runtime.models.length) throw new Error("open a model first"); if (!Number.isFinite(floor)) floor = area.min[2];
  const W = area.max[0] - area.min[0], H = area.max[1] - area.min[1], cell = Math.max(0.05, Math.max(W, H) / 640), w = Math.max(8, Math.ceil(W / cell)), h = Math.max(8, Math.ceil(H / cell)), view = currentView();
  busy("Reading the floor from above..."); try {
    aim({ position: [(area.min[0] + area.max[0]) / 2, (area.min[1] + area.max[1]) / 2 - Math.max(W, H) * 0.02, floor + Math.max(8, Math.max(W, H) * 0.9)], target: [(area.min[0] + area.max[0]) / 2, (area.min[1] + area.max[1]) / 2, floor], fov: 60 }); await runtime.settle(60000); // its detail loads
    // the floor level: the height the largest share of the area lies at
    const lo = floor - 1, hi = floor + 1.3, probe = fromAbove(area, lo, hi, w, h, depthMat), bins = new Uint32Array(116); let drawn = 0;
    for (let i = 0; i < w * h; i++) if (probe.px[i * 4 + 3]) { drawn++; const z = lo + (probe.px[i * 4] / 255) * (hi - lo + 0.1) - 0.05; const b = Math.floor((z - lo) / 0.02); if (b >= 0 && b < 90) bins[b]++; } // up to 0.8 m over the level given
    let best = 0; for (let b = 1; b < 90; b++) if (bins[b] > bins[best]) best = b; const share = drawn ? (bins[best] + (bins[best - 1] || 0) + (bins[best + 1] || 0)) / drawn : 0; let level = floor;
    if (share > 0.2) { level = lo + (best + 0.5) * 0.02; if (Math.abs(level - floor) > 0.03) { floor = Math.round(level * 100) / 100; $("floorZ").value = floor.toFixed(2); } else level = floor; }
    // the picture: cut 1.2 m over the floor, as a plan is; and what stands in the way of a person
    const top = floor + 1.2, pic = fromAbove(area, floor - 0.3, top, w * 2, h * 2, depthMat), blocked = new Uint8Array(w * h);
    for (const lean of [[0, 0], [0.08, 0], [-0.08, 0], [0, 0.08], [0, -0.08]]) { const solid = fromAbove(area, floor + 0.3, floor + Math.max(1, eye + 0.25), w, h, solidMat, lean); for (let i = 0; i < w * h; i++) if (solid.px[i * 4 + 3]) blocked[i] = 1; } // straight down and leaning four ways: tops, and the upright faces of walls and columns
    const image = document.createElement("canvas"); image.width = pic.w; image.height = pic.h; const g = image.getContext("2d"), data = g.createImageData(pic.w, pic.h);
    for (let y = 0; y < pic.h; y++) for (let x = 0; x < pic.w; x++) { const s = ((pic.h - 1 - y) * pic.w + x) * 4, d = (y * pic.w + x) * 4; const a = pic.px[s + 3], v = pic.px[s] / 255; // v: 1 at the cut, 0 at the floor
      const wall = v > 0.93 || blocked[Math.min(h - 1, (pic.h - 1 - y) >> 1) * w + Math.min(w - 1, x >> 1)] === 1 && v < 0.3, t = wall ? 1 : v * 0.55; /* walls dark: cut faces, and what stands in the way where only floor shows (a wall cut open is hollow) */ data.data[d] = a ? 233 - t * 190 : 16; data.data[d + 1] = a ? 237 - t * 185 : 21; data.data[d + 2] = a ? 242 - t * 178 : 28; data.data[d + 3] = 255; }
    g.putImageData(data, 0, 0);
    return { area, floor, cell, grid: { x0: area.min[0], y0: area.min[1], cell, w, h, blocked }, image };
  } finally { aim(view); busy(null); }
}

// ---------------------------------------------------------------- drawing the walk
let plan = null, line = [], steadied = null;
const walkOptions = () => ({ eye: THREE.MathUtils.clamp(Number($("eyeH").value) || 1.6, 0.3, 3), speed: THREE.MathUtils.clamp(Number($("walkSpeed").value) || 1.1, 0.2, 6), film: $("walkTiming").value === "film" ? THREE.MathUtils.clamp(Number($("walkSeconds").value) || 30, 2, 3600) : 0 });
const mins = (s) => (s >= 120 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);
$("walkTiming").addEventListener("change", () => { $("walkSeconds").disabled = $("walkTiming").value !== "film"; $("walkSpeed").disabled = !$("walkSeconds").disabled; if (plan) steady(); });
for (const id of ["walkSeconds", "walkSpeed", "eyeH"]) $(id).addEventListener("change", () => { if (plan) steady(); });
function planFit() { const c = $("planCanvas"), r = c.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2); c.width = Math.max(2, Math.round(r.width * dpr)); c.height = Math.max(2, Math.round(r.height * dpr));
  const a = plan.area, W = a.max[0] - a.min[0], H = a.max[1] - a.min[1], k = Math.min((c.width - 24 * dpr) / W, (c.height - 24 * dpr) / H); return { c, k, ox: (c.width - W * k) / 2, oy: (c.height - H * k) / 2, W, H, dpr }; }
const toPlan = (f, p) => [f.ox + (p[0] - plan.area.min[0]) * f.k, f.oy + (plan.area.max[1] - p[1]) * f.k];
function drawPlan() {
  if (!plan) return; const f = planFit(), g = f.c.getContext("2d"); g.fillStyle = "#10151c"; g.fillRect(0, 0, f.c.width, f.c.height); g.imageSmoothingEnabled = true; g.drawImage(plan.image, f.ox, f.oy, f.W * f.k, f.H * f.k);
  const path = (pts) => { g.beginPath(); pts.forEach((p, i) => { const [x, y] = toPlan(f, p); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke(); };
  if (line.length > 1) { g.setLineDash([6 * f.dpr, 5 * f.dpr]); g.lineWidth = 1.5 * f.dpr; g.strokeStyle = "rgba(240, 160, 60, .9)"; path(line); g.setLineDash([]); }
  if (steadied?.points.length > 1) { g.lineWidth = 3 * f.dpr; g.lineJoin = g.lineCap = "round"; g.strokeStyle = "#2f7fe0"; path(steadied.points); const e = steadied.points.at(-1), b = steadied.points.at(-2), [x, y] = toPlan(f, e), an = Math.atan2(-(e[1] - b[1]), e[0] - b[0]);
    g.fillStyle = "#2f7fe0"; g.beginPath(); g.moveTo(x + Math.cos(an) * 10 * f.dpr, y + Math.sin(an) * 10 * f.dpr); g.lineTo(x + Math.cos(an + 2.5) * 8 * f.dpr, y + Math.sin(an + 2.5) * 8 * f.dpr); g.lineTo(x + Math.cos(an - 2.5) * 8 * f.dpr, y + Math.sin(an - 2.5) * 8 * f.dpr); g.fill(); }
  g.fillStyle = "#f0a03c"; for (const [i, p] of line.entries()) { const [x, y] = toPlan(f, p); g.beginPath(); g.arc(x, y, (i ? 3.5 : 5.5) * f.dpr, 0, 7); g.fill(); }
}
/** Steady the drawn line on the plan and say what came of it. */
function steady() {
  steadied = line.length > 1 ? steadyPath(line, plan.grid) : null; const o = walkOptions(); let note = "Click along the way you want to walk. Rough is fine: the path is steadied for you.";
  if (steadied) { const p = pacePath(steadied.points, { z: plan.floor + o.eye, speed: o.speed, duration: o.film }); steadied.paced = p; const more = steadied.length_m - steadied.drawn_m;
    note = `Drawn ${steadied.drawn_m.toFixed(1)} m, steadied ${p.length.toFixed(1)} m (${more >= 0 ? "+" : ""}${more.toFixed(1)} m). ${o.film ? `Film length ${mins(p.duration)}: ${(p.length / p.duration).toFixed(1)} m/s.` : `${mins(p.duration)} at walking speed.${p.duration > 120 ? " Long for a film: choose Timing, Film length." : ""}`}${steadied.through ? ` Goes through ${steadied.through} door${steadied.through === 1 ? "" : "s"} or thin panel${steadied.through === 1 ? "" : "s"}.` : ""}${steadied.inside > 0.3 ? ` ${steadied.inside.toFixed(1)} m of it is inside something: move those points.` : ""}`; }
  else if (line.length === 1) note = "Click the next point along the way."; $("planNote").textContent = note; drawPlan();
}
$("planCanvas").addEventListener("click", (e) => { if (!plan) return; const f = planFit(), r = f.c.getBoundingClientRect(), x = (e.clientX - r.left) * (f.c.width / r.width), y = (e.clientY - r.top) * (f.c.height / r.height);
  const p = [plan.area.min[0] + (x - f.ox) / f.k, plan.area.max[1] - (y - f.oy) / f.k]; if (p[0] < plan.area.min[0] || p[0] > plan.area.max[0] || p[1] < plan.area.min[1] || p[1] > plan.area.max[1]) return; line.push(p); steady(); });
addEventListener("resize", () => { if (!$("plan").hidden) drawPlan(); });
/** Show the plan of the floor and start a line. points: a line to start from (scripted use). */
export async function openPlan({ points } = {}) { stopFilm(); plan = await capturePlan(); line = points ? points.map((p) => [p[0], p[1]]) : []; steadied = null; $("plan").hidden = false; steady(); return plan; }
function closePlan() { $("plan").hidden = true; plan = null; line = []; steadied = null; }
/** Keep the steadied line as a walk: a video like the others (it is in the Video list too), remembered with its box and floor. */
export function usePath() {
  if (!steadied?.paced || steadied.paced.keys.length < 2) { info("Click two points or more on the plan first."); return null; } const o = walkOptions();
  let n = 1; while (state.walks.some((w) => w.name === `Walk ${n}`)) n++; const walk = { name: `Walk ${n}`, keys: steadied.paced.keys, interior: { box: state.section, floor: plan.floor, eye: o.eye, speed: o.speed, timing: o.film ? "film length" : "walking speed", ...(o.film ? { seconds: o.film } : {}), drawn: line.map((p) => [Number(p[0].toFixed(3)), Number(p[1].toFixed(3))]) } };
  const made = steadied; closePlan(); addWalk(walk); listWalks(); aim(walk.keys[0]); playFilm([clipOfWalk(walk)]);
  info(`${walk.name}: ${made.paced.length.toFixed(1)} m in ${mins(made.paced.duration)}${made.through ? `, through ${made.through} door${made.through === 1 ? "" : "s"} or thin panel${made.through === 1 ? "" : "s"}` : ""}. It is also in Video. Add it to the timeline when it is right.`); return walk;
}
$("planOpen").onclick = run(() => openPlan()); $("planClose").onclick = closePlan; $("planDone").onclick = () => usePath();
$("planUndo").onclick = () => { line.pop(); steady(); }; $("planClear").onclick = () => { line = []; steady(); };
// the floor level, picked in the view
let pickFloor = false; $("floorPick").onclick = () => { pickFloor = !pickFloor; $("floorPick").classList.toggle("on", pickFloor); info(pickFloor ? "Click the floor in the view." : ""); };
$("view").addEventListener("click", (e) => { if (!pickFloor) return; pickFloor = false; $("floorPick").classList.remove("on"); const r = e.target.getBoundingClientRect(), ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  if (state.section) { const o = ray.ray.origin, d = ray.ray.direction, io = rayBox([o.x, -o.z, o.y], [d.x, -d.z, d.y], state.section); if (!io) { info("Nothing there: click a floor inside the section box."); return; } ray.near = io[0]; ray.far = io[1]; } // only what the section box shows: not a roof or a floor above that it has cut away
  const hit = runtime.pick(ray); if (!hit) { info("Nothing there: click a floor that is drawn in detail."); return; } $("floorZ").value = hit.point.y.toFixed(2); saveLocal(); info(`Floor level ${hit.point.y.toFixed(2)} m.`); });
for (const id of ["floorZ", "eyeH", "walkSpeed"]) $(id).addEventListener("change", saveLocal);
function listWalks() {
  const el = $("interiorWalks"); el.textContent = ""; for (const w of state.walks.filter((x) => x.interior)) { const d = document.createElement("div"); d.className = "item";
    d.innerHTML = `<span class="grow">${esc(w.name)} <small>${clipSeconds(w).toFixed(0)} s</small></span><button class="btn small" title="Play this walk in the view">▶</button><button class="btn small" title="Add this walk to the timeline">＋ Timeline</button><button class="x" title="Delete this walk">✕</button>`;
    const [play, add, del] = d.querySelectorAll("button"); play.onclick = () => playFilm([clipOfWalk(w)]); add.onclick = () => { addClip(clipOfWalk(w)); info(`${w.name} is on the timeline.`); }; del.onclick = () => { removeWalk(w); listWalks(); }; el.append(d); }
}

// ---------------------------------------------------------------- the film: clips on one timeline
const film = { clips: [] }; state.film = film;
const keysOf = (keys) => keys.map((k) => ({ position: [...k.position], target: [...k.target], fov: k.fov || 50, ...(typeof k.t === "number" && typeof k.d !== "number" ? { t: k.t } : { d: Number(k.d) || 0 }), ...(k.cut ? { cut: true } : {}) }));
/** A clip of a video or a walk: its camera move, with the section box it was made in (or the one that is on) and the display style on screen. */
const clipId = () => `clip-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Where a clip stands against the video it was made from: "same", "changed" (the video was edited since), "gone" (deleted) or null (a clip with no video behind it). */
export function clipState(c) { if (!c.source) return null; const w = state.walks.find((x) => x.name === c.source.video); return !w ? "gone" : walkSig(w.keys) === c.source.revision ? "same" : "changed"; }
/** Take the camera path of a clip again from its video. Returns false when the video is gone or has no path. */
export function updateClip(c) { const w = c.source && state.walks.find((x) => x.name === c.source.video); if (!w || w.keys.length < 2) return false; const base = keysOf(w.keys); let part = base; if (c.part) { try { part = sliceKeys(base, c.part[0], c.part[1]); } catch { delete c.part; } } /* a trimmed clip keeps its part of the new path, where the new path still has it */ c.keys = part; delete c._times; delete c._curves; /* the times kept from the last preview belong to the old path */ c.source.revision = walkSig(w.keys); return true; }
/** Keep only the part of a clip from `from` to `to` seconds (of the clip as it is now). */
/* a clip that moves into a section keeps, for a part of it, the boxes the section has at the part's two ends */
const sectionPart = (c, from, to) => (c.section && c.section.from && c.section.to ? { ...c.section, from: clipSection(c, from), to: clipSection(c, to) } : c.section);
export function trimClip(c, from, to) { const total = clipSeconds(c); from = Math.max(0, Number(from) || 0); to = Math.min(total, to == null || to === "" ? total : Number(to)); const keys = sliceKeys(c.keys, from, to); c.section = sectionPart(c, from, to); c.keys = keys; delete c._times; delete c._curves; const o = c.part ? c.part[0] : 0; c.part = [o + from, o + to]; listFilm(); saveLocal(); return c; }
/** Cut a clip in two at `at` seconds. The second part starts with a cut. Returns both. */
export function splitClip(c, at) { const total = clipSeconds(c), i = film.clips.indexOf(c); at = Number(at); if (i < 0) throw new Error("that clip is not on the timeline"); if (!(at >= 0.05 && at <= total - 0.05)) throw new Error(`split between 0.05 s and ${(total - 0.05).toFixed(2)} s (the clip runs ${total.toFixed(2)} s)`);
  const first = sectionPart(c, 0, at), rest = sectionPart(c, at, total); const o = c.part ? c.part[0] : 0, second = { ...JSON.parse(JSON.stringify(c)), id: clipId(), name: `${c.name} (2)`, keys: sliceKeys(c.keys, at, total), part: [o + at, o + total], in: "cut", section: rest }; delete second._times; delete second._curves; c.keys = sliceKeys(c.keys, 0, at); c.section = first; delete c._times; delete c._curves; c.part = [o, o + at]; film.clips.splice(i + 1, 0, second); listFilm(); saveLocal(); return [c, second]; }
/** The same clip again, right after it. */
export function copyClip(c) { const i = film.clips.indexOf(c); if (i < 0) throw new Error("that clip is not on the timeline"); const d = { ...JSON.parse(JSON.stringify(c)), id: clipId(), name: `${c.name} copy` }; film.clips.splice(i + 1, 0, d); listFilm(); saveLocal(); return d; }
/** Put a clip at another place in the order (from 0), or take it off (to: null). */
export function moveClip(c, to) { const i = film.clips.indexOf(c); if (i < 0) throw new Error("that clip is not on the timeline"); film.clips.splice(i, 1); if (to != null) film.clips.splice(Math.max(0, Math.min(film.clips.length, to)), 0, c); listFilm(); saveLocal(); }
/** A video got a new name: its clips follow it. */
export function renameSource(from, to) { let n = 0; for (const c of film.clips) if (c.source?.video === from) { c.source.video = to; n++; } if (n) { listFilm(); saveLocal(); } return n; }
/** Draw the timeline strip again (after clips changed from outside). */
export function refreshFilm() { listFilm(); }
/** Linked clips follow their video: bring those that fell behind up to date. Returns how many changed. */
export function syncClips() { let n = 0; for (const c of film.clips) if (c.linked && clipState(c) === "changed" && updateClip(c)) n++; if (n) saveLocal(); return n; }
export function clipOfWalk(w, { linked = $("filmLinked").checked } = {}) { const box = w.interior ? w.interior.box : state.section; return { id: clipId(), source: { video: w.name, revision: walkSig(w.keys) }, linked: !!linked, name: w.name, kind: w.interior ? "interior" : "video", keys: keysOf(w.keys), section: box ? { from: null, to: box } : null, style: state.display.style, in: "cut", fade: Number($("filmFade").value) || 1, thumb: w.keys[0]?.thumb || null }; }
/** Where the site is: { lat, lon, north } or null. Kept with the project, never sent anywhere. */
export function setSite(site, { save = true } = {}) { state.site = site ? checkSite({ latitude: Number(site.latitude ?? site.lat), longitude: Number(site.longitude ?? site.lon), north: Number(site.north ?? 0), at: site.at }) : null; const s = state.site; if (document.activeElement !== $("siteLat")) $("siteLat").value = s ? String(s.lat) : ""; if (document.activeElement !== $("siteLon")) $("siteLon").value = s ? String(s.lon) : ""; $("siteNorth").value = String(s ? s.north : 0); if (save) saveLocal(); return s; }
/**
 * The site intro as the first clip of the timeline: from the whole Earth down to `end` (a view; default the view on
 * screen). The Earth is drawn behind the model while this clip shows (render-globe.js). A second intro replaces the first.
 */
export function addIntro({ end = currentView(), seconds = 12, from_km = 20000, tilt = 25, name = "Site intro" } = {}) {
  const s = state.site; if (!s) throw new Error("the site has no location yet: give its latitude and longitude first"); const b = modelBounds(), site = s.at ? [s.at[0], s.at[1], b.min[2]] : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2]];
  const view = { position: [...end.position], target: [...end.target], fov: end.fov || 50 }, keys = introKeys({ end: view, from_km, tilt, north: s.north }, { seconds }); const old = film.clips.findIndex((c) => c.kind === "intro"); if (old >= 0) film.clips.splice(old, 1);
  const clip = { id: clipId(), name, kind: "intro", keys, intro: { lat: s.lat, lon: s.lon, north: s.north, site, from_km }, section: null, style: state.display.style, in: "cut", fade: 1, thumb: null }; film.clips.unshift(clip); listFilm(); saveLocal(); return clip;
}
export function addClip(clip) { if (!clip.id) clip.id = clipId(); film.clips.push(clip); if (!clip.thumb) clip.thumb = viewThumb(); listFilm(); saveLocal(); return clip; }
/** A clip in which the section box closes in from the whole model to the box that is on, while the camera moves from where the clip before ends to the view on screen. */
function sectionMove() {
  if (!state.section) { info("Switch a section box on first: this clip moves into it."); return; } const secs = THREE.MathUtils.clamp(Number($("secMoveSecs").value) || 5, 1, 60), end = currentView(), last = film.clips.at(-1);
  const start = last ? clipCamera(last, clipSeconds(last)) : end; let n = 1; while (film.clips.some((c) => c.name === `Into the section ${n}`)) n++;
  addClip({ name: `Into the section ${n}`, kind: "section", keys: keysOf([{ ...start, d: 0 }, { ...end, d: secs }]), section: { from: growBox(modelBounds(), 0.5), to: state.section }, style: state.display.style, in: "cut", fade: Number($("filmFade").value) || 1, thumb: viewThumb() });
  info(`A ${secs} s move into the section is on the timeline${last ? ": it starts where the clip before ends" : ""}.`);
}
$("secMoveAdd").onclick = sectionMove;
$("walkToFilm").onclick = () => { const w = currentWalk(); if (!w || w.keys.length < 2) { info("A video needs two views or more before it can go on the timeline."); return; } addClip(clipOfWalk(w)); info(`${w.name} is on the timeline (${film.clips.length} clip${film.clips.length === 1 ? "" : "s"}).`); };
function listFilm() {
  syncClips(); const box = $("filmClips"); box.textContent = ""; const lay = filmLayout(film.clips);
  if (!film.clips.length) { box.innerHTML = "<p class='hint'>No clips yet. In <b>Video</b>: Add this video to the timeline. In <b>Interior</b>: add a walk, or a move into the section. They play here one after another.</p>"; $("filmTotal").textContent = ""; return; }
  film.clips.forEach((c, i) => { const d = document.createElement("div"); d.className = "tl-key"; d.dataset.i = String(i); const kind = c.kind === "interior" ? "walk" : c.kind === "section" ? "into section" : c.kind === "intro" ? "from the globe" : "video";
    d.innerHTML = `${i ? `<div class="tl-gap"><button class="tl-cut" title="${c.in === "fade" ? "Fade: this clip fades in over the end of the one before. Click for a cut." : "Cut: the picture jumps to this clip. Click for a fade."}">${c.in === "fade" ? "◐" : "✂"}</button><small>${c.in === "fade" ? `${lay.at[i].fade.toFixed(1)} s` : "cut"}</small></div>` : ""}
      <div class="tl-card" title="${esc(c.name)} (${kind}${c.section ? ", section box" : ""}${c.style && c.style !== "realistic" ? `, ${esc(c.style)}` : ""}): go to its start"><div class="tl-thumb"${c.thumb ? ` style="background-image:url(${c.thumb})"` : ""}></div><span>${esc(c.name)}</span><small>${clipSeconds(c).toFixed(1)} s${c.linked ? " · linked" : ""}</small>${clipState(c) === "changed" ? `<button class="tl-up" title="The video ${esc(c.source.video)} was changed after this clip was made. The clip keeps the path it was made with: click to take the new one.">⟳</button>` : ""}<button class="x" title="Take this clip off the timeline">✕</button><div class="mv"><button title="Earlier">◀</button><button title="Later">▶</button></div></div>`;
    d.querySelector(".tl-card").onclick = () => { stopFilm(); showClip(c, 0); };
    d.querySelector(".x").onclick = (e) => { e.stopPropagation(); film.clips.splice(i, 1); listFilm(); saveLocal(); };
    const up = d.querySelector(".tl-card > .tl-up"); if (up) up.onclick = (e) => { e.stopPropagation(); if (updateClip(c)) { info(`${c.name} now uses the video ${c.source.video} as it is: ${clipSeconds(c).toFixed(1)} s.`); listFilm(); saveLocal(); } };
    const [early, late] = d.querySelectorAll(".mv button"); const move = (to) => (e) => { e.stopPropagation(); if (to < 0 || to >= film.clips.length) return; film.clips.splice(to, 0, film.clips.splice(i, 1)[0]); listFilm(); saveLocal(); }; early.onclick = move(i - 1); late.onclick = move(i + 1);
    if (i) d.querySelector(".tl-cut").onclick = () => { c.in = c.in === "fade" ? "cut" : "fade"; c.fade = Number($("filmFade").value) || 1; listFilm(); saveLocal(); };
    box.append(d); });
  { const s = $("clipSel"), was = s.value; s.textContent = ""; film.clips.forEach((c, i) => s.append(new Option(`${i + 1}. ${c.name} (${clipSeconds(c).toFixed(1)} s)`, String(i)))); if (was && Number(was) < film.clips.length) s.value = was; clipFields(); }
  const behind = film.clips.filter((c) => clipState(c) === "changed").length;
  $("filmTotal").textContent = `${film.clips.length} clip${film.clips.length === 1 ? "" : "s"} · ${lay.total.toFixed(1)} s${behind ? ` · ${behind} made from a video that changed since (⟳ updates)` : ""}`;
}
let walksSeen = ""; document.addEventListener("bimja:walks", () => { if (!film.clips.length) return; const now = film.clips.map((c) => clipState(c)).join(); if (now === walksSeen && !film.clips.some((c) => c.linked && clipState(c) === "changed")) return; walksSeen = now; listFilm(); });
function clipFields() { const c = film.clips[Number($("clipSel").value)]; if (c && document.activeElement !== $("clipTo")) $("clipTo").value = String(Number(clipSeconds(c).toFixed(2))); if (c && document.activeElement !== $("clipFrom")) $("clipFrom").value = "0"; }
$("clipSel").addEventListener("change", clipFields);
const clipTool = (fn) => () => { const c = film.clips[Number($("clipSel").value)]; if (!c) { info("Put a clip on the timeline first."); return; } stopFilm(); try { fn(c, Number($("clipFrom").value) || 0, $("clipTo").value === "" ? null : Number($("clipTo").value)); } catch (e) { info(e.message.replace(/^./, (x) => x.toUpperCase())); } };
$("clipTrim").onclick = clipTool((c, from, to) => { const was = clipSeconds(c); trimClip(c, from, to); info(`${c.name} now runs ${clipSeconds(c).toFixed(1)} s (was ${was.toFixed(1)} s): the part from ${from} s.`); });
$("clipSplit").onclick = clipTool((c, from) => { const [a, b] = splitClip(c, from); info(`${a.name} is now two clips: ${clipSeconds(a).toFixed(1)} s and ${clipSeconds(b).toFixed(1)} s.`); });
$("clipCopy").onclick = clipTool((c) => { const d = copyClip(c); info(`${d.name} is on the timeline after ${c.name}.`); });
$("filmClear").onclick = () => { if (!film.clips.length) return; stopFilm(); film.clips.length = 0; listFilm(); saveLocal(); };
$("filmFade").addEventListener("change", () => { const f = Number($("filmFade").value) || 1; for (const c of film.clips) if (c.in === "fade") c.fade = f; listFilm(); saveLocal(); });
/** Put a clip on screen at its local time t: its section box, its display style, its camera. Returns the camera. */
function showClip(clip, t, { settle = false, dt = undefined } = {}) {
  shot.now = { clip: clip.name, clip_t: t, intro: !!clip.intro, ...(clip.source ? { video: clip.source.video, video_t: t + (clip.part ? clip.part[0] : 0) } : {}), ...(dt != null ? { dt } : {}) };
  setGlobe(clip.intro || null); cut(clipSection(clip, t)); if (clip.style && clip.style !== state.display.style) setDisplay({ style: clip.style }, { quiet: true }); const c = clipCamera(clip, t);
  if (settle) aim(c); else { camera.position.copy(toThree(c.position)); controls.target.copy(toThree(c.target)); camera.lookAt(controls.target); if (camera.fov !== c.fov) { camera.fov = c.fov; camera.updateProjectionMatrix(); } dirty(); }
  return c;
}
// playing in the view: the clips in real time; a fade is shown as a cut at its middle (the rendered film blends the two pictures)
let playing = null;
export function playFilm(clips = film.clips, { from = 0, speed = 1, paused = false } = {}) {
  stopFilm(); if (!clips.length) { info("The timeline is empty."); return null; } quiet++; const layout = filmLayout(clips); playing = { clips, layout, pos: Math.max(0, Math.min(layout.total, Number(from) || 0)), speed: Number(speed) || 1, paused: !!paused, clock: performance.now(), was: { section: state.section, style: state.display.style, view: currentView() }, last: 0 }; $("filmPlay").textContent = "■ Stop"; showFilm(); return filmState();
}
/* The film's own clock (seconds into the film), so it can be paused, moved to a time and run faster or slower. */
function showFilm() { const at = filmAt(playing.clips, playing.pos, playing.layout), on = at.b && at.b.weight >= 0.5 ? at.b : at.a; showClip(playing.clips[on.index], on.t); const now = performance.now(); if (now - playing.last > 250 || playing.paused) { playing.last = now; runtime.plan(true); }
  if (playing.clips === film.clips) for (const d of $("filmClips").children) d.classList?.toggle("now", Number(d.dataset.i) === on.index); playing.clip = playing.clips[on.index].name; playing.dirty = true; }
/** What plays on the timeline: { playing: "timeline", clip, at_seconds, seconds, paused, speed }, or null. */
export const filmState = () => (playing ? { playing: "timeline", clip: playing.clip, at_seconds: Number(playing.pos.toFixed(2)), seconds: Number(playing.layout.total.toFixed(2)), paused: playing.paused, speed: playing.speed } : null);
/** Pause or resume, move to a time, change the speed of the film that plays. Null when none plays. */
export function setFilmPlay({ paused, seconds, speed } = {}) { if (!playing) return null; if (speed != null) playing.speed = Number(speed) || 1; if (seconds != null) playing.pos = Math.max(0, Math.min(playing.layout.total, Number(seconds) || 0)); if (paused != null) playing.paused = !!paused; playing.clock = performance.now(); showFilm(); return filmState(); }
export function stopFilm() {
  if (!playing) { if (shot.now.clip) shot.now = {}; return; } const p = playing; playing = null; shot.now = {}; quiet--; $("filmPlay").textContent = "▶ Play"; for (const d of $("filmClips").querySelectorAll(".tl-key.now")) d.classList.remove("now");
  setGlobe(null); if (p.was.style !== state.display.style) setDisplay({ style: p.was.style }, { quiet: true }); setSection(p.was.section); runtime.plan(true);
}
frameHooks.push((now) => { if (!playing) return false; if (playing.paused) { const d = playing.dirty; playing.dirty = false; return !!d; } playing.pos += ((now - playing.clock) / 1000) * playing.speed; playing.clock = now;
  if (playing.pos >= playing.layout.total) { playing.pos = playing.layout.total; showFilm(); /* the film ends on its last picture, however late this frame came */ stopFilm(); return true; } showFilm(); return true; });
$("filmPlay").onclick = () => { if (playing) stopFilm(); else playFilm(); };
/**
 * Render the film as one MP4: every clip with its section box and its display style; a clip that fades in is blended over
 * the end of the clip before, picture by picture. The scene is put back as it was afterwards.
 */
export async function renderFilm({ annotations, clips = film.clips, name = "Film", fps = Number($("filmFps").value), width, height, quality = $("filmQuality").value, samples } = {}) {
  if (!clips.length) throw new Error("the timeline is empty: add clips from Video or Interior"); stopFilm(); stopPlay(); /* also a preview still running in Video: it would move the camera between frames */ [width, height] = width ? [width, height] : $("filmSize").value.split("x").map(Number);
  const layout = filmLayout(clips), was = { section: state.section, style: state.display.style, view: currentView() }; quiet++;
  const picture = async (p, o, dt) => { showClip(clips[p.index], p.t, { settle: true, dt }); await runtime.settle(30000); return renderFrame(o.width, o.height, o.samples); };
  const annotated = renderWith.annotations; renderWith.annotations = annotations ?? null; const dt = (f) => (f ? 1 / fps : 0);
  try { return await renderFrames({ name, seconds: layout.total, fps, width, height, quality, samples, frame: async (f, o) => { const at = filmAt(clips, f / fps, layout), a = await picture(at.a, o, dt(f)); if (!at.b || at.b.weight <= 0) return a;
    const b = await picture(at.b, o, dt(f)), g = a.getContext("2d"); g.globalAlpha = at.b.weight; g.drawImage(b, 0, 0); g.globalAlpha = 1; return a; } });
  } finally { quiet--; renderWith.annotations = annotated; shot.now = {}; setGlobe(null); if (was.style !== state.display.style) setDisplay({ style: was.style }, { quiet: true }); setSection(was.section); aim(was.view); }
}
$("renderFilm").onclick = run(async () => { const r = await renderFilm({ name: `${($("title").textContent || "Film").replace(/[^\w .()-]+/g, "-").slice(0, 32)} film` }); if (r.encoded) info(`Film ready: ${r.frames} frames, ${(r.bytes / 1e6).toFixed(1)} MB${r.file ? `, saved ${r.file}` : ""}.`); });

// ---------------------------------------------------------------- with the scene: saved in projects, restored with the model
sceneParts.push({
  quiet: () => { stopFilm(); closePlan(); },
  save: () => ({ site: state.site || null, section: state.section, interior: { floor: Number($("floorZ").value) || 0, ...walkOptions() }, film: { clips: film.clips.map((c) => ({ ...c })) } }),
  load: (s) => { stopFilm(); closePlan(); try { setSite(s.site || null, { save: false }); } catch { setSite(null, { save: false }); } setSection(normalizeBox(s.section)); const i = s.interior || {}; $("floorZ").value = String(Number.isFinite(i.floor) ? i.floor : modelBounds().min[2].toFixed(2)); $("eyeH").value = String(i.eye || 1.6); $("walkSpeed").value = String(i.speed || 1.1);
    film.clips = Array.isArray(s.film?.clips) ? s.film.clips.filter((c) => Array.isArray(c?.keys) && c.keys.length >= 2).map(clipIn) : []; showSection(); listAssets(); listWalks(); listFilm(); },
});
const clipIn = (c) => ({ ...c, section: c.section?.to ? { from: normalizeBox(c.section.from), to: normalizeBox(c.section.to) } : null });
/** Undo: put the timeline, the section box or the site back; only what is given changes. */
export function restoreInterior({ film: f, section, site } = {}) { stopFilm(); if (site !== undefined) setSite(site, { save: false }); if (section !== undefined) { setSection(normalizeBox(section)); showSection(); listAssets(); } if (f) { film.clips = f.clips.map(clipIn); listFilm(); } }
document.addEventListener("bimja:workspace", (e) => { const m = e.detail.mode; if (m !== "film" && m !== "interior") { stopFilm(); closePlan(); } if (m === "interior") { showSection(); listAssets(); listWalks(); } if (m === "film") listFilm(); });
document.addEventListener("bimja:opened", () => { showSection(); if (!Number($("floorZ").value)) $("floorZ").value = modelBounds().min[2].toFixed(2); });
document.addEventListener("bimja:closed", () => { stopFilm(); closePlan(); setSection(null); film.clips = []; listFilm(); listWalks(); });
showSection(); listFilm();
for (const id of ["siteLat", "siteLon", "siteNorth"]) $(id).addEventListener("change", () => { if ($("siteLat").value === "" || $("siteLon").value === "") return; try { const s = setSite({ latitude: Number($("siteLat").value), longitude: Number($("siteLon").value), north: Number($("siteNorth").value) || 0, at: state.site?.at }); info(`Site at ${s.lat}, ${s.lon}. It is kept with the project on this PC.`); } catch (e) { info(e.message.replace(/^./, (c) => c.toUpperCase())); } });
$("siteFromCrs").onclick = () => { try { if (!runtime.models.length) throw new Error("open a model first"); const b = modelBounds(), r = alignSite({ model_crs: $("siteCrs").value, box: { min: [b.min[0], b.min[1]], max: [b.max[0], b.max[1]] } }), s = setSite(r.site); info(`Site placed at ${s.lat}, ${s.lon}, north ${s.north} degrees, from the model's coordinates in ${r.crs}.${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}`); } catch (e) { info(e.message.replace(/^./, (c) => c.toUpperCase())); } };
$("siteAdd").onclick = () => { try { stopFilm(); if ($("siteLat").value !== "" && $("siteLon").value !== "") setSite({ latitude: Number($("siteLat").value), longitude: Number($("siteLon").value), north: Number($("siteNorth").value) || 0, at: state.site?.at }); const c = addIntro({ seconds: Number($("siteSecs").value) || 12 }); info(`${c.name} is the first clip: ${clipSeconds(c).toFixed(0)} s from the whole Earth down to this view. Press Play.`); } catch (e) { info(e.message.replace(/^./, (c) => c.toUpperCase())); } };
window.bimjaInterior = { setSite, addIntro, filmState, setFilmPlay, trimClip, splitClip, copyClip, moveClip, renameSource, refreshFilm, clipState, updateClip, syncClips, clipOfWalk, setSection, capturePlan, openPlan, usePath, addClip, renderFilm, playFilm, stopFilm, film, plan: () => plan, line: () => line, steadied: () => steadied, setWorkspace };

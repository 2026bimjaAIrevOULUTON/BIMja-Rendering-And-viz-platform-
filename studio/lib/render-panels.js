// The rendering studio's right-hand panels (render.html): Materials, Light, Cameras, Render and the selected element.
// Works on whatever render-studio.js has open. No AI: every action is a control here. Saved with the studio scene.
import * as THREE from "three";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { runtime, state, renderer, scene, camera, composer, sun, sky, ground, materialHooks, frameHooks, selection, setSun, aim, currentView, listViews, fitShadow, resize, dirty, api, agentInfo, controls } from "./render-studio.js";
import { LIBRARY, LIBRARY_BASE, libraryId, libraryMaterial, resolveModel, RULE_FIELDS } from "./render-materials.js";
import { viewpointCamera } from "./bimja-decode.js";

const $ = (id) => document.getElementById(id); const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const info = (t) => { $("info").textContent = t || ""; };
const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

// ---------------------------------------------------------------- tabs
for (const b of document.querySelectorAll(".rs-tabs [data-tab]")) b.onclick = () => showTab(b.dataset.tab);
function showTab(t) { for (const b of document.querySelectorAll(".rs-tabs [data-tab]")) b.setAttribute("aria-selected", String(b.dataset.tab === t)); for (const p of document.querySelectorAll("[data-panel]")) p.hidden = p.dataset.panel !== t; }
document.addEventListener("bimja:selected", (e) => { lastSelected = e.detail; showTab("selected"); });
let lastSelected = null;

// ---------------------------------------------------------------- materials
state.materials = { auto: true, rules: [], hide: [] };
const custom = []; const customKey = new Map(); // library materials with a colour change get their own id from 2,000,000
function register(name, change) { if (!change || !Object.keys(change).length) return libraryId(name); const k = `${name}|${JSON.stringify(change)}`; let id = customKey.get(k);
  if (id === undefined) { id = 2_000_000 + custom.length; custom.push({ name, change }); customKey.set(k, id); } return id; }
materialHooks.library = (id) => (id >= 2_000_000 ? (custom[id - 2_000_000] ? libraryMaterial(custom[id - 2_000_000].name, custom[id - 2_000_000].change) : null) : LIBRARY[id - LIBRARY_BASE] ? libraryMaterial(LIBRARY[id - LIBRARY_BASE]) : null);
for (const [k, v] of Object.entries(RULE_FIELDS)) $("ruleField").append(new Option(v, k));
for (const n of LIBRARY) $("ruleMat").append(new Option(n, n));
let applying = null;
/** Re-apply materials and hiding to every open model (detail cells rebuild; their overview covers the gap). */
export async function applyMaterials() {
  if (applying) clearTimeout(applying); await new Promise((r) => { applying = setTimeout(r, 120); }); applying = null;
  for (const m of runtime.models) { const els = await runtime.elements(m); const r = resolveModel(m, els, state.materials, register); runtime.setOverrides(m, { material: r.material, hidden: r.hidden }); }
  dirty(); saveLocal();
}
function listRules() {
  const box = $("rules"); box.textContent = ""; const hb = $("hides"); hb.textContent = "";
  state.materials.rules.forEach((r, i) => { const d = document.createElement("div"); d.className = "item"; const c = r.change?.color || libraryMaterial(r.material).color.getStyle();
    d.innerHTML = `<span class="swatch" style="background:${esc(r.change?.color || "")}"></span><span class="grow">${esc(RULE_FIELDS[r.field])}${r.field === "all" ? "" : ` contains "${esc(r.text)}"`} → ${esc(r.material)}</span><button class="x" title="Remove">✕</button>`;
    if (!r.change?.color) d.querySelector(".swatch").style.background = c; d.querySelector(".x").onclick = () => { state.materials.rules.splice(i, 1); listRules(); applyMaterials(); }; box.append(d); });
  state.materials.hide.forEach((h, i) => { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow">Hidden: ${esc(RULE_FIELDS[h.field])}${h.field === "all" ? "" : ` contains "${esc(h.text)}"`}</span><button class="x" title="Show again">✕</button>`;
    d.querySelector(".x").onclick = () => { state.materials.hide.splice(i, 1); listRules(); applyMaterials(); }; hb.append(d); });
}
const newMatch = () => ({ field: $("ruleField").value, text: $("ruleText").value.trim() || ($("ruleField").value === "all" ? "*" : "") });
$("ruleAdd").onclick = () => { const m = newMatch(); if (!m.text) { info("Type what the value contains, or * for everything."); return; } state.materials.rules.push({ ...m, material: $("ruleMat").value, ...($("ruleUseColor").checked ? { change: { color: $("ruleColor").value } } : {}) }); listRules(); applyMaterials(); };
$("hideAdd").onclick = () => { const m = newMatch(); if (!m.text) return; state.materials.hide.push(m); listRules(); applyMaterials(); };
$("ruleFromSel").onclick = () => { const r = lastSelected?.record; if (!r) { info("Click an element first."); return; } const field = r.category ? "category" : r.class ? "class" : "name"; $("ruleField").value = field; $("ruleText").value = r[field]; showTab("materials"); };
$("autoMat").onchange = (e) => { state.materials.auto = e.target.checked; applyMaterials(); };

// ---------------------------------------------------------------- light and environment
const LIGHT = {
  "Clear day": { hour: 11, haze: 3, exposure: 1, sunPow: 1, fill: 1, fog: false },
  "Soft morning": { hour: 8.5, haze: 6, exposure: 1.1, sunPow: 0.8, fill: 1.2, fog: true },
  "Golden hour": { hour: 18.1, haze: 8, exposure: 1.15, sunPow: 1.1, fill: 0.7, fog: true },
  Overcast: { hour: 12, haze: 18, exposure: 1.25, sunPow: 0.15, fill: 1.8, fog: true },
  Dusk: { hour: 19.2, haze: 10, exposure: 1.7, sunPow: 0.35, fill: 0.5, fog: false },
};
Object.assign(state.light, { exposure: 1, haze: 4, bloom: false, fog: false, ground: "grass" });
const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.25, 0.4, 0.92); bloom.enabled = false; composer.insertPass(bloom, composer.passes.length - 2);
export function setLight(o = {}) {
  Object.assign(state.light, o); const L = state.light; renderer.toneMappingExposure = L.exposure; sky.material.uniforms.turbidity.value = L.haze; bloom.enabled = !!L.bloom;
  const size = state.modelBox.getSize(new THREE.Vector3()).length() || 200; scene.fog = L.fog ? new THREE.Fog(0xc9d5e0, size * 0.6, size * 6) : null;
  if (L.ground === "none") ground.visible = false; else { ground.visible = true; ground.material = libraryMaterial(L.ground === "grass" ? "grass" : L.ground === "paving" ? "paving" : L.ground === "asphalt" ? "asphalt" : "concrete"); }
  for (const [id, k, fmt] of [["exposure", "exposure", (v) => v.toFixed(2)], ["sunPow", "sunPow", (v) => `${Math.round(v * 100)}%`], ["haze", "haze", (v) => v.toFixed(1)], ["fill", "fill", (v) => `${Math.round(v * 100)}%`]]) { $(id).value = L[k]; $(`${id}Out`).textContent = fmt(Number(L[k])); }
  $("bloom").checked = !!L.bloom; $("fog").checked = !!L.fog; $("groundType").value = L.ground;
  setSun(o.hour != null ? { hour: o.hour } : {}); if (o.hour != null) $("time").value = o.hour; saveLocal();
}
for (const [name, p] of Object.entries(LIGHT)) { const b = document.createElement("button"); b.textContent = name; b.onclick = () => setLight(p); $("lightPresets").append(b); }
for (const id of ["exposure", "sunPow", "haze", "fill"]) $(id).oninput = (e) => setLight({ [id]: Number(e.target.value) });
$("bloom").onchange = (e) => setLight({ bloom: e.target.checked }); $("fog").onchange = (e) => setLight({ fog: e.target.checked }); $("groundType").onchange = (e) => setLight({ ground: e.target.value });

// ---------------------------------------------------------------- cameras and walkthroughs
$("fov").oninput = (e) => { camera.fov = Number(e.target.value); camera.updateProjectionMatrix(); $("fovOut").textContent = `${e.target.value}° (${Math.round(12 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))} mm)`; dirty(); };
state.walks = []; let walkSel = -1, playing = null;
/** The camera of a walkthrough at time t (seconds): a smooth curve through the keys' positions and targets, timed by the keys. */
export function cameraAtTime(walk, t) {
  const k = walk.keys; if (k.length === 1) return k[0]; const n = k.length; t = Math.max(0, Math.min(k[n - 1].t, t));
  let i = 0; while (i < n - 2 && t > k[i + 1].t) i++; const span = k[i + 1].t - k[i].t || 1; const u = (t - k[i].t) / span;
  walk._curves ??= { p: new THREE.CatmullRomCurve3(k.map((x) => new THREE.Vector3(...x.position)), false, "centripetal"), g: new THREE.CatmullRomCurve3(k.map((x) => new THREE.Vector3(...x.target)), false, "centripetal") };
  const s = (i + u) / (n - 1); const p = walk._curves.p.getPoint(s), g = walk._curves.g.getPoint(s);
  return { position: [p.x, p.y, p.z], target: [g.x, g.y, g.z], fov: (k[i].fov || 50) + ((k[i + 1].fov || 50) - (k[i].fov || 50)) * u };
}
const touch = (w) => { delete w._curves; };
function listWalks() {
  const sel = $("walkSel"); sel.textContent = ""; state.walks.forEach((w, i) => sel.append(new Option(`${w.name} (${(w.keys.at(-1)?.t || 0).toFixed(1)} s)`, String(i)))); if (walkSel >= state.walks.length) walkSel = state.walks.length - 1; sel.value = String(walkSel);
  const box = $("keys"); box.textContent = ""; const w = state.walks[walkSel]; if (!w) { box.innerHTML = "<p class='hint'>New, then Add view for each key; or From all views, or Orbit.</p>"; return; }
  w.keys.forEach((k, i) => { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow">Key ${i + 1}</span><input type="number" min="0" step="0.5" value="${k.t}" title="Time (seconds)"><button class="x" title="Go to this key">◉</button><button class="x" title="Remove">✕</button>`;
    const [inp, go, del] = [d.querySelector("input"), ...d.querySelectorAll(".x")]; inp.onchange = () => { k.t = Number(inp.value); w.keys.sort((a, b) => a.t - b.t); touch(w); listWalks(); saveLocal(); }; go.onclick = () => aim(k); del.onclick = () => { w.keys.splice(i, 1); touch(w); listWalks(); saveLocal(); }; box.append(d); });
}
const secs = () => Math.max(0.5, Number($("keySecs").value) || 4);
$("walkSel").onchange = (e) => { walkSel = Number(e.target.value); listWalks(); };
$("walkNew").onclick = () => { state.walks.push({ name: `Walkthrough ${state.walks.length + 1}`, keys: [] }); walkSel = state.walks.length - 1; listWalks(); };
$("keyAdd").onclick = () => { if (walkSel < 0) $("walkNew").onclick(); const w = state.walks[walkSel]; const v = currentView(); w.keys.push({ ...v, t: w.keys.length ? w.keys.at(-1).t + secs() : 0 }); touch(w); listWalks(); saveLocal(); };
$("walkDel").onclick = () => { if (walkSel < 0) return; state.walks.splice(walkSel, 1); walkSel = state.walks.length - 1; listWalks(); saveLocal(); };
$("walkFromViews").onclick = () => { const views = [...state.views, ...runtime.models.flatMap((m) => (m.manifest.viewpoints || []).map((v) => viewpointCamera(v)))]; if (views.length < 2) { info("Save at least two views first."); return; }
  state.walks.push({ name: "From views", keys: views.map((v, i) => ({ position: v.position, target: v.target, fov: v.fov, t: i * secs() })) }); walkSel = state.walks.length - 1; listWalks(); saveLocal(); };
$("walkOrbit").onclick = () => { const v = currentView(); const c = v.target, p = v.position; const r = Math.hypot(p[0] - c[0], p[1] - c[1]) || 30; const a0 = Math.atan2(p[1] - c[1], p[0] - c[0]); const steps = 12, total = Math.max(12, secs() * 6);
  state.walks.push({ name: "Orbit", keys: Array.from({ length: steps + 1 }, (_, i) => { const a = a0 + (i / steps) * Math.PI * 2; return { position: [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), p[2]], target: c, fov: v.fov, t: (i / steps) * total }; }) }); walkSel = state.walks.length - 1; listWalks(); saveLocal(); };
$("walkPlay").onclick = () => { if (playing) { playing = null; $("walkPlay").textContent = "Play"; return; } const w = state.walks[walkSel]; if (!w || w.keys.length < 2) { info("A walkthrough needs two keys or more."); return; } playing = { w, start: performance.now() }; $("walkPlay").textContent = "Stop"; };
frameHooks.push((now) => { if (!playing) return false; const t = (now - playing.start) / 1000; const c = cameraAtTime(playing.w, t); camera.position.copy(toThree(c.position)); controls.target.copy(toThree(c.target)); camera.lookAt(controls.target); camera.fov = c.fov; camera.updateProjectionMatrix();
  if (t >= playing.w.keys.at(-1).t) { playing = null; $("walkPlay").textContent = "Play"; } return true; });

// ---------------------------------------------------------------- rendering: stills and videos on this PC
const base = () => agentInfo().base, auth = () => (agentInfo().token ? { Authorization: `Bearer ${agentInfo().token}` } : {});
const outLink = (u) => `${base()}${u}${agentInfo().token ? `?token=${encodeURIComponent(agentInfo().token)}` : ""}`;
let cancelled = false; const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
function busy(text) { let o = document.querySelector(".rs-busy"); if (!text) { o?.remove(); return; } if (!o) { o = document.createElement("div"); o.className = "rs-busy"; document.querySelector(".rs-view").append(o); } o.textContent = text; }
/** One frame at width x height, with `samples` jittered passes averaged (anti-aliasing and softer shadow edges). Returns a canvas. */
async function renderFrame(width, height, samples) {
  const prev = { pr: renderer.getPixelRatio(), aspect: camera.aspect }; const max = renderer.capabilities.maxTextureSize;
  if (width > max || height > max) throw new Error(`this GPU draws at most ${max} pixels a side`);
  renderer.setPixelRatio(1); renderer.setSize(width, height, false); composer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix(); fitShadow();
  const out = document.createElement("canvas"); out.width = width; out.height = height; const g = out.getContext("2d", { willReadFrequently: true }); const acc = new Float32Array(width * height * 4);
  try {
    for (let s = 0; s < samples; s++) { const jx = samples > 1 ? halton(s + 1, 2) - 0.5 : 0, jy = samples > 1 ? halton(s + 1, 3) - 0.5 : 0;
      camera.setViewOffset(width, height, jx, jy, width, height); composer.render(); g.drawImage(renderer.domElement, 0, 0, width, height); const d = g.getImageData(0, 0, width, height).data; for (let k = 0; k < acc.length; k++) acc[k] += d[k];
      if (s % 4 === 3) await new Promise((r) => setTimeout(r, 0)); }
    const img = g.createImageData(width, height); for (let k = 0; k < acc.length; k++) img.data[k] = acc[k] / samples; g.putImageData(img, 0, 0); return out;
  } finally { camera.clearViewOffset(); renderer.setPixelRatio(prev.pr); camera.aspect = prev.aspect; resize(); }
}
const toPng = (c) => new Promise((ok) => c.toBlob(ok, "image/png"));
const size = () => $("outSize").value.split("x").map(Number);
/** Render a still of the current view (or opts.view). Waits until every cell this camera needs is in full detail. */
export async function renderStill({ width, height, samples, save = true, name = "still", view } = {}) {
  [width, height] = width ? [width, height] : size(); samples ??= Number($("samples").value);
  if (view) aim(view); busy("Loading detail for this view..."); try { await runtime.settle(120000); busy(`Rendering ${width} × ${height}, ${samples} samples...`);
    const c = await renderFrame(width, height, samples); const png = await toPng(c); let saved = null;
    if (save) { try { saved = await (await fetch(`${base()}/api/render-studio/still?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "image/png", ...auth() }, body: png })).json(); addOutput(`Still: ${name}`, saved); }
      catch (e) { const a = document.createElement("a"); a.href = URL.createObjectURL(png); a.download = `${name}.png`; a.click(); } }
    return { width, height, bytes: png.size, saved };
  } finally { busy(null); }
}
/** Render a walkthrough to an MP4 (frames sent to this PC, joined by FFmpeg; without FFmpeg the frames are kept). */
export async function renderVideo({ walk = state.walks[walkSel], fps = Number($("fps").value), width, height, samples, name } = {}) {
  if (!walk || walk.keys.length < 2) throw new Error("pick a walkthrough with two keys or more (Cameras)"); [width, height] = width ? [width, height] : size(); samples ??= Math.max(1, Math.min(8, Number($("samples").value)));
  const dur = walk.keys.at(-1).t, frames = Math.max(2, Math.round(dur * fps) + 1); cancelled = false; $("progress").hidden = $("cancel").hidden = false;
  const s = await (await fetch(`${base()}/api/render-studio/video`, { method: "POST", headers: { "Content-Type": "application/json", ...auth() }, body: JSON.stringify({ name: name || walk.name, fps }) })).json(); if (!s.session) throw new Error(s.error || "the studio server did not start a video");
  try {
    for (let f = 0; f < frames; f++) { if (cancelled) throw new Error("cancelled"); const c = cameraAtTime(walk, f / fps); aim(c); busy(`Frame ${f + 1} of ${frames}: loading detail...`); await runtime.settle(30000);
      busy(`Frame ${f + 1} of ${frames}`); const png = await toPng(await renderFrame(width, height, samples)); $("progress").value = (f + 1) / frames;
      const r = await fetch(`${base()}/api/render-studio/video/${s.session}/frame/${f + 1}`, { method: "POST", headers: { "Content-Type": "image/png", ...auth() }, body: png }); if (!r.ok) throw new Error((await r.json()).error); }
    busy("Joining the frames into a video..."); const e = await (await fetch(`${base()}/api/render-studio/video/${s.session}/encode`, { method: "POST", headers: auth() })).json();
    if (e.encoded) addOutput(`Video: ${name || walk.name}`, e); else { addOutput(`Frames: ${name || walk.name}`, null, `${e.frames} PNG frames in ${e.folder}`); info(e.note); }
    return { frames, fps, width, height, ...e };
  } finally { busy(null); $("progress").hidden = $("cancel").hidden = true; }
}
function addOutput(label, saved, note) { const d = document.createElement("div"); d.className = "item"; d.innerHTML = saved?.url ? `<a class="grow" target="_blank" rel="noopener" href="${esc(outLink(saved.url))}">${esc(label)}</a><small>${(saved.bytes / 1e6).toFixed(1)} MB</small>` : `<span class="grow">${esc(label)}</span><small>${esc(note || "downloaded")}</small>`; $("outputs").prepend(d); if (saved?.file) info(`Saved ${saved.file}`); }
const run = (f) => async () => { try { await f(); } catch (e) { info(e.message); busy(null); } };
$("renderStill").onclick = run(() => renderStill({ name: $("sceneName").value.trim() || "still" }));
$("renderVideo").onclick = run(() => renderVideo());
$("cancel").onclick = () => { cancelled = true; };
$("samples").oninput = (e) => { $("samplesOut").textContent = e.target.value; }; $("samplesOut").textContent = $("samples").value;
// the render queue: stills of views and videos of walkthroughs, rendered one after another
state.queue = [];
function listQueue() { const box = $("queue"); box.textContent = ""; state.queue.forEach((q, i) => { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow">${q.kind === "still" ? "Still" : "Video"}: ${esc(q.name)}</span><small>${q.width}×${q.height}</small><button class="x" title="Remove">✕</button>`; d.querySelector(".x").onclick = () => { state.queue.splice(i, 1); listQueue(); saveLocal(); }; box.append(d); }); }
$("queueStill").onclick = () => { const [width, height] = size(); state.queue.push({ kind: "still", name: `View ${state.queue.length + 1}`, view: currentView(), width, height, samples: Number($("samples").value) }); listQueue(); saveLocal(); };
$("queueVideo").onclick = () => { const w = state.walks[walkSel]; if (!w) { info("Make a walkthrough first (Cameras)."); return; } const [width, height] = size(); state.queue.push({ kind: "video", name: w.name, walk: walkSel, width, height, samples: Math.min(8, Number($("samples").value)), fps: Number($("fps").value) }); listQueue(); saveLocal(); };
$("queueRun").onclick = run(async () => { for (const q of [...state.queue]) { if (cancelled) break; if (q.kind === "still") await renderStill({ ...q, view: q.view }); else await renderVideo({ ...q, walk: state.walks[q.walk] }); } info("Render queue finished."); });
api("/render-studio/status").then((r) => r.json()).then((s) => { $("ffmpegNote").textContent = s.ffmpeg ? `Renders are saved in ${s.renders}.` : `FFmpeg is not installed: videos are kept as PNG frames (winget install Gyan.FFmpeg). Renders: ${s.renders}`; }).catch(() => { $("ffmpegNote").textContent = "Not connected to the studio server: stills download to this browser; videos need the server (bimja-render studio)."; });

// ---------------------------------------------------------------- studio scenes (saved on this PC) and the last state per model
const FORMAT = "bimja-studio-scene";
function sceneState() { return { format: FORMAT, version: 1, files: runtime.models.map((m) => ({ name: m.name, batch: m.manifest.batch })), camera: currentView(), sun: state.sun, light: state.light, materials: state.materials, views: state.views, walks: state.walks.map(({ name, keys }) => ({ name, keys })), queue: state.queue }; }
export function useScene(s) {
  if (s.format !== FORMAT) throw new Error("not a studio scene"); Object.assign(state.sun, s.sun || {}); state.materials = { auto: true, rules: [], hide: [], ...(s.materials || {}) }; state.views = s.views || []; state.walks = s.walks || []; state.queue = s.queue || []; walkSel = state.walks.length - 1;
  $("autoMat").checked = state.materials.auto; $("time").value = state.sun.hour; $("day").value = state.sun.day; $("lat").value = state.sun.lat; $("north").value = state.sun.north;
  setLight(s.light || {}); listRules(); listWalks(); listQueue(); listViews(); if (s.camera) aim(s.camera); applyMaterials();
}
const localKey = () => runtime.models.length ? `bimja-studio:${runtime.models.map((m) => m.manifest.batch?.set || m.name).sort().join("|")}` : null;
let saveTimer = null; function saveLocal() { const k = localKey(); if (!k) return; clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(k, JSON.stringify(sceneState())); } catch {} }, 400); }
document.addEventListener("bimja:views", saveLocal);
document.addEventListener("bimja:opened", () => { const k = localKey(); let s = null; try { s = JSON.parse(localStorage.getItem(k)); } catch {} if (s) { useScene(s); info("Restored this model's last studio settings."); } else { setLight({}); applyMaterials(); } listScenes(); });
$("sceneSave").onclick = run(async () => { const name = $("sceneName").value.trim(); if (!name) { info("Name the scene first."); return; } await api(`/render-studio/scenes/${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sceneState()) }); info(`Scene "${name}" saved on this PC.`); listScenes(); });
async function listScenes() { try { const r = await (await api("/render-studio/scenes")).json(); const box = $("scenes"); box.textContent = "";
  for (const s of r.scenes) { const d = document.createElement("div"); d.className = "item"; d.innerHTML = `<span class="grow">${esc(s.name)}</span><small>${new Date(s.modified).toLocaleString()}</small>`; d.onclick = run(async () => { useScene(await (await api(`/render-studio/scenes/${encodeURIComponent(s.name)}`)).json()); $("sceneName").value = s.name; }); box.append(d); } } catch {} }
listRules(); listWalks(); listQueue(); listScenes();
window.bimjaRender = { renderStill, renderVideo, cameraAtTime, applyMaterials, setLight, useScene, sceneState, state };

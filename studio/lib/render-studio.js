// The local rendering studio (render.html): opens .bimja files and renders them in the browser on this PC.
// Everything here works without AI and without internet (three.js comes from this PC's node_modules when installed).
// Streaming and the no-empty-areas rule live in bimja-runtime.js; the format in docs/BIMJA-FORMAT.md; how to use it in docs/RENDER-STUDIO.md.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Sky } from "three/addons/objects/Sky.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { BimjaRuntime, fileSource, urlSource } from "./bimja-runtime.js";
import { viewpointCamera } from "./bimja-decode.js";
import { sunDirection } from "./bimja-plan.js";

const $ = (id) => document.getElementById(id); const info = (t) => { $("info").textContent = t || ""; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y); const fromThree = (v) => [v.x, -v.z, v.y];

// ---------------------------------------------------------------- the PC agent (same origin when served by bimja-render serve)
const stored = (() => { try { return JSON.parse(localStorage.getItem("bimja-render:agent")); } catch { return null; } })();
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
// base: the folder the page is served from, so the studio also works mounted under a path in another app (src/bimja-host-routes.js)
const pageBase = new URL(".", location.href).href.replace(/\/$/, "");
const agent = hashToken ? { base: pageBase, token: hashToken } : stored?.base === pageBase ? stored : { base: pageBase, token: "" }; // no token: a host app that checks access itself
if (hashToken) { try { localStorage.setItem("bimja-render:agent", JSON.stringify(agent)); } catch {} history.replaceState(null, "", location.pathname + location.search); }
export const api = async (path, init = {}) => {
  const r = await fetch(`${agent.base}/api${path}`, { ...init, headers: { ...(agent.token ? { Authorization: `Bearer ${agent.token}` } : {}), ...(init.headers || {}) } });
  if (r.status === 401) throw new Error("not connected to BIMja Render on this PC: run `bimja-render studio` and open the link it prints (the token is in it)"); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`); return r; };

// ---------------------------------------------------------------- renderer, sky, sun, post
const canvas = $("view"); const view = canvas.parentElement;
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
export const scene = new THREE.Scene(); export const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 20000); camera.position.set(60, 40, 60);
export const sky = new Sky(); sky.scale.setScalar(50000); scene.add(sky); const U = sky.material.uniforms; U.turbidity.value = 4; U.rayleigh.value = 1.2; U.mieCoefficient.value = 0.004; U.mieDirectionalG.value = 0.8;
export const sun = new THREE.DirectionalLight(0xfff1de, 3); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.04; scene.add(sun, sun.target);
export const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b6450, 0.55); scene.add(hemi);
const pmrem = new THREE.PMREMGenerator(renderer); let envRT = null;
export const controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.dampingFactor = 0.08;
export const ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96), new THREE.MeshStandardMaterial({ color: 0x6f7a5c, roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.name = "ground"; scene.add(ground);
export const composer = new EffectComposer(renderer);
const scenePass = new RenderPass(scene, camera); composer.addPass(scenePass);
export const gtao = new GTAOPass(scene, camera, 1, 1); gtao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.5, thickness: 1.2, scale: 1 }); composer.addPass(gtao);
export const smaa = new SMAAPass(); composer.addPass(smaa); composer.addPass(new OutputPass());
let needFrame = true; export const dirty = () => { needFrame = true; };

export const state = { modelBox: new THREE.Box3(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 30, 50)), groundZ: 0, sun: { hour: 10.5, day: 172, lat: 28.6, north: 0 }, views: [], light: { sunPow: 1, fill: 1 } };
export const agentInfo = () => agent;
export function setSun(o = {}) {
  Object.assign(state.sun, o); const s = sunDirection(state.sun); const d = toThree(s.dir).normalize();
  U.sunPosition.value.copy(d); sun.intensity = (s.elevation > 0 ? 0.6 + 2.8 * Math.sin(THREE.MathUtils.degToRad(Math.max(2, s.elevation))) : 0.05) * (state.light.sunPow ?? 1); hemi.intensity = (s.elevation > 0 ? 0.55 : 0.12) * (state.light.fill ?? 1);
  sun.color.setHSL(0.09, 0.9, 0.6 + 0.3 * Math.sin(THREE.MathUtils.degToRad(Math.max(0, s.elevation)))); state.sunDir = d; fitShadow();
  if (envRT) envRT.dispose(); const es = new THREE.Scene(); const s2 = new Sky(); s2.scale.setScalar(1000); for (const k of Object.keys(U)) s2.material.uniforms[k].value = U[k].value; es.add(s2);
  envRT = pmrem.fromScene(es, 0.02); scene.environment = envRT.texture; scene.environmentIntensity = 0.6 * (state.light.fill ?? 1);
  $("timeOut").textContent = `${String(Math.floor(state.sun.hour)).padStart(2, "0")}:${String(Math.round((state.sun.hour % 1) * 60)).padStart(2, "0")}`;
  $("dateOut").textContent = new Date(2026, 0, state.sun.day).toLocaleDateString(undefined, { day: "numeric", month: "short" }); dirty();
}
/** Shadows cover the area the camera looks at (sharper than covering the whole site), up to the model's size. */
export function fitShadow() {
  if (!state.sunDir) return; const size = state.modelBox.getSize(new THREE.Vector3()).length(); const dist = camera.position.distanceTo(controls.target);
  const r = THREE.MathUtils.clamp(dist * 1.2, 20, Math.max(40, size * 0.6)); const c = controls.target.clone();
  sun.position.copy(c).addScaledVector(state.sunDir, r * 3); sun.target.position.copy(c); const sc = sun.shadow.camera; sc.left = sc.bottom = -r; sc.right = sc.top = r; sc.near = 0.5; sc.far = r * 6; sc.updateProjectionMatrix();
}
export function setQuality(q) { gtao.enabled = q === "high"; smaa.enabled = q !== "fast"; renderer.shadowMap.enabled = q !== "fast"; sun.castShadow = q !== "fast"; renderer.setPixelRatio(q === "fast" ? 1 : Math.min(devicePixelRatio, 1.5)); resize(); scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); }
export function resize() { const w = view.clientWidth || 800, h = view.clientHeight || 600; renderer.setSize(w, h, false); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty(); }
new ResizeObserver(resize).observe(view);

// ---------------------------------------------------------------- materials: the file's own, and the studio's rules (render-materials.js adds the library)
const fileMats = new Map();
/** Hook for the material library: returns a THREE.Material for a material id above the file's own, or null. */
export const materialHooks = { library: null };
function materialFor(model, id) {
  if (id >= 1_000_000 && materialHooks.library) { const m = materialHooks.library(id); if (m) return m; }
  const key = `${model.id}:${id}`; let m = fileMats.get(key); if (m) return m; const src = model.manifest.materials[id] || { color: "#bfbfbf", opacity: 1 };
  const glass = src.opacity < 0.95; m = new THREE.MeshStandardMaterial({ color: new THREE.Color(src.color).convertSRGBToLinear(), roughness: glass ? 0.08 : src.roughness ?? 0.8, metalness: src.metalness ?? 0,
    transparent: glass, opacity: glass ? Math.max(0.15, src.opacity) : 1, depthWrite: !glass, side: THREE.DoubleSide, envMapIntensity: glass ? 1.4 : 1 });
  m.name = src.name; fileMats.set(key, m); return m;
}

// ---------------------------------------------------------------- the runtime
export const runtime = new BimjaRuntime({ scene, camera, materialFor, onChange: dirty, budget: 15_000_000 });

export async function openSources(sources, { replace = true } = {}) {
  if (replace) { runtime.clear(); fileMats.clear(); }
  const t0 = performance.now(); info(`Opening ${sources.length} file${sources.length > 1 ? "s" : ""}...`);
  for (const s of sources) { try { await runtime.add(s); } catch (e) { info(`${s.name}: ${e.message}`); throw e; } }
  state.modelBox = runtime.box(); frameAll(); placeGround(); setSun(); listModels(); listViews();
  const m = runtime.models[0]?.manifest; $("title").textContent = runtime.models.length > 1 ? `${runtime.models.length} batches: ${runtime.models.map((x) => x.manifest.batch?.name || x.name).join(", ")}` : m?.document?.title || runtime.models[0]?.name || "";
  info(`Opened in ${((performance.now() - t0) / 1000).toFixed(1)} s: the overview is on screen; detail fills in where you look.`);
  document.dispatchEvent(new CustomEvent("bimja:opened"));
}
function placeGround() { const b = state.modelBox, c = b.getCenter(new THREE.Vector3()), r = Math.max(200, b.getSize(new THREE.Vector3()).length() * 4); ground.scale.setScalar(r); ground.position.set(c.x, b.min.y - 0.03, c.z); state.groundZ = b.min.y; }
export function frameAll() { const b = state.modelBox, c = b.getCenter(new THREE.Vector3()), r = b.getSize(new THREE.Vector3()).length() / 2 || 20;
  controls.target.copy(c); camera.position.copy(c).add(new THREE.Vector3(r * 0.9, r * 0.6, r * 0.9)); camera.near = Math.max(0.05, r / 5000); camera.far = r * 80; camera.updateProjectionMatrix(); fitShadow(); runtime.plan(true); dirty(); }
/** Point the camera: { position, target, fov } in the model frame (metres, z up). */
export function aim(v) { camera.position.copy(toThree(v.position)); controls.target.copy(toThree(v.target)); camera.lookAt(controls.target); camera.fov = v.fov || 50; camera.updateProjectionMatrix(); fitShadow(); runtime.plan(true); dirty(); }
export function currentView() { const dir = camera.getWorldDirection(new THREE.Vector3()); return { position: fromThree(camera.position), target: fromThree(mode === "orbit" ? controls.target : camera.position.clone().addScaledVector(dir, 10)), fov: camera.fov }; }

function listModels() {
  const box = $("models"); box.textContent = "";
  for (const m of runtime.models) { const st = m.manifest.stats; const row = document.createElement("label"); row.className = "item";
    row.innerHTML = `<input type="checkbox" checked><span class="grow" title="${esc(m.name)}">${esc(m.manifest.batch?.name || m.name)}</span><small>${(st.triangles_placed / 1e6).toFixed(1)}M tri</small>`;
    row.querySelector("input").onchange = (e) => { m.group.visible = e.target.checked; dirty(); }; box.append(row); }
}
export function listViews() {
  const box = $("viewpoints"); box.textContent = ""; const seen = new Set();
  const add = (name, v, saved) => { const b = document.createElement("div"); b.className = "item"; b.innerHTML = `<span class="grow">${esc(name)}</span>${saved ? "<small>saved</small>" : ""}`; b.onclick = () => aim(v); box.append(b); };
  for (const v of state.views) add(v.name, v, true);
  for (const m of runtime.models) for (const vp of m.manifest.viewpoints || []) { const k = `${(vp.path || []).join("/")}/${vp.name}`; if (seen.has(k)) continue; seen.add(k); add(vp.name, viewpointCamera(vp)); }
}

// ---------------------------------------------------------------- navigation: orbit, fly, walk
const keys = new Set(); export let mode = "orbit"; let yaw = 0, pitch = 0, dragging = false, last = null, playing = null;
addEventListener("keydown", (e) => { if (e.target.closest("input, select, textarea, dialog")) return; keys.add(e.code); if (mode !== "orbit" && /^(Key[WASDQE]|Shift)/.test(e.code)) e.preventDefault(); });
addEventListener("keyup", (e) => keys.delete(e.code));
export function setMode(m) { mode = m; controls.enabled = m === "orbit"; const e = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ"); yaw = e.y; pitch = e.x;
  if (m === "walk") camera.position.y = Math.max(camera.position.y, state.groundZ + 1.65);
  if (m === "orbit") controls.target.copy(camera.position).addScaledVector(camera.getWorldDirection(new THREE.Vector3()), 10); $("mode").value = m; dirty(); }
canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; if (mode === "orbit") return; dragging = true; last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", (e) => { if (!dragging) return; yaw -= (e.clientX - last[0]) * 0.0035; pitch = THREE.MathUtils.clamp(pitch - (e.clientY - last[1]) * 0.0035, -1.45, 1.45); last = [e.clientX, e.clientY]; camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")); dirty(); });
canvas.addEventListener("pointerup", (e) => { dragging = false; if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) pickAt(e); down = null; });
let down = null;
function stepMove(dt) {
  if (mode === "orbit" || !keys.size) return false; const size = state.modelBox.getSize(new THREE.Vector3()).length();
  const speed = (mode === "walk" ? 1.6 : Math.max(4, size / 15)) * (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 4 : 1);
  const fwd = camera.getWorldDirection(new THREE.Vector3()); if (mode === "walk") { fwd.y = 0; fwd.normalize(); } const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
  const v = new THREE.Vector3(); if (keys.has("KeyW")) v.add(fwd); if (keys.has("KeyS")) v.sub(fwd); if (keys.has("KeyD")) v.add(right); if (keys.has("KeyA")) v.sub(right); if (keys.has("KeyE")) v.y += 1; if (keys.has("KeyQ")) v.y -= 1;
  if (!v.lengthSq()) return false; camera.position.addScaledVector(v.normalize(), speed * dt); return true;
}
/** Hook for camera animation (render-cameras.js): called each frame with the time; returns true while it moves the camera. */
export const frameHooks = [];

// ---------------------------------------------------------------- picking and properties
export const selection = { model: null, element: null };
async function pickAt(e) {
  const r = canvas.getBoundingClientRect(); const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = runtime.pick(ray); if (!hit) return; selection.model = hit.model; selection.element = hit.element;
  const el = (await runtime.elements(hit.model))[hit.element]; const props = (await runtime.properties(hit.model))[hit.element];
  const row = (k, v) => (v == null || v === "" || (Array.isArray(v) && !v.length) ? "" : `<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join(" / ") : v)}</dd>`);
  let html = `<dl class="props">${row("Name", el.name)}${row("Class", el.class)}${row("Category", el.category)}${row("Type", el.type)}${row("Layer", el.layer)}${row("Material", el.material)}${row("Source", el.source)}${row("Tree", el.path)}${row("Id", el.id)}${row("Batch", hit.model.manifest.batch?.name)}</dl>`;
  if (props) for (const [cat, p] of Object.entries(props)) html += `<details class="props"><summary>${esc(cat)}</summary><dl>${Object.entries(p || {}).map(([k, v]) => row(k, typeof v === "object" ? JSON.stringify(v) : v)).join("")}</dl></details>`;
  $("props").innerHTML = html; document.dispatchEvent(new CustomEvent("bimja:selected", { detail: { model: hit.model, element: hit.element, record: el } }));
}

// ---------------------------------------------------------------- library (files on this PC) and opening
async function showLibrary() {
  const dlg = $("library"); const list = $("libList"); list.innerHTML = "<p class='hint'>Looking...</p>"; dlg.showModal();
  try { const r = await (await api("/bimja")).json(); $("libRoots").textContent = `Searched: ${r.roots.join(" · ")}`;
    list.textContent = ""; if (!r.files.length) list.innerHTML = "<p class='hint'>No .bimja files yet. Export from Navisworks (BIMja: Export .bimja), or run <code>bimja-render bimja compile</code> on an export folder or GLB files.</p>";
    let folder = null; for (const f of r.files) { if (f.folder !== folder) { folder = f.folder; const h = document.createElement("small"); h.textContent = `${f.root} / ${folder}`; list.append(h); }
      const row = document.createElement("label"); row.className = "item"; row.innerHTML = `<input type="checkbox" value="${esc(f.id)}" data-name="${esc(f.name)}" data-size="${f.size}"><span class="grow">${esc(f.name)}</span><small>${(f.size / 1e6).toFixed(1)} MB</small>`; list.append(row); } }
  catch (e) { list.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}
export const librarySource = (id, name, size) => urlSource(name, `${agent.base}/api/bimja/file/${id}`, size, agent.token ? { Authorization: `Bearer ${agent.token}` } : {});
$("libraryBtn").onclick = showLibrary; $("libClose").onclick = () => $("library").close();
$("libOpen").onclick = async () => { const picked = [...$("libList").querySelectorAll("input:checked")]; $("library").close(); if (picked.length) await openSources(picked.map((i) => librarySource(i.value, i.dataset.name, Number(i.dataset.size)))); };
$("open").onchange = async (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) await openSources(files.map(fileSource)); };
$("mode").onchange = (e) => setMode(e.target.value);
$("frameAll").onclick = frameAll;
$("saveView").onclick = () => { const name = (prompt("Name for this view", `View ${state.views.length + 1}`) || "").trim(); if (!name) return; state.views.push({ name, ...currentView() }); listViews(); document.dispatchEvent(new CustomEvent("bimja:views")); };
for (const [id, key] of [["time", "hour"], ["day", "day"]]) $(id).oninput = (e) => setSun({ [key]: Number(e.target.value) });
$("lat").onchange = (e) => setSun({ lat: Number(e.target.value) }); $("north").onchange = (e) => setSun({ north: Number(e.target.value) });
$("quality").onchange = (e) => setQuality(e.target.value);
$("budget").oninput = (e) => { runtime.budget = Number(e.target.value) * 1e6; $("budgetOut").textContent = `${e.target.value}M`; runtime.plan(true); }; $("budgetOut").textContent = "15M";

// ---------------------------------------------------------------- the loop: draw only when something changed, keep streaming while the camera moves
let lastT = performance.now(), lastCam = new THREE.Matrix4();
function loop(now) {
  requestAnimationFrame(loop); const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  let moved = stepMove(dt); for (const h of frameHooks) moved = h(now, dt) || moved; if (controls.enabled) moved = controls.update() || moved;
  if (!camera.matrixWorld.equals(lastCam)) { lastCam.copy(camera.matrixWorld); moved = true; }
  if (moved) { fitShadow(); runtime.plan(); needFrame = true; }
  if (runtime.loading) runtime.plan();
  if (!needFrame) return; needFrame = false; composer.render();
  const s = runtime.stats; $("hud").textContent = runtime.models.length ? `cells   ${s.detail} of ${s.cells} in detail${s.loading ? `, ${s.loading} loading` : ""}\ndetail  ${(s.triangles / 1e6).toFixed(1)}M triangles\noverview ${(s.overview / 1e6).toFixed(2)}M triangles\nmodels  ${runtime.models.length}${s.errors ? `\nerrors  ${s.errors}` : ""}` : "no model";
}
setSun(); resize(); requestAnimationFrame(loop);

// Scripted use (the browser smoke test in CI, and the plugin): open files and wait for detail.
window.bimjaStudio = { runtime, sun, hemi, controls, frameHooks, materialHooks, selection, openSources, librarySource, aim, frameAll, setSun, setMode, currentView, state, renderer, scene, camera, composer, dirty, api, THREE };
const auto = new URLSearchParams(location.search).get("open"); // ?open=<library id>,<library id>: open these from the Library at start
if (auto) (async () => { const r = await (await api("/bimja")).json(); const want = auto.split(","); const files = r.files.filter((f) => want.includes(f.id) || want.includes(f.name)); if (files.length) await openSources(files.map((f) => librarySource(f.id, f.name, f.size))); })().catch((e) => info(e.message));

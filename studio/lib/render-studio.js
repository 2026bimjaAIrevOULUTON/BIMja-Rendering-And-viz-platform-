// The local rendering studio (render.html): opens .bimja files and renders them in the browser on this PC.
// Everything here works without AI and without internet (three.js comes from this PC's node_modules when installed).
// This file: the renderer and its light, the display styles, opening and adding models, navigation, picking and the selection.
// Streaming and the no-empty-areas rule live in bimja-runtime.js; the model tree in render-tree.js; the material editor,
// Photo and Video in render-panels.js; the styles in display-styles.js and render-modes.js; the format in docs/BIMJA-FORMAT.md;
// how to use it in docs/RENDER-STUDIO.md.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Sky } from "three/addons/objects/Sky.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { BimjaRuntime, fileSource, urlSource } from "./bimja-runtime.js";
import { viewpointCamera } from "./bimja-decode.js";
import { sunDirection } from "./bimja-plan.js";
import { fileMaterial, forgetFileMaterials, eachMaterial } from "./render-materials.js";
import { EdgePass, Accumulator, createStyleMaterials } from "./render-modes.js";
import { STYLES, STYLE_ORDER, TONES, AMBIENT, normalizeDisplay, outlineOn, refineSamples, pixelShift, sunDisc } from "./display-styles.js";
import { fileMaterialName } from "./material-resolve.js";

const $ = (id) => document.getElementById(id); export const info = (t) => { $("info").textContent = t || ""; };
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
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
// A plain depth buffer with the near and far planes fitted to the model every frame (fitDepth): the graphics card can then
// skip hidden surfaces before shading them, which a logarithmic depth buffer prevents. On a heavy model that is most of the frame.
const canvas = $("view"); const view = canvas.parentElement;
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: true });
const basePixelRatio = () => (quality === "fast" ? 1 : Math.min(devicePixelRatio, 1.5));
renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; // soft-edged in this three.js (PCFSoftShadowMap is now the same thing)
export const scene = new THREE.Scene(); export const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 20000); camera.position.set(60, 40, 60);
export const sky = new Sky(); sky.scale.setScalar(50000); scene.add(sky);
// the sky as the eye sees it: the physical sky is far brighter than a sunlit wall, so drawn as it is it burns out to white.
// The picture's sky is drawn at a share of its strength (the light it gives the model, the environment map below, is unchanged).
sky.material.fragmentShader = sky.material.fragmentShader.replace("gl_FragColor = vec4( texColor, 1.0 );", "gl_FragColor = vec4( texColor * 0.42, 1.0 );"); const U = sky.material.uniforms; U.turbidity.value = 4; U.rayleigh.value = 1.2; U.mieCoefficient.value = 0.004; U.mieDirectionalG.value = 0.8;
export const sun = new THREE.DirectionalLight(0xfff1de, 3); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.04; scene.add(sun, sun.target);
sun.shadow.autoUpdate = false; // the shadow map is drawn again only when the sun, the model or the area in view changes, not every frame
export const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b6450, 0.55); scene.add(hemi);
const pmrem = new THREE.PMREMGenerator(renderer); let envRT = null;
export const controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.dampingFactor = 0.08;
export const ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96), new THREE.MeshStandardMaterial({ color: 0x6f7a5c, roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.name = "ground"; scene.add(ground);
export const composer = new EffectComposer(renderer);
const scenePass = new RenderPass(scene, camera); composer.addPass(scenePass);
export const gtao = new GTAOPass(scene, camera, 1, 1); gtao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.5, thickness: 1.2, scale: 1 }); composer.addPass(gtao);
export const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.25, 0.4, 0.92); bloom.enabled = false; composer.addPass(bloom); // glow on bright areas (Light and sky)
const styleMats = createStyleMaterials(); // what the White model, Hidden line and X-ray styles draw with
const edge = new EdgePass(scene, camera, { hide: hideForOutlines }); edge.enabled = false; composer.addPass(edge); // outlines (Hidden line, Illustration, X-ray, or switched on in Display)
export const smaa = new SMAAPass(); composer.addPass(smaa); composer.addPass(new OutputPass());
let needFrame = true, shadowStale = true; export const dirty = () => { needFrame = true; }; export const shadowDirty = () => { shadowStale = true; needFrame = true; };

export const state = { modelBox: new THREE.Box3(new THREE.Vector3(-50, 0, -50), new THREE.Vector3(50, 30, 50)), groundZ: 0, sun: { hour: 10.5, day: 172, lat: 28.6, north: 0 }, views: [], light: { sunPow: 1, fill: 1 }, display: normalizeDisplay(null) };
export const agentInfo = () => agent;
export function setSun(o = {}) {
  Object.assign(state.sun, o); const s = sunDirection(state.sun); const d = toThree(s.dir).normalize();
  U.sunPosition.value.copy(d); sun.intensity = (s.elevation > 0 ? 0.5 + 2.1 * Math.sin(THREE.MathUtils.degToRad(Math.max(2, s.elevation))) : 0.05) * (state.light.sunPow ?? 1); state.sunUp = s.elevation > 0; // sunlit light walls keep their shading instead of burning out to white
  sun.color.setHSL(0.09, 0.9, 0.6 + 0.3 * Math.sin(THREE.MathUtils.degToRad(Math.max(0, s.elevation)))); state.sunDir = d; fitShadow(true);
  if (envRT) envRT.dispose(); const es = new THREE.Scene(); const s2 = new Sky(); s2.scale.setScalar(1000); for (const k of Object.keys(U)) s2.material.uniforms[k].value = U[k].value; es.add(s2);
  envRT = pmrem.fromScene(es, 0.02); scene.environment = envRT.texture; fillLight();
  $("timeOut").textContent = `${String(Math.floor(state.sun.hour)).padStart(2, "0")}:${String(Math.round((state.sun.hour % 1) * 60)).padStart(2, "0")}`;
  $("dateOut").textContent = new Date(2026, 0, state.sun.day).toLocaleDateString(undefined, { day: "numeric", month: "short" }); dirty();
}
/** The light that fills the shade: from the sky and from an even light above and below, as the display style has it, times the Fill light setting. */
function fillLight() { const A = STYLES[state.display.style].ambient || AMBIENT, fill = state.light.fill ?? 1; hemi.intensity = (state.sunUp === false ? 0.3 : 1) * A.hemi * fill; hemi.color.set(A.sky); hemi.groundColor.set(A.ground); scene.environmentIntensity = A.env * fill; }
/**
 * Shadows cover the area the camera looks at (sharper than covering the whole site), up to the model's size. The covered
 * area moves only when the view has left it or zoomed well in or out (or force), so orbiting does not redraw the shadow map.
 */
const shadowAt = { c: new THREE.Vector3(Infinity, 0, 0), r: 0 };
export function fitShadow(force = false) {
  if (!state.sunDir) return; const size = state.modelBox.getSize(new THREE.Vector3()).length(); const dist = camera.position.distanceTo(controls.target);
  const want = THREE.MathUtils.clamp(dist * 1.2, 20, Math.max(40, size * 0.6)); const c = controls.target;
  if (!force && shadowAt.r && c.distanceTo(shadowAt.c) < shadowAt.r * 0.3 && want < shadowAt.r * 1.05 && want > shadowAt.r * 0.4) return;
  const r = force ? want : Math.min(want * 1.25, Math.max(40, size * 0.6)); shadowAt.c.copy(c); shadowAt.r = r;
  sun.position.copy(c).addScaledVector(state.sunDir, r * 3); sun.target.position.copy(c); const sc = sun.shadow.camera; sc.left = sc.bottom = -r; sc.right = sc.top = r; sc.near = 0.5; sc.far = r * 6; sc.updateProjectionMatrix(); shadowDirty();
}
/**
 * Where the sun's light comes from for picture k of a set that is averaged: a point on the sun's disc, softDeg degrees in
 * radius. Averaged, the shadows get the soft edge a real sun gives: sharp where a thing touches the ground, softer further
 * from it. k = 0 (or softDeg = 0) is the middle of the disc: the plain sun.
 */
const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _sd = new THREE.Vector3();
export function aimSun(k = 0, softDeg = 0) {
  if (!state.sunDir || !shadowAt.r) return; const d = _sd.copy(state.sunDir);
  if (k > 0 && softDeg > 0) { const [u, v] = sunDisc(k); const t = Math.tan(THREE.MathUtils.degToRad(softDeg));
    _sa.set(0, 1, 0); if (Math.abs(d.y) > 0.95) _sa.set(1, 0, 0); _sa.cross(d).normalize(); _sb.crossVectors(d, _sa); d.addScaledVector(_sa, u * t).addScaledVector(_sb, v * t).normalize(); }
  sun.position.copy(shadowAt.c).addScaledVector(d, shadowAt.r * 3);
}
/** Near and far planes that just hold the model and the ground from where the camera is: the best depth precision a plain depth buffer gives. */
const _v = new THREE.Vector3();
function fitDepth() {
  const b = state.modelBox, d = b.distanceToPoint(camera.position), size = b.getSize(_v).length() || 100;
  const near = d > 2 ? Math.max(0.1, d * 0.4) : THREE.MathUtils.clamp(size / 4000, 0.08, 0.3); const far = Math.max(d + size * 5, d + 260, near * 200); // the ground reaches four model sizes out
  if (Math.abs(camera.near - near) > near * 0.05 || Math.abs(camera.far - far) > far * 0.05) { camera.near = near; camera.far = far; camera.updateProjectionMatrix(); }
}
let quality = "high";
const aoOn = () => quality === "high" && STYLES[state.display.style].ao; // ambient occlusion: High, in the styles that are lit
export const shadowsOn = () => quality !== "fast" && STYLES[state.display.style].shadows; // the sun casts shadows: not in Fast, and not in a style that draws none (X-ray)
export function setQuality(q) { quality = q; gtao.enabled = aoOn() && !moving; smaa.enabled = q !== "fast"; renderer.shadowMap.enabled = q !== "fast"; sun.castShadow = q !== "fast"; setScale(1, true); scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); shadowDirty(); }
let scale = 1;
function setScale(s, force = false) { if (s === scale && !force) return; scale = s; const pr = basePixelRatio() * s; renderer.setPixelRatio(pr); composer.setPixelRatio(pr); resize(); }
export function resize() { const w = view.clientWidth || 800, h = view.clientHeight || 600; renderer.setSize(w, h, false); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty(); }
new ResizeObserver(resize).observe(view);

// ---------------------------------------------------------------- materials: the model's own (editable: render-materials.js), and the library through materialHooks
const fileMats = new Map();
/** Hook for the material library: returns a THREE.Material for a material id above the file's own, or null. */
export const materialHooks = { library: null };
function materialFor(model, id) {
  if (id >= 1_000_000 && materialHooks.library) { const m = materialHooks.library(id); if (m) return m; }
  const key = `${model.id}:${id}`; let m = fileMats.get(key); if (m) return m; const src = model.manifest.materials[id] || { color: "#bfbfbf", opacity: 1 };
  m = fileMaterial(fileMaterialName(src, id), src, model.manifest.created); fileMats.set(key, m); return m;
}

// ---------------------------------------------------------------- the runtime
export const runtime = new BimjaRuntime({ scene, camera, materialFor, onChange: shadowDirty, budget: 15_000_000 });

// ---------------------------------------------------------------- display styles: Realistic, White model, Hidden line, Illustration, X-ray
// A style changes what the parts are drawn with (their own materials, matte white, flat white, a see-through glow), whether
// outlines are drawn, and the sky, ground and colour look around them. The model, its materials and the light stay as they
// are underneath: going back to Realistic shows them again. state.display is saved with the project.
const TONE_MAP = { agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping, neutral: THREE.NeutralToneMapping };
const backdrop = new THREE.Color(); const haze = new THREE.Fog(0xc9d5e0, 1, 2); let groundReal = ground.material, groundShown = true;
/** The ground the person chose (a material, or null for none). The styles draw it their own way. */
export function setGround(material) { groundShown = !!material; if (material) groundReal = material; applyDisplay(); }
const _hidden = []; const showAgain = () => { for (const x of _hidden) x.visible = true; _hidden.length = 0; };
/** Left out of the outline drawing: the sky, the red selection and glass (so the lines behind a window show through it). Returns the undo. */
function hideForOutlines() {
  const kind = STYLES[state.display.style].materials; const off = (x) => { if (x && x.visible) { x.visible = false; _hidden.push(x); } };
  off(sky); off(runtime.highlightMaterial); if (kind === "real") eachMaterial((m) => { if (m.transparent) off(m); }); else off(styleMats.glassOf(kind));
  return showAgain;
}
/** Draw with the current style, light settings and quality (state.display, state.light). Called after any of them changes. */
export function applyDisplay() {
  const d = state.display, S = STYLES[d.style], L = state.light;
  sky.visible = S.sky; scene.background = S.sky ? null : backdrop.set(S.background); fillLight();
  const gm = groundShown ? styleMats.ground(S.ground, groundReal) : null; ground.visible = !!gm; if (gm) ground.material = gm;
  renderer.toneMapping = S.tone === "user" ? TONE_MAP[d.tone] : S.tone === "neutral" ? THREE.NeutralToneMapping : S.tone === "soft" ? THREE.ReinhardToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = S.tone === "user" || S.tone === "neutral" ? L.exposure ?? 1 : 1;
  const size = state.modelBox.getSize(_v).length() || 200; haze.near = size * 0.6; haze.far = size * 6; scene.fog = L.fog && S.sky ? haze : null;
  bloom.enabled = !!L.bloom && S.tone === "user"; gtao.enabled = aoOn() && !moving;
  edge.enabled = outlineOn(d); edge.setLine({ color: S.line.color, strength: S.line.strength, width: d.line });
  for (const b of $("styleBar").children) b.setAttribute("aria-pressed", String(b.dataset.style === d.style));
  $("outlines").checked = outlineOn(d); $("outlines").disabled = !!S.always; $("lineWidth").value = d.line; $("lineWidthOut").textContent = `${Math.round(d.line)} px`;
  $("shadowSoft").value = d.soft; $("shadowSoftOut").textContent = d.soft ? `${d.soft.toFixed(1)}°` : "sharp"; $("tone").value = d.tone; $("tone").disabled = S.tone !== "user";
  document.body.dataset.style = d.style; shadowDirty();
}
/**
 * Change the display: { style, outlines: { <style>: true | false }, line, soft, tone } (display-styles.js). Only what is
 * given changes; replace: take these as the whole setting (a project being opened; what it does not say is the default).
 */
export function setDisplay(o = {}, { replace = false, quiet = false } = {}) {
  const was = STYLES[state.display.style].materials; const next = normalizeDisplay(replace ? o : { ...state.display, ...o, outlines: { ...state.display.outlines, ...(o?.outlines || {}) } });
  for (const k of Object.keys(state.display)) delete state.display[k]; Object.assign(state.display, next); const kind = STYLES[next.style].materials;
  runtime.style = kind === "real" ? null : (m, overview) => styleMats.drawn(kind, m, overview); if (kind !== was) runtime.restyle();
  applyDisplay(); if (!quiet) document.dispatchEvent(new CustomEvent("bimja:display"));
}
/** After a material changed between solid and glass: the white and line styles draw the two differently. */
export function restyle() { if (runtime.style) runtime.restyle(); }

const sameFile = (a, b) => a.name === b.name && a.size === b.size;
/**
 * Open .bimja sources. replace: close what is open first (Open); otherwise add them to the scene (Add): the models already
 * open, their materials, views and videos stay as they are, and batches of one export line up in place.
 */
export async function openSources(sources, { replace = true } = {}) {
  if (replace) newScene({ quiet: true });
  const fresh = sources.filter((s) => !runtime.models.some((m) => sameFile(m.source, s))); const skipped = sources.length - fresh.length; const had = runtime.models.length;
  const t0 = performance.now(); info(`Opening ${fresh.length} file${fresh.length === 1 ? "" : "s"}...`);
  holdRefine(true); try { for (const s of fresh) { try { await runtime.add(s); } catch (e) { info(`${s.name}: ${e.message}`); listModels(); throw e; } } } finally { holdRefine(false); } // the PC opens the files first; the picture sharpens afterwards
  state.modelBox = runtime.box(); if (!had) frameAll(); else { fitDepth(); runtime.plan(true); } placeGround(); setSun(); listModels(); listViews(); setTitle();
  info(`${had ? "Added" : "Opened"} ${fresh.length} model${fresh.length === 1 ? "" : "s"} in ${((performance.now() - t0) / 1000).toFixed(1)} s${skipped ? ` (${skipped} already open)` : ""}: the whole model is on screen; detail fills in where you look.`);
  document.dispatchEvent(new CustomEvent("bimja:opened", { detail: { added: had > 0 } }));
}
/** Close every model. */
export function newScene({ quiet = false } = {}) { clearSelection(); runtime.clear(); fileMats.clear(); forgetFileMaterials(); listModels(); listViews(); setTitle(); if (!quiet) { info("New scene."); document.dispatchEvent(new CustomEvent("bimja:closed")); } dirty(); }
/** Take one model out of the scene. */
export function removeModel(model) { if (selection.model === model) clearSelection(); runtime.remove(model); for (const k of [...fileMats.keys()]) if (k.startsWith(`${model.id}:`)) fileMats.delete(k);
  if (runtime.models.length) { state.modelBox = runtime.box(); placeGround(); fitShadow(true); } listModels(); listViews(); setTitle(); info(`Removed ${modelName(model)}.`); document.dispatchEvent(new CustomEvent("bimja:opened", { detail: { added: true, removed: true } })); }
export const modelName = (m) => m.manifest.batch?.name || m.manifest.document?.title || m.name.replace(/\.bimja$/i, "");
function setTitle() { const n = runtime.models.length; $("title").textContent = !n ? "No model open" : n === 1 ? runtime.models[0].manifest.document?.title || modelName(runtime.models[0]) : `${n} models: ${runtime.models.map(modelName).join(", ")}`; $("title").title = $("title").textContent; }
function placeGround() { const b = state.modelBox, c = b.getCenter(new THREE.Vector3()), r = Math.max(200, b.getSize(new THREE.Vector3()).length() * 4); ground.scale.setScalar(r); ground.position.set(c.x, b.min.y - 0.03, c.z); state.groundZ = b.min.y; }
export function frameAll() { frameBox(state.modelBox); }
/** Look at a box from above and to the side. */
export function frameBox(b) { const c = b.getCenter(new THREE.Vector3()), r = Math.max(b.getSize(new THREE.Vector3()).length() / 2, 1.5);
  if (mode !== "orbit") setMode("orbit"); controls.target.copy(c); camera.position.copy(c).add(new THREE.Vector3(r * 0.9, r * 0.6, r * 0.9)); fitDepth(); fitShadow(true); runtime.plan(true); dirty(); }
/** Point the camera: { position, target, fov } in the model frame (metres, z up). */
export function aim(v) { camera.position.copy(toThree(v.position)); controls.target.copy(toThree(v.target)); camera.lookAt(controls.target); camera.fov = v.fov || 50; camera.updateProjectionMatrix(); fitDepth(); fitShadow(); runtime.plan(true); dirty(); }
export function currentView() { const dir = camera.getWorldDirection(new THREE.Vector3()); return { position: fromThree(camera.position), target: fromThree(mode === "orbit" ? controls.target : camera.position.clone().addScaledVector(dir, 10)), fov: camera.fov }; }

function listModels() {
  const box = $("models"); box.textContent = "";
  if (!runtime.models.length) { box.innerHTML = "<p class='hint'>Open .bimja files, or add them one by one with the <b>Add</b> button above. Export them from Navisworks with <b>Export BIMja</b>.</p>"; return; }
  for (const m of runtime.models) { const st = m.manifest.stats || {}; const row = document.createElement("div"); row.className = "item model";
    row.innerHTML = `<input type="checkbox" ${m.group.visible ? "checked" : ""} title="Show or hide this model"><span class="grow" title="${esc(m.name)}">${esc(modelName(m))}</span><small>${((st.triangles_placed || 0) / 1e6).toFixed(1)}M tri</small><button class="x" title="Remove this model from the scene">✕</button>`;
    row.querySelector("input").onchange = (e) => { m.group.visible = e.target.checked; runtime.plan(true); shadowDirty(); }; row.querySelector(".x").onclick = () => removeModel(m); box.append(row); }
}
/** Every view there is: the ones saved in the studio, then the models' Navisworks viewpoints. [{ name, folder, saved, view: { position, target, fov } }] */
export function allViews() {
  const out = state.views.map((v, i) => ({ name: v.name, folder: "", saved: true, index: i, view: v })); const seen = new Set();
  for (const m of runtime.models) for (const vp of m.manifest.viewpoints || []) { const folder = (vp.path || []).join(" / "); const k = `${folder}/${vp.name}`; if (seen.has(k)) continue; seen.add(k); out.push({ name: vp.name, folder, saved: false, view: viewpointCamera(vp) }); }
  return out;
}
export const tickedViews = new Set(); // names of views ticked for "Render the ticked views"
export function listViews() {
  const box = $("viewpoints"); box.textContent = ""; const f = $("viewFilter").value.trim().toLowerCase(); let folder = null; const views = allViews();
  if (!views.length) { box.innerHTML = "<p class='hint'>Views saved in Navisworks come with the model. Save your own with the button below.</p>"; return; }
  for (const v of views) { if (f && !`${v.folder} ${v.name}`.toLowerCase().includes(f)) continue;
    if (v.folder !== folder && v.folder) { const h = document.createElement("small"); h.className = "folder"; h.textContent = v.folder; box.append(h); } folder = v.folder;
    const key = `${v.folder}/${v.name}`; const b = document.createElement("div"); b.className = "item";
    b.innerHTML = `<input type="checkbox" ${tickedViews.has(key) ? "checked" : ""} title="Tick to render this view from Photo"><span class="grow" title="${esc(v.name)}">${esc(v.name)}</span>${v.saved ? "<button class='x' title='Delete this saved view'>✕</button>" : ""}`;
    b.querySelector("input").onclick = (e) => { e.stopPropagation(); e.target.checked ? tickedViews.add(key) : tickedViews.delete(key); };
    if (v.saved) b.querySelector(".x").onclick = (e) => { e.stopPropagation(); state.views.splice(v.index, 1); listViews(); document.dispatchEvent(new CustomEvent("bimja:views")); };
    b.onclick = () => aim(v.view); box.append(b); }
}

// ---------------------------------------------------------------- navigation: orbit, fly, walk
const keys = new Set(); export let mode = "orbit"; let yaw = 0, pitch = 0, dragging = false, last = null, down = null;
addEventListener("keydown", (e) => { if (e.target.closest("input, select, textarea, dialog")) return; keys.add(e.code); if (mode !== "orbit" && /^(Key[WASDQE]|Shift)/.test(e.code)) e.preventDefault();
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && /^Digit[1-5]$/.test(e.code)) setDisplay({ style: STYLE_ORDER[Number(e.code.slice(5)) - 1] }); }); // 1 to 5: the display styles
addEventListener("keyup", (e) => keys.delete(e.code)); addEventListener("blur", () => keys.clear());
export function setMode(m) { mode = m; controls.enabled = m === "orbit"; const e = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ"); yaw = e.y; pitch = e.x;
  if (m === "walk") camera.position.y = Math.max(camera.position.y, state.groundZ + 1.65);
  if (m === "orbit") controls.target.copy(camera.position).addScaledVector(camera.getWorldDirection(new THREE.Vector3()), 10);
  for (const b of document.querySelectorAll("[data-nav]")) b.setAttribute("aria-pressed", String(b.dataset.nav === m)); dirty(); }
canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; if (mode === "orbit") return; dragging = true; last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", (e) => { if (!dragging) return; yaw -= (e.clientX - last[0]) * 0.0035; pitch = THREE.MathUtils.clamp(pitch - (e.clientY - last[1]) * 0.0035, -1.45, 1.45); last = [e.clientX, e.clientY]; camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")); dirty(); });
canvas.addEventListener("pointerup", (e) => { dragging = false; if (down && e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) pickAt(e); down = null; });
function stepMove(dt) {
  if (mode === "orbit" || !keys.size) return false; const size = state.modelBox.getSize(new THREE.Vector3()).length();
  const speed = (mode === "walk" ? 1.6 : Math.max(4, size / 15)) * (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 4 : 1);
  const fwd = camera.getWorldDirection(new THREE.Vector3()); if (mode === "walk") { fwd.y = 0; fwd.normalize(); } const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
  const v = new THREE.Vector3(); if (keys.has("KeyW")) v.add(fwd); if (keys.has("KeyS")) v.sub(fwd); if (keys.has("KeyD")) v.add(right); if (keys.has("KeyA")) v.sub(right); if (keys.has("KeyE")) v.y += 1; if (keys.has("KeyQ")) v.y -= 1;
  if (!v.lengthSq()) return false; camera.position.addScaledVector(v.normalize(), speed * dt); return true;
}
/** Hook for camera animation (the Video strip): called each frame with the time; returns true while it moves the camera. */
export const frameHooks = [];

// ---------------------------------------------------------------- picking and the selection (one element, or a branch of the tree)
export const selection = { model: null, element: null, elements: null, label: "" };
/**
 * Select elements of a model: highlighted in the view, shown in the Selected box, and announced to the tree and the material
 * editor (event bimja:selected: { model, element, elements, record, label, from, material, branch }). from: "view" | "tree" | "material".
 * material: the name of the material it is drawn with, when known. branch: the tree branch that was selected ("" = the whole model).
 */
export async function select(model, elements, { label = "", from = "view", material = null, branch = null } = {}) {
  runtime.clearHighlight(); const list = [...elements]; if (!model || !list.length) { clearSelection(); return; }
  Object.assign(selection, { model, element: list[0], elements: list, label }); runtime.setHighlight(model, list);
  const els = await runtime.elements(model); const el = els[list[0]] || {}; let html; if (selection.model !== model || selection.elements !== list) return; // another selection was made meanwhile
  document.dispatchEvent(new CustomEvent("bimja:selected", { detail: { model, element: list[0], elements: list, record: el, label, from, material, branch } }));
  const row = (k, v) => (v == null || v === "" || (Array.isArray(v) && !v.length) ? "" : `<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join(" / ") : v)}</dd>`);
  if (list.length > 1) html = `<dl class="props">${row("Selected", `${list.length.toLocaleString()} elements`)}${row("Branch", label)}${row("Model", modelName(model))}</dl>`;
  else { html = `<dl class="props">${row("Name", el.name)}${row("Class", el.class)}${row("Category", el.category)}${row("Type", el.type)}${row("Layer", el.layer)}${row("Material", el.material)}${row("Source", el.source)}${row("Tree", Array.isArray(el.path) ? [...el.path].reverse() : el.path)}${row("Id", el.id)}${row("Model", modelName(model))}</dl>`;
    $("props").innerHTML = html; const props = (await runtime.properties(model))[list[0]]; if (selection.elements !== list) return;
    if (props) for (const [cat, p] of Object.entries(props)) html += `<details class="props"><summary>${esc(cat)}</summary><dl>${Object.entries(p || {}).map(([k, v]) => row(k, typeof v === "object" ? JSON.stringify(v) : v)).join("")}</dl></details>`; }
  $("props").innerHTML = html;
}
export function clearSelection() { runtime.clearHighlight(); Object.assign(selection, { model: null, element: null, elements: null, label: "" }); $("props").innerHTML = "<p class='hint'>Click an element in the view or in the model tree.</p>"; document.dispatchEvent(new CustomEvent("bimja:selected", { detail: null })); }
async function pickAt(e) {
  const r = canvas.getBoundingClientRect(); const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = runtime.pick(ray); if (!hit) { clearSelection(); return; } await select(hit.model, [hit.element], { from: "view", material: hit.material });
}
/** Look at the selection (the elements' boxes). */
export async function zoomToSelection() { if (!selection.model) return; const b = await runtime.elementsBox(selection.model, selection.elements.slice(0, 20000)); if (b) frameBox(b); }

// ---------------------------------------------------------------- library (files on this PC) and opening
async function showLibrary() {
  const dlg = $("library"); const list = $("libList"); list.innerHTML = "<p class='hint'>Looking...</p>"; dlg.showModal();
  try { const r = await (await api("/bimja")).json(); $("libRoots").textContent = `Searched: ${r.roots.join(" · ")}`;
    list.textContent = ""; if (!r.files.length) list.innerHTML = "<p class='hint'>No .bimja files yet. Export from Navisworks (Export BIMja), or run <code>bimja-render bimja compile</code> on an export folder or GLB files.</p>";
    let folder = null; for (const f of r.files) { if (f.folder !== folder) { folder = f.folder; const h = document.createElement("small"); h.className = "folder"; h.textContent = `${f.root} / ${folder}`; list.append(h); }
      const open = runtime.models.some((m) => m.source.name === f.name && m.source.size === f.size);
      const row = document.createElement("label"); row.className = "item"; row.innerHTML = `<input type="checkbox" value="${esc(f.id)}" data-name="${esc(f.name)}" data-size="${f.size}"><span class="grow">${esc(f.name)}</span><small>${open ? "open · " : ""}${(f.size / 1e6).toFixed(1)} MB</small>`; list.append(row); } }
  catch (e) { list.innerHTML = `<p class="hint">${esc(e.message)}</p>`; }
}
export const librarySource = (id, name, size) => ({ ...urlSource(name, `${agent.base}/api/bimja/file/${id}`, size, agent.token ? { Authorization: `Bearer ${agent.token}` } : {}), library: id });
const run = (f) => async (...a) => { try { await f(...a); } catch (e) { info(e.message); console.warn(e); } };
const fromLibrary = (replace) => run(async () => { const picked = [...$("libList").querySelectorAll("input:checked")]; $("library").close(); if (picked.length) await openSources(picked.map((i) => librarySource(i.value, i.dataset.name, Number(i.dataset.size))), { replace }); });
$("libraryBtn").onclick = showLibrary; $("libClose").onclick = () => $("library").close(); $("libOpen").onclick = fromLibrary(true); $("libAdd").onclick = fromLibrary(false);
$("open").onchange = run(async (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) await openSources(files.map(fileSource), { replace: true }); });
$("add").onchange = run(async (e) => { const files = [...e.target.files]; e.target.value = ""; if (files.length) await openSources(files.map(fileSource), { replace: false }); });
for (const id of ["tbOpen", "tbAdd"]) $(id).addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $(id).querySelector("input").click(); } });
$("tbNew").onclick = () => newScene();
for (const b of document.querySelectorAll("[data-nav]")) b.onclick = () => setMode(b.dataset.nav);
$("frameAll").onclick = frameAll; $("viewFilter").oninput = listViews;
$("saveView").onclick = () => { const name = (prompt("Name for this view", `View ${state.views.length + 1}`) || "").trim(); if (!name) return; state.views.push({ name, ...currentView() }); listViews(); document.dispatchEvent(new CustomEvent("bimja:views")); };
$("quality").onchange = (e) => setQuality(e.target.value);
for (const k of STYLE_ORDER) { const b = document.createElement("button"); b.type = "button"; b.dataset.style = k; b.textContent = STYLES[k].name; b.dataset.tip = `${STYLES[k].tip} Key ${STYLES[k].key}.`; b.setAttribute("aria-pressed", "false"); b.onclick = () => setDisplay({ style: k }); $("styleBar").append(b); }
for (const [k, label] of Object.entries(TONES)) $("tone").append(new Option(label, k));
$("outlines").onchange = (e) => setDisplay({ outlines: { [state.display.style]: e.target.checked } });
$("lineWidth").oninput = (e) => setDisplay({ line: Number(e.target.value) }); $("shadowSoft").oninput = (e) => setDisplay({ soft: Number(e.target.value) }); $("tone").onchange = (e) => setDisplay({ tone: e.target.value });
$("budget").oninput = (e) => { runtime.budget = Number(e.target.value) * 1e6; $("budgetOut").textContent = `${e.target.value}M`; runtime.plan(true); }; $("budgetOut").textContent = "15M";

// ---------------------------------------------------------------- the loop: draw only when something changed, keep streaming while the camera moves
// While the camera moves the studio draws a lighter frame (no ambient occlusion; a smaller picture too when frames take long)
// and holds the shadow map; a moment after it stops, the full picture is drawn once and kept.
// Once the camera rests and nothing is loading, the picture sharpens: it is drawn again and again, each time shifted a little
// inside its pixels and lit from another point of the sun's disc, and the average is shown (render-modes.js, Accumulator).
// Edges come out clean and shadows soft, the way a photo render does it. Any change starts over from the plain picture.
let lastT = performance.now(), lastCam = new THREE.Matrix4(), moving = false, lastMove = 0, lastShadow = 0, frameMs = 16, slow = false;
const accum = new Accumulator(); const refine = { at: 0, ms: 0, stop: false }; const _size = new THREE.Vector2(); let hold = 0;
const REFINE_GIVE_UP_MS = Number(new URLSearchParams(location.search).get("sharpen_ms")) || 450; // a picture slower than this ends the sharpening for this rest (?sharpen_ms= changes it: the browser test draws in software)
/** While a photo or a video is being rendered the view does not sharpen (the renderer is busy at another size). Call with true, then with false. */
export function holdRefine(on) { hold = Math.max(0, hold + (on ? 1 : -1)); accum.reset(); if (!on) dirty(); }
/** Full quality for a render: every effect on, full size, fresh shadows. */
export function prepareFinal() { moving = false; gtao.enabled = aoOn(); if (scale !== 1) setScale(1); aimSun(); sun.shadow.needsUpdate = shadowsOn(); shadowStale = false; }
function refineStep(now) {
  const n = refineSamples(quality); if (!n || moving || hold || refine.stop || accum.count >= n || !runtime.models.length || runtime.loading || runtime.queue.length || document.hidden) return;
  const k = accum.count; if (k > 0) { const gap = now - refine.at; refine.ms = refine.ms ? refine.ms + (gap - refine.ms) * 0.3 : gap; } refine.at = now;
  if (refine.ms > REFINE_GIVE_UP_MS) { refine.stop = true; showHud(); return; } // one picture takes this PC too long: stay with what is on screen, so the studio answers at once
  const soft = shadowsOn() && state.display.soft > 0 && refine.ms < 200; // on a PC where one picture takes long, the shadow map is not drawn again for each
  renderer.getDrawingBufferSize(_size); const [jx, jy] = pixelShift(k); camera.setViewOffset(_size.x, _size.y, jx, jy, _size.x, _size.y);
  if (soft) { aimSun(k, state.display.soft); sun.shadow.needsUpdate = true; }
  composer.renderToScreen = false;
  try { composer.render(); } finally { composer.renderToScreen = true; camera.clearViewOffset(); if (soft) { aimSun(); sun.shadow.needsUpdate = true; } } // the plain sun again for whatever is drawn next
  accum.add(renderer, composer.readBuffer.texture); accum.show(renderer); showHud();
}
function showHud() {
  const s = runtime.stats, n = refineSamples(quality); const sharp = !n || !runtime.models.length ? "" : accum.count >= n ? "\npicture sharp" : refine.stop ? "" : accum.count ? `\nsharpening ${accum.count} of ${n}` : "";
  $("hud").textContent = runtime.models.length ? `cells   ${s.detail} of ${s.cells} in detail${s.loading ? `, ${s.loading} loading` : ""}\ndetail  ${(s.triangles / 1e6).toFixed(1)}M triangles\noverview ${(s.overview / 1e6).toFixed(2)}M triangles\nmodels  ${runtime.models.length}${s.errors ? `\nerrors  ${s.errors}` : ""}${sharp}` : "no model";
}
function loop(now) {
  requestAnimationFrame(loop); const dt = Math.min(0.1, (now - lastT) / 1000); const raw = now - lastT; lastT = now;
  let moved = stepMove(dt); for (const h of frameHooks) moved = h(now, dt) || moved; if (controls.enabled) moved = controls.update() || moved;
  if (!camera.matrixWorld.equals(lastCam)) { lastCam.copy(camera.matrixWorld); moved = true; }
  if (moved) { fitDepth(); fitShadow(); runtime.plan(); needFrame = true; lastMove = now;
    if (!moving) { moving = true; gtao.enabled = false; if (slow) setScale(0.66); }
    else { frameMs += (raw - frameMs) * 0.1; if (!slow && frameMs > 45) { slow = true; setScale(0.66); } else if (slow && frameMs < 20) { slow = false; setScale(1); } } }
  else if (moving && now - lastMove > 240) { moving = false; gtao.enabled = aoOn(); setScale(1); shadowStale = true; needFrame = true; }
  if (runtime.loading) runtime.plan();
  if (!needFrame) { refineStep(now); return; } needFrame = false; accum.reset(); refine.ms = 0; refine.stop = false;
  if (shadowStale && shadowsOn() && (!moving || now - lastShadow > 500)) { sun.shadow.needsUpdate = true; shadowStale = false; lastShadow = now; }
  composer.render(); showHud();
}
setScale(1, true); setSun(); setDisplay({}, { quiet: true }); resize(); requestAnimationFrame(loop);

// Scripted use (the browser smoke test in CI, and the plugin): open files and wait for detail.
window.bimjaStudio = { runtime, sun, hemi, controls, frameHooks, materialHooks, selection, select, clearSelection, openSources, newScene, removeModel, librarySource, aim, frameAll, setSun, setMode, currentView, allViews, state, renderer, scene, camera, composer, dirty, api, THREE,
  setDisplay, setQuality, STYLES, sky, ground, edge, sharpened: () => accum.count };
const auto = new URLSearchParams(location.search).get("open"); // ?open=<library id>,<library id>: open these from the Library at start
if (auto && !new URLSearchParams(location.search).get("project")) (async () => { const r = await (await api("/bimja")).json(); const want = auto.split(","); const files = r.files.filter((f) => want.includes(f.id) || want.includes(f.name)); if (files.length) await openSources(files.map((f) => librarySource(f.id, f.name, f.size))); })().catch((e) => info(e.message));

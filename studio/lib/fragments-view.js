// Real-time viewer for heavy BIM models: That Open Company Fragments (MIT) streams the model in tiles, so a large IFC
// opens and moves smoothly in the browser. On top: a physical sky and sun with shadows, image-based light, ambient
// occlusion and AgX tone mapping (Enscape / Twinmotion-style real-time look), the same presentation dressing the
// Blender engine uses (ground, paving, trees, context massing), orbit / fly / walk navigation, the project's viewpoints
// and walkthroughs, recording (a camera path saved back to the project for a full Blender render, or a video file),
// sketch mode (draw a walkthrough over the floor plan), saving viewpoints and applying materials by clicking elements.
//
// Data comes from the PC agent (`bimja-render serve`, projects under ./projects or BIMJA_PROJECTS) or from files you
// open. Loaded only by fragments.html (three r187). Browser-only, so not covered by `npm test`; see README (Heavy models) and docs/SKETCH-WALKTHROUGHS.md.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Sky } from "three/addons/objects/Sky.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { cameraAt } from "./shots.js";

const $ = (id) => document.getElementById(id); const info = (t) => { $("info").textContent = t; };
// The scene (BIMja, viz.json) is z-up; three and the IFC-made Fragments are y-up: (x, y, z) -> (x, z, -y).
export const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);
export const fromThree = (v) => [v.x, -v.z, v.y].map((n) => Math.round(n * 1000) / 1000);

// ---------------------------------------------------------------- agent (same origin when served by bimja-render serve)
const stored = (() => { try { return JSON.parse(localStorage.getItem("bimja-render:agent")); } catch { return null; } })();
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
const agent = hashToken ? { base: location.origin, token: hashToken } : stored;
if (hashToken) { try { localStorage.setItem("bimja-render:agent", JSON.stringify(agent)); } catch {} history.replaceState(null, "", location.pathname + location.search); }
const api = async (path, init = {}) => { if (!agent) throw new Error("not connected to the BIMja Render agent on this PC: run `bimja-render serve` and open the link it prints");
  const r = await fetch(`${agent.base}/api${path}`, { ...init, headers: { Authorization: `Bearer ${agent.token}`, ...(init.headers || {}) } }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`); return r; };

// ---------------------------------------------------------------- renderer, sky, sun
const canvas = $("view"); const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.localClippingEnabled = true;
const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000); camera.position.set(40, 25, 40);
const sky = new Sky(); sky.scale.setScalar(20000); scene.add(sky);
Object.assign(sky.material.uniforms, {}); sky.material.uniforms.turbidity.value = 4; sky.material.uniforms.rayleigh.value = 1.2; sky.material.uniforms.mieCoefficient.value = 0.004; sky.material.uniforms.mieDirectionalG.value = 0.8;
const sun = new THREE.DirectionalLight(0xfff1de, 3.2); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03; scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x6b6450, 0.6); scene.add(hemi);
const pmrem = new THREE.PMREMGenerator(renderer); let envRT = null;
const controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.dampingFactor = 0.08;

let modelBox = new THREE.Box3(new THREE.Vector3(-20, 0, -20), new THREE.Vector3(20, 20, 20)); let groundY = 0;
function setSun(hour) { // a mid-latitude sun: east in the morning, south (-z in three = north in the model is +y... ) at noon
  const az = THREE.MathUtils.degToRad(90 + (hour - 6) * 15), el = THREE.MathUtils.degToRad(Math.max(2, 62 * Math.sin(((hour - 6) / 13) * Math.PI)));
  // model frame: x east, y north; three: (x, z, -y). Azimuth measured from north towards east.
  const d = toThree([Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)]).normalize();
  sky.material.uniforms.sunPosition.value.copy(d);
  const c = modelBox.getCenter(new THREE.Vector3()); const r = Math.max(30, modelBox.getSize(new THREE.Vector3()).length() * 0.75);
  sun.position.copy(c).addScaledVector(d, r * 2); sun.target.position.copy(c); const sc = sun.shadow.camera; sc.left = sc.bottom = -r; sc.right = sc.top = r; sc.near = 0.5; sc.far = r * 4; sc.updateProjectionMatrix();
  sun.intensity = 1.2 + 2.6 * Math.sin(el); sun.color.setHSL(0.09, 0.9, 0.62 + 0.3 * Math.sin(el));
  if (envRT) envRT.dispose(); const envScene = new THREE.Scene(); const s2 = new Sky(); s2.scale.setScalar(1000); for (const k of Object.keys(sky.material.uniforms)) s2.material.uniforms[k].value = sky.material.uniforms[k].value; envScene.add(s2);
  envRT = pmrem.fromScene(envScene, 0.02); scene.environment = envRT.texture; scene.environmentIntensity = 0.55; dirty();
}

// ---------------------------------------------------------------- post (AO + SMAA), three quality levels
const composer = new EffectComposer(renderer);
// The HUD counts what the model pass draws: renderer.info is reset by every later post pass (the last one draws one quad).
class CountingPass extends RenderPass { render(...a) { super.render(...a); const r = renderer.info.render; this.drawn = { calls: r.calls, triangles: r.triangles }; } }
const scenePass = new CountingPass(scene, camera); scenePass.drawn = { calls: 0, triangles: 0 }; composer.addPass(scenePass);
const gtao = new GTAOPass(scene, camera, 1, 1); gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1.5, scale: 1.2 }); composer.addPass(gtao);
const smaa = new SMAAPass(); composer.addPass(smaa); composer.addPass(new OutputPass());
// Fragments draws far and small elements as simple boxes or leaves them out (its tile LOD). Its own default is the
// lowest detail (graphicsQuality 0), which drops many elements when the whole model is on screen; the look levels set it.
const DETAIL = { high: 1, medium: 0.7, fast: 0.3 }; let detail = DETAIL.high;
function setDetail(q) { detail = DETAIL[q] ?? DETAIL.high; if (!fragments) return; fragments.settings.graphicsQuality = detail; for (const m of models) m.graphicsQuality = detail; refreshTiles(true); }
function setQuality(q) { setDetail(q); gtao.enabled = q === "high"; smaa.enabled = q !== "fast"; renderer.shadowMap.enabled = q !== "fast"; sun.castShadow = q !== "fast"; renderer.setPixelRatio(q === "fast" ? 1 : Math.min(devicePixelRatio, 1.5)); resize(); scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); }

function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty(); }
addEventListener("resize", resize);

// ---------------------------------------------------------------- Fragments
let fragments = null, model = null, models = [], viz = null, projectId = null, loadStarted = 0, loadSeconds = null;
async function frags() {
  if (fragments) return fragments;
  info("Loading the Fragments library...");
  await import("@thatopen/fragments/inline.mjs"); // registers the worker bundled in the library (no worker file to host)
  const FRAGS = await import("@thatopen/fragments/index.mjs");
  fragments = new FRAGS.FragmentsModels(await FRAGS.FragmentsModels.getWorker());
  fragments.settings.graphicsQuality = detail;
  // Fragments streams tiles in the background and keeps refining them after the camera stops. This viewer only draws on
  // change, so every finished tile update has to ask for a frame; without it the screen kept the half-loaded state
  // (parts of the model missing, most of all with the whole model on screen) until the next mouse move.
  fragments.models.list.onItemSet.add(({ value }) => { value.useCamera(camera); value.graphicsQuality = detail; value.onViewUpdated?.add(() => dirty()); scene.add(value.object); refreshTiles(true); });
  return fragments;
}
function refreshTiles(force = false) { return fragments ? fragments.update(force).then(() => dirty(), (e) => console.warn("tiles:", e)) : Promise.resolve(); }
let shadowSweep = 0; function shadowsOn(root) { let n = 0; root.traverse((o) => { if (o.isMesh && !o.userData.bimjaShadow) { o.castShadow = o.receiveShadow = true; o.userData.bimjaShadow = true; n++; } }); return n; }

// A heavy Navisworks model arrives as several Fragments parts (fragments/index.json); every part opens into the same
// scene, and each edit below (hide, doors, materials, picking) runs on all of them.
async function clearModels(F) { for (const m of models) { await F.disposeModel?.(m.modelId); scene.remove(m.object); } models = []; model = null; }
async function addFrag(F, buf, id) { const m = await F.load(buf, { modelId: id.replace(/\W+/g, "-") + "-" + Date.now().toString(36), camera }); models.push(m); model = models[0]; return m; }
async function finishOpen(label, bytes, parts = 1) {
  await fragments.update(true); loadSeconds = (performance.now() - loadStarted) / 1000;
  // the whole model, not only the tiles loaded so far
  const box = new THREE.Box3(); for (const m of models) modelBounds(m, box); if (!box.isEmpty()) { modelBox = box; frame(box); }
  for (const m of models) shadowsOn(m.object); setSun(Number($("sun").value)); await applyHide(); dressing();
  info(`${label}: ${(bytes / 1e6).toFixed(1)} MB${parts > 1 ? ` in ${parts} parts` : ""}, opened in ${loadSeconds.toFixed(1)} s.`);
}
async function openFrag(buf, label) {
  const F = await frags(); loadStarted = performance.now(); info(`Opening ${label}...`);
  await clearModels(F); await addFrag(F, buf, label); await finishOpen(label, buf.byteLength);
}
async function openParts(id, index) {
  const F = await frags(); loadStarted = performance.now(); await clearModels(F); let bytes = 0;
  for (const [i, part] of index.parts.entries()) { info(`Opening ${id}: part ${i + 1} of ${index.parts.length}...`);
    const buf = await (await api(`/projects/${encodeURIComponent(id)}/fragments/${part.file}`)).arrayBuffer(); bytes += buf.byteLength; await addFrag(F, buf, `${id}-${i + 1}`); await F.update(true); dirty(); }
  await finishOpen(id, bytes, index.parts.length);
}
function modelBounds(m, box) { const b = m.box; if (b && !b.isEmpty()) box.union(b); else box.expandByObject(m.object); return box; }
async function eachModel(f) { for (const m of models) if (m.getLocalIdsByGuids) await f(m); }
async function localIds(m, guids) { return (await m.getLocalIdsByGuids(guids)).filter((n) => n !== null); }
async function applyHide() { // design-option duplicates etc. that the project hides (viz.hide.ids are IFC GlobalIds)
  if (!models.length || !viz?.hide?.ids?.length) return;
  try { await eachModel(async (m) => { const ids = await localIds(m, viz.hide.ids); if (ids.length) await m.setVisible(ids, false); }); await fragments.update(true); } catch (e) { console.warn("hide:", e); }
}

function frame(box) { const c = box.getCenter(new THREE.Vector3()); const r = box.getSize(new THREE.Vector3()).length() / 2 || 10;
  controls.target.copy(c); camera.position.copy(c).add(new THREE.Vector3(r, r * 0.6, r)); camera.near = Math.max(0.05, r / 2000); camera.far = r * 60; camera.updateProjectionMatrix(); groundY = box.min.y; dirty(); }
function aim(v) { camera.position.copy(toThree(v.pos)); const t = toThree(v.target); controls.target.copy(t); camera.lookAt(t); camera.fov = v.fov || 50; camera.updateProjectionMatrix(); fragments?.update(true); dirty(); }

// ---------------------------------------------------------------- presentation dressing (same data as the Blender render)
const DRESS = new THREE.Group(); scene.add(DRESS);
function dressing() {
  DRESS.clear(); const d = viz?.dressing || {}; const gz = d.ground_z ?? (fromThree(modelBox.min)[2]);
  const size = Math.max(600, modelBox.getSize(new THREE.Vector3()).length() * 8); groundY = gz;
  const grass = new THREE.MeshStandardMaterial({ color: 0x55703a, roughness: 0.95 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), grass); ground.rotation.x = -Math.PI / 2; ground.position.y = gz - 0.02; ground.receiveShadow = true; DRESS.add(ground);
  const box = (b, mat) => { const [x0, y0, z0, x1, y1, z1] = b; const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, z1 - z0, y1 - y0), mat); m.position.copy(toThree([(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2])); m.castShadow = m.receiveShadow = true; DRESS.add(m); return m; };
  const paving = new THREE.MeshStandardMaterial({ color: 0x9a948c, roughness: 0.85 });
  for (const s of d.surfaces || []) box([s.rect[0], s.rect[1], s.z0 ?? gz - 0.1, s.rect[2], s.rect[3], s.z1 ?? gz], paving);
  const massing = new THREE.MeshStandardMaterial({ color: 0xe9e6df, roughness: 0.8 });
  for (const c of d.context || []) box(c.box, massing);
  const trees = d.proc_trees || []; if (trees.length) {
    const trunkG = new THREE.CylinderGeometry(0.03, 0.045, 0.42, 7).translate(0, 0.21, 0), crownG = new THREE.IcosahedronGeometry(0.3, 2).translate(0, 0.66, 0), coneG = new THREE.ConeGeometry(0.24, 0.75, 10).translate(0, 0.6, 0);
    const bark = new THREE.MeshStandardMaterial({ color: 0x4a3b2c, roughness: 0.9 }), leaf = new THREE.MeshStandardMaterial({ color: 0x3c5a26, roughness: 0.85 }), pine = new THREE.MeshStandardMaterial({ color: 0x26402a, roughness: 0.85 });
    const inst = (geo, mat, list) => { const im = new THREE.InstancedMesh(geo, mat, list.length); const m = new THREE.Matrix4(); list.forEach((t, i) => { const p = toThree([t.at[0], t.at[1], t.at[2] ?? gz]); m.compose(p, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), i * 2.4), new THREE.Vector3(t.h, t.h, t.h)); im.setMatrixAt(i, m); }); im.castShadow = im.receiveShadow = true; DRESS.add(im); };
    inst(trunkG, bark, trees); inst(crownG, leaf, trees.filter((t) => t.kind !== "conifer")); inst(coneG, pine, trees.filter((t) => t.kind === "conifer"));
  }
  dirty();
}

// ---------------------------------------------------------------- navigation: orbit, fly, walk
const keys = new Set(); let mode = "orbit", yaw = 0, pitch = 0, dragging = false, last = null;
addEventListener("keydown", (e) => { if (e.target.closest("input, select")) return; keys.add(e.code); if (e.code === "KeyH") $("help").hidden = !$("help").hidden; if (mode !== "orbit" && /^(Key[WASDQE]|Shift)/.test(e.code)) { e.preventDefault(); walkPath = null; } });
addEventListener("keyup", (e) => keys.delete(e.code));
function setMode(m) { mode = m; controls.enabled = m === "orbit"; const e = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ"); yaw = e.y; pitch = e.x;
  if (m === "walk") camera.position.y = Math.max(camera.position.y, groundY + 1.65);
  if (m === "orbit") { const dir = camera.getWorldDirection(new THREE.Vector3()); controls.target.copy(camera.position).addScaledVector(dir, 10); } dirty(); }
canvas.addEventListener("pointerdown", (e) => { if (mode === "orbit") return; dragging = true; last = [e.clientX, e.clientY]; canvas.setPointerCapture(e.pointerId); walkPath = null; });
canvas.addEventListener("pointermove", (e) => { if (!dragging) return; yaw -= (e.clientX - last[0]) * 0.0035; pitch = THREE.MathUtils.clamp(pitch - (e.clientY - last[1]) * 0.0035, -1.45, 1.45); last = [e.clientX, e.clientY]; camera.quaternion.setFromEuler(new THREE.Euler(pitch, yaw, 0, "YXZ")); dirty(); });
canvas.addEventListener("pointerup", () => { dragging = false; });
function stepMove(dt) {
  if (mode === "orbit" || !keys.size) return false; const size = modelBox.getSize(new THREE.Vector3()).length();
  const speed = (mode === "walk" ? 1.6 : Math.max(4, size / 12)) * (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 3.5 : 1);
  const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); if (mode === "walk") { fwd.y = 0; fwd.normalize(); } const right = new THREE.Vector3().crossVectors(fwd, camera.up).normalize();
  const v = new THREE.Vector3(); if (keys.has("KeyW")) v.add(fwd); if (keys.has("KeyS")) v.sub(fwd); if (keys.has("KeyD")) v.add(right); if (keys.has("KeyA")) v.sub(right);
  if (keys.has("KeyE")) v.y += 1; if (keys.has("KeyQ")) v.y -= 1; if (!v.lengthSq()) return false;
  camera.position.addScaledVector(v.normalize(), speed * dt); return true;
}

// ---------------------------------------------------------------- viewpoints and walkthroughs (the Blender engine's own camera maths)
let walkPath = null; let doorsOut = null; // doors a sketched walk passes through are left out while it plays, as in the render
async function doorsVisible(ids, on) { try { await eachModel(async (m) => { const loc = await localIds(m, ids); if (loc.length) await m.setVisible(loc, on); }); await fragments.update(true); } catch (e) { console.warn("doors:", e); } }
function playPath(name, p) { walkPath = { shot: { kind: "path", duration: p.duration, ease: p.ease || "smooth", keys: p.keys }, start: performance.now() }; info(`Playing ${name} (${p.duration} s): the same camera the Blender render uses.`);
  if (doorsOut) { doorsVisible(doorsOut, true); doorsOut = null; } if (p.open_doors?.length && model?.getLocalIdsByGuids) { doorsOut = p.open_doors; doorsVisible(doorsOut, false); } }
function stepWalk(now) { if (!walkPath) { if (doorsOut) { doorsVisible(doorsOut, true); doorsOut = null; } return false; } const t = (now - walkPath.start) / 1000; const c = cameraAt(walkPath.shot, t); aim(c); if (t >= walkPath.shot.duration) walkPath = null; return true; }
function showViews() {
  const box = $("views"); box.textContent = ""; if (!viz) return;
  const btn = (label, fn) => { const b = document.createElement("button"); b.className = "btn quiet"; b.textContent = label; b.onclick = fn; box.append(b); };
  for (const [n, v] of Object.entries(viz.viewpoints || {})) btn(n, () => { walkPath = null; aim(v); });
  for (const [n, p] of Object.entries(viz.paths || {})) btn(`▶ ${n} (${Math.round(p.duration)} s)`, () => playPath(n, p));
}
function applySection() {
  const b = viz?.section_box; if (!b || !$("cut").checked) { renderer.clippingPlanes = []; dirty(); return; }
  const lo = toThree(b.min), hi = toThree(b.max); const min = lo.clone().min(hi), max = lo.clone().max(hi);
  renderer.clippingPlanes = [[1, 0, 0, -min.x], [-1, 0, 0, max.x], [0, 1, 0, -min.y], [0, -1, 0, max.y], [0, 0, 1, -min.z], [0, 0, -1, max.z]].map(([x, y, z, d]) => new THREE.Plane(new THREE.Vector3(x, y, z), d)); dirty();
}
function useViz(j) { if (j.format !== "bimja-viz") throw new Error("not a viz.json from a BIMja project"); viz = j; showViews(); applySection(); dressing(); applyHide(); }

// ---------------------------------------------------------------- recording: camera path for Blender, or a video
let rec = null;
$("recPath").onclick = async () => {
  if (!rec) { rec = { keys: [], start: performance.now(), lastKey: -1 }; $("recPath").classList.add("rec"); $("recPath").textContent = "Stop and save path"; info("Recording the camera: move through the model, then press Stop."); return; }
  const r = rec; rec = null; $("recPath").classList.remove("rec"); $("recPath").textContent = "Record path"; if (r.keys.length < 2) { info("Too short: move the camera for a few seconds while recording."); return; }
  const duration = Math.round((performance.now() - r.start) / 100) / 10; const name = (prompt("Name for this walkthrough", `Recorded ${new Date().toLocaleTimeString().replace(/[^\d]+/g, "-")}`) || "").trim();
  if (!name) return; const body = { name: name.replace(/[^\w .()-]+/g, "-").slice(0, 60), keys: r.keys, duration, ease: "linear" };
  if (projectId && agent) { try { await api(`/projects/${encodeURIComponent(projectId)}/paths`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      viz = await (await api(`/projects/${encodeURIComponent(projectId)}/viz.json`)).json(); showViews(); info(`Saved "${body.name}" (${duration} s) to the project. Render it with viz_render_jobs or \`bimja-render viz render\`.`); return; } catch (e) { info(`Could not save to the project: ${e.message}. Downloading the path instead.`); } }
  download(new Blob([JSON.stringify(body, null, 1)], { type: "application/json" }), `${body.name}.path.json`);
};
function recordKey(now) { if (!rec) return; const t = (now - rec.start) / 1000; if (t - rec.lastKey < 1) return; rec.lastKey = t;
  const dir = camera.getWorldDirection(new THREE.Vector3()); rec.keys.push({ pos: fromThree(camera.position), target: fromThree(camera.position.clone().addScaledVector(dir, 5)), fov: Math.round(camera.fov) }); }
let media = null;
$("recVideo").onclick = () => {
  if (media) { media.stop(); return; }
  const type = ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm"].find((t) => MediaRecorder.isTypeSupported?.(t)); if (!type) { info("This browser cannot record video."); return; }
  const chunks = []; media = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 16e6 }); media.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  media.onstop = () => { download(new Blob(chunks, { type }), `bimja-realtime-${Date.now()}.${type.includes("mp4") ? "mp4" : "webm"}`); media = null; $("recVideo").classList.remove("rec"); $("recVideo").textContent = "Record video"; };
  media.start(500); $("recVideo").classList.add("rec"); $("recVideo").textContent = "Stop video"; forceFrames = true;
};
$("shot").onclick = () => { composer.render(); canvas.toBlob((b) => download(b, `bimja-realtime-${Date.now()}.png`), "image/png"); };
function download(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }

// ---------------------------------------------------------------- loading: agent projects, files, IFC import
async function listProjects() { if (!agent) return; try { const { projects } = await (await api("/projects")).json(); const sel = $("project");
    for (const p of projects.filter((p) => p.fragments)) { const o = document.createElement("option"); o.value = p.id; o.textContent = `${p.name} (${p.elements} elements)`; sel.append(o); }
    const want = new URLSearchParams(location.search).get("project"); if (want && projects.some((p) => p.id === want)) { sel.value = want; openProject(want); } } catch (e) { info(e.message); } }
async function openProject(id) { projectId = id; sk.summary = null; $("skLevel").textContent = ""; try { const v = await (await api(`/projects/${encodeURIComponent(id)}/viz.json`)).json(); viz = v;
    const parts = await api(`/projects/${encodeURIComponent(id)}/fragments/index.json`).then((r) => r.json()).catch(() => null);
    if (parts?.parts?.length) await openParts(id, parts); else { const buf = await (await api(`/projects/${encodeURIComponent(id)}/model.frag`)).arrayBuffer(); await openFrag(buf, id); } useViz(v); await fillPresets(); await showMaterials(); } catch (e) { info(`Could not open ${id}: ${e.message}`); } }
$("project").onchange = (e) => e.target.value && openProject(e.target.value);
$("frag").onchange = async (e) => { const f = e.target.files[0]; if (!f) return; projectId = null; try { await openFrag(await f.arrayBuffer(), f.name); } catch (err) { info(`Could not open ${f.name}: ${err.message}`); } e.target.value = ""; };
$("viz").onchange = async (e) => { const f = e.target.files[0]; if (!f) return; try { useViz(JSON.parse(await f.text())); info(`${Object.keys(viz.viewpoints || {}).length} viewpoints, ${Object.keys(viz.paths || {}).length} walkthroughs.`); } catch (err) { info(`Could not read ${f.name}: ${err.message}`); } e.target.value = ""; };
// Import a model on this PC: IFC, OpenUSD (.usd .usda .usdc .usdz) or GLB (from Unreal after a Datasmith import, Twinmotion,
// Blender ...). The agent turns it into Fragments (in parts for heavy models) with properties, instancing, viewpoints and
// walkthroughs, and this viewer opens it. USD needs Python with usd-core on the PC (GET /api/usd says). "Add GLB" adds a GLB
// to the open project, so architecture, structure and services exported separately are viewed and rendered together.
const MODEL_EXT = /\.(ifc|usd|usda|usdc|usdz|glb|gltf)$/i, USD_FILE = /\.(usd|usda|usdc|usdz)$/i, GLB_FILE = /\.(glb|gltf)$/i;
async function importModel(f, { add = false } = {}) {
  if (!MODEL_EXT.test(f.name)) return info(`${f.name}: pick an .ifc, .usd, .usda, .usdc, .usdz or .glb file.`);
  if (add && (!projectId || !GLB_FILE.test(f.name))) return info(add && !projectId ? "Open a project made from GLB files first, then add another GLB to it." : `${f.name}: only a .glb can be added to a project.`);
  const base = f.name.replace(MODEL_EXT, ""), id = add ? projectId : base.replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "").slice(0, 60) || "model", usd = USD_FILE.test(f.name), glb = GLB_FILE.test(f.name);
  let tick; try {
    if (usd) { const st = await (await api("/usd")).json(); if (!st.ready) return info(`USD import needs Python with usd-core and numpy on this PC. Run: ${st.install}`); }
    const t = performance.now(), mb = (f.size / 1048576).toFixed(f.size > 1048576 * 10 ? 0 : 1);
    const say = () => info(`${add ? "Adding" : "Importing"} ${f.name} (${mb} MB) on this PC: ${usd ? "reading USD, instancing, " : glb ? "reading GLB, instancing, " : ""}Fragments, walkthroughs... ${Math.round((performance.now() - t) / 1000)} s`); say(); tick = setInterval(say, 1000);
    const res = await api(`/projects/${encodeURIComponent(id)}/import?file=${encodeURIComponent(f.name)}&name=${encodeURIComponent(base)}${add ? "&add=1" : ""}`, { method: "POST", body: f }); const r = await res.json();
    if (!res.ok || r.error) throw new Error(r.error || `HTTP ${res.status}`);
    clearInterval(tick); const u = r.usd, gl = r.gltf, n = (x) => Number(x || 0).toLocaleString();
    info(`${add ? "Added" : "Imported"} in ${((performance.now() - t) / 1000).toFixed(1)} s: ${n(r.elements)} elements, ${n(r.triangles)} triangles${u ? `, ${n(u.instanced)} instanced${u.left_out_small ? `, ${n(u.left_out_small)} small parts left out` : ""}, ${n(u.viewpoints)} USD cameras` : ""}${gl ? `, ${gl.models.length} GLB model(s), ${n(gl.viewpoints)} cameras` : ""}, ${r.paths} walkthroughs.${r.warnings?.length ? ` ${r.warnings.length} warning(s): ${r.warnings[0]}` : ""}`);
    const sel = $("project"); if (sel && ![...sel.options].some((o) => o.value === id)) { const o = document.createElement("option"); o.value = id; o.textContent = `${base} (${r.elements} elements)`; sel.append(o); } if (sel) sel.value = id; await openProject(id);
  } catch (err) { info(`Import failed: ${err.message}`); } finally { clearInterval(tick); }
}
$("ifc").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importModel(f); };
$("addglb").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importModel(f, { add: true }); };
$("mode").onchange = (e) => setMode(e.target.value); $("sun").oninput = (e) => setSun(Number(e.target.value)); $("quality").onchange = (e) => setQuality(e.target.value); $("cut").onchange = applySection;

// ---------------------------------------------------------------- sketch mode: draw a walkthrough over the floor plan
// The plan comes from the agent (GET plan.svg, cut at eye height); the line you draw goes to POST sketch, which traces it
// into a timed camera path (src/sketch.js): the same tracing agents get through viz_sketch_path.
const SVGNS = "http://www.w3.org/2000/svg"; const enc = encodeURIComponent;
const sk = { pts: [], stops: [], traced: null, map: null, layer: null, down: false, summary: null };
async function projectSummary() { if (!sk.summary && projectId) sk.summary = await (await api(`/projects/${enc(projectId)}/summary`)).json(); return sk.summary; }
async function openSketch() {
  if (!projectId || !agent) { info("Sketch mode needs a project on this PC: run `bimja-render serve`, open its link and pick a project."); return; }
  $("sketch").hidden = false; const lv = $("skLevel");
  if (!lv.options.length) { const s = await projectSummary(); for (const l of s.levels || []) { const o = document.createElement("option"); o.value = l.name; o.textContent = `${l.name}${typeof l.z === "number" ? ` (${l.z.toFixed(2)} m)` : ""}`; lv.append(o); }
    if (!lv.options.length) lv.append(new Option("Ground floor", "")); }
  await loadPlan();
}
async function loadPlan() {
  try { const text = await (await api(`/projects/${enc(projectId)}/plan.svg?level=${enc($("skLevel").value)}`)).text();
    const host = $("skPlan"); host.innerHTML = text; const svg = host.querySelector("svg"); const n = (k) => Number(svg.dataset[k]);
    sk.map = { x0: n("x0"), ytop: n("ytop"), s: n("scale"), pad: n("pad"), svg }; sk.layer = document.createElementNS(SVGNS, "g"); svg.append(sk.layer); drawSketch();
  } catch (e) { info(`Could not draw the plan: ${e.message}`); }
}
const toPx = ([x, y]) => [sk.map.pad + (x - sk.map.x0) * sk.map.s, sk.map.pad + (sk.map.ytop - y) * sk.map.s];
function toM(e) { const { svg } = sk.map; const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse());
  return [sk.map.x0 + (q.x - sk.map.pad) / sk.map.s, sk.map.ytop - (q.y - sk.map.pad) / sk.map.s].map((v) => Math.round(v * 100) / 100); }
function el(tag, attrs, parent = sk.layer) { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.append(e); return e; }
function drawSketch() {
  if (!sk.layer) return; sk.layer.textContent = ""; const line = (pts, attrs) => pts.length > 1 && el("polyline", { points: pts.map((p) => toPx(p).join(",")).join(" "), fill: "none", ...attrs });
  line(sk.pts, { stroke: "#111", "stroke-width": 2, "stroke-dasharray": "6 4" });
  if (sk.traced) line(sk.traced, { stroke: "#0a6cff", "stroke-width": 3.5, "stroke-linejoin": "round", opacity: 0.85 });
  for (const s of sk.stops) { const [x, y] = toPx(s.at); el("circle", { cx: x, cy: y, r: 8, fill: "#fff", stroke: "#0a6cff", "stroke-width": 3 }); const t = el("text", { x: x + 11, y: y + 4, fill: "#0a6cff", "font-size": 12 }); t.textContent = `${s.viewpoint || "stop"} ${s.hold} s`; }
  if (sk.pts.length) { const [x, y] = toPx(sk.pts[0]); el("circle", { cx: x, cy: y, r: 5, fill: "#111" }); }
}
$("skPlan").addEventListener("pointerdown", (e) => { if (!sk.map || e.button !== 0) return; const p = toM(e); sk.traced = null;
  if (e.shiftKey) { // a stop: on a viewpoint arrow it is that viewpoint, elsewhere a point on the route
    const near = Object.entries(viz?.viewpoints || {}).map(([n, v]) => ({ n, v, d: Math.hypot(v.pos[0] - p[0], v.pos[1] - p[1]) })).sort((a, b) => a.d - b.d)[0];
    const hold = Number($("skHold").value) || 0; sk.stops.push(near && near.d < 1 ? { viewpoint: near.n, at: near.v.pos.slice(0, 2), hold } : { at: p, hold });
    if (!sk.pts.length || Math.hypot(...sk.pts.at(-1).map((v, i) => v - p[i])) > 0.3) sk.pts.push(p); drawSketch(); return; }
  sk.down = true; $("skPlan").setPointerCapture(e.pointerId); sk.pts.push(p); drawSketch(); });
$("skPlan").addEventListener("pointermove", (e) => { if (!sk.down) return; const p = toM(e); const l = sk.pts.at(-1); if (Math.hypot(p[0] - l[0], p[1] - l[1]) >= 0.5) { sk.pts.push(p); drawSketch(); } });
$("skPlan").addEventListener("pointerup", () => { sk.down = false; });
function sketchBody(save) {
  const speed = Number($("skSpeed").value); const name = ($("skName").value || "Sketched walk").trim().replace(/[^\w .()-]+/g, "-").slice(0, 60);
  return { name, save, mode: $("skMode").value, level: $("skLevel").value || undefined, ...(speed > 0 ? { speed } : {}), points: sk.pts,
    stops: sk.stops.map((s) => (s.viewpoint ? { viewpoint: s.viewpoint, hold: s.hold } : { at: s.at, hold: s.hold })) };
}
async function trace(save) {
  if (sk.pts.length < 2 && sk.stops.length < 2) { info("Draw a route with two or more points first (or Shift-click two or more stops)."); return; }
  try { const r = await (await api(`/projects/${enc(projectId)}/sketch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sketchBody(save)) })).json();
    sk.traced = r.plan; drawSketch(); const w = r.report.warnings.length ? ` ${r.report.warnings.join(" ")}` : "";
    info(`${r.name}: ${r.length_m} m, ${r.duration} s at ${r.report.average_speed} m/s, ${r.report.stops.length} stop(s), ${r.report.rerouted} stretch(es) routed round walls.${w}`);
    if (save) { viz = await (await api(`/projects/${enc(projectId)}/viz.json`)).json(); showViews(); $("sketch").hidden = true; playPath(r.name, viz.paths[r.name]); }
  } catch (e) { info(`Could not trace the sketch: ${e.message}`); }
}
$("sketchBtn").onclick = openSketch; $("skClose").onclick = () => { $("sketch").hidden = true; };
$("skLevel").onchange = () => { sk.traced = null; loadPlan(); }; $("skPreview").onclick = () => trace(false); $("skSave").onclick = () => trace(true);
$("skUndo").onclick = () => { const p = sk.pts.pop(); if (p) sk.stops = sk.stops.filter((s) => Math.hypot(s.at[0] - p[0], s.at[1] - p[1]) > 0.3); sk.traced = null; drawSketch(); };
$("skClear").onclick = () => { sk.pts = []; sk.stops = []; sk.traced = null; drawSketch(); };

// ---------------------------------------------------------------- viewpoints and materials from the viewer
$("saveView").onclick = async () => {
  const dir = camera.getWorldDirection(new THREE.Vector3()); const v = { pos: fromThree(camera.position), target: fromThree(camera.position.clone().addScaledVector(dir, 10)), fov: Math.round(camera.fov) };
  const name = (prompt("Name for this viewpoint", `View ${Object.keys(viz?.viewpoints || {}).length + 1}`) || "").trim().replace(/[^\w .()-]+/g, "-").slice(0, 60); if (!name) return;
  if (!projectId || !agent) { download(new Blob([JSON.stringify({ name, ...v }, null, 1)], { type: "application/json" }), `${name}.viewpoint.json`); return; }
  try { await api(`/projects/${enc(projectId)}/viewpoints`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, ...v }) });
    viz = await (await api(`/projects/${enc(projectId)}/viz.json`)).json(); showViews(); info(`Saved viewpoint "${name}". It renders as a still with viz_render_jobs, and can be a stop in a sketched walkthrough.`); } catch (e) { info(`Could not save the viewpoint: ${e.message}`); }
};
async function fillPresets() { const sel = $("paint"); while (sel.options.length > 1) sel.remove(1); if (!projectId) return;
  try { const s = await projectSummary(); for (const p of s.presets || []) sel.append(new Option(p, p)); sel.append(new Option("Remove material change", "-")); } catch {} }
async function showMaterials() { // live preview of material rules made by id (in the viewer or by agents); other rules show in renders
  if (!models.length || !viz?.materials?.length) return;
  for (const r of viz.materials) { const ids = r.select?.ids; if (!ids?.length || !r.material?.color) continue;
    try { await eachModel(async (md) => { const local = await localIds(md, ids); if (!local.length) return; await md.setColor(local, new THREE.Color(r.material.color));
      if (r.material.opacity < 1) await md.setOpacity(local, r.material.opacity); }); } catch (e) { console.warn("material preview:", e); } }
  await fragments?.update(true); dirty();
}
let pick = null;
canvas.addEventListener("pointerdown", (e) => { pick = [e.clientX, e.clientY]; }, true);
canvas.addEventListener("pointerup", async (e) => {
  const m = $("paint").value; if (!m || !pick || Math.hypot(e.clientX - pick[0], e.clientY - pick[1]) > 4 || !model) return;
  if (!projectId || !agent) { info("Applying materials needs a project on this PC (bimja-render serve)."); return; }
  try { let hit = null, model = null; const mouse = new THREE.Vector2(e.clientX, e.clientY); // nearest hit over every part of the model
    for (const md of models) { const h = await md.raycast({ camera, mouse, dom: canvas }); if (h && (!hit || (h.distance ?? Infinity) < (hit.distance ?? Infinity))) { hit = h; model = md; } }
    if (!hit) { info("Nothing under the pointer."); return; }
    const [guid] = await model.getGuidsByLocalIds([hit.localId]); if (!guid) { info("This element has no IFC GlobalId, so it cannot take a material rule."); return; }
    const body = m === "-" ? { select: { ids: [guid] }, clear: true } : { select: { ids: [guid] }, material: m };
    const r = await (await api(`/projects/${enc(projectId)}/materials`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    if (m === "-") { await model.resetColor([hit.localId]); await model.resetOpacity?.([hit.localId]); info("Material change removed from that element."); }
    else { await model.setColor([hit.localId], new THREE.Color(r.material.color)); if (r.material.opacity < 1) await model.setOpacity([hit.localId], r.material.opacity); info(`${m} applied to that element (${r.rules} material rule(s) in the project). Renders use it.`); }
    viz = await (await api(`/projects/${enc(projectId)}/viz.json`)).json(); await fragments.update(true); dirty();
  } catch (err) { info(`Could not apply the material: ${err.message}`); }
});

// ---------------------------------------------------------------- loop: render on change only, and measure
let needs = true, forceFrames = false; function dirty() { needs = true; }
controls.addEventListener("change", dirty); controls.addEventListener("end", () => refreshTiles(true));
let prev = performance.now(), frames = 0, fpsT = prev, fps = 0, ms = 0;
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - prev) / 1000); prev = now;
  const moved = stepWalk(now) | stepMove(dt) | controls.update(); if (moved) { needs = true; refreshTiles(); }
  if (now - shadowSweep > 1000 && models.length) { shadowSweep = now; let n = 0; for (const m of models) n += shadowsOn(m.object); if (n) needs = true; }
  recordKey(now);
  if (!needs && !forceFrames && !rec && !media) return; needs = false;
  const t0 = performance.now(); composer.render(); ms = performance.now() - t0; frames++;
  if (now - fpsT > 500) { fps = (frames * 1000) / (now - fpsT); frames = 0; fpsT = now; const d = scenePass.drawn;
    $("hud").textContent = [`${fps.toFixed(0)} fps   ${ms.toFixed(1)} ms cpu/frame`, `draw calls ${d.calls}   triangles ${(d.triangles / 1e6).toFixed(2)} M`, `model ${model ? "loaded" + (loadSeconds ? ` in ${loadSeconds.toFixed(1)} s` : "") : "none"}   mode ${mode}`, `position ${fromThree(camera.position).map((n) => n.toFixed(1)).join(", ")} m`].join("\n"); }
});
setQuality("high"); setSun(Number($("sun").value)); dressing(); listProjects();
if (!agent) info("Open a model.frag with its viz.json, or run `bimja-render serve` on this PC and open the link it prints to list your projects.");

// ---------------------------------------------------------------- chat box and live commands (chat, MCP studio_show, the creative studio plugin)
async function showCommand(c) {
  if (c.project && c.project !== projectId) { $("project").value = c.project; await openProject(c.project); }
  else if (c.reload && projectId) { useViz(await (await api(`/projects/${enc(projectId)}/viz.json`)).json()); sk.summary = null; await showMaterials(); }
  if (c.viewpoint && viz?.viewpoints?.[c.viewpoint]) { walkPath = null; aim(viz.viewpoints[c.viewpoint]); }
  if (c.path && viz?.paths?.[c.path]) playPath(c.path, viz.paths[c.path]);
  if (c.sun_hour != null) { $("sun").value = c.sun_hour; setSun(Number(c.sun_hour)); }
  if (c.mode) { $("mode").value = c.mode; setMode(c.mode); }
  if (c.message) info(c.message); dirty();
}
import("./chat-panel.js").then(({ mountChat }) => mountChat({ agent, project: () => projectId, onShow: showCommand }));
{ // a command handed over by the studio page (fragments.html?show={...}): project, viewpoint, walkthrough, sun, mode
  let c = null; try { c = JSON.parse(new URLSearchParams(location.search).get("show") || "null"); } catch {}
  if (c && typeof c === "object" && /^[\w][\w.-]{0,63}$/.test(c.project || "") && agent) showCommand({ project: c.project, viewpoint: c.viewpoint, path: c.path, sun_hour: Number.isFinite(c.sun_hour) ? c.sun_hour : undefined, mode: ["orbit", "fly", "walk"].includes(c.mode) ? c.mode : undefined, message: typeof c.message === "string" ? c.message.slice(0, 300) : undefined }).catch((e) => info(e.message));
}

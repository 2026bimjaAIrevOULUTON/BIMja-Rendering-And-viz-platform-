// BIMja Render studio: load a scene, set the light, frame shots, render them in the browser or with Blender.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { buildBimjaScene, designBBox, addEnvironment, aim, flattenGltf } from "./lib/scene3d.js";
import { cameraAt, checkShot, autoShots } from "./lib/shots.js";
import { renderStill, renderPanorama, renderVideo, interactiveHtml } from "./lib/outputs.js";
import { openPanorama } from "./lib/pano.js";
import { Agent } from "./lib/agent-client.js";
import { detectDevice, chooseRenderTarget, layoutFor, browserMaxSize } from "./lib/device.js";

const $ = (id) => document.getElementById(id);
const LOOKS = { // same presets as the Blender worker (src/job.js)
  golden: { sun_az_deg: 245, sun_el_deg: 9, sun_strength: 3.2, sun_color: "#ff9f5a", sky: { strength: 0.35 }, exposure: 0.2, agx_look: "AgX - Punchy" },
  daylight: { sun_az_deg: 200, sun_el_deg: 42, sun_strength: 1.8, sun_color: "#fff3e2", sky: { strength: 0.42 }, exposure: 0, agx_look: "AgX - Medium High Contrast" },
  overcast: { sun_az_deg: 180, sun_el_deg: 55, sun_strength: 0.25, sun_color: "#eef2f6", sky: { strength: 0.9 }, exposure: 0.35, agx_look: "AgX - Base Contrast" },
  night: { sun_az_deg: 300, sun_el_deg: -8, sun_strength: 0, sky: { strength: 0.02 }, exposure: 1.2, agx_look: "AgX - Medium High Contrast", facade_lights: 1, interior_lights: 1 },
};
const SIZES = { stills: [["1920 × 1080", 1920, 1080], ["3840 × 2160 (4K)", 3840, 2160], ["1280 × 720", 1280, 720], ["1080 × 1350 (portrait)", 1080, 1350]], video: [["1920 × 1080", 1920, 1080], ["1280 × 720", 1280, 720], ["1080 × 1920 (vertical)", 1080, 1920]], panorama: [["4096 × 2048", 4096, 2048], ["8192 × 4096", 8192, 4096], ["2048 × 1024", 2048, 1024]], interactive: [["Fits any screen", 0, 0]] };
const store = { get: (k) => { try { return JSON.parse(localStorage.getItem(`bimja-render:${k}`)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(`bimja-render:${k}`, JSON.stringify(v)); } catch {} } };
const toast = (m) => { const t = $("toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 3200); };
const sunVector = (az, el) => { const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180; return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)]; };

// ---------------------------------------------------------------- state
const SAMPLES = { draft: 16, final: 128 }; // same as QUALITY in src/job.js
const ENGINE_NAMES = { browser: "the browser", local: "Blender on your PC", cloud: "Blender in the cloud" };
const S = { device: { class: "desktop" }, hardware: null, engines: null, sceneJson: null, sceneText: null, sceneName: null, root: null, env: null, bbox: [-10, -10, 0, 10, 10, 10], look: { ...LOOKS.golden }, lookName: "golden", shots: [], sel: -1, kind: "stills", agent: null, playing: false, t: 0, gallery: [] };

// ---------------------------------------------------------------- viewport
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(Math.min(2, devicePixelRatio)); $("viewport").append(renderer.domElement);
const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50000); camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.screenSpacePanning = true;
const resize = () => { const v = $("viewport"); renderer.setSize(v.clientWidth, v.clientHeight, false); camera.aspect = v.clientWidth / Math.max(1, v.clientHeight); camera.updateProjectionMatrix(); };
new ResizeObserver(resize).observe($("viewport"));
renderer.setAnimationLoop((now) => {
  const sh = S.shots[S.sel];
  if (S.playing && sh && sh.duration) { S.t += (now - (S.last || now)) / 1000; if (S.t >= sh.duration) { S.t = sh.duration; S.playing = false; $("play").textContent = "▶"; $("play").setAttribute("aria-label", "Play"); } showTime(); viewShot(sh, S.t); }
  S.last = now; controls.update(); renderer.render(scene, camera);
});

function setScene(root, name) {
  if (S.root) scene.remove(S.root); for (const o of [...scene.children]) scene.remove(o);
  S.root = root; scene.add(root); S.bbox = designBBox(root); S.env = addEnvironment(scene, renderer, S.bbox); applyLook();
  $("projectName").textContent = name; S.sceneName = name;
  const [x0, y0, z0, x1, y1, z1] = S.bbox; $("sceneInfo").textContent = `${root.children.length} parts · ${(x1 - x0).toFixed(1)} × ${(y1 - y0).toFixed(1)} × ${(z1 - z0).toFixed(1)} m`;
  S.shots = autoShots(S.bbox); S.sel = 0; renderShots(); viewShot(S.shots[0], 0);
}
async function loadSceneText(text, name) {
  const j = JSON.parse(text); if (j.format !== "bimja-render-scene") throw new Error("This JSON is not a BIMja render scene. Export one from BIMja with render_scene.mjs.");
  S.sceneJson = j; S.sceneText = text; setScene(buildBimjaScene(j), j.project || name);
}
$("sceneFile").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    // A GLB opened here is read whole into the browser: fine for a quick look, but a heavy one (a federated Navisworks model
    // through Datasmith and Unreal) runs out of memory or draws incompletely. Those go through the real-time viewer's Import,
    // which streams them as Fragments parts.
    if (/\.(glb|gltf)$/i.test(f.name) && f.size > 300 * 1048576 && !confirm(`${f.name} is ${Math.round(f.size / 1048576)} MB. A file this size is better imported in the real-time viewer (fragments.html, Import IFC / USD / GLB), which streams it in parts. Open it here anyway?`)) return;
    if (/\.(glb|gltf)$/i.test(f.name)) { const url = URL.createObjectURL(f); const g = await new GLTFLoader().loadAsync(url); URL.revokeObjectURL(url);
      const root = new THREE.Group(); g.scene.rotation.x = Math.PI / 2; root.add(g.scene); root.updateMatrixWorld(true); // glTF is y-up
      const flat = flattenGltf(root);
      S.sceneJson = null; S.sceneText = null; setScene(flat, f.name); toast("glTF opened. Blender renders need a BIMja render scene; the browser renders this one.");
    } else await loadSceneText(await f.text(), f.name);
  } catch (err) { toast(err.message); }
  e.target.value = "";
};
$("loadSample").onclick = async () => { try { await loadSceneText(await (await fetch("samples/pavilion.scene.json")).text(), "Sample pavilion"); } catch (e) { toast(`Could not load the sample: ${e.message}`); } };

// ---------------------------------------------------------------- light
function applyLook() { S.look.sun = sunVector(S.look.sun_az_deg, S.look.sun_el_deg); S.env?.update(S.look); drawDial(); }
function drawDial() {
  const a = (S.look.sun_az_deg * Math.PI) / 180, r = 46 * (1 - Math.max(0, S.look.sun_el_deg) / 95); const x = 60 + r * Math.sin(a), y = 60 - r * Math.cos(a);
  $("sunDot").setAttribute("cx", x); $("sunDot").setAttribute("cy", y); $("sunRay").setAttribute("x2", x); $("sunRay").setAttribute("y2", y);
  $("dial").setAttribute("aria-valuenow", Math.round(S.look.sun_az_deg)); $("azOut").textContent = `${Math.round(S.look.sun_az_deg)}°`;
  $("el").value = S.look.sun_el_deg; $("elOut").textContent = `${Math.round(S.look.sun_el_deg)}°`; $("exp").value = S.look.exposure ?? 0; $("expOut").textContent = (+(S.look.exposure ?? 0)).toFixed(2);
  for (const b of document.querySelectorAll("[data-look]")) b.setAttribute("aria-checked", b.dataset.look === S.lookName);
}
for (const b of document.querySelectorAll("[data-look]")) b.onclick = () => { S.lookName = b.dataset.look; S.look = { ...LOOKS[b.dataset.look] }; applyLook(); };
const custom = () => { S.lookName = "custom"; };
const dialPick = (e) => { const r = $("dial").getBoundingClientRect(); const x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2; S.look.sun_az_deg = (Math.atan2(x, -y) * 180) / Math.PI + 360; S.look.sun_az_deg %= 360; custom(); applyLook(); };
$("dial").onpointerdown = (e) => { $("dial").setPointerCapture(e.pointerId); dialPick(e); $("dial").onpointermove = dialPick; };
$("dial").onpointerup = () => { $("dial").onpointermove = null; };
$("dial").onkeydown = (e) => { const d = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key]; if (d) { S.look.sun_az_deg = (S.look.sun_az_deg + d + 360) % 360; custom(); applyLook(); e.preventDefault(); } };
$("el").oninput = () => { S.look.sun_el_deg = +$("el").value; custom(); applyLook(); };
$("exp").oninput = () => { S.look.exposure = +$("exp").value; custom(); applyLook(); };

// ---------------------------------------------------------------- shots
const GLYPH = { still: "▣", orbit: "↻", path: "⤳", panorama: "◎" };
const r2 = (v) => v.map((n) => Math.round(n * 100) / 100);
const viewNow = () => ({ pos: r2(camera.position.toArray()), target: r2(controls.target.toArray()), fov: Math.round(camera.fov) });
const uniqueName = (base) => { let i = 1, n = base; while (S.shots.some((s) => s.name === n)) n = `${base}-${++i}`; return n; };
function viewShot(sh, t = 0) { if (!sh) return; const c = cameraAt(sh, t); if (c.panorama) { aim(camera, { pos: c.pos, target: c.target, fov: 75 }); controls.target.set(...c.target); } else { aim(camera, c); controls.target.set(...c.target); } }
function select(i) { S.sel = i; S.t = 0; S.playing = false; renderShots(); viewShot(S.shots[i], 0); }
function renderShots() {
  const ol = $("shots"); ol.replaceChildren(); $("shotsEmpty").hidden = S.shots.length > 0;
  S.shots.forEach((s, i) => {
    const li = document.createElement("li"); li.className = "shot"; li.setAttribute("aria-selected", i === S.sel); li.tabIndex = 0;
    const meta = s.kind === "path" ? `${s.keys.length} keys · ${s.duration} s` : s.kind === "orbit" ? `${s.duration} s` : s.kind === "panorama" ? "360°" : `${s.fov ?? 40}° lens`;
    li.innerHTML = `<span class="glyph" aria-hidden="true">${GLYPH[s.kind]}</span><span><input aria-label="Shot name" value="${s.name}"><span class="meta">${s.kind} · ${meta}</span></span><button class="del" aria-label="Delete ${s.name}">✕</button>`;
    li.onclick = (e) => { if (e.target.closest(".del")) { S.shots.splice(i, 1); select(Math.min(i, S.shots.length - 1)); return; } if (i !== S.sel) select(i); };
    li.onkeydown = (e) => { if (e.key === "Enter" && e.target === li) select(i); };
    li.querySelector("input").onchange = (e) => { const v = e.target.value.trim().replace(/[^\w.-]+/g, "-").slice(0, 60); if (v) s.name = uniqueName(v); renderShots(); };
    ol.append(li);
  });
  const sh = S.shots[S.sel]; const moving = sh && (sh.kind === "path" || sh.kind === "orbit"); $("timeline").hidden = !moving; if (moving) { $("duration").value = sh.duration; showTime(); }
  updateRenderNote();
}
function showTime() { const sh = S.shots[S.sel]; if (!sh?.duration) return; $("scrub").value = Math.round((S.t / sh.duration) * 1000); $("clock").textContent = `${S.t.toFixed(1)} / ${sh.duration.toFixed(1)} s`; }
$("addStill").onclick = () => { S.shots.push({ kind: "still", name: uniqueName("still"), ...viewNow() }); select(S.shots.length - 1); };
$("addPano").onclick = () => { const v = viewNow(); const look = (Math.atan2(v.target[1] - v.pos[1], v.target[0] - v.pos[0]) * 180) / Math.PI; S.shots.push({ kind: "panorama", name: uniqueName("pano"), pos: v.pos, look_deg: Math.round(look) }); select(S.shots.length - 1); };
$("addOrbit").onclick = () => { const v = viewNow(); const dx = v.pos[0] - v.target[0], dy = v.pos[1] - v.target[1]; const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  S.shots.push({ kind: "orbit", name: uniqueName("orbit"), duration: 12, center: v.target, radius: Math.round(Math.hypot(dx, dy) * 100) / 100, height: Math.round((v.pos[2] - v.target[2]) * 100) / 100, from_deg: Math.round(a), to_deg: Math.round(a + 90), fov: v.fov }); select(S.shots.length - 1); };
$("addKey").onclick = () => { const sh = S.shots[S.sel]; const k = viewNow();
  if (sh?.kind === "path") { sh.keys.push(k); sh.duration = Math.max(sh.duration, sh.keys.length * 3); toast(`Key ${sh.keys.length} added to ${sh.name}`); renderShots(); return; }
  S.shots.push({ kind: "path", name: uniqueName("path"), duration: 8, keys: [k, { ...k }] }); select(S.shots.length - 1); toast("Path started. Move the camera and add more keys."); };
$("play").onclick = () => { const sh = S.shots[S.sel]; if (!sh) return; if (S.t >= sh.duration) S.t = 0; S.playing = !S.playing; $("play").textContent = S.playing ? "❚❚" : "▶"; $("play").setAttribute("aria-label", S.playing ? "Pause" : "Play"); };
$("scrub").oninput = () => { const sh = S.shots[S.sel]; S.playing = false; S.t = (+$("scrub").value / 1000) * sh.duration; showTime(); viewShot(sh, S.t); };
$("duration").onchange = () => { const sh = S.shots[S.sel]; sh.duration = Math.max(1, Math.min(600, +$("duration").value || 10)); renderShots(); };

// ---------------------------------------------------------------- output
function setKind(k) { S.kind = k; for (const b of document.querySelectorAll("[data-kind]")) b.setAttribute("aria-checked", b.dataset.kind === k); $("size").replaceChildren(...SIZES[k].map(([l, w, h], i) => new Option(l, `${w}x${h}`, i === 0, i === 0))); $("size").disabled = k === "interactive"; updateRenderNote(); }
$("size").onchange = updateRenderNote; $("quality").onchange = updateRenderNote;
for (const b of document.querySelectorAll("[data-kind]")) b.onclick = () => setKind(b.dataset.kind);
$("engine").onchange = () => { store.set("engine", $("engine").value); updateRenderNote(); };

// Where the selected shot renders: the user's pick, or with "Auto" the rule in lib/device.js (device, PC hardware, job size).
function route() {
  const sh = S.shots[S.sel], [w, h] = S.kind === "interactive" ? [0, 0] : sizeNow(), quality = $("quality").value;
  const frames = S.kind === "video" && sh?.duration ? Math.round(sh.duration * 24) : 1;
  const blender = S.agent && S.engines?.find((e) => e.id === "blender-local")?.available;
  return chooseRenderTarget({ device: S.device, preference: $("engine").value, bimjaScene: !!S.sceneJson,
    agent: blender ? { blender: true, busy: S.hardware?.busy || 0, hardware: S.hardware || {} } : null,
    job: { kind: S.kind, width: w, height: h, frames, samples: SAMPLES[quality] } });
}
function updateRenderNote() {
  const r = route(), eng = r.target, sh = S.shots[S.sel], k = S.kind; let note = "";
  $("qualityBox").hidden = eng === "browser" || k === "interactive";
  if (k === "interactive") note = "Saves one HTML file with the model, the light and your shots. It opens in any browser, offline after the first load.";
  else if (!sh) note = "Save a shot first.";
  else if (k === "video" && !["path", "orbit"].includes(sh.kind)) note = "Video needs a moving shot: select an orbit or a path.";
  else if (k === "panorama" && sh.kind !== "panorama") note = "A 360° panorama is taken from a 360° shot. Add one with the 360° button.";
  else if (k === "stills" && sh.kind === "panorama") note = "This is a 360° shot: choose 360° panorama as the output.";
  else if (eng === "local" && !S.agent) note = "Connect the agent on your PC first (the engine button at the top).";
  else if (eng !== "browser" && !S.sceneJson) note = "Blender renders need a BIMja render scene (.json), not glTF.";
  else note = eng === "browser" ? "Realtime render: instant, no path tracing." : eng === "local" ? "Path-traced with Blender on your PC. Draft is fast; final takes longer." : "Downloads a job to run on a GitHub-hosted runner.";
  const blocked = /first|needs|is taken|choose|need a/.test(note) && k !== "interactive";
  if (r.auto && !blocked && k !== "interactive") note = `Auto: ${ENGINE_NAMES[eng]}. ${r.why}${eng === "local" ? ` About ${Math.max(1, Math.round(r.localMinutes))} min.` : ""}`;
  if (eng === "browser" && k !== "interactive" && Math.max(...sizeNow()) > browserMaxSize(S.device)) note += ` This device's browser renders up to ${browserMaxSize(S.device)} px wide; pick a smaller size or another engine.`;
  $("renderNote").textContent = note; $("render").disabled = blocked; $("render").textContent = k === "interactive" ? "Save interactive viewer" : eng === "cloud" ? "Prepare cloud job" : "Render selected shot";
  $("render").dataset.target = eng;
}
const sizeNow = () => $("size").value.split("x").map(Number);
const download = (blob, name) => { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
function addResult(r) { S.gallery.unshift(r); drawGallery(); }
function drawGallery() {
  const ul = $("gallery"); ul.replaceChildren(); $("galleryEmpty").hidden = S.gallery.length > 0;
  for (const r of S.gallery) { const li = document.createElement("li"); const b = document.createElement("button"); b.setAttribute("aria-label", `Open ${r.name}`);
    b.innerHTML = r.kind === "video" ? `<span class="ph">▶ video</span>` : `<img alt="" src="${r.url}">`; b.insertAdjacentHTML("beforeend", `<span class="cap">${r.name}</span>`); b.onclick = () => openResult(r); li.append(b); ul.append(li); }
}
let pano = null;
function openResult(r) {
  const body = $("viewerBody"); pano?.close(); pano = null; body.replaceChildren(); $("viewerTitle").textContent = `${r.name} · ${r.engine}`; $("viewerDownload").href = r.url; $("viewerDownload").download = r.file;
  $("viewer").showModal();
  if (r.kind === "panorama") pano = openPanorama(body, r.url); else if (r.kind === "video") { const v = document.createElement("video"); v.src = r.url; v.controls = true; v.autoplay = true; v.loop = true; body.append(v); } else { const i = document.createElement("img"); i.src = r.url; i.alt = r.name; body.append(i); }
}
$("viewerClose").onclick = () => { pano?.close(); pano = null; $("viewer").close(); };
$("viewer").onclose = () => { pano?.close(); pano = null; };

function progress(on, frac = 0, text = "") { $("progress").hidden = !on; $("bar").style.width = `${Math.round(frac * 100)}%`; $("progressText").textContent = text; }
function jobFor(sh, [w, h]) { return { name: `${(S.sceneName || "scene").replace(/[^\w-]+/g, "-").slice(0, 30)}-${sh.name}`, look: { ...S.look }, output: { kind: S.kind, width: w, height: h, fps: 24, quality: $("quality").value }, shots: [sh] }; }

$("render").onclick = async () => {
  if (S.agent && $("engine").value === "auto") await refreshHardware(); // a PC that just got busy sends this render to the cloud
  const eng = route().target, sh = S.shots[S.sel]; const btn = $("render"); btn.disabled = true;
  try {
    if (S.kind === "interactive") { if (!S.sceneJson) throw new Error("The interactive viewer needs a BIMja render scene."); const html = await interactiveHtml(S.sceneJson, S.shots, S.look, S.sceneName || "BIMja model"); download(new Blob([html], { type: "text/html" }), `${(S.sceneName || "model").replace(/[^\w-]+/g, "-")}-viewer.html`); toast("Interactive viewer saved"); return; }
    checkShot(sh); const size = sizeNow();
    if (eng === "browser") {
      const base = `${sh.name}-${S.lookName}`;
      if (S.kind === "stills") { const blob = await renderStill(renderer, scene, camera, cameraAt(sh, 0), ...size); addResult({ kind: "still", name: sh.name, file: `${base}.png`, url: URL.createObjectURL(blob), engine: "browser" }); }
      else if (S.kind === "panorama") { progress(true, 0.3, "Capturing 360°…"); const blob = await renderPanorama(renderer, scene, sh.pos, { width: size[0], look_deg: sh.look_deg ?? 90 }); addResult({ kind: "panorama", name: sh.name, file: `${base}-360.jpg`, url: URL.createObjectURL(blob), engine: "browser" }); }
      else { const { blob, ext } = await renderVideo(renderer, scene, camera, sh, { width: size[0], height: size[1], fps: 30, onProgress: (i, n) => progress(true, i / n, `Frame ${i} of ${n}`) }); addResult({ kind: "video", name: sh.name, file: `${base}.${ext}`, url: URL.createObjectURL(blob), engine: "browser" }); }
      progress(false); toast("Rendered"); viewShot(sh, S.t); return;
    }
    if (eng === "cloud") { $("cloud").showModal(); return; }
    // Blender on this PC
    progress(true, 0, "Sending the scene…");
    if (!S.sceneUploaded || S.sceneUploaded.text !== S.sceneText) S.sceneUploaded = { text: S.sceneText, path: (await S.agent.uploadScene(S.sceneText)).scene };
    const job = { ...jobFor(sh, size), scene: S.sceneUploaded.path }; let j = await S.agent.start(job); S.running = j.id; $("cancel").hidden = false;
    while (!["done", "failed", "cancelled"].includes(j.status)) { await new Promise((r) => setTimeout(r, 2000)); j = await S.agent.job(j.id); progress(true, j.total ? j.done / j.total : 0, `${j.status} · ${j.done} of ${j.total || "?"} frames`); }
    $("cancel").hidden = true; S.running = null; progress(false);
    if (j.status !== "done") throw new Error(j.error || `Render ${j.status}`);
    for (const o of j.outputs) addResult({ kind: o.kind, name: `${sh.name} (Blender)`, file: o.name, url: S.agent.fileUrl(j.id, o.rel), engine: "Blender Cycles" });
    toast("Blender render finished");
  } catch (e) { progress(false); toast(e.message); }
  finally { btn.disabled = false; updateRenderNote(); }
};
$("cancel").onclick = async () => { if (S.running) await S.agent.cancel(S.running).catch(() => {}); };

// ---------------------------------------------------------------- engines and cloud
async function connect(base, token, quiet) {
  try { const a = new Agent(base, token); const { engines } = await a.engines(); S.agent = a; store.set("agent", { base, token });
    S.engines = engines; await refreshHardware();
    $("engineDot").classList.add("on"); const b = engines.find((e) => e.id === "blender-local"); $("engineLabel").textContent = b?.available ? "Blender on this PC" : "Agent connected (no Blender)";
    $("engineList").replaceChildren(...engines.map((e) => { const li = document.createElement("li"); li.innerHTML = `<span>${e.available ? "●" : "○"}</span><span class="${e.available ? "" : "no"}">${e.name}${e.available ? "" : ` — ${e.install || "not found"}`}</span>`; return li; }));
    drawDevice(); updateRenderNote(); if (!quiet) toast("Connected to the agent"); return true;
  } catch (e) { if (!quiet) toast(`Could not reach the agent: ${e.message}`); return false; }
}
async function refreshHardware() { try { S.hardware = await S.agent.hardware(); } catch { S.hardware = null; } } // older agents have no /api/hardware
$("engineChip").onclick = () => { const s = store.get("agent"); if (s) { $("agentUrl").value = s.base; $("agentToken").value = s.token; } drawDevice(); $("engines").showModal(); };
$("enginesClose").onclick = () => $("engines").close();
$("agentConnect").onclick = async () => { if (await connect($("agentUrl").value.trim(), $("agentToken").value.trim())) $("engines").close(); };
$("cloudClose").onclick = () => $("cloud").close();
$("cloudDownload").onclick = () => { const url = $("cloudScene").value.trim(); if (!/^https:\/\//.test(url)) { toast("Enter the https address of the scene"); return; }
  const sh = S.shots[S.sel]; const job = { ...jobFor(sh, sizeNow()), scene: url }; download(new Blob([JSON.stringify(job, null, 1)], { type: "application/json" }), "job.json"); $("cloud").close(); toast("job.json downloaded"); };

// ---------------------------------------------------------------- device and layout
function applyLayout() {
  const L = layoutFor(S.device, new URLSearchParams(location.search).get("layout") || store.get("layout") || "auto");
  document.documentElement.dataset.layout = L; document.documentElement.dataset.input = S.device.coarsePointer && !S.device.finePointer ? "touch" : "pointer";
  renderer.setPixelRatio(Math.min(L === "phone" || S.device.gpuTier === "low" ? 1.5 : 2, devicePixelRatio)); resize(); // phones: fewer pixels, cooler and longer battery
}
function drawDevice() {
  const d = S.device, hw = S.hardware, gb = (n) => (n == null ? "not reported" : `${n} GB${n >= 8 ? "+" : ""}`);
  const rows = [
    ["Device", `${d.class}${d.model ? ` (${d.model})` : ""} · ${d.platform || "unknown system"} · ${d.screenWidth} × ${d.screenHeight} screen${d.maxTouchPoints ? ", touch" : ""}`],
    ["Graphics", `${d.gpu || "not reported"} · ${d.gpuTier} tier${d.webgl ? ` · WebGL ${d.webgl.version}, up to ${d.webgl.maxTextureSize} px` : " · no WebGL"}${d.webgpu ? " · WebGPU" : ""}`],
    ["Processor and memory", `${d.cores ?? "not reported"} threads · ${gb(d.memoryGB)}`],
    ...(d.battery ? [["Battery", `${Math.round(d.battery.level * 100)} %${d.battery.charging ? ", charging" : ""}${d.lowPower ? " (saving power)" : ""}`]] : []),
    ["PC agent", hw ? `${hw.cores} cores · ${hw.memoryGB} GB · ${hw.gpus.map((g) => g.name).join(", ") || "no GPU found"} · Blender renders on the ${hw.cyclesDevice} · ${hw.busy} job${hw.busy === 1 ? "" : "s"} running` : S.agent ? "connected (update the agent to report hardware)" : "not connected"],
  ];
  $("deviceList").replaceChildren(...rows.map(([k, v]) => { const li = document.createElement("li"); li.innerHTML = `<span class="k"></span><span></span>`; li.children[0].textContent = k; li.children[1].textContent = v; return li; }));
  $("layoutPick").value = store.get("layout") || "auto";
}
$("layoutPick").onchange = () => { store.set("layout", $("layoutPick").value); applyLayout(); };
function setTab(t) { document.documentElement.dataset.tab = t; for (const b of document.querySelectorAll("[data-tab]")) if (b.tagName === "BUTTON") b.setAttribute("aria-pressed", b.dataset.tab === t); }
for (const b of document.querySelectorAll("#tabs [data-tab]")) b.onclick = () => setTab(b.dataset.tab);

// ---------------------------------------------------------------- start
$("engine").value = store.get("engine") || "auto";
setKind("stills"); applyLook();
detectDevice().then((d) => { S.device = d; applyLayout(); updateRenderNote(); }).catch(() => {});
const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
if (hashToken) { history.replaceState(null, "", location.pathname); connect(location.origin, hashToken, true); }
else { const s = store.get("agent"); if (s) connect(s.base, s.token, true); }
$("loadSample").click();

// chat box: the studio hands projects to the real-time viewer, where the chat keeps going (studio/lib/chat-panel.js)
import("./lib/chat-panel.js").then(({ mountChat }) => mountChat({ agent: hashToken ? { base: location.origin, token: hashToken } : store.get("agent") || null, onShow: (c) => {
  if (c.project) { const keep = Object.fromEntries(["project", "viewpoint", "path", "sun_hour", "mode", "message"].filter((k) => c[k] != null).map((k) => [k, c[k]])); location.href = `fragments.html?show=${encodeURIComponent(JSON.stringify(keep))}`; } // the whole command goes with it
  else if (c.viewpoint || c.path) toast("Open the project in the real-time viewer first (Fragments viewer link).");
  else if (c.message) toast(c.message);
} }));

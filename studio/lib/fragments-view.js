// Fragments viewer: opens a model.frag (That Open Company Fragments, MIT) made by `bimja-render viz update ... --fragments`
// and, optionally, the project's viz.json: viewpoints become buttons, walkthrough paths play, the section box clips.
// Materials and visibility edits are applied in Blender renders, not here. Loaded only by fragments.html (three r187).
// Not covered by the automated tests (they have no browser); see docs/NAVISWORKS-BRIDGE.md for how to check it by hand.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const $ = (id) => document.getElementById(id); const info = (t) => { $("info").textContent = t; };
// The scene (BIMja, viz.json) is z-up; three and the IFC-made Fragments are y-up: (x, y, z) -> (x, z, -y).
export const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

const canvas = $("view"); const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setClearColor(0xeef1f4);
const scene = new THREE.Scene(); scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6)); const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(30, 60, 20); scene.add(sun);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000); camera.position.set(30, 20, 30);
const controls = new OrbitControls(camera, canvas); controls.enableDamping = true;
let fragments = null, model = null, viz = null, walk = null;

function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener("resize", resize); resize();

async function frags() {
  if (fragments) return fragments;
  info("Loading the Fragments library...");
  await import("@thatopen/fragments/inline.mjs"); // registers the worker bundled in the library (no worker file to host)
  const FRAGS = await import("@thatopen/fragments/index.mjs"); // via the import map in fragments.html: jsdelivr, with this page's three
  fragments = new FRAGS.FragmentsModels(await FRAGS.FragmentsModels.getWorker());
  fragments.models.list.onItemSet.add(({ value }) => { value.useCamera(camera); scene.add(value.object); fragments.update(true); });
  controls.addEventListener("end", () => fragments.update(true));
  return fragments;
}

function frame(box) { const c = box.getCenter(new THREE.Vector3()); const r = box.getSize(new THREE.Vector3()).length() / 2 || 10;
  controls.target.copy(c); camera.position.copy(c).add(new THREE.Vector3(r, r * 0.6, r)); camera.near = r / 500; camera.far = r * 50; camera.updateProjectionMatrix(); }

function aim(v) { camera.position.copy(toThree(v.pos)); controls.target.copy(toThree(v.target)); camera.fov = v.fov || 50; camera.updateProjectionMatrix(); fragments?.update(true); }

function applySection() {
  const b = viz?.section_box; if (!b || !$("cut").checked) { renderer.clippingPlanes = []; return; }
  const lo = toThree(b.min), hi = toThree(b.max); const min = lo.clone().min(hi), max = lo.clone().max(hi);
  renderer.clippingPlanes = [[1, 0, 0, -min.x], [-1, 0, 0, max.x], [0, 1, 0, -min.y], [0, -1, 0, max.y], [0, 0, 1, -min.z], [0, 0, -1, max.z]].map(([x, y, z, d]) => new THREE.Plane(new THREE.Vector3(x, y, z), d));
}

function smooth(t) { return t * t * (3 - 2 * t); }
function playPath(p) { walk = { p, start: performance.now() }; }
function stepWalk(now) {
  if (!walk) return; const { p, start } = walk; const k = p.keys; let t = (now - start) / 1000 / p.duration; if (t >= 1) { walk = null; t = 1; }
  const s = (p.ease === "linear" ? t : smooth(t)) * (k.length - 1); const i = Math.min(Math.floor(s), k.length - 2), f = s - i;
  const lerp = (a, b) => a.map((v, j) => v + (b[j] - v) * f);
  aim({ pos: lerp(k[i].pos, k[i + 1].pos), target: lerp(k[i].target, k[i + 1].target), fov: k[i].fov + (k[i + 1].fov - k[i].fov) * f });
}

function showViews() {
  const box = $("views"); box.textContent = ""; if (!viz) return;
  const btn = (label, fn) => { const b = document.createElement("button"); b.className = "btn quiet"; b.textContent = label; b.onclick = fn; box.append(b); };
  for (const [n, v] of Object.entries(viz.viewpoints || {})) btn(n, () => { walk = null; aim(v); });
  for (const [n, p] of Object.entries(viz.paths || {})) btn(`Play ${n} (${p.duration} s)`, () => playPath(p));
}

$("frag").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const F = await frags(); info(`Opening ${f.name}...`);
    if (model) { await F.disposeModel?.(model.modelId); scene.remove(model.object); }
    model = await F.load(await f.arrayBuffer(), { modelId: f.name.replace(/\W+/g, "-") });
    await F.update(true); const box = new THREE.Box3().setFromObject(model.object); if (!box.isEmpty()) frame(box);
    info(`${f.name}: ${(f.size / 1e6).toFixed(1)} MB. Drag to orbit, scroll to zoom.`);
  } catch (err) { info(`Could not open ${f.name}: ${err.message}`); }
  e.target.value = "";
};
$("viz").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { const j = JSON.parse(await f.text()); if (j.format !== "bimja-viz") throw new Error("not a viz.json from a BIMja project"); viz = j; showViews(); applySection();
    info(`${Object.keys(viz.viewpoints || {}).length} viewpoints, ${Object.keys(viz.paths || {}).length} paths${viz.section_box ? ", section box" : ""}. Materials and hidden elements show in Blender renders.`); }
  catch (err) { info(`Could not read ${f.name}: ${err.message}`); }
  e.target.value = "";
};
$("cut").onchange = applySection;

renderer.setAnimationLoop((now) => { stepWalk(now); controls.update(); renderer.render(scene, camera); if (walk) fragments?.update(); });

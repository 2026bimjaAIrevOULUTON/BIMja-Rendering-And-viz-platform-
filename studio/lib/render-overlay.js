// Reference pictures on the site, in the rendering studio: a site plan, an aerial photo or a page of a PDF saved as a
// picture, laid flat over the model from control points (overlay-fit.js: shift, turn and one scale, with what is left
// over at each point). The picture file is kept by the app on this PC (src/site-overlay.js) and goes into a .bimjaapp
// project file; the placement, the points and the approval are kept with the project.
//
// Only the picture is placed: the model, its geometry and its shared coordinates are never moved or scaled.
// A visual reference, not a survey. Nothing is sent anywhere. MIT licence, see LICENSE.
import * as THREE from "three";
import { state, scene, runtime, dirty, info, api, aim, camera, frameHooks, pointUnder, esc } from "./render-studio.js";
import { sceneParts, saveLocal } from "./render-panels.js";
import { fitOverlay, checkPlacement, defaultPlacement, adjustPlacement, corners, modelToPixel } from "./overlay-fit.js";

const $ = (id) => document.getElementById(id), MAX_TEX = 4096, HISTORY = 20;
const boxOf = (b) => ({ min: [b.min.x, -b.max.z, b.min.y], max: [b.max.x, -b.min.z, b.max.y] });
const r3 = (v) => Number(Number(v).toFixed(3));
const group = new THREE.Group(); group.name = "siteOverlays"; scene.add(group);
state.overlays = [];
const meshes = new Map(); /* overlay -> its mesh */ const pictures = new Map(); /* picture id -> Promise<{ texture, image }> */

function picture(id) { if (!pictures.has(id)) pictures.set(id, (async () => { const blob = await (await api(`/render-studio/overlay/${id}`)).blob(), img = await createImageBitmap(blob), k = Math.min(1, MAX_TEX / Math.max(img.width, img.height));
    const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k)); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); const texture = new THREE.CanvasTexture(c); texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8; return { texture, canvas: c }; })().catch((e) => { pictures.delete(id); throw e; }));
  return pictures.get(id); }
const groundModelZ = () => boxOf(state.modelBox).min[2];
const elevationOf = (o) => (o.elevation == null ? groundModelZ() : o.elevation);
function place(o) { const m = meshes.get(o); if (!m) return; const { corners: c } = corners(o.placement, o.image.width, o.image.height), z = elevationOf(o) + 0.04, p = m.geometry.attributes.position; c.forEach((q, i) => p.setXYZ(i, q[0], z, -q[1])); p.needsUpdate = true; m.geometry.computeBoundingSphere(); m.geometry.computeBoundingBox();
  m.material.opacity = o.opacity; m.visible = o.visible !== false; dirty(); }
const pending = new Set();
/** Every picture that is being fetched or decoded is on screen (or known to be missing). Renders wait for this, so that a picture added a moment ago is never a blank rectangle in a photo or film. */
export const overlaysReady = (timeoutMs = 30000) => pending.size ? Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, timeoutMs))]).then(() => pending.size === 0) : Promise.resolve(true);
const draw = (o) => { const p = drawNow(o).finally(() => pending.delete(p)); pending.add(p); return p; };
async function drawNow(o) { let m = meshes.get(o); if (!m) { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(12), 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2)); g.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3)); /* facing up: the shading passes read it */ g.setIndex([0, 3, 1, 1, 3, 2]);
    m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: o.opacity, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -60 })); m.name = "overlay"; m.renderOrder = 2; m.userData.context = true; m.frustumCulled = false; meshes.set(o, m); group.add(m); }
  place(o); try { const pic = await picture(o.image.id); if (meshes.get(o) !== m) return; m.material.map = pic.texture; m.material.needsUpdate = true; o.missing = false; } catch { o.missing = true; m.material.color.set(0xff8a3c); /* the picture is not on this PC: its outline stays, in orange */ } dirty(); list(); }
function undraw(o) { const m = meshes.get(o); if (!m) return; group.remove(m); m.geometry.dispose(); m.material.dispose(); meshes.delete(o); dirty(); }
let lastGround = null; frameHooks.push(() => { const z = groundModelZ(); if (z !== lastGround) { lastGround = z; for (const o of state.overlays) if (o.elevation == null) place(o); } });

const snapshot = (o) => ({ placement: { ...o.placement, origin: [...o.placement.origin] }, points: o.points ? o.points.map((p) => ({ ...p })) : null, fit: o.fit || null, opacity: o.opacity, elevation: o.elevation, visible: o.visible, registered: !!o.registered, adjusted: !!o.adjusted, approved: o.approved || null });
/* A render waits for the model's parts (runtime.settle); it waits for the pictures too. */
const settleParts = runtime.settle.bind(runtime); runtime.settle = async (ms) => { const r = await settleParts(ms); await overlaysReady(Math.min(ms || 30000, 30000)); return r; };
const remember = (o) => { o.history = [...(o.history || []), snapshot(o)].slice(-HISTORY); };
function changed(o, { keepApproval = false } = {}) { if (!keepApproval) o.approved = null; place(o); list(); saveLocal(); }

/** Find a picture by name (case ignored); with no name and one picture, that one. Throws a plain message otherwise. */
export function overlayNamed(name) {
  const all = state.overlays; if (!all.length) throw new Error("no reference picture in this project yet: overlay.add { path } or Add a picture (Timeline, Site)");
  if (name == null) { if (all.length === 1) return all[0]; throw new Error(`say which picture by name (pictures: ${all.map((o) => o.name).join(", ")})`); }
  return all.find((o) => o.name.toLowerCase() === String(name).toLowerCase()) || (() => { throw new Error(`no reference picture "${name}" (pictures: ${all.map((o) => o.name).join(", ")})`); })();
}
/** One picture as JSON to read back. */
export function overlayOut(o) {
  const c = corners(o.placement, o.image.width, o.image.height);
  return { name: o.name, picture: { file: o.image.name || null, id: o.image.id, width: o.image.width, height: o.image.height, on_this_pc: !o.missing }, registered: !!o.registered, placement: { metres_per_pixel: o.placement.scale, rotation_deg: o.placement.rotation, top_left: o.placement.origin, centre: c.centre, corners: c.corners, width_m: c.width_m, height_m: c.height_m },
    elevation_m: r3(elevationOf(o)), elevation: o.elevation == null ? "on the model's ground" : "set", opacity: o.opacity, visible: o.visible !== false, ...(o.fit ? { fit: o.fit } : {}), ...(o.points ? { points: o.points } : {}), adjusted_after_points: !!o.adjusted, approved: o.approved || null, undo_steps: (o.history || []).length, model_moved: false };
}
export const overlaysOut = () => state.overlays.map(overlayOut);

/** Add a picture the app already holds ({ id, width, height, name }). A picture of the same name is replaced. */
export function addOverlay(image, { name = null, opacity = 0.7, elevation = null } = {}) {
  if (!runtime.models.length) throw new Error("open a model first: the picture is laid over it"); const n = String(name || String(image.name || "Reference picture").replace(/\.[a-z0-9]+$/i, "")).slice(0, 80) || "Reference picture";
  const old = state.overlays.find((o) => o.name.toLowerCase() === n.toLowerCase()); if (old) removeOverlay(old, { quiet: true });
  const b = boxOf(state.modelBox), o = { name: n, image: { id: image.id, name: image.name || null, width: image.width, height: image.height, bytes: image.bytes || null }, placement: defaultPlacement(image.width, image.height, { min: [b.min[0], b.min[1]], max: [b.max[0], b.max[1]] }), points: null, fit: null, opacity, elevation, visible: true, registered: false, adjusted: false, approved: null, history: [] };
  o.initial = { ...o.placement, origin: [...o.placement.origin] }; state.overlays.push(o); draw(o); current = o; list(); saveLocal(); return o;
}
/** Send a picture file picked in the browser to the app on this PC and add it. */
export async function addOverlayFile(file, opts) { const r = await (await api("/render-studio/overlay", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file })).json(); return addOverlay({ ...r, name: file.name }, opts); }
/** A picture file on this PC, by its full path: what the app says about it ({ id, width, height, name }). Nothing is added. */
export async function importOverlay(path, { store = true } = {}) { return (await api("/render-studio/overlay/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, store }) })).json(); }

/** Place a picture from control points (fitOverlay). Returns the fit. */
export function alignOverlay(o, points) { const fit = fitOverlay({ points, width: o.image.width, height: o.image.height }); remember(o); o.placement = fit.placement; o.points = fit.points.map(({ name, image, model, off_m, check }) => ({ name, image, model, off_m, ...(check ? { check: true } : {}) }));
  o.fit = { control: fit.control, check: fit.check, span_m: fit.span_m, quality: fit.quality }; o.registered = true; o.adjusted = false; changed(o); return fit; }
/** Opacity, elevation, show or hide, and small corrections by hand (turn, scale, move). */
export function setOverlay(o, a) {
  remember(o); let moved = false; if (a.opacity != null) o.opacity = Math.min(1, Math.max(0, Number(a.opacity))); if (a.elevation !== undefined) o.elevation = a.elevation === null || a.elevation === "ground" ? null : Number(a.elevation); if (a.visible != null) o.visible = !!a.visible;
  if (a.placement) { o.placement = checkPlacement(a.placement); moved = true; } if (a.rotate || (a.scale_by && a.scale_by !== 1) || a.move) { o.placement = adjustPlacement(o.placement, o.image.width, o.image.height, { rotate: a.rotate || 0, scale_by: a.scale_by || 1, move: a.move || [0, 0] }); moved = true; }
  if (moved && o.registered) o.adjusted = true; changed(o, { keepApproval: !moved && a.elevation === undefined }); return o;
}
/** Say that the placement is the one to keep: kept with the project, with the fit it had then. Any later move takes it back. */
export function approveOverlay(o, note = "") { remember(o); o.approved = { at: new Date().toISOString(), placement: { ...o.placement, origin: [...o.placement.origin] }, elevation_m: r3(elevationOf(o)), fit: o.fit || null, adjusted_after_points: !!o.adjusted, ...(note ? { note: String(note).slice(0, 200) } : {}) }; changed(o, { keepApproval: true }); return o; }
export function undoOverlay(o) { const h = o.history || []; if (!h.length) throw new Error(`nothing to undo for "${o.name}"`); const s = h.pop(); Object.assign(o, { placement: s.placement, points: s.points, fit: s.fit, opacity: s.opacity, elevation: s.elevation, visible: s.visible, registered: s.registered, adjusted: !!s.adjusted, approved: s.approved }); changed(o, { keepApproval: true }); return o; }
/** Back to how the picture was when it was added: not placed, over the model's footprint. The undo steps stay, so a reset can be undone. */
export function resetOverlay(o) { remember(o); const b = boxOf(state.modelBox); o.placement = o.initial ? checkPlacement(o.initial) : defaultPlacement(o.image.width, o.image.height, { min: [b.min[0], b.min[1]], max: [b.max[0], b.max[1]] }); Object.assign(o, { points: null, fit: null, registered: false, adjusted: false, elevation: null }); changed(o); return o; }
export function removeOverlay(o, { quiet = false } = {}) { undraw(o); state.overlays = state.overlays.filter((x) => x !== o); if (current === o) current = state.overlays.at(-1) || null; if (!quiet) { list(); saveLocal(); } }
/** Look straight down on a picture (north up), to compare it with the model. Returns the view. */
export function overlayView(o) { const c = corners(o.placement, o.image.width, o.image.height), b = boxOf(state.modelBox), xs = [...c.corners.map((p) => p[0]), b.min[0], b.max[0]], ys = [...c.corners.map((p) => p[1]), b.min[1], b.max[1]];
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2, span = Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...ys) - Math.min(...ys)) * (camera.aspect || 1.6), 10), fov = 30, h = (span / 2 / Math.tan((fov * Math.PI) / 360) / (camera.aspect || 1.6)) * 1.08, z = elevationOf(o);
  return { position: [r3(cx), r3(cy - h * 0.0005), r3(Math.max(z, b.max[2]) + h)], target: [r3(cx), r3(cy), r3(z)], fov }; }

sceneParts.push({
  save: () => ({ overlays: state.overlays.map(({ name, image, placement, points, fit, opacity, elevation, visible, registered, adjusted, approved, initial, history }) => ({ name, image, placement, points, fit, opacity, elevation, visible, registered, adjusted, approved, initial, history: (history || []).slice(-8) })) }),
  load: (s) => { for (const o of [...state.overlays]) undraw(o); state.overlays = []; current = null;
    for (const x of Array.isArray(s.overlays) ? s.overlays.slice(0, 40) : []) { try { if (!/^[a-f0-9]{24}$/.test(x?.image?.id) || !(x.image.width > 1 && x.image.height > 1)) continue; const o = { name: String(x.name || "Reference picture").slice(0, 80), image: { id: x.image.id, name: x.image.name || null, width: x.image.width, height: x.image.height, bytes: x.image.bytes || null }, placement: checkPlacement(x.placement), points: Array.isArray(x.points) ? x.points : null, fit: x.fit || null, opacity: Number.isFinite(x.opacity) ? Math.min(1, Math.max(0, x.opacity)) : 0.7, elevation: Number.isFinite(x.elevation) ? x.elevation : null, visible: x.visible !== false, registered: !!x.registered, adjusted: !!x.adjusted, approved: x.approved || null, initial: x.initial || null, history: Array.isArray(x.history) ? x.history : [] };
        state.overlays.push(o); draw(o); } catch { /* a placement that cannot be read: left out */ } }
    current = state.overlays[0] || null; list(); },
});
document.addEventListener("bimja:closed", () => { for (const o of [...state.overlays]) undraw(o); state.overlays = []; current = null; list(); });

// ---- the panel (Timeline, Site) and the dialog that places a picture with points
let current = null, picking = null; /* picking: { image: [u, v] } waiting for a click on the model */ let pairs = [];
const say = (e) => info(String(e.message || e).replace(/^./, (c) => c.toUpperCase()));
function list() { const sel = $("ovList"); if (!sel) return; if (current && !state.overlays.includes(current)) current = null; current ||= state.overlays[0] || null; sel.innerHTML = state.overlays.length ? state.overlays.map((o, i) => `<option value="${i}"${o === current ? " selected" : ""}>${esc(o.name)}</option>`).join("") : "<option>No picture yet</option>";
  const o = current; for (const id of ["ovOpacity", "ovElev", "ovShow", "ovPoints", "ovTop", "ovUndo", "ovReset", "ovApprove", "ovRemove", "ovNudge"]) $(id).disabled = !o; if (!o) { $("ovNote").textContent = "A picture stays on this PC. It is laid over the model; the model itself is never moved."; return; }
  $("ovOpacity").value = String(o.opacity); if (document.activeElement !== $("ovElev")) $("ovElev").value = String(r3(elevationOf(o))); $("ovShow").checked = o.visible !== false; $("ovUndo").disabled = !(o.history || []).length;
  $("ovNote").textContent = o.missing ? `The picture file of "${o.name}" is not on this PC: add it again (its place is kept).` : !o.registered ? "Not placed yet: it lies over the model's footprint. Press Place with points." : `Placed from ${o.fit.control.count} points: they fit within ${o.fit.control.max_m} m (${o.fit.quality})${o.fit.check ? `, check points within ${o.fit.check.max_m} m` : ""}${o.adjusted ? ", then adjusted by hand" : ""}. ${o.approved ? "Approved." : "Not approved yet."} A visual reference, not a survey.`; }
function drawPicture() { const o = current, cv = $("ovCanvas"); if (!o || !cv) return; picture(o.image.id).then(({ canvas }) => { const k = Math.min(680 / canvas.width, 420 / canvas.height, 1); cv.width = Math.round(canvas.width * k); cv.height = Math.round(canvas.height * k); const g = cv.getContext("2d"); g.drawImage(canvas, 0, 0, cv.width, cv.height); const s = cv.width / o.image.width;
    pairs.forEach((p, i) => { const x = p.image[0] * s, y = p.image[1] * s; g.beginPath(); g.arc(x, y, 7, 0, 7); g.fillStyle = p.check ? "#3aa0ff" : "#ff5a36"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke(); g.font = "bold 12px sans-serif"; g.fillStyle = "#fff"; g.strokeStyle = "#000"; g.lineWidth = 3; g.strokeText(String(i + 1), x + 9, y - 6); g.fillText(String(i + 1), x + 9, y - 6); }); }).catch(say); }
function listPairs() { let fit = null, why = ""; try { if (pairs.filter((p) => !p.check).length >= 3) fit = fitOverlay({ points: pairs, width: current.image.width, height: current.image.height }); } catch (e) { why = e.message; }
  $("ovPts").innerHTML = pairs.map((p, i) => `<div class="item" data-i="${i}"><b>${i + 1}</b><small>picture ${Math.round(p.image[0])}, ${Math.round(p.image[1])}</small><span class="grow"></span><label>x <input type="number" step="0.01" data-k="0" value="${r3(p.model[0])}"></label><label>y <input type="number" step="0.01" data-k="1" value="${r3(p.model[1])}"></label><label class="check" title="Measured only, not used to place the picture"><input type="checkbox" data-c="1"${p.check ? " checked" : ""}> check</label><small>${fit ? `${fit.points[i].off_m} m off` : ""}</small><button class="x" data-x="1" title="Remove this point">×</button></div>`).join("");
  const n = pairs.filter((p) => !p.check).length; $("ovFit").textContent = fit ? `The points fit within ${fit.control.max_m} m, ${fit.control.rms_m} m on average (${fit.quality})${fit.check ? `; check points within ${fit.check.max_m} m` : ""}. ${fit.warnings.slice(0, -1).join(". ")}` : why || `${n} of 3 points: click a place on the picture, then the same place on the model. More points, and a check point, show how well it fits.`; $("ovApply").disabled = !fit; drawPicture(); }
if ($("ovList")) {
  $("ovFile").onchange = async (e) => { const f = e.target.files[0]; e.target.value = ""; if (!f) return; try { info("Adding the picture..."); const o = await addOverlayFile(f); info(`"${o.name}" added (${o.image.width} by ${o.image.height} pixels), over the model's footprint. Press Place with points to put it where it belongs.`); } catch (err) { say(err); } };
  $("ovList").onchange = () => { current = state.overlays[Number($("ovList").value)] || null; list(); };
  $("ovOpacity").oninput = () => { if (!current) return; current.opacity = Number($("ovOpacity").value); place(current); saveLocal(); };
  $("ovElev").onchange = () => { if (current && $("ovElev").value !== "") setOverlay(current, { elevation: Number($("ovElev").value) }); };
  $("ovShow").onchange = () => { if (current) setOverlay(current, { visible: $("ovShow").checked }); };
  $("ovNudge").onclick = () => { if (!current) return; try { setOverlay(current, { rotate: Number($("ovTurn").value) || 0, move: [Number($("ovDx").value) || 0, Number($("ovDy").value) || 0] }); info(`"${current.name}" adjusted by hand. Undo takes it back.`); } catch (e) { say(e); } };
  $("ovTop").onclick = () => { if (current) aim(overlayView(current)); };
  $("ovUndo").onclick = () => { try { undoOverlay(current); info("Taken back one step."); } catch (e) { say(e); } };
  $("ovReset").onclick = () => { if (!current) return; resetOverlay(current); info(`"${current.name}" is back over the model's footprint, not placed. Undo brings the placement back.`); };
  $("ovApprove").onclick = () => { if (!current) return; if (!current.registered) return info("Place the picture with points first."); approveOverlay(current); info(`Placement of "${current.name}" approved and kept with the project.`); };
  $("ovRemove").onclick = () => { if (!current) return; const n = current.name; removeOverlay(current); info(`"${n}" removed.`); };
  $("ovPoints").onclick = () => { if (!current) return; pairs = (current.points || []).map((p) => ({ image: [...p.image], model: [...p.model], ...(p.check ? { check: true } : {}) })); listPairs(); $("ovDialog").showModal(); };
  $("ovClose").onclick = () => { picking = null; $("ovDialog").close(); };
  $("ovCanvas").onclick = (e) => { if (!current) return; const r = e.target.getBoundingClientRect(), s = current.image.width / r.width; picking = { image: [r3((e.clientX - r.left) * s), r3((e.clientY - r.top) * s)] }; $("ovDialog").close(); info("Now click the same place on the model (turn the view first if you need to). Esc cancels."); };
  $("ovPts").addEventListener("change", (e) => { const row = e.target.closest("[data-i]"); if (!row) return; const p = pairs[Number(row.dataset.i)]; if (e.target.dataset.k != null) p.model[Number(e.target.dataset.k)] = Number(e.target.value) || 0; if (e.target.dataset.c) { if (e.target.checked) p.check = true; else delete p.check; } listPairs(); });
  $("ovPts").addEventListener("click", (e) => { if (!e.target.dataset.x) return; pairs.splice(Number(e.target.closest("[data-i]").dataset.i), 1); listPairs(); });
  $("ovApply").onclick = () => { try { const fit = alignOverlay(current, pairs); $("ovDialog").close(); aim(overlayView(current)); info(`"${current.name}" placed from ${fit.control.count} points: they fit within ${fit.control.max_m} m (${fit.quality}). Compare it from above, then press Approve.`); } catch (e) { say(e); } };
  let down = null; const view = $("view"); view.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
  view.addEventListener("pointerup", (e) => { if (!picking || !down || e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return; const p = pointUnder(e.clientX, e.clientY); if (!p) return info("Click on the model, or on the ground under it."); pairs.push({ image: picking.image, model: [r3(p.x), r3(-p.z)] }); picking = null; listPairs(); $("ovDialog").showModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && picking) { picking = null; listPairs(); $("ovDialog").showModal(); } });
  list();
}
window.bimjaOverlay = { addOverlay, addOverlayFile, importOverlay, alignOverlay, setOverlay, approveOverlay, undoOverlay, resetOverlay, removeOverlay, overlayNamed, overlayOut, overlaysOut, overlayView, overlaysReady, group, modelToPixel };

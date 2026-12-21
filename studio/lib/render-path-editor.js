// The camera path editor of the Video workspace: the chosen video drawn from above, from the front or from the side,
// with its stops as dots. Click a stop to choose it, drag it to move it; its numbers (position, target, lens, seconds)
// are edited under the drawing; stops are inserted, duplicated, removed and reordered. Every edit goes through
// editKeys() (walk-path.js), the same function the video.edit command uses. MIT licence, see LICENSE.
import * as THREE from "three";
import { info, state, aim, currentView, camera, frameHooks } from "./render-studio.js";
import { currentWalk, walkEdited, stopPlay } from "./render-panels.js";
import { walkTimes, cameraAtTime, editKeys } from "./walk-path.js";

const $ = (id) => document.getElementById(id); let sel = 0, drag = null, lastWalk = null;
const PLANES = { top: [0, 1], front: [0, 2], side: [1, 2] }; const axes = () => PLANES[$("pathPlane").value] || PLANES.top;
const n2 = (v) => Number(Number(v).toFixed(2));
/** The line the camera travels, as points (a long path stop to stop, a short one along its curve). */
function road(w) { const k = w.keys, T = walkTimes(w); if (k.length > 300) return k.map((x) => x.position); const pts = []; for (let i = 0; i < k.length - 1; i++) { if (k[i + 1].cut || T[i + 1] <= T[i]) { pts.push(k[i].position, null); continue; } for (let s = 0; s < 10; s++) pts.push(cameraAtTime(w, T[i] + ((T[i + 1] - T[i]) * s) / 10).position); } pts.push(k.at(-1).position); return pts; }
/** How the drawing maps metres to pixels: everything the path and the model's box cover, with a margin. */
function fit(w) {
  const c = $("pathMap"), r = c.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2); c.width = Math.max(2, Math.round(r.width * dpr)); c.height = Math.max(2, Math.round(r.height * dpr)); const [a, b] = axes();
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity]; const add = (p) => { lo = [Math.min(lo[0], p[a]), Math.min(lo[1], p[b])]; hi = [Math.max(hi[0], p[a]), Math.max(hi[1], p[b])]; };
  for (const k of w.keys) add(k.position); const mb = state.modelBox, box = mb && !mb.isEmpty() ? [[mb.min.x, -mb.max.z, mb.min.y], [mb.max.x, -mb.min.z, mb.max.y]] : null; /* the model box is in the view frame (y up): the path is in the model frame (metres, z up) */ if (box) { add(box[0]); add(box[1]); }
  const W = Math.max(1e-3, hi[0] - lo[0]), H = Math.max(1e-3, hi[1] - lo[1]), pad = 14 * dpr, k = Math.min((c.width - 2 * pad) / W, (c.height - 2 * pad) / H);
  return { c, dpr, k, a, b, box, x: (v) => (c.width - W * k) / 2 + (v - lo[0]) * k, y: (v) => (c.height + H * k) / 2 - (v - lo[1]) * k, back: (px, py) => [lo[0] + (px - (c.width - W * k) / 2) / k, lo[1] + ((c.height + H * k) / 2 - py) / k] };
}
function draw() {
  const w = currentWalk(), c = $("pathMap"), g = c.getContext("2d"); if (!w || w.keys.length < 2) { c.width = c.width; return null; } const f = fit(w); g.fillStyle = "#10151c"; g.fillRect(0, 0, c.width, c.height);
  if (f.box) { g.strokeStyle = "rgba(255,255,255,.22)"; g.lineWidth = f.dpr; g.strokeRect(f.x(f.box[0][f.a]), f.y(f.box[1][f.b]), (f.box[1][f.a] - f.box[0][f.a]) * f.k, (f.box[1][f.b] - f.box[0][f.b]) * f.k); }
  g.strokeStyle = "#2f7fe0"; g.lineWidth = 2 * f.dpr; g.lineJoin = "round"; g.beginPath(); let pen = false; for (const p of road(w)) { if (!p) { pen = false; continue; } if (pen) g.lineTo(f.x(p[f.a]), f.y(p[f.b])); else g.moveTo(f.x(p[f.a]), f.y(p[f.b])); pen = true; } g.stroke();
  const many = w.keys.length > 240; w.keys.forEach((k, i) => { if (many && i !== sel && i && i < w.keys.length - 1) return; const x = f.x(k.position[f.a]), y = f.y(k.position[f.b]);
    if (i === sel) { g.strokeStyle = "rgba(240,160,60,.9)"; g.lineWidth = 1.5 * f.dpr; g.beginPath(); g.moveTo(x, y); g.lineTo(f.x(k.target[f.a]), f.y(k.target[f.b])); g.stroke(); g.fillStyle = "#f0a03c"; g.beginPath(); g.arc(f.x(k.target[f.a]), f.y(k.target[f.b]), 3 * f.dpr, 0, 7); g.fill(); }
    g.fillStyle = i === sel ? "#f0a03c" : i === 0 ? "#5fd08a" : "#dfe7f1"; g.beginPath(); g.arc(x, y, (i === sel ? 6 : 4) * f.dpr, 0, 7); g.fill(); });
  return f;
}
/** Fill the fields from the chosen stop. */
function show() {
  const w = currentWalk(), ok = !!w && w.keys.length >= 2; $("pathEdit").hidden = !ok; if (!ok) { lastWalk = null; return; } if (w !== lastWalk) { lastWalk = w; sel = Math.min(sel, w.keys.length - 1); } sel = Math.max(0, Math.min(w.keys.length - 1, sel));
  const k = w.keys[sel], T = walkTimes(w); $("stopNo").textContent = `Stop ${sel + 1} of ${w.keys.length}${k.cut ? " (cut)" : ""} · at ${T[sel].toFixed(1)} s`;
  const put = (id, v) => { if (document.activeElement !== $(id)) $(id).value = String(v); }; ["X", "Y", "Z"].forEach((a, i) => { put(`stop${a}`, n2(k.position[i])); put(`stopT${a}`, n2(k.target[i])); }); put("stopFov", Math.round(k.fov || 50)); put("stopSecs", sel ? n2(T[sel] - T[sel - 1]) : 0); $("stopSecs").disabled = !sel || !!k.cut;
  $("stopEarlier").disabled = !sel; $("stopLater").disabled = sel >= w.keys.length - 1; $("stopDel").disabled = w.keys.length <= 2; draw();
}
/** Make one edit of the chosen video (see editKeys) and show the result. Returns false, with the reason on the status line, when it cannot be made. */
export function editStop(op, said) { const w = currentWalk(); if (!w) return false; try { const keys = editKeys(w.keys, { stop: sel + 1, ...op }); stopPlay(); w.keys = keys; walkEdited(w); if (said) info(said); return true; } catch (e) { info(e.message.replace(/^./, (c) => c.toUpperCase())); show(); return false; } }
export function chooseStop(i, { go = false } = {}) { const w = currentWalk(); if (!w || !w.keys.length) return; sel = Math.max(0, Math.min(w.keys.length - 1, i)); if (go) aim(w.keys[sel]); show(); }
const fields = () => ({ position: ["X", "Y", "Z"].map((a) => Number($(`stop${a}`).value)), target: ["X", "Y", "Z"].map((a) => Number($(`stopT${a}`).value)), fov: Number($("stopFov").value) });
for (const id of ["stopX", "stopY", "stopZ", "stopTX", "stopTY", "stopTZ", "stopFov"]) $(id).addEventListener("change", () => { if (editStop({ set: fields() })) aim(currentWalk().keys[sel]); });
$("stopSecs").addEventListener("change", () => editStop({ set: { seconds: Number($("stopSecs").value) } }));
$("stopPrev").onclick = () => chooseStop(sel - 1, { go: true }); $("stopNext").onclick = () => chooseStop(sel + 1, { go: true }); $("stopGo").onclick = () => chooseStop(sel, { go: true });
$("stopHere").onclick = () => { const v = currentView(); editStop({ set: { position: v.position, target: v.target, fov: v.fov } }, `Stop ${sel + 1} is now the view on screen.`); };
$("stopInsert").onclick = () => { const w = currentWalk(); if (!w) return; const last = sel >= w.keys.length - 1 || w.keys[sel + 1]?.cut; if (editStop(last ? { insert: { ...currentView(), seconds: 4 } } : { insert: null }, last ? "A new stop after this one, at the view on screen." : "A new stop halfway to the next one: drag it or type its position.")) chooseStop(sel + 1, { go: true }); };
$("stopDup").onclick = () => { if (editStop({ duplicate: true }, "The camera now holds here for 2 s (the copy's seconds set how long).")) chooseStop(sel + 1); };
$("stopDel").onclick = () => { if (editStop({ remove: true }, "Stop removed: the move around it takes the time of both moves.")) chooseStop(Math.min(sel, currentWalk().keys.length - 1)); };
$("stopEarlier").onclick = () => { if (editStop({ to: sel }, "Moved one place earlier.")) chooseStop(sel - 1); }; $("stopLater").onclick = () => { if (editStop({ to: sel + 2 }, "Moved one place later.")) chooseStop(sel + 1); };
$("pathPlane").addEventListener("change", draw);
// the drawing: click chooses the nearest stop, dragging moves it in the two directions shown (its target moves along, so it keeps looking the same way)
const at = (e) => { const c = $("pathMap"), r = c.getBoundingClientRect(); return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)]; };
$("pathMap").addEventListener("pointerdown", (e) => { const w = currentWalk(); if (!w || w.keys.length < 2) return; const f = fit(w), [px, py] = at(e); let best = -1, bd = 14 * f.dpr; w.keys.forEach((k, i) => { const d = Math.hypot(f.x(k.position[f.a]) - px, f.y(k.position[f.b]) - py); if (d < bd) { bd = d; best = i; } });
  if (best < 0) return; sel = best; show(); drag = { f, moved: false, from: w.keys[best].position.slice(), target: w.keys[best].target.slice() }; $("pathMap").setPointerCapture?.(e.pointerId); });
$("pathMap").addEventListener("pointermove", (e) => { if (!drag) return; const w = currentWalk(), k = w?.keys[sel]; if (!k) return; const [px, py] = at(e), [u, v] = drag.f.back(px, py); const p = drag.from.slice(); p[drag.f.a] = u; p[drag.f.b] = v; const t = drag.target.map((x, i) => x + p[i] - drag.from[i]); k.position = p; k.target = t; drag.moved = true; delete w._curves; delete w._times; show(); });
const drop = () => { if (!drag) return; const d = drag; drag = null; const w = currentWalk(), k = w?.keys[sel]; if (!k || !d.moved) return; const set = { position: k.position.map(n2), target: k.target.map(n2) }; k.position = d.from; k.target = d.target; if (editStop({ set }, `Stop ${sel + 1} moved to ${set.position.join(", ")}.`)) aim(currentWalk().keys[sel]); };
$("pathMap").addEventListener("pointerup", drop); $("pathMap").addEventListener("pointercancel", drop);
document.addEventListener("bimja:walks", () => { if (!drag) show(); }); addEventListener("resize", () => { if (!$("pathEdit").hidden) draw(); }); $("pathEdit").addEventListener("toggle", () => { if ($("pathEdit").open) show(); });
show();
// The same path over the 3D view: a drawing on a canvas of its own above the view (so it is never in a photo or a video),
// redrawn with the camera. A stop is dragged along the ground at its own height; with Shift it goes up and down.
const over = $("pathOver"), ray = new THREE.Raycaster(); let drag3 = null;
const overOn = () => $("pathIn3d").checked && state.workspace === "video" && !$("pathEdit").hidden && $("pathEdit").open && !document.querySelector(".rs-busy");
/** Where a point of the model (metres, z up) is on the view, in CSS pixels, or null when it is behind the camera. */
function onView(p) { const v = new THREE.Vector3(p[0], p[2], -p[1]).project(camera); if (!(v.z > -1 && v.z < 1)) return null; const r = over.getBoundingClientRect(); return [(v.x * 0.5 + 0.5) * r.width, (0.5 - v.y * 0.5) * r.height]; }
function drawOver() {
  const w = currentWalk(), on = overOn() && !!w && w.keys.length >= 2; if (over.hidden === on) over.hidden = !on; if (!on) return; const r = over.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), W = Math.max(2, Math.round(r.width * dpr)), H = Math.max(2, Math.round(r.height * dpr)); if (over.width !== W || over.height !== H) { over.width = W; over.height = H; }
  const g = over.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height); g.lineJoin = "round"; g.lineWidth = 2.5; g.strokeStyle = "rgba(47,127,224,.95)"; g.beginPath(); let pen = false; for (const p of road(w)) { const q = p && onView(p); if (!q) { pen = false; continue; } if (pen) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); pen = true; } g.stroke();
  const many = w.keys.length > 240; w.keys.forEach((k, i) => { if (many && i !== sel && i && i < w.keys.length - 1) return; const q = onView(k.position); if (!q) return;
    if (i === sel) { const t = onView(k.target); if (t) { g.strokeStyle = "rgba(240,160,60,.9)"; g.lineWidth = 1.5; g.beginPath(); g.moveTo(q[0], q[1]); g.lineTo(t[0], t[1]); g.stroke(); g.fillStyle = "#f0a03c"; g.beginPath(); g.arc(t[0], t[1], 3, 0, 7); g.fill(); } }
    g.fillStyle = i === sel ? "#f0a03c" : i === 0 ? "#5fd08a" : "#ffffff"; g.strokeStyle = "rgba(16,21,28,.85)"; g.lineWidth = 1.5; g.beginPath(); g.arc(q[0], q[1], i === sel ? 7 : 5, 0, 7); g.fill(); g.stroke(); if (!many || i === sel) { g.font = "11px system-ui, sans-serif"; g.fillStyle = "#fff"; g.strokeStyle = "rgba(16,21,28,.85)"; g.lineWidth = 3; g.strokeText(String(i + 1), q[0] + 9, q[1] - 7); g.fillText(String(i + 1), q[0] + 9, q[1] - 7); } });
}
frameHooks.push(() => { drawOver(); return false; });
/** The stop under a point of the view (CSS pixels from the view's corner), or -1. */
function stopAt(x, y) { const w = currentWalk(); if (!w) return -1; let best = -1, bd = 12; w.keys.forEach((k, i) => { const q = onView(k.position); if (!q) return; const d = Math.hypot(q[0] - x, q[1] - y); if (d < bd) { bd = d; best = i; } }); return best; }
/** Where a stop dragged to a point of the view goes: along the ground at its height, or (lift) straight up and down. Null when the pointer does not meet that plane. */
export function dragTo(from, x, y, lift = false) {
  const r = over.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2((x / r.width) * 2 - 1, 1 - (y / r.height) * 2), camera); const o3 = ray.ray.origin, d3 = ray.ray.direction, o = [o3.x, -o3.z, o3.y], d = [d3.x, -d3.z, d3.y];
  if (lift) { const f3 = camera.getWorldDirection(new THREE.Vector3()), n = [f3.x, -f3.z, 0], len = Math.hypot(n[0], n[1]); if (len < 1e-3) return null; const den = (d[0] * n[0] + d[1] * n[1]) / len; if (Math.abs(den) < 1e-4) return null; const t = (((from[0] - o[0]) * n[0] + (from[1] - o[1]) * n[1]) / len) / den; if (!(t > 0 && t < 1e5)) return null; return [from[0], from[1], o[2] + d[2] * t]; }
  if (Math.abs(d[2]) < 1e-4) return null; const t = (from[2] - o[2]) / d[2]; if (!(t > 0 && t < 1e5)) return null; return [o[0] + d[0] * t, o[1] + d[1] * t, from[2]];
}
const viewXY = (e) => { const r = over.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
document.querySelector(".rs-view").addEventListener("pointerdown", (e) => { if (e.button !== 0 || !overOn() || e.target !== $("view")) return; const w = currentWalk(); if (!w || w.keys.length < 2) return; const [x, y] = viewXY(e), i = stopAt(x, y); if (i < 0) return;
  e.stopPropagation(); e.preventDefault(); /* the view does not orbit or pick while a stop is held */ stopPlay(); sel = i; show(); drag3 = { from: w.keys[i].position.slice(), target: w.keys[i].target.slice(), moved: false }; }, true);
addEventListener("pointermove", (e) => { if (!drag3) return; const w = currentWalk(), k = w?.keys[sel]; if (!k) return; const [x, y] = viewXY(e), p = dragTo(drag3.from, x, y, e.shiftKey); if (!p) return; k.position = p; k.target = drag3.target.map((v, i) => v + p[i] - drag3.from[i]); drag3.moved = true; delete w._curves; delete w._times; show(); });
const drop3 = () => { if (!drag3) return; const d = drag3; drag3 = null; const w = currentWalk(), k = w?.keys[sel]; if (!k || !d.moved) return; const set = { position: k.position.map(n2), target: k.target.map(n2) }; k.position = d.from; k.target = d.target; editStop({ set }, `Stop ${sel + 1} moved to ${set.position.join(", ")}.`); };
addEventListener("pointerup", drop3); addEventListener("pointercancel", drop3);
window.bimjaPath = { choose: chooseStop, edit: editStop, selected: () => sel, draw, fit: () => { const w = currentWalk(); return w ? fit(w) : null; }, onView, stopAt, dragTo, overOn };

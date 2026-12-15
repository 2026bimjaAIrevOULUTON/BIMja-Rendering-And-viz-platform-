// Sketched walkthroughs: draw a rough line over the plan and BIMja Render turns it into a camera path.
//
// walk  the line is cut at eye height through the model: points that fall in a wall or column move to the nearest free
//       spot, a stretch that crosses a wall is re-routed through the nearest opening (door, gap), the line is smoothed
//       so the camera glides instead of zig-zagging, and the camera looks ahead along the way, only as far as it can see.
// fly   the line is a drone path at a height above the floor (or the z you drew); no wall checks.
//
// Then the flow is timed: a steady walking (or flying) speed, slower through sharp turns (a maximum turning pace), and
// stops where the camera slows down, holds on a view for a few seconds and moves on. A stop can be a saved viewpoint (the
// camera passes through exactly that view) or a point on the line with something to look at. Without a line, the walk
// is routed between the stops on its own.
//
// The result is an ordinary viz path with timed keys ({pos, target, fov, t, hold}): the real-time viewer plays it, and
// the Blender engine renders it, with the same camera maths (studio/lib/shots.js). Units: metres, z up.
import { buildingBox, groundLevel, freeGrid } from "./walkthrough.js";

const r3 = (n) => Math.round(n * 1000) / 1000; const v3 = (v) => v.map(r3);
const fail = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };
const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const dist2 = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const len3 = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] ?? 0) - (a[2] ?? 0));
const pt = (p, what) => (Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(isNum) ? p.map(Number) : fail(`${what} must be [x, y] or [x, y, z] in metres`));

export const SKETCH_DEFAULTS = {
  walk: { eye_height: 1.6, speed: 1.2, turn_rate: 40, key_spacing: 1.5, look_ahead: 4, pitch_deg: -4, fov: 60, clearance: 0.45, smoothing: 1.2 },
  fly: { height: null, speed: 5, turn_rate: 22, key_spacing: 5, look_ahead: 18, pitch_deg: -18, fov: 45, clearance: 0, smoothing: 3 },
};

/** Floor height for a walk: a level by name or elevation, floor_z, or the ground floor. */
export function floorFor(scene, { level, floor_z } = {}) {
  if (isNum(floor_z)) return floor_z;
  const zOf = (l) => l.z ?? l.elevation_m ?? (isNum(l.elevation) ? l.elevation / 1000 : undefined); // elevation is in millimetres in BIMja scenes
  const L = (scene.levels || []).map((l) => ({ ...l, z: zOf(l) })).filter((l) => isNum(l.z));
  if (level !== undefined && level !== null && level !== "") {
    const want = String(level).toLowerCase(); const hit = L.find((l) => String(l.name || l.id).toLowerCase() === want) || L.find((l) => String(l.name || "").toLowerCase().includes(want));
    if (hit) return hit.z; if (isNum(Number(level))) return Number(level);
    fail(`no level ${level}; levels: ${L.map((l) => l.name || l.id).join(", ") || "none in this model (give floor_z in metres)"}`);
  }
  return groundLevel(scene);
}

// ---------------------------------------------------------------- the walkable grid at eye height
/** Cells you can stand in at height z, inside or outside, with the distance to the nearest wall: {G, ok(i), clear}. */
export function walkGrid(scene, z, extent) {
  const b = buildingBox(scene) || [extent[0], extent[1], z - 1, extent[2], extent[3], z + 3];
  const box = [Math.min(b[0], extent[0] - 3), Math.min(b[1], extent[1] - 3), b[2], Math.max(b[3], extent[2] + 3), Math.max(b[4], extent[3] + 3), b[5]];
  const G = freeGrid(scene, z, { box }); const { nx, ny, cell } = G;
  // standing room: covered and clear (a room), or open air (outdoor[k] === 0 means uncovered and not inside anything)
  const walk = new Uint8Array(nx * ny); for (let k = 0; k < walk.length; k++) walk[k] = G.free[k] || G.outdoor[k] === 0 ? 1 : 0;
  // distance to the nearest wall over that mask (two-pass chamfer, metres); the grid border counts as open
  const D = new Float32Array(nx * ny); const big = 1e9, s2 = Math.SQRT2; for (let k = 0; k < D.length; k++) D[k] = walk[k] ? big : 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (!D[k]) continue; let d = D[k];
    if (i > 0) d = Math.min(d, D[k - 1] + 1); if (j > 0) d = Math.min(d, D[k - nx] + 1); if (i > 0 && j > 0) d = Math.min(d, D[k - nx - 1] + s2); if (i < nx - 1 && j > 0) d = Math.min(d, D[k - nx + 1] + s2); D[k] = d; }
  for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) { const k = j * nx + i; if (!D[k]) continue; let d = D[k];
    if (i < nx - 1) d = Math.min(d, D[k + 1] + 1); if (j < ny - 1) d = Math.min(d, D[k + nx] + 1); if (i < nx - 1 && j < ny - 1) d = Math.min(d, D[k + nx + 1] + s2); if (i > 0 && j < ny - 1) d = Math.min(d, D[k + nx - 1] + s2); D[k] = d; }
  for (let k = 0; k < D.length; k++) D[k] = D[k] >= big ? 99 : D[k] * cell;
  const idx = (p) => { const i = Math.floor((p[0] - G.x0) / cell), j = Math.floor((p[1] - G.y0) / cell); return i < 0 || j < 0 || i >= nx || j >= ny ? -1 : j * nx + i; };
  const at = (k) => [G.x0 + ((k % nx) + 0.5) * cell, G.y0 + (((k / nx) | 0) + 0.5) * cell];
  return { G, walk, clear: D, idx, at, covered: (p) => { const k = idx(p); return k >= 0 && G.free[k] === 1; } };
}

/** Nearest cell to p with at least `need` metres to any wall, within `radius` metres; null if none. */
function snap(W, p, need, radius = 3) {
  const { G, clear, idx, at } = W; const k0 = idx(p); if (k0 >= 0 && clear[k0] >= need) return p.slice(0, 2);
  const R = Math.ceil(radius / G.cell); const ci = Math.floor((p[0] - G.x0) / G.cell), cj = Math.floor((p[1] - G.y0) / G.cell); let best = null, bd = Infinity;
  for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) { const i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= G.nx || j >= G.ny) continue; const k = j * G.nx + i; if (clear[k] < need) continue;
    const q = at(k); const d = dist2(p, q); if (d < bd) { bd = d; best = q; } }
  return best;
}
/** Every cell on the straight line a-b keeps `need` metres from walls. */
function lineClear(W, a, b, need) { const n = Math.max(1, Math.ceil(dist2(a, b) / (W.G.cell * 0.5))); for (let s = 0; s <= n; s++) { const k = W.idx([a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n]); if (k < 0 || W.clear[k] < need) return false; } return true; }
/** Shortest route a -> b over cells with `need` clearance, preferring the middle of rooms (A*). [] if there is none. */
function route(W, a, b, need, { maxCells = 400000, bias = null } = {}) {
  const { G, clear, idx, at } = W; const s = idx(a), g = idx(b); if (s < 0 || g < 0) return [];
  const { nx, cell } = G; const gi = g % nx, gj = (g / nx) | 0; const h = (k) => Math.hypot((k % nx) - gi, ((k / nx) | 0) - gj) * cell;
  const cost = new Map([[s, 0]]), prev = new Map(); const heap = [[h(s), s]]; let seen = 0;
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const N = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  while (heap.length && seen++ < maxCells) { const [, k] = pop(); if (k === g) break; const d = cost.get(k); const i = k % nx, j = (k / nx) | 0;
    for (const [di, dj, w] of N) { const x = i + di, y = j + dj; if (x < 0 || y < 0 || x >= nx || y >= G.ny) continue; const q = y * nx + x; if (clear[q] < need && q !== g) continue;
      const nd = d + w * cell * (1 + 0.8 / Math.max(0.3, clear[q]) + (bias ? bias(q) : 0)); if (nd < (cost.get(q) ?? Infinity)) { cost.set(q, nd); prev.set(q, k); push([nd + h(q), q]); } } }
  if (!prev.has(g) && s !== g) return []; const out = []; for (let k = g; k !== undefined; k = prev.get(k)) { out.push(at(k)); if (k === s) break; } return out.reverse();
}

// ---------------------------------------------------------------- polyline helpers
function resample(pts, step) { // evenly spaced points along a polyline (keeps the ends)
  if (pts.length < 2) return pts.map((p) => p.slice()); const acc = [0]; for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + len3(pts[i - 1], pts[i]));
  const total = acc[acc.length - 1]; if (total < 1e-6) return [pts[0].slice()]; const n = Math.max(1, Math.round(total / step)); const out = []; let i = 1;
  for (let s = 0; s <= n; s++) { const d = (total * s) / n; while (i < acc.length - 1 && acc[i] < d) i++; const t = (d - acc[i - 1]) / Math.max(1e-9, acc[i] - acc[i - 1]); out.push(pts[i - 1].map((v, c) => v + (pts[i][c] - v) * t)); }
  return out;
}
const lengthOf = (pts) => pts.reduce((s, p, i) => (i ? s + len3(pts[i - 1], p) : 0), 0);
/** Index of the polyline vertex nearest to p (plan distance). */
const nearestIndex = (pts, p) => { let b = 0, bd = Infinity; pts.forEach((q, i) => { const d = dist2(p, q); if (d < bd) { bd = d; b = i; } }); return { i: b, d: bd }; };
const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const angleBetween = (a, b) => { const [x, y] = [unit([a[0], a[1]]), unit([b[0], b[1]])]; return Math.acos(Math.max(-1, Math.min(1, x[0] * y[0] + x[1] * y[1]))); };

/**
 * Doors the camera passes through on a timed path (IFC GlobalIds): renders and the viewer leave these out while the
 * walkthrough plays, so a closed door leaf does not fill the screen. Samples the camera every 0.1 s.
 */
export function doorsOnPath(scene, keys, duration, cameraAt) {
  const doors = scene.elements.filter((e) => /Door/.test(e.ifc_class || "")).map((e) => { const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const p of e.parts) for (const v of p.verts) for (let c = 0; c < 3; c++) { b[c] = Math.min(b[c], v[c]); b[c + 3] = Math.max(b[c + 3], v[c]); } return { id: e.id, b }; });
  if (!doors.length) return []; const shot = { kind: "path", duration, keys }; const hit = new Set(); const m = 0.35;
  for (let t = 0; t <= duration; t += 0.1) { const p = cameraAt(shot, t).pos;
    for (const d of doors) if (!hit.has(d.id) && p[0] > d.b[0] - m && p[0] < d.b[3] + m && p[1] > d.b[1] - m && p[1] < d.b[4] + m && p[2] > d.b[2] - 0.2 && p[2] < d.b[5] + 0.5) hit.add(d.id); }
  return [...hit];
}

// ---------------------------------------------------------------- timing (shared with viz_set_path's pace option)
/**
 * Give keys their times: t = when the camera reaches the key, hold = seconds it stays. Each stretch takes its length at
 * `speed` (m/s) or the time to turn the view at `turn_rate` (degrees/s), whichever is longer; stretches that start or end
 * at a stop get extra time to slow down and speed up. Returns {keys, duration}.
 */
export function timeKeys(keys, { speed = 1.2, turn_rate = 40, holds = [], speeds = [] } = {}) {
  if (!(speed > 0 && speed < 400)) fail("speed is metres per second (0 to 400)"); if (!(turn_rate > 0 && turn_rate <= 360)) fail("turn_rate is degrees per second (0 to 360)");
  const out = []; let t = 0;
  keys.forEach((k, i) => {
    if (i > 0) { const a = keys[i - 1], v = speeds[i - 1] || speed; const d = len3(a.pos, k.pos);
      const dirA = [a.target[0] - a.pos[0], a.target[1] - a.pos[1], a.target[2] - a.pos[2]], dirB = [k.target[0] - k.pos[0], k.target[1] - k.pos[1], k.target[2] - k.pos[2]];
      const turn = (angleBetween(dirA, dirB) * 180) / Math.PI; let dt = Math.max(d / v, turn / turn_rate, 0.25);
      if ((holds[i - 1] || 0) > 0 || i === 1) dt *= 1.25; if ((holds[i] || 0) > 0 || i === keys.length - 1) dt *= 1.25; // easing out of and into a stop takes a little longer
      t += dt; }
    const hold = Math.max(0, Number(holds[i]) || 0); out.push({ pos: v3(k.pos), target: v3(k.target), fov: r3(k.fov ?? 50), t: r3(t), ...(hold ? { hold: r3(hold) } : {}) }); t += hold;
  });
  return { keys: out, duration: r3(t) };
}

// ---------------------------------------------------------------- the tracer
/**
 * Trace a sketch into a camera path. opts:
 *   points      [[x, y], ...] the line drawn over the plan (metres; z is used in fly mode). Optional when there are 2+ stops.
 *   mode        "walk" (default) or "fly"
 *   level / floor_z   which floor to walk (default the ground floor)
 *   eye_height  walk camera height above the floor (1.6)        height  fly height above the floor (default from the model)
 *   speed       m/s (walk 1.2, fly 5)     turn_rate  degrees/s (walk 40, fly 22)     key_spacing  m between keys (1.5 / 5)
 *   look_ahead  m (4 / 18)    pitch_deg  looking down (-4 / -18)    fov  vertical degrees (60 / 45)    look_at  [x, y, z] to keep the camera on
 *   clearance   m to keep from walls when walking (0.45)    smoothing  m (1.2 / 3)
 *   stops       [{viewpoint: "Entrance", hold: 3} | {at: [x, y], hold: 2, look_at: [x, y, z] | viewpoint name, speed: m/s after}]
 * viewpoints: the project's viewpoints, so stops can name them. Returns {keys, duration, report}.
 */
export function traceSketch(scene, opts = {}, viewpoints = {}) {
  const mode = opts.mode === "fly" ? "fly" : opts.mode === undefined || opts.mode === "walk" ? "walk" : fail("mode must be walk or fly");
  const D = { ...SKETCH_DEFAULTS[mode], ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined && v !== null)) };
  for (const k of ["speed", "turn_rate", "key_spacing", "look_ahead", "fov"]) if (!(Number(D[k]) > 0)) fail(`${k} must be a positive number`);
  if (!(D.fov > 5 && D.fov < 140)) fail("fov must be between 5 and 140 degrees (vertical)");
  const floor = floorFor(scene, opts); const box = buildingBox(scene) || [0, 0, floor, 10, 10, floor + 3];
  const H = Math.max(3, box[5] - floor); const camZ = mode === "walk" ? floor + Number(D.eye_height) : floor + (isNum(D.height) ? D.height : Math.max(12, H * 0.9));
  const warnings = []; const report = { mode, floor_z: r3(floor), camera_z: r3(camZ), snapped_points: 0, rerouted: 0, stops: [] };

  // stops: a viewpoint (its camera is used as it is) or a point with an optional look target
  const stops = (opts.stops || []).map((s, i) => {
    if (typeof s === "string") s = { viewpoint: s }; if (!s || typeof s !== "object") fail(`stops[${i}] must be a viewpoint name or {viewpoint | at, hold, look_at}`);
    const vp = s.viewpoint !== undefined ? viewpoints[s.viewpoint] || fail(`stops[${i}]: no viewpoint ${s.viewpoint}; viewpoints: ${Object.keys(viewpoints).join(", ") || "none"}`) : null;
    const at = vp ? vp.pos.slice() : pt(s.at, `stops[${i}].at`);
    let look = null; if (typeof s.look_at === "string") look = (viewpoints[s.look_at] || fail(`stops[${i}].look_at: no viewpoint ${s.look_at}`)).target; else if (s.look_at) look = pt(s.look_at, `stops[${i}].look_at`); else if (vp) look = vp.target;
    if (look && look.length === 2) look = [look[0], look[1], camZ]; const hold = s.hold === undefined ? 2 : Number(s.hold); if (!(hold >= 0 && hold <= 120)) fail(`stops[${i}].hold is seconds (0 to 120)`);
    if (s.speed !== undefined && !(Number(s.speed) > 0)) fail(`stops[${i}].speed must be m/s`);
    return { name: s.viewpoint || s.name || `stop ${i + 1}`, at, look, hold, exact: !!vp, fov: vp?.fov, speed: s.speed && Number(s.speed) };
  });
  let line = (opts.points || []).map((p, i) => pt(p, `points[${i}]`));
  if (line.length < 2 && stops.length < 2) fail("draw a line with two or more points, or give two or more stops");
  if (line.length < 2) line = stops.map((s) => s.at.slice()); // no sketch: go from stop to stop
  const extent = [Math.min(...line.map((p) => p[0]), ...stops.map((s) => s.at[0])), Math.min(...line.map((p) => p[1]), ...stops.map((s) => s.at[1])), Math.max(...line.map((p) => p[0]), ...stops.map((s) => s.at[0])), Math.max(...line.map((p) => p[1]), ...stops.map((s) => s.at[1]))];
  report.sketch_length_m = r3(lengthOf(line.map((p) => [p[0], p[1]])));

  // 1. the line in plan, dense; stops pinned to the nearest place on it (added at the ends when they are off the line)
  let plan = resample(line.map((p) => (mode === "fly" ? [p[0], p[1], isNum(p[2]) ? p[2] : camZ] : [p[0], p[1]])), mode === "walk" ? 0.5 : 2);
  const pinned = new Map(); // index in plan -> stop
  for (const s of stops) { const { i, d } = nearestIndex(plan, s.at);
    if (d > Math.max(6, D.key_spacing * 3)) { const first = dist2(plan[0], s.at) < dist2(plan[plan.length - 1], s.at); if (first) { plan.unshift(s.at.slice(0, plan[0].length)); for (const [k, v] of [...pinned].sort((a, b) => b[0] - a[0])) { pinned.delete(k); pinned.set(k + 1, v); } pinned.set(0, s); } else { plan.push(s.at.slice(0, plan[0].length)); pinned.set(plan.length - 1, s); } warnings.push(`${s.name} is ${r3(d)} m from the line; the path ${first ? "starts" : "ends"} there`); }
    else { plan[i] = s.at.slice(0, plan[i].length); if (pinned.has(i)) warnings.push(`${s.name} and ${pinned.get(i).name} fall on the same spot of the line`); pinned.set(i, s); } }

  let W = null;
  if (mode === "walk") {
    // 2. walls. The walk goes from anchor to anchor: the ends, the stops, and every corner you drew that stands in free
    //    space (a corner drawn inside a wall is left out). Each stretch is routed over the floor at eye height, as close to
    //    your line as the walls allow, so a line drawn through a wall finds the nearest door instead of zig-zagging.
    W = walkGrid(scene, camZ, extent); const need = Math.max(0, Number(D.clearance)); report.grid_cell_m = W.G.cell;
    const place = (p, s) => { if (s?.exact) return p.slice(0, 2); const q = snap(W, p, need) || snap(W, p, need * 0.5, 5); if (q && dist2(p, q) > 0.05) report.snapped_points++; return q; };
    const anchors = new Map([[0, null], [plan.length - 1, null]]); for (const [i, st] of pinned) anchors.set(i, st);
    for (const v of line.slice(1, -1)) { const { i } = nearestIndex(plan, v); if (anchors.has(i)) continue; const q = snap(W, v, need); if (q && dist2(q, v) <= 0.6) anchors.set(i, null); }
    const order = [...anchors.keys()].sort((a, b) => a - b); const out = []; const keep = new Map(); let blocked = 0;
    const segDist = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t); };
    let from = null;
    order.forEach((ai, n) => { const st = anchors.get(ai); let q = place(plan[ai], st); if (!q) { q = plan[ai].slice(0, 2); blocked++; }
      if (from) { const leg = plan.slice(order[n - 1], ai + 1); const bias = (k) => { const c = W.at(k); let d = Infinity; for (let j = 1; j < leg.length; j++) d = Math.min(d, segDist(c, leg[j - 1], leg[j])); return 0.8 * Math.min(d, 4) ** 2; };
        let r = lineClear(W, from, q, need * 0.6) ? [from, q] : route(W, from, q, need * 0.6, { bias }); if (r.length < 2) r = route(W, from, q, need * 0.3, { bias });
        if (r.length < 2) { blocked++; r = [from, q]; } else if (r.length > 2) report.rerouted++;
        out.push(...r.slice(1, -1)); }
      if (st || n === 0 || n === order.length - 1 || anchors.has(ai)) keep.set(out.length, st); out.push(q); from = q; });
    if (blocked) warnings.push(`${blocked} part(s) of the line found no free way through at ${r3(camZ - floor)} m eye height; check the path in the viewer`);
    // loops: a route that comes back to where it was (two stretches meeting in a doorway) is cut short; anchors stay
    let P = out.map((p, i) => ({ p, i }));
    for (let i = 0; i < P.length; i++) for (let j = Math.min(P.length - 1, i + 400); j > i + 2; j--) { if (dist2(P[i].p, P[j].p) > 0.35) continue; const mid = P.slice(i + 1, j); if (mid.some((m) => keep.has(m.i))) continue; if (lengthOf(mid.map((m) => m.p)) < 1.5) continue; P.splice(i + 1, j - i - 1); break; }
    // straighten the grid steps: skip points while the straight line keeps clear of walls and stays near the route
    const S = [P[0]]; let a = 0;
    while (a < P.length - 1) { let b = a + 1;
      for (let c = a + 2; c < P.length; c++) { if (keep.has(P[c - 1].i)) break; if (!lineClear(W, P[a].p, P[c].p, need * 0.8)) break; let near = true; for (let m = a + 1; m < c; m++) if (segDist(P[m].p, P[a].p, P[c].p) > 0.6) { near = false; break; } if (!near) break; b = c; }
      S.push(P[b]); a = b; }
    // dense again, then smooth: pull each point towards its neighbours while it keeps clear of walls (anchors stay put)
    const dense = []; const pinOut = new Map();
    S.forEach((e, n) => { if (n) { const seg = resample([S[n - 1].p, e.p], 0.5); dense.push(...seg.slice(1, -1)); } if (keep.has(e.i)) { const st = keep.get(e.i); if (st) pinOut.set(dense.length, st); } dense.push(e.p); });
    const fixed = new Set([0, dense.length - 1, ...pinOut.keys()]); plan = dense;
    const passes = Math.max(1, Math.round(Number(D.smoothing) / 0.25));
    for (let it = 0; it < passes; it++) plan = plan.map((p, i) => { if (fixed.has(i)) return p; const q = [(plan[i - 1][0] + 2 * p[0] + plan[i + 1][0]) / 4, (plan[i - 1][1] + 2 * p[1] + plan[i + 1][1]) / 4]; const k = W.idx(q); return k >= 0 && W.clear[k] >= need * 0.8 ? q : p; });
    pinned.clear(); for (const [k, v] of pinOut) pinned.set(k, v);
  } else {
    const passes = Math.max(1, Math.round(Number(D.smoothing) / 1)); for (let it = 0; it < passes; it++) plan = plan.map((p, i) => (i === 0 || i === plan.length - 1 || pinned.has(i) ? p : p.map((v, c) => (plan[i - 1][c] + 2 * v + plan[i + 1][c]) / 4)));
  }

  // 3. keys every key_spacing metres, with each stop as a key of its own
  const cuts = [0, ...[...pinned.keys()].filter((k) => k > 0 && k < plan.length - 1).sort((a, b) => a - b), plan.length - 1];
  const pos = []; const arcs = []; let stopAt = new Map(); const planAcc = [0]; for (let i = 1; i < plan.length; i++) planAcc.push(planAcc[i - 1] + len3(plan[i - 1], plan[i]));
  for (let c = 0; c < cuts.length - 1; c++) { const leg = plan.slice(cuts[c], cuts[c + 1] + 1); const L = lengthOf(leg); const pts = leg.length > 1 && L > 0.01 ? resample(leg, Number(D.key_spacing)) : [leg[0]];
    const arcOf = (j) => planAcc[cuts[c]] + (pts.length > 1 ? (L * j) / (pts.length - 1) : 0);
    if (c === 0) { if (pinned.has(0)) stopAt.set(0, pinned.get(0)); pos.push(pts[0]); arcs.push(arcOf(0)); }
    pts.slice(1).forEach((p, j) => { pos.push(p); arcs.push(arcOf(j + 1)); }); if (pinned.has(cuts[c + 1])) stopAt.set(pos.length - 1, pinned.get(cuts[c + 1])); }
  if (pos.length < 2) fail("the traced path is too short; draw a longer line");
  if (W) { // the camera follows a curve through the keys: where that curve cuts a corner into a wall, add a key from the line there
    const onPlan = (sArc) => { let i = 1; while (i < planAcc.length - 1 && planAcc[i] < sArc) i++; const t = (sArc - planAcc[i - 1]) / Math.max(1e-9, planAcc[i] - planAcc[i - 1]); return plan[i - 1].map((v, c) => v + (plan[i][c] - v) * t); };
    const cr = (a, b, c, d, u) => 0.5 * (2 * b + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
    const minClear = Math.min(0.2, Number(D.clearance) * 0.5);
    for (let it = 0; it < 5; it++) { const ins = [];
      for (let i = 0; i < pos.length - 1; i++) { const [p0, p1, p2, p3] = [pos[Math.max(0, i - 1)], pos[i], pos[i + 1], pos[Math.min(pos.length - 1, i + 2)]];
        for (let u = 0.1; u < 1; u += 0.1) { const k = W.idx([cr(p0[0], p1[0], p2[0], p3[0], u), cr(p0[1], p1[1], p2[1], p3[1], u)]); if (k < 0 || !W.walk[k] || W.clear[k] < minClear) { if (arcs[i + 1] - arcs[i] > 0.3) ins.push(i); break; } } }
      if (!ins.length) break;
      for (const i of ins.reverse()) { const sArc = (arcs[i] + arcs[i + 1]) / 2; pos.splice(i + 1, 0, onPlan(sArc)); arcs.splice(i + 1, 0, sArc); stopAt = new Map([...stopAt].map(([k, v]) => [k > i ? k + 1 : k, v])); }
      report.corner_keys = (report.corner_keys || 0) + ins.length; } }
  const along = [0]; for (let i = 1; i < pos.length; i++) along.push(along[i - 1] + dist2(pos[i - 1], pos[i]));
  const zOf = (i) => (mode === "fly" ? pos[i][2] : camZ);

  // 4. where the camera looks: ahead along the path (only as far as it can see when walking), turned towards a stop's
  //    view as it gets close, or always at look_at
  const total = along[along.length - 1]; const pitch = Math.tan((Number(D.pitch_deg) * Math.PI) / 180);
  const pointAt = (s) => { s = Math.max(0, Math.min(total, s)); let i = 1; while (i < along.length - 1 && along[i] < s) i++; const t = (s - along[i - 1]) / Math.max(1e-9, along[i] - along[i - 1]); return [pos[i - 1][0] + (pos[i][0] - pos[i - 1][0]) * t, pos[i - 1][1] + (pos[i][1] - pos[i - 1][1]) * t]; };
  const sees = (a, b) => !W || lineClear(W, a, b, 0.05);
  const aheadDir = (i) => { const p = pos[i]; for (let L = Number(D.look_ahead); L >= 1; L -= 0.5) { const q = pointAt(along[i] + L); if (dist2(p, q) > 0.6 && sees(p, q)) return unit([q[0] - p[0], q[1] - p[1]]); }
    const q = pointAt(along[i] - 1.5), r = pointAt(along[i] + 1.5); return unit(dist2(q, r) > 0.1 ? [r[0] - q[0], r[1] - q[1]] : [1, 0]); };
  const blend = Math.max(Number(D.look_ahead), Number(D.key_spacing) * 2);
  const stopIdx = [...stopAt.keys()];
  const keys = pos.map((p, i) => {
    const z = zOf(i); const fix = D.look_at ? pt(D.look_at, "look_at") : null;
    let dir = fix ? unit([fix[0] - p[0], fix[1] - p[1], (fix[2] ?? z) - z]) : (() => { const a = aheadDir(i); return unit([a[0], a[1], pitch]); })();
    let fov = Number(D.fov);
    // near a stop with its own view: turn towards it
    for (const k of stopIdx) { const s = stopAt.get(k); if (!s.look) continue; const d = Math.abs(along[i] - along[k]); if (d > blend) continue;
      const sp = k === i ? (s.exact ? s.at : [p[0], p[1], z]) : [p[0], p[1], z]; const sd = unit([s.look[0] - sp[0], s.look[1] - sp[1], (s.look[2] ?? z) - sp[2]]); const w = 1 - d / blend;
      const e = w * w * (3 - 2 * w); dir = unit(dir.map((v, c) => v * (1 - e) + sd[c] * e)); if (s.fov) fov = fov * (1 - e) + s.fov * e; }
    const s = stopAt.get(i); const P = s?.exact ? s.at.slice() : [p[0], p[1], z];
    const aim = s?.exact && s.look ? s.look : [P[0] + dir[0] * 10, P[1] + dir[1] * 10, P[2] + dir[2] * 10];
    return { pos: P, target: aim, fov };
  });
  // a stop's own camera (viewpoint) can be higher or lower than eye height: glide to it over the blend distance
  for (const k of stopIdx) { const s = stopAt.get(k); if (!s.exact) continue; const dz = s.at[2] - zOf(k); if (Math.abs(dz) < 0.05) continue;
    keys.forEach((key, i) => { if (i === k) return; const d = Math.abs(along[i] - along[k]); if (d < blend * 1.5) { const w = 1 - d / (blend * 1.5); const e = w * w * (3 - 2 * w); key.pos[2] += dz * e; key.target[2] += dz * e; } }); }

  // 5. timing: steady pace, slower through turns, holds at the stops
  const holds = keys.map((_, i) => stopAt.get(i)?.hold || 0); const speeds = []; let v = Number(D.speed);
  keys.forEach((_, i) => { const s = stopAt.get(i); if (s?.speed) v = s.speed; speeds[i] = v; });
  const timedPath = timeKeys(keys, { speed: Number(D.speed), turn_rate: Number(D.turn_rate), holds, speeds });
  report.stops = stopIdx.sort((a, b) => a - b).map((k) => ({ name: stopAt.get(k).name, key: k, at_s: timedPath.keys[k].t, hold_s: holds[k] }));
  // indoors when most of the walk is under a roof: renders use the interior exposure
  if (W) { const inside = pos.filter((p) => W.covered(p)).length / pos.length; report.indoors_share = r3(inside); }
  report.length_m = r3(lengthOf(keys.map((k) => k.pos))); report.keys = keys.length; report.duration_s = timedPath.duration;
  report.average_speed = r3(report.length_m / Math.max(0.1, timedPath.duration - holds.reduce((a, b) => a + b, 0)));
  report.warnings = warnings;
  return { keys: timedPath.keys, duration: timedPath.duration, plan: plan.map((p) => v3(p.slice(0, 2))), report };
}

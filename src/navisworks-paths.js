// Camera paths for Navisworks walkthroughs drawn from the model itself, not planned from the site. MIT licence, see LICENSE.
// See docs/NAVISWORKS-STUDIO.md.
//
//   centreline(triangles)        the middle line of a selected element seen from above (an asphalt road, a footpath, a
//                                corridor floor): top faces rasterised, thinned to a one-cell line, longest run kept.
//   planAlongPath(points, opt)   a walkthrough plan (the same format as navisworks_walkthrough_plan) that drives, walks or
//                                flies along a line: eye height, speed, look-ahead, lane offset.
//   redline / image paths        a line sketched as a Navisworks redline on a top view, or drawn on a plan image or a
//                                screenshot, mapped onto the ground plane.
//
// Heavy models: only the selected items' triangles are read (POST /api/selection/footprint, capped by count and time), never
// the whole model. Frame: metres, z up, absolute model coordinates, like every other walkthrough call.
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs"; import { inflateSync } from "node:zlib"; import { dirname, resolve, join } from "node:path";
import { bridgeCall, lookRotation, viewpointCamera, rotate } from "./navisworks.js";
import { checkPlan, retime, savePlan, DEFAULTS } from "./navisworks-walkthrough.js";
import { renderStill } from "./navisworks-render.js";

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r3 = (n) => Math.round(n * 1000) / 1000; const v3r = (v) => v.map(r3);
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const isNum = (x) => typeof x === "number" && Number.isFinite(x);

// ------------------------------------------------------------------ raster skeletons (shared by roads and drawn lines)
/** Zhang-Suen thinning of a 0/1 grid (Uint8Array, w x h), in place. Leaves a line one cell wide. */
export function thin(g, w, h) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : g[y * w + x]);
  let changed = true; const del = [];
  for (let pass = 0; changed && pass < 400; pass++) {
    changed = false;
    for (const step of [0, 1]) {
      del.length = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!g[y * w + x]) continue;
        const p = [at(x, y - 1), at(x + 1, y - 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1), at(x - 1, y + 1), at(x - 1, y), at(x - 1, y - 1)];
        const b = p.reduce((s, v) => s + v, 0); if (b < 2 || b > 6) continue;
        let a = 0; for (let i = 0; i < 8; i++) if (!p[i] && p[(i + 1) % 8]) a++; if (a !== 1) continue;
        if (step === 0 ? p[0] * p[2] * p[4] || p[2] * p[4] * p[6] : p[0] * p[2] * p[6] || p[0] * p[4] * p[6]) continue;
        del.push(y * w + x);
      }
      for (const i of del) g[i] = 0; if (del.length) changed = true;
    }
  }
  return g;
}

/** The longest run through a thinned grid, as [[x, y], ...] cells (two breadth-first searches; loops are cut). */
export function longestRun(g, w, h) {
  const nb = (i) => { const x = i % w, y = (i / w) | 0; const out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h && g[Y * w + X]) out.push(Y * w + X); }
    return out; };
  const bfs = (s) => { const prev = new Map([[s, -1]]); const dist = new Map([[s, 0]]); const q = [s]; let far = s;
    for (let k = 0; k < q.length; k++) { const i = q[k]; for (const j of nb(i)) if (!prev.has(j)) { prev.set(j, i); dist.set(j, dist.get(i) + 1); q.push(j); if (dist.get(j) > dist.get(far)) far = j; } }
    return { far, prev, size: q.length }; };
  // the largest piece: start from every unvisited cell, keep the piece with the longest run
  const seen = new Uint8Array(w * h); let best = [];
  for (let i = 0; i < w * h; i++) {
    if (!g[i] || seen[i]) continue;
    const a = bfs(i); for (const k of a.prev.keys()) seen[k] = 1; if (a.size < 2) continue;
    const b = bfs(a.far); const run = []; for (let c = b.far; c !== -1; c = b.prev.get(c)) run.push([c % w, (c / w) | 0]);
    if (run.length > best.length) best = run;
  }
  return best;
}

/** Douglas-Peucker in 2D (on [x, y, ...] points; extra values ride along). */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.slice(); const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; const st = [[0, pts.length - 1]];
  while (st.length) { const [a, b] = st.pop(); let m = -1, md = tol;
    const [ax, ay] = pts[a], [bx, by] = pts[b]; const L = Math.hypot(bx - ax, by - ay) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L; if (d > md) { md = d; m = i; } }
    if (m > 0) { keep[m] = 1; st.push([a, m], [m, b]); } }
  return pts.filter((_, i) => keep[i]);
}

/** Chaikin corner cutting (keeps the end points), n rounds. */
export function smooth(pts, n = 2) {
  let p = pts; for (let r = 0; r < n && p.length > 2; r++) { const q = [p[0]];
    for (let i = 0; i < p.length - 1; i++) { const a = p[i], b = p[i + 1]; q.push(a.map((v, k) => 0.75 * v + 0.25 * b[k]), a.map((v, k) => 0.25 * v + 0.75 * b[k])); }
    q.push(p[p.length - 1]); p = q; }
  return p;
}

/** Points every `step` metres along a polyline (2D distance; z interpolated). */
export function resample(pts, step) {
  if (pts.length < 2) return pts.slice(); const out = [pts[0]]; let carry = 0;
  for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i]; const L = d2(a, b); let s = step - carry;
    while (s <= L) { const u = s / L; out.push(a.map((v, k) => v + (b[k] - v) * u)); s += step; } carry = L - (s - step); }
  const last = pts[pts.length - 1]; if (d2(out[out.length - 1], last) > step * 0.25) out.push(last); else out[out.length - 1] = last;
  return out;
}
export const pathLength = (pts) => pts.reduce((s, p, i) => (i ? s + d2(pts[i - 1], p) : 0), 0);

// ------------------------------------------------------------------ 1. a road's middle line from its triangles
/**
 * The middle line of a flat element seen from above. triangles: flat [x,y,z, x,y,z, x,y,z, ...] in metres. Only faces that
 * point up (normal z > 0.3) count. Returns { points: [[x, y, z]], length_m, width_m, cell_m, faces }.
 */
export function centreline(triangles, { cell_m, max_cells = 1200 * 1200 } = {}) {
  if (!(triangles?.length >= 9) || triangles.length % 9) fail("triangles must be a flat list of x, y, z (9 numbers a triangle)");
  const up = []; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < triangles.length; i += 9) { const t = triangles.slice(i, i + 9);
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2], vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const nl = Math.hypot(nx, ny, nz); if (nl < 1e-12 || Math.abs(nz / nl) < 0.3) continue;
    up.push(t); for (let k = 0; k < 9; k += 3) { x0 = Math.min(x0, t[k]); y0 = Math.min(y0, t[k + 1]); x1 = Math.max(x1, t[k]); y1 = Math.max(y1, t[k + 1]); } }
  if (!up.length) fail("the selection has no faces that point up: select a road, path or floor surface");
  const W = x1 - x0, H = y1 - y0; let c = cell_m || Math.max(0.1, Math.max(W, H) / 600); while ((W / c + 3) * (H / c + 3) > max_cells) c *= 1.5;
  const w = Math.ceil(W / c) + 3, h = Math.ceil(H / c) + 3; const g = new Uint8Array(w * h); const zt = new Float32Array(w * h).fill(-Infinity);
  const ox = x0 - c, oy = y0 - c;
  for (const t of up) { // fill each triangle's cells (centre-of-cell test), keep the highest z per cell
    const P = [[(t[0] - ox) / c, (t[1] - oy) / c, t[2]], [(t[3] - ox) / c, (t[4] - oy) / c, t[5]], [(t[6] - ox) / c, (t[7] - oy) / c, t[8]]];
    const minx = Math.max(0, Math.floor(Math.min(P[0][0], P[1][0], P[2][0]))), maxx = Math.min(w - 1, Math.ceil(Math.max(P[0][0], P[1][0], P[2][0])));
    const miny = Math.max(0, Math.floor(Math.min(P[0][1], P[1][1], P[2][1]))), maxy = Math.min(h - 1, Math.ceil(Math.max(P[0][1], P[1][1], P[2][1])));
    const den = (P[1][1] - P[2][1]) * (P[0][0] - P[2][0]) + (P[2][0] - P[1][0]) * (P[0][1] - P[2][1]); if (Math.abs(den) < 1e-12) continue;
    for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) { const px = x + 0.5, py = y + 0.5;
      const a = ((P[1][1] - P[2][1]) * (px - P[2][0]) + (P[2][0] - P[1][0]) * (py - P[2][1])) / den, b = ((P[2][1] - P[0][1]) * (px - P[2][0]) + (P[0][0] - P[2][0]) * (py - P[2][1])) / den, cc = 1 - a - b;
      if (a < -1e-6 || b < -1e-6 || cc < -1e-6) continue; const i = y * w + x; g[i] = 1; const z = a * P[0][2] + b * P[1][2] + cc * P[2][2]; if (z > zt[i]) zt[i] = z; } }
  const filled = g.reduce((s, v) => s + v, 0); if (filled < 3) fail("the selection is too small to follow (fewer than 3 cells): give a smaller cell_m");
  const zOf = (x, y) => { for (let r = 0; r < 4; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h && zt[Y * w + X] > -Infinity) return zt[Y * w + X]; } return 0; };
  const sk = thin(g.slice(), w, h); const run = longestRun(sk, w, h); if (run.length < 2) fail("could not find a line through the selection");
  let pts = run.map(([x, y]) => [ox + (x + 0.5) * c, oy + (y + 0.5) * c, zOf(x, y)]);
  // simplify, then resample densely before rounding the bends, so the line stays on the road at corners (Chaikin on long
  // segments would cut a corner by a quarter of the segment), then thin out the straight runs again
  pts = simplify(smooth(resample(simplify(pts, c * 1.2), Math.max(c * 3, 0.5)), 2), c * 0.5).map(v3r);
  return { points: pts, length_m: r3(pathLength(pts)), width_m: r3((filled * c * c) / Math.max(c, pathLength(pts))), cell_m: r3(c), faces: up.length };
}

// ------------------------------------------------------------------ 2. a walkthrough plan along a line
export const PATH_MODES = Object.freeze({
  drive: { height: 1.2, speed: 8, look_ahead: 18, fov: 55, label: "Drive" },
  walk: { height: DEFAULTS.eye_height, speed: DEFAULTS.walk_speed, look_ahead: 6, fov: 60, label: "Walk" },
  drone: { height: 25, speed: 6, look_ahead: 30, fov: 50, label: "Drone" },
});

/**
 * A walkthrough plan that follows a line on the ground. points: [[x, y, z]] (z = the ground under the line).
 * opt: mode drive | walk | drone, height (m above the line), speed (m/s), look_ahead (m), lane_offset (m, + to the right),
 * reverse, key_every_s (seconds between keys, default 2), pause_start / pause_end (s), fov, name, look_down (drone, degrees).
 */
export function planAlongPath(points, opt = {}) {
  if (!Array.isArray(points) || points.length < 2 || !points.every((p) => Array.isArray(p) && p.length >= 2 && p.every(isNum))) fail("points must be two or more [x, y, z] in metres");
  const mode = opt.mode || "drive"; const M = PATH_MODES[mode] || fail(`mode must be ${Object.keys(PATH_MODES).join(", ")}`);
  const o = { ...M, key_every_s: 2, pause_start: 1, pause_end: 2, lane_offset: 0, look_down: 25, ...Object.fromEntries(Object.entries(opt).filter(([, v]) => v != null)) };
  for (const k of ["height", "speed", "look_ahead", "key_every_s"]) if (!(o[k] > 0 && o[k] < 2000)) fail(`${k} must be a positive number`);
  let pts = points.map((p) => [p[0], p[1], isNum(p[2]) ? p[2] : 0]); if (o.reverse) pts = pts.reverse();
  const L = pathLength(pts); if (L < 1) fail("the line is shorter than 1 m");
  const step = Math.max(0.5, Math.min(L / 2, o.speed * o.key_every_s)); const S = resample(pts, step);
  const along = (s) => { let acc = 0; for (let i = 1; i < pts.length; i++) { const l = d2(pts[i - 1], pts[i]); if (acc + l >= s) { const u = (s - acc) / (l || 1); return pts[i - 1].map((v, k) => v + (pts[i][k] - v) * u); } acc += l; } return pts[pts.length - 1]; };
  let s = 0; const keys = [];
  S.forEach((p, i) => {
    if (i) s += d2(S[i - 1], p);
    const ahead = along(Math.min(L, s + o.look_ahead)); let dx = ahead[0] - p[0], dy = ahead[1] - p[1];
    if (Math.hypot(dx, dy) < 1e-6) { const q = S[i - 1] || S[i + 1]; dx = p[0] - q[0]; dy = p[1] - q[1]; if (i === 0) { dx = -dx; dy = -dy; } }
    const l = Math.hypot(dx, dy) || 1; const right = [dy / l, -dx / l];
    const pos = [p[0] + right[0] * o.lane_offset, p[1] + right[1] * o.lane_offset, p[2] + o.height];
    let target = [ahead[0] + right[0] * o.lane_offset, ahead[1] + right[1] * o.lane_offset, ahead[2] + o.height];
    if (mode === "drone") { const drop = Math.tan((o.look_down * Math.PI) / 180) * o.look_ahead; target = [target[0], target[1], pos[2] - drop]; }
    if (Math.hypot(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]) < 1e-3) target = [pos[0] + dx / l, pos[1] + dy / l, pos[2]];
    keys.push({ name: i === 0 ? `${M.label} start` : i === S.length - 1 ? `${M.label} end` : `${M.label} ${String(i).padStart(3, "0")}`, kind: "path", pos: v3r(pos), target: v3r(target), fov: o.fov, pause: 0, speed: o.speed, cut_before: false });
  });
  keys[0].pause = o.pause_start; keys[keys.length - 1].pause = o.pause_end;
  const plan = retime({ format: "bimja-walkthrough-plan", version: 1, name: o.name || `${M.label} along the path`, frame: "metres, z up, absolute model coordinates",
    options: { mode, height: o.height, speed: o.speed, look_ahead: o.look_ahead, lane_offset: o.lane_offset, key_every_s: o.key_every_s }, keys, warnings: [],
    note: "The camera follows the line at a steady height; it does not know where walls, trees or signs are. Play it back in Navisworks and move any key that passes through something." });
  plan.summary = { keys: keys.length, seconds: plan.duration, length_m: r3(L), mode };
  return checkPlan(plan);
}

// ------------------------------------------------------------------ 3. screen points -> ground
/** The ray through pixel (px, py) of a w x h view from a Navisworks-style camera { position, rotation, fov_v_deg, projection, ortho_height_m }. */
export function pixelRay(cam, w, h, px, py) {
  if (!(w > 0 && h > 0)) fail("view width and height are required");
  const q = cam.rotation || [0, 0, 0, 1]; const fwd = rotate(q, [0, 0, -1]), upv = rotate(q, [0, 1, 0]), rgt = rotate(q, [1, 0, 0]);
  const nx = (2 * (px + 0.5)) / w - 1, ny = 1 - (2 * (py + 0.5)) / h; const asp = w / h;
  if (cam.projection === "orthographic") { const hh = (cam.ortho_height_m || fail("an orthographic camera needs ortho_height_m")) / 2;
    return { origin: cam.position.map((v, k) => v + rgt[k] * nx * hh * asp + upv[k] * ny * hh), dir: fwd }; }
  const t = Math.tan(((cam.fov_v_deg ?? 45) * Math.PI) / 360);
  const d = fwd.map((v, k) => v + rgt[k] * nx * t * asp + upv[k] * ny * t); const l = Math.hypot(...d);
  return { origin: cam.position.slice(), dir: d.map((v) => v / l) };
}
/** Where a ray meets the horizontal plane z = groundZ, or null if it never does. */
export function rayToGround(ray, groundZ) { if (Math.abs(ray.dir[2]) < 1e-9) return null; const s = (groundZ - ray.origin[2]) / ray.dir[2]; if (s <= 0) return null; return ray.origin.map((v, k) => v + ray.dir[k] * s); }

/** A 2D affine map fitted to point pairs [[from, to], ...] (least squares; two pairs give a rotation, scale and shift). */
export function fitMap(pairs) {
  if (!Array.isArray(pairs) || pairs.length < 2) fail("give two or more point pairs");
  if (pairs.length === 2) { // similarity from two pairs
    const [[a, A], [b, B]] = pairs; const v = [b[0] - a[0], b[1] - a[1]], V = [B[0] - A[0], B[1] - A[1]]; const vl = Math.hypot(...v); if (vl < 1e-9) fail("the two points are the same");
    const s = Math.hypot(...V) / vl, ang = Math.atan2(V[1], V[0]) - Math.atan2(v[1], v[0]); const c = s * Math.cos(ang), sn = s * Math.sin(ang);
    const m = [c, -sn, A[0] - (c * a[0] - sn * a[1]), sn, c, A[1] - (sn * a[0] + c * a[1])]; return (p) => [m[0] * p[0] + m[1] * p[1] + m[2], m[3] * p[0] + m[4] * p[1] + m[5]];
  }
  // normal equations for [x y 1] -> X and -> Y
  const N = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
  for (const [p, P] of pairs) { const r = [p[0], p[1], 1]; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) N[i][j] += r[i] * r[j]; bx[i] += r[i] * P[0]; by[i] += r[i] * P[1]; } }
  const solve = (A, b) => { const M = A.map((r, i) => [...r, b[i]]); for (let i = 0; i < 3; i++) { let p = i; for (let k = i + 1; k < 3; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k; [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-12) fail("the points are in a line: give points that are not all in a row"); for (let k = 0; k < 3; k++) if (k !== i) { const f = M[k][i] / M[i][i]; for (let j = i; j < 4; j++) M[k][j] -= f * M[i][j]; } }
    return M.map((r, i) => r[3] / r[i]); };
  const X = solve(N, bx), Y = solve(N, by); return (p) => [X[0] * p[0] + X[1] * p[1] + X[2], Y[0] * p[0] + Y[1] * p[1] + Y[2]];
}

/** Every polyline in an unknown redline structure: arrays of [x, y] or of {x, y} / {X, Y}, longest first. */
export function redlinePolylines(data) {
  const out = []; const seen = new Set();
  const pt = (v) => (Array.isArray(v) && v.length >= 2 && isNum(v[0]) && isNum(v[1]) ? [v[0], v[1]] : v && typeof v === "object" && isNum(v.x ?? v.X) && isNum(v.y ?? v.Y) ? [v.x ?? v.X, v.y ?? v.Y] : null);
  const walk = (v, depth) => { if (!v || typeof v !== "object" || depth > 12 || seen.has(v)) return; seen.add(v);
    if (Array.isArray(v) && v.length >= 2) { const pts = v.map(pt); if (pts.every(Boolean)) { out.push(pts); return; } }
    if (Array.isArray(v) && v.length >= 4 && v.length % 2 === 0 && v.every(isNum)) { const pts = []; for (let i = 0; i < v.length; i += 2) pts.push([v[i], v[i + 1]]); out.push(pts); return; }
    for (const c of Array.isArray(v) ? v : Object.values(v)) walk(c, depth + 1); };
  walk(typeof data === "string" ? JSON.parse(data) : data, 0);
  return out.sort((a, b) => pathLength(b) - pathLength(a));
}

/**
 * Redline points -> ground points. r is GET /api/redlines: { camera, view: {width, height}, corners: [[cx, cy] for the
 * screen corners top-left, top-right, bottom-left, bottom-right in the redline's own units], redlines }. With no corners,
 * the redline points are taken as pixels.
 */
export function redlineToGround(r, { ground_z = 0, which = "longest" } = {}) {
  const lines = redlinePolylines(r.redlines); if (!lines.length) fail("no redline lines in this viewpoint: draw a line or freehand cloud with Review > Redline on a top view, then try again");
  const W = r.view?.width, H = r.view?.height; if (!(W > 0 && H > 0)) fail("the add-in did not give the view size");
  const toPx = Array.isArray(r.corners) && r.corners.length === 4 ? fitMap(r.corners.map((c, i) => [c, [[0, 0], [W, 0], [0, H], [W, H]][i]])) : (p) => p;
  const pick = which === "all" ? lines.flat() : lines[0];
  const ground = []; let missed = 0;
  for (const p of pick) { const px = toPx(p); const g = rayToGround(pixelRay(r.camera, W, H, px[0], px[1]), ground_z); if (g) ground.push(v3r(g)); else missed++; }
  if (ground.length < 2) fail("the redline does not reach the ground from this view: draw it on a top view looking down");
  return { points: ground, lines: lines.length, missed, length_m: r3(pathLength(ground)) };
}

// ------------------------------------------------------------------ 4. plan images and screenshots
/** Decode an 8-bit, non-interlaced PNG (grey, grey+alpha, RGB, RGBA, palette) to { width, height, rgba }. */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.readUInt32BE(0) !== 0x89504e47) fail("not a PNG file");
  let p = 8, w = 0, h = 0, depth = 0, type = 0, inter = 0; const idat = []; let pal = null, trns = null;
  while (p < buf.length) { const n = buf.readUInt32BE(p), t = buf.toString("latin1", p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + n);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; inter = d[12]; } else if (t === "PLTE") pal = d; else if (t === "tRNS") trns = d; else if (t === "IDAT") idat.push(d); else if (t === "IEND") break;
    p += 12 + n; }
  if (depth !== 8 || inter) fail("only 8-bit, non-interlaced PNGs are read (save the screenshot as a normal PNG)");
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type] || fail(`PNG colour type ${type} is not supported`); if (w * h > 40e6) fail("the image is larger than 40 megapixels");
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * ch; const out = Buffer.alloc(w * h * 4); let prev = Buffer.alloc(stride); let cur = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)]; raw.copy(cur, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) { const a = i >= ch ? cur[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
      if (f === 1) cur[i] = (cur[i] + a) & 255; else if (f === 2) cur[i] = (cur[i] + b) & 255; else if (f === 3) cur[i] = (cur[i] + ((a + b) >> 1)) & 255;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); cur[i] = (cur[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; } }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, s = x * ch;
      if (type === 6) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = cur[s + 3]; }
      else if (type === 2) { out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = 255; }
      else if (type === 0 || type === 4) { out[o] = out[o + 1] = out[o + 2] = cur[s]; out[o + 3] = type === 4 ? cur[s + 1] : 255; }
      else { const k = cur[s]; out[o] = pal[k * 3]; out[o + 1] = pal[k * 3 + 1]; out[o + 2] = pal[k * 3 + 2]; out[o + 3] = trns && k < trns.length ? trns[k] : 255; } }
    [prev, cur] = [cur, prev]; }
  return { width: w, height: h, rgba: out };
}

/** The pixels of a strongly coloured stroke (red by default), thinned to a line: [[px, py], ...] in drawing order. */
export function strokePixels(img, { colour = "red" } = {}) {
  const { width: w, height: h, rgba } = img; const g = new Uint8Array(w * h);
  const test = { red: (r, gg, b) => r > 150 && r - gg > 80 && r - b > 80, green: (r, gg, b) => gg > 130 && gg - r > 60 && gg - b > 60, blue: (r, gg, b) => b > 130 && b - r > 60 && b - gg > 40, magenta: (r, gg, b) => r > 150 && b > 150 && gg < 100 }[colour] || fail("colour must be red, green, blue or magenta");
  let n = 0; for (let i = 0; i < w * h; i++) if (rgba[i * 4 + 3] > 100 && test(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2])) { g[i] = 1; n++; }
  if (n < 3) fail(`no ${colour} line found in the image: draw the route in bright ${colour}, or give pixel_points`);
  const run = longestRun(thin(g, w, h), w, h); return simplify(run.map(([x, y]) => [x, y]), 1.5);
}

/**
 * Pixel points -> ground points with a mapping: either a plan-image sidecar { camera, width, height, ground_z } (written by
 * navisworks_plan_image), or calibration: two or three { pixel: [px, py], world: [x, y] } pairs for any screenshot.
 */
export function pixelsToGround(pixels, mapping, { ground_z } = {}) {
  if (!pixels?.length || pixels.length < 2) fail("give two or more pixel points");
  if (mapping?.camera) { const gz = ground_z ?? mapping.ground_z ?? 0; const out = [];
    for (const p of pixels) { const g = rayToGround(pixelRay(mapping.camera, mapping.width, mapping.height, p[0], p[1]), gz); if (g) out.push(v3r(g)); }
    if (out.length < 2) fail("those pixels do not reach the ground in this plan image"); return out; }
  if (Array.isArray(mapping?.calibration)) { // image rows go down and model y goes up: with two points (no mirroring possible) flip the rows first
    const two = mapping.calibration.length === 2; const px = (p) => (two ? [p[0], -p[1]] : p);
    const m = fitMap(mapping.calibration.map((c) => [px(c.pixel), c.world])); const gz = ground_z ?? mapping.ground_z ?? 0;
    return pixels.map((p) => v3r([...m(px(p)), gz])); }
  fail("give mapping: the plan image's .map.json, or calibration: two or three { pixel: [px, py], world: [x, y] } points that you can match on the screenshot (for example two building corners)");
}

/** A camera straight down over a box [minx, miny, minz, maxx, maxy, maxz], framing it in a w x h image. North (+y) is up. */
export function topCamera(box, w, h, { fov_v_deg = 30, margin = 1.1 } = {}) {
  const cx = (box[0] + box[3]) / 2, cy = (box[1] + box[4]) / 2; const half = Math.max((box[4] - box[1]) / 2, ((box[3] - box[0]) / 2) * (h / w)) * margin;
  const z = box[5] + half / Math.tan((fov_v_deg * Math.PI) / 360); const pos = [cx, cy, z];
  return { position: v3r(pos), rotation: lookRotation(pos, [cx, cy, box[2]]), fov_v_deg, projection: "perspective" };
}

// ------------------------------------------------------------------ the add-in calls
function keepPlan(plan, a, dir) {
  let file = a.out; if (!file && dir) file = join(dir, `${plan.name.replace(/[^\w.-]+/g, "-")}.plan.json`);
  return file ? savePlan(plan, file) : null;
}
async function plansDir(opts) {
  try { const p = (await bridgeCall("/api/project", { timeoutMs: 15000, ...opts })).project; if (p && existsSync(p)) return join(p, "walkthroughs"); } catch { /* not linked here */ }
  return null;
}
const PLAN_ARGS = (a) => ({ mode: a.mode, height: a.height, speed: a.speed, look_ahead: a.look_ahead, lane_offset: a.lane_offset, reverse: a.reverse, key_every_s: a.key_every_s, fov: a.fov, name: a.name, pause_start: a.pause_start, pause_end: a.pause_end, look_down: a.look_down });
async function finish(plan, a, opts, extra) {
  const file = keepPlan(plan, a, a.out ? null : await plansDir(opts));
  return { plan_file: file, ...plan.summary, ...extra, warnings: plan.warnings, note: plan.note, ...(file ? {} : { plan, keep: "No linked project folder on this PC: pass this plan object back, or give out to keep it as a file." }),
    next: "navisworks_walkthrough_build with this plan (dry run first) to save it as viewpoints and an animation for review. Nothing is rendered until the person approves with navisworks_walkthrough_render." };
}

/** Follow the selected element (road, path, corridor floor): read only its triangles, find its middle line, plan along it. */
export async function pathFromSelection(a = {}, opts) {
  const fp = await bridgeCall("/api/selection/footprint", { method: "POST", body: { max_triangles: a.max_triangles || 400000, max_seconds: a.max_seconds || 60 }, timeoutMs: 5 * 60 * 1000, ...opts });
  if (!fp.triangles?.length) fail(fp.items ? "the selected items have no faces that point up" : "nothing is selected in Navisworks: select the road (or path) first");
  const cl = centreline(fp.triangles, { cell_m: a.cell_m }); const plan = planAlongPath(cl.points, { name: a.name || `${(PATH_MODES[a.mode || "drive"] || {}).label || "Drive"} along ${fp.name || "the selection"}`, ...PLAN_ARGS(a) });
  if (fp.truncated) plan.warnings.push(`Only part of the selection was read (${fp.truncated}). Select less, or raise max_triangles.`);
  return finish(plan, a, opts, { follows: { name: fp.name, items: fp.items, length_m: cl.length_m, width_m: cl.width_m, faces: cl.faces, read_s: fp.seconds } });
}

/** Follow a redline drawn on the current saved viewpoint (best on a top view looking down). */
export async function pathFromRedline(a = {}, opts) {
  const r = await bridgeCall("/api/redlines", { timeoutMs: 60000, ...opts });
  if (r.error_redlines) fail(`Navisworks did not give the redlines (${r.error_redlines}). Draw the route on a plan image instead: navisworks_plan_image, then navisworks_path_from_image.`);
  const g = redlineToGround(r, { ground_z: a.ground_z ?? 0, which: a.which });
  const plan = planAlongPath(g.points, { name: a.name || "Redline route", ...PLAN_ARGS(a), mode: a.mode || "walk" });
  if (g.missed) plan.warnings.push(`${g.missed} redline point(s) did not reach the ground and were left out.`);
  if (!r.corners) plan.warnings.push("The add-in could not calibrate redline units to pixels; the redline points were taken as pixels. Check the route in Navisworks.");
  return finish(plan, a, opts, { redline: { viewpoint: r.viewpoint, lines: g.lines, length_m: g.length_m } });
}

/** Follow a line drawn on an image: a plan image from navisworks_plan_image (with its .map.json), or any screenshot with calibration points. */
export async function pathFromImage(a = {}, opts) {
  let mapping = a.mapping; if (typeof mapping === "string") mapping = JSON.parse(readFileSync(mapping, "utf8"));
  if (!mapping && a.image && existsSync(a.image.replace(/\.png$/i, ".map.json"))) mapping = JSON.parse(readFileSync(a.image.replace(/\.png$/i, ".map.json"), "utf8"));
  if (a.calibration) mapping = { ...(mapping || {}), calibration: a.calibration, camera: undefined };
  let px = a.pixel_points;
  if (!px) { if (!a.image) fail("give image (a PNG with the route drawn in bright red) or pixel_points"); px = strokePixels(decodePng(readFileSync(a.image)), { colour: a.colour || "red" }); }
  const pts = pixelsToGround(px, mapping, { ground_z: a.ground_z });
  const plan = planAlongPath(pts, { name: a.name || "Drawn route", ...PLAN_ARGS(a), mode: a.mode || "walk" });
  return finish(plan, a, opts, { drawn: { pixels: px.length, length_m: r3(pathLength(pts)) } });
}

/** A top-down plan image of the site (Navisworks viewport render) and the mapping that turns its pixels back into ground points. */
export async function planImage(a = {}, opts) {
  const site = a.box ? null : await bridgeCall("/api/site", { timeoutMs: 10 * 60 * 1000, ...opts });
  const box = a.box || site?.model_bbox || fail("the add-in gave no model box; pass box [minx, miny, minz, maxx, maxy, maxz]");
  const w = a.width || 2000, h = a.height || 2000; const cam = topCamera(box, w, h); const gz = a.ground_z ?? box[2];
  const target = [cam.position[0], cam.position[1], box[2]];
  const job = await renderStill({ cameras: [{ name: a.name || "plan", pos: cam.position, target, fov: cam.fov_v_deg }], name: a.name || "plan-image", renderer: a.renderer || "viewport", width: w, height: h, format: "png", ...(a.out_dir ? { out_dir: a.out_dir } : {}) }, opts);
  const mapping = { format: "bimja-plan-image-map", version: 1, width: w, height: h, camera: cam, ground_z: gz, box };
  let mapFile = null; if (job.out_dir && existsSync(job.out_dir)) { mapFile = join(job.out_dir, `${a.name || "plan"}.map.json`); writeFileSync(mapFile, JSON.stringify(mapping, null, 1)); }
  return { job: { id: job.id, state: job.state, out_dir: job.out_dir }, mapping, map_file: mapFile,
    next: "navisworks_render_wait with the job id. Then the person draws the route on the image in bright red (any paint app, or tells the agent where), and navisworks_path_from_image with image and mapping (or the .map.json next to it)." };
}

const PATH_OPTS = { name: { type: "string" }, mode: { type: "string", enum: Object.keys(PATH_MODES), description: "drive (1.2 m eye height, 8 m/s), walk (1.6 m, 1.2 m/s) or drone (25 m up, 6 m/s, looking down)" },
  height: { type: "number", description: "metres above the line" }, speed: { type: "number", description: "metres a second" }, look_ahead: { type: "number", description: "metres ahead the camera looks" },
  lane_offset: { type: "number", description: "metres to the right of the line (negative: left), e.g. 1.75 for the right-hand lane" }, reverse: { type: "boolean", description: "go the other way" },
  key_every_s: { type: "number", description: "seconds between keys (default 2)" }, fov: { type: "number" }, out: { type: "string", description: "plan file to write" } };

export const NAVISWORKS_PATH_TOOLS = [
  { name: "navisworks_path_from_selection", description: "Camera path along the element selected in Navisworks, such as an asphalt road, a footpath or a corridor floor. Reads only the selected items' upward faces (fast on heavy models: never the whole model), finds the middle line and plans a drive, walk or drone walkthrough along it. Keeps the plan as a file. Next: navisworks_walkthrough_build (dry run) to save it as viewpoints for review.",
    inputSchema: { type: "object", properties: { ...PATH_OPTS, cell_m: { type: "number", description: "grid cell for finding the middle line (default: the selection's size / 600)" }, max_triangles: { type: "integer" }, max_seconds: { type: "number" } } }, run: (a) => pathFromSelection(a) },
  { name: "navisworks_path_from_redline", description: "Camera path from a redline the person drew in Navisworks (Review > Redline, a line or freehand) on the current saved viewpoint, best a top view looking down. The redline is mapped onto the ground plane (ground_z) and becomes a walk (default), drive or drone path. Uses an undocumented Navisworks call: if it fails, use navisworks_plan_image and navisworks_path_from_image.",
    inputSchema: { type: "object", properties: { ...PATH_OPTS, ground_z: { type: "number", description: "height of the ground in metres (default 0)" }, which: { type: "string", enum: ["longest", "all"] } } }, run: (a) => pathFromRedline(a) },
  { name: "navisworks_path_from_image", description: "Camera path from a route drawn on an image. Either a plan image from navisworks_plan_image (its .map.json turns pixels into ground points), or any screenshot with calibration: two or three points you can match to model coordinates. The route is found as a bright red stroke, or given as pixel_points (for example read off a screenshot the person shared).",
    inputSchema: { type: "object", properties: { ...PATH_OPTS, image: { type: "string", description: "PNG file on this PC" }, mapping: { description: "the .map.json file or its object" }, calibration: { type: "array", items: { type: "object" }, description: "[{ pixel: [px, py], world: [x, y] }, ...] two or three points" },
      pixel_points: { type: "array", items: { type: "array", items: { type: "number" } } }, colour: { type: "string", enum: ["red", "green", "blue", "magenta"] }, ground_z: { type: "number" } } }, run: (a) => pathFromImage(a) },
  { name: "navisworks_plan_image", description: "Render a top-down plan image of the site with Navisworks' viewport renderer (quick, no materials) and keep a .map.json next to it, so a route drawn on that image can become a walkthrough with navisworks_path_from_image.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, width: { type: "integer" }, height: { type: "integer" }, box: { type: "array", items: { type: "number" } }, ground_z: { type: "number" }, out_dir: { type: "string" }, renderer: { type: "string", enum: ["viewport", "autodesk"] } } }, run: (a) => planImage(a) },
];

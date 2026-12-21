// The interior walkthrough and the film timeline of the rendering studio: pure functions (no three.js, no DOM), so
// `npm test` checks them (tests/bimja-studio.mjs). Drawn in render-interior.js.
//
//   section box   a box in the model frame (metres, z up); only what is inside it is drawn
//   assets        the elements inside the box, grouped by what they are
//   walk path     a line drawn over the plan of a floor is steadied (kept clear of walls, smoothed) and paced (a walking
//                 speed, slower through turns, easing in and out) into the keys of a studio video (walk-path.js)
//   film          clips one after another on one timeline: each a camera move with the section box and the display style it
//                 was made with; a clip can cut in or fade in over the end of the clip before
import { walkTimes, cameraAtTime } from "./walk-path.js";

const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Slow start, slow end (0..1 to 0..1). */
export const easeInOut = (u) => { u = clampN(u, 0, 1); return u * u * (3 - 2 * u); };

// ---------------------------------------------------------------- section box
/** A section box checked: { min: [x, y, z], max: [x, y, z] } with min below max and at least 0.2 m a side, or null. */
export function normalizeBox(b) {
  if (!b || !Array.isArray(b.min) || !Array.isArray(b.max)) return null; const min = [], max = [];
  for (let i = 0; i < 3; i++) { const a = Number(b.min[i]), c = Number(b.max[i]); if (!Number.isFinite(a) || !Number.isFinite(c)) return null; const lo = Math.min(a, c), hi = Math.max(a, c), mid = (lo + hi) / 2, half = Math.max(0.1, (hi - lo) / 2); min.push(mid - half); max.push(mid + half); }
  return { min, max };
}
export const growBox = (b, m) => ({ min: b.min.map((v, i) => v - (Array.isArray(m) ? m[i] : m)), max: b.max.map((v, i) => v + (Array.isArray(m) ? m[i] : m)) });
/** The box between a (u = 0) and b (u = 1). */
export const lerpBox = (a, b, u) => ({ min: a.min.map((v, i) => v + (b.min[i] - v) * u), max: a.max.map((v, i) => v + (b.max[i] - v) * u) });
export const boxContains = (b, p) => p[0] >= b.min[0] && p[0] <= b.max[0] && p[1] >= b.min[1] && p[1] <= b.max[1] && p[2] >= b.min[2] && p[2] <= b.max[2];
/** Where a ray is inside a box: [t in, t out] along dir (t in is 0 when it starts inside), or null when it misses. */
export function rayBox(origin, dir, box) {
  let t0 = 0, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-12) { if (origin[i] < box.min[i] || origin[i] > box.max[i]) return null; continue; }
    let a = (box.min[i] - origin[i]) / dir[i], b = (box.max[i] - origin[i]) / dir[i]; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); if (t0 > t1) return null;
  }
  return [t0, t1];
}

// ---------------------------------------------------------------- the assets in the box
/**
 * The elements inside a section box, grouped by what they are (category, else class). An element counts as inside when at
 * least a quarter of its own box is in the section box, so a wall that only passes through a corner is left out and a long
 * wall of the room is kept. elements: the model's element records ({ bbox: [x0, y0, z0, x1, y1, z1], category, class, name });
 * offset: where the model stands in the scene. Returns { total, groups: [{ label, count, elements: [indices] }] }, largest group first.
 */
export function assetsInBox(elements, box, offset = [0, 0, 0]) {
  const groups = new Map(); let total = 0;
  for (let e = 0; e < elements.length; e++) { const bb = elements[e]?.bbox; if (!bb) continue; let share = 1;
    for (let i = 0; i < 3; i++) { const lo = bb[i] + offset[i], hi = bb[i + 3] + offset[i], size = Math.max(hi - lo, 0.01); const over = Math.min(hi, box.max[i]) - Math.max(lo, box.min[i]); if (over <= 0 && !(hi - lo < 0.01 && lo >= box.min[i] && lo <= box.max[i])) { share = 0; break; } share *= clampN(Math.max(over, 0.01) / size, 0, 1); }
    if (share < 0.25) continue; const label = String(elements[e].category || elements[e].class || "Other"); let g = groups.get(label); if (!g) groups.set(label, (g = { label, count: 0, elements: [] })); g.count++; g.elements.push(e); total++; }
  return { total, groups: [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)) };
}

// ---------------------------------------------------------------- steadying a drawn path
// The plan is a grid seen from above: { x0, y0, cell, w, h, blocked: Uint8Array(w * h) }, row 0 at y0 (the south edge),
// blocked = something stands there between knee and head height.
const cellOf = (g, x, y) => [Math.floor((x - g.x0) / g.cell), Math.floor((y - g.y0) / g.cell)];
const isBlocked = (g, x, y) => { const [i, j] = cellOf(g, x, y); return i < 0 || j < 0 || i >= g.w || j >= g.h ? false : g.blocked[j * g.w + i] === 1; };
/** For every cell, the distance in metres to the nearest blocked cell (0 in a blocked cell). */
export function clearanceField(g) {
  const { w, h } = g, n = w * h, d = new Float32Array(n), far = (w + h) * 2, D = Math.SQRT2;
  for (let i = 0; i < n; i++) d[i] = g.blocked[i] ? 0 : far;
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) { const k = j * w + i; let v = d[k]; if (i) v = Math.min(v, d[k - 1] + 1); if (j) { v = Math.min(v, d[k - w] + 1); if (i) v = Math.min(v, d[k - w - 1] + D); if (i < w - 1) v = Math.min(v, d[k - w + 1] + D); } d[k] = v; }
  for (let j = h - 1; j >= 0; j--) for (let i = w - 1; i >= 0; i--) { const k = j * w + i; let v = d[k]; if (i < w - 1) v = Math.min(v, d[k + 1] + 1); if (j < h - 1) { v = Math.min(v, d[k + w] + 1); if (i < w - 1) v = Math.min(v, d[k + w + 1] + D); if (i) v = Math.min(v, d[k + w - 1] + D); } d[k] = v; }
  for (let i = 0; i < n; i++) d[i] *= g.cell; return d;
}
/** The clearance at a point (between cell centres), in metres. Outside the plan: far from everything. */
function clearAt(g, f, x, y) {
  const u = (x - g.x0) / g.cell - 0.5, v = (y - g.y0) / g.cell - 0.5; const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
  const at = (ii, jj) => (ii < 0 || jj < 0 || ii >= g.w || jj >= g.h ? 1e3 : f[jj * g.w + ii]);
  return at(i, j) * (1 - a) * (1 - b) + at(i + 1, j) * a * (1 - b) + at(i, j + 1) * (1 - a) * b + at(i + 1, j + 1) * a * b;
}
const len2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
/** Points every `step` metres along a line (the first and the last point are kept). */
export function resample(line, step) {
  const pts = line.filter((p, i) => !i || len2(p, line[i - 1]) > 1e-6); if (pts.length < 2) return pts.map((p) => [p[0], p[1]]);
  const out = [[pts[0][0], pts[0][1]]]; let need = step;
  for (let i = 1; i < pts.length; i++) { let a = pts[i - 1]; const b = pts[i]; let seg = len2(a, b);
    while (seg >= need) { const u = need / seg; a = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; out.push(a); seg -= need; need = step; } need -= seg; }
  const last = pts.at(-1); if (len2(out.at(-1), last) > step * 0.3) out.push([last[0], last[1]]); else out[out.length - 1] = [last[0], last[1]]; return out;
}
/** The nearest free cell's centre within `reach` metres of a point, or null. */
function nearestFree(g, x, y, reach) {
  const [ci, cj] = cellOf(g, x, y), r = Math.ceil(reach / g.cell); let best = null, bd = Infinity;
  for (let j = Math.max(0, cj - r); j <= Math.min(g.h - 1, cj + r); j++) for (let i = Math.max(0, ci - r); i <= Math.min(g.w - 1, ci + r); i++) { if (g.blocked[j * g.w + i]) continue; const px = g.x0 + (i + 0.5) * g.cell, py = g.y0 + (j + 0.5) * g.cell, d = Math.hypot(px - x, py - y); if (d < bd && d <= reach) { bd = d; best = [px, py]; } }
  return best;
}
/**
 * The stretches of a line that pass through something on the plan: [{ a, b: the points before and after it, len: metres of
 * the line inside, mid: a point inside }]. The line is checked every half cell, so a thin door leaf between two points is found.
 */
function crossings(g, pts) {
  const out = [], sub = g.cell / 2; let run = null;
  for (let i = 1; i < pts.length; i++) { const p = pts[i - 1], q = pts[i], d = len2(p, q), m = Math.max(1, Math.ceil(d / sub)); let any = false;
    for (let k = i === 1 ? 0 : 1; k <= m; k++) { const x = p[0] + ((q[0] - p[0]) * k) / m, y = p[1] + ((q[1] - p[1]) * k) / m; if (!isBlocked(g, x, y)) continue; any = true; if (!run) out.push((run = { a: i - 1, b: i, len: 0, at: [] })); run.b = i; run.len += d / m; run.at.push([x, y]); }
    if (!any && run && run.b < i) run = null; }
  for (const r of out) { r.mid = r.at[r.at.length >> 1]; delete r.at; } return out;
}
/** Free floor beside a crossing, within `reach` across the line: { px, py: the unit vector across the line towards it, off: metres } or null. */
function freeBeside(g, pts, r, reach) {
  const a = pts[r.a], b = pts[r.b], dl = len2(a, b); if (dl < 1e-9) return null; const px = -(b[1] - a[1]) / dl, py = (b[0] - a[0]) / dl;
  for (let d = g.cell; d <= reach; d += g.cell) { if (!isBlocked(g, r.mid[0] + px * d, r.mid[1] + py * d)) return { px, py, off: d }; if (!isBlocked(g, r.mid[0] - px * d, r.mid[1] - py * d)) return { px: -px, py: -py, off: d }; }
  return null;
}
/**
 * Steady a line drawn over the plan into a path a camera can walk.
 *   - the line is the route: it is followed, never re-planned
 *   - where it runs closer to a wall, a column or furniture than `clearance`, it moves away, up to `reach` from where it was drawn
 *   - where it crosses something with free floor beside it (a column, a wall corner, furniture), it walks around on that side
 *   - where it crosses something thin that reaches across the way (a door leaf, a panel in a wall: up to `thin` metres of
 *     the line), it goes through
 *   - where a stretch lies deep inside something, that stretch moves out to the nearest free floor
 *   - the whole line is smoothed, so the camera glides instead of following the hand
 * Returns { points: [[x, y]...] every `step` metres, moved: the largest shift in metres, through: doors and panels passed
 * through, inside: metres of the path still inside something else, tight: the smallest clearance on free floor away from those doors }.
 */
export function steadyPath(drawn, grid, { clearance = 0.45, reach = 0.9, step = 0.2, thin = 0.5, rounds = 80 } = {}) {
  let pts = resample(drawn, step); if (pts.length < 2) return { points: pts, moved: 0, through: 0, inside: 0, tight: Infinity };
  const field = grid ? clearanceField(grid) : null; const anchor = pts.map((p) => [p[0], p[1]]); const door = new Uint8Array(pts.length), near = Math.ceil(0.6 / step);
  const isDoor = (r, P) => r.len <= thin && r.a > 0 && r.b < P.length - 1 && (isBlocked(grid, P[r.a][0], P[r.a][1]) ? false : !isBlocked(grid, P[r.b][0], P[r.b][1]));
  if (grid) for (const r of crossings(grid, pts)) { const f = freeBeside(grid, pts, r, reach);
    if (f) { const m = f.off + grid.cell; for (let k = r.a; k <= r.b; k++) { pts[k] = [pts[k][0] + f.px * m, pts[k][1] + f.py * m]; anchor[k] = [pts[k][0], pts[k][1]]; } } // free floor beside it (a column, a corner, furniture): walk around on that side
    else if (isDoor(r, pts)) { for (let k = Math.max(0, r.a - near); k <= Math.min(pts.length - 1, r.b + near); k++) door[k] = 1; } // thin and right across the way: a door leaf or a panel in a wall, go through
    else for (let k = r.a; k <= r.b; k++) { if (!isBlocked(grid, pts[k][0], pts[k][1])) continue; const free = nearestFree(grid, pts[k][0], pts[k][1], reach * 2); if (free) { pts[k] = free; anchor[k] = [free[0], free[1]]; } } } // deep inside something: out to the nearest free floor
  const n = pts.length;
  for (let r = 0; r < rounds; r++) { const next = pts.map((p) => [p[0], p[1]]);
    for (let i = 0; i < n; i++) { let [x, y] = pts[i];
      if (i > 0 && i < n - 1) { x += ((pts[i - 1][0] + pts[i + 1][0]) / 2 - x) * 0.5; y += ((pts[i - 1][1] + pts[i + 1][1]) / 2 - y) * 0.5; } // smooth
      if (field && !door[i] && !isBlocked(grid, x, y)) { const c = clearAt(grid, field, x, y); if (c < clearance) { const e = grid.cell; const gx = clearAt(grid, field, x + e, y) - clearAt(grid, field, x - e, y), gy = clearAt(grid, field, x, y + e) - clearAt(grid, field, x, y - e), gl = Math.hypot(gx, gy);
        if (gl > 1e-6) { const push = Math.min(clearance - c, e) * 0.7; x += (gx / gl) * push; y += (gy / gl) * push; } } } // away from what is near
      const d = Math.hypot(x - anchor[i][0], y - anchor[i][1]); if (d > reach) { x = anchor[i][0] + ((x - anchor[i][0]) / d) * reach; y = anchor[i][1] + ((y - anchor[i][1]) / d) * reach; } // not far from the drawn line
      next[i] = [x, y]; }
    pts = next; }
  const orig = resample(drawn, step); let moved = 0, inside = 0, through = 0, tight = Infinity; const at = (P, i, m) => P[Math.min(P.length - 1, Math.round((i / Math.max(1, m - 1)) * (P.length - 1)))];
  for (let i = 0; i < n; i++) moved = Math.max(moved, len2(pts[i], at(orig, i, n)));
  pts = resample(pts, step);
  if (grid) { const skip = new Uint8Array(pts.length); for (const r of crossings(grid, pts)) { if (isDoor(r, pts) && !freeBeside(grid, pts, r, reach)) { through++; for (let k = Math.max(0, r.a - near); k <= Math.min(pts.length - 1, r.b + near); k++) skip[k] = 1; } else inside += r.len; }
    for (let i = 0; i < pts.length; i++) if (!skip[i] && !isBlocked(grid, pts[i][0], pts[i][1])) tight = Math.min(tight, clearAt(grid, field, pts[i][0], pts[i][1])); }
  const lenOf = (P) => P.slice(1).reduce((t, p, i) => t + len2(p, P[i]), 0);
  return { points: pts, moved, through, inside, tight, drawn_m: lenOf(drawn), length_m: lenOf(pts) };
}

/**
 * Pace a steadied path into the keys of a studio video (walk-path.js): the camera at eye height `z`, looking `lookAhead`
 * metres ahead along the path (so it turns before a corner, as a person does), at `speed` metres a second, slower where
 * the view turns faster than `turnRate` degrees a second, speeding up and slowing down by at most `accel` m/s², from rest
 * to rest. With `duration` (seconds) the same move is fitted into that time instead: a film length for a long path, whatever
 * the walking speed would make of it. Returns { keys: [{ position, target, fov, d }], length: metres, duration: seconds }.
 */
export function pacePath(points, { z = 1.6, speed = 1.1, turnRate = 40, lookAhead = 2.5, accel = 0.5, fov = 60, keyEvery = 0.6, duration = 0 } = {}) {
  const n = points.length; if (n < 2) return { keys: [], length: 0, duration: 0 };
  const S = [0]; for (let i = 1; i < n; i++) S.push(S[i - 1] + len2(points[i], points[i - 1])); const L = S[n - 1];
  const at = (s) => { // the point at s metres along the path; past the end it carries straight on
    if (s >= L) { const a = points[n - 2], b = points[n - 1], d = len2(a, b) || 1; return [b[0] + ((b[0] - a[0]) / d) * (s - L), b[1] + ((b[1] - a[1]) / d) * (s - L)]; }
    let i = 1; while (i < n - 1 && S[i] < s) i++; const u = (s - S[i - 1]) / (S[i] - S[i - 1] || 1); return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * u, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * u];
  };
  const m = Math.max(2, Math.ceil(L / 0.1) + 1), ds = L / (m - 1), pos = [], tgt = [], yaw = [];
  for (let i = 0; i < m; i++) { const p = at(i * ds), t = at(i * ds + lookAhead); pos.push(p); tgt.push(t); yaw.push(Math.atan2(t[1] - p[1], t[0] - p[0])); }
  // speed at every sample: the walking speed, less where the view turns fast; then no faster than braking and speeding up allow
  const v = new Array(m).fill(speed), rate = (turnRate * Math.PI) / 180;
  for (let i = 1; i < m - 1; i++) { let dy = yaw[i + 1] - yaw[i - 1]; while (dy > Math.PI) dy -= 2 * Math.PI; while (dy < -Math.PI) dy += 2 * Math.PI; const k = Math.abs(dy) / (2 * ds); if (k > 1e-6) v[i] = Math.min(v[i], Math.max(0.25, rate / k)); }
  const rest = 0.12; v[0] = Math.min(v[0], rest); v[m - 1] = Math.min(v[m - 1], rest);
  for (let i = 1; i < m; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * accel * ds));
  for (let i = m - 2; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * accel * ds));
  let T = [0]; for (let i = 1; i < m; i++) T.push(T[i - 1] + ds / ((v[i] + v[i - 1]) / 2));
  if (duration > 0 && T[m - 1] > 0) { const f = duration / T[m - 1]; T = T.map((t) => t * f); }
  const gap = duration > 0 ? 0.1 : 0; /* a fast film move needs fewer stops: none closer together than this many seconds */
  const keys = [], every = Math.max(1, Math.round(keyEvery / ds)); let lastT = 0;
  for (let i = 0; i < m; i += every) { const k = i + every >= m ? m - 1 : i; if (keys.length && k < m - 1 && (T[k] - lastT < gap || T[m - 1] - T[k] < gap)) continue; keys.push({ position: [pos[k][0], pos[k][1], z], target: [tgt[k][0], tgt[k][1], z], fov, d: keys.length ? T[k] - lastT : 0 }); lastT = T[k]; if (k === m - 1) break; }
  if (keys.length < 2 || len2(keys.at(-1).position, pos[m - 1]) > 1e-6) keys.push({ position: [pos[m - 1][0], pos[m - 1][1], z], target: [tgt[m - 1][0], tgt[m - 1][1], z], fov, d: T[m - 1] - lastT });
  return { keys, length: L, duration: T[m - 1] };
}

// ---------------------------------------------------------------- the film: clips on one timeline
// A clip: { name, kind: "video" | "interior" | "section", keys: [...] (walk-path.js), section: null | { from: box | null, to: box },
//           style: display style or undefined, in: "cut" | "fade", fade: seconds, thumb }.
/** Seconds a clip runs. */
export const clipSeconds = (clip) => walkTimes({ keys: clip.keys || [] }).at(-1) || 0;
/**
 * Where every clip sits on the film's timeline: [{ start, end, fade }] in seconds, and the total. A clip that fades in starts
 * `fade` seconds before the clip before it ends (never more than half of either clip), so the two pictures cross over.
 */
export function filmLayout(clips) {
  const at = []; let t = 0;
  clips.forEach((c, i) => { const len = clipSeconds(c); let fade = 0; if (i && c.in === "fade") fade = Math.max(0, Math.min(Number(c.fade) || 1, len / 2, (at[i - 1].end - at[i - 1].start) / 2)); const start = Math.max(0, t - fade); at.push({ start, end: start + len, fade }); t = start + len; });
  return { at, total: t };
}
/**
 * What is on screen at film time t: { a: { index, t }, b: null | { index, t, weight } }. a is the clip that runs; during a
 * fade, b is the clip fading in over it and weight (0..1) its share of the picture.
 */
export function filmAt(clips, t, layout = filmLayout(clips)) {
  const { at, total } = layout; if (!clips.length) return null; t = clampN(t, 0, total); let i = 0; while (i < clips.length - 1 && t >= at[i + 1].start + at[i + 1].fade) i++;
  const a = { index: i, t: clampN(t - at[i].start, 0, at[i].end - at[i].start) }; const n = at[i + 1];
  if (n && n.fade > 0 && t >= n.start) return { a, b: { index: i + 1, t: t - n.start, weight: clampN((t - n.start) / n.fade, 0, 1) } };
  return { a, b: null };
}
/** The section box of a clip at its local time t, or null (nothing cut). A move from `from` to `to` eases in and out over the clip. */
export function clipSection(clip, t) {
  const s = clip.section; if (!s || !s.to) return null; if (!s.from) return s.to; const len = clipSeconds(clip); return lerpBox(s.from, s.to, easeInOut(len > 0 ? t / len : 1));
}
/** The camera of a clip at its local time t: { position, target, fov }. */
export const clipCamera = (clip, t) => cameraAtTime(clip, t);

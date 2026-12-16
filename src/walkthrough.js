// Automatic walkthroughs for a BIMja render scene (metres, z up), the way an architect would film a model:
//   drone     a slow descending arc around the building
//   approach  eye-level walk up to the entrance side (the side with most doors)
//   interior  a walk through a floor at eye height that stays clear of walls, columns and furniture
// The interior route comes from a free-space grid cut through the model at eye height: cells under a floor or roof
// and away from anything solid are walkable, the route joins the two walkable cells furthest apart and keeps to the
// middle of rooms and corridors. Doors do not block (the camera walks through door openings).
const r3 = (n) => Math.round(n * 1000) / 1000; const v3 = (v) => v.map(r3);
const isSite = (e) => /^Ifc(GeographicElement|Site)$/i.test(e.ifc_class || "") || ["L", "C", "site"].includes(e.discipline) || ["L", "C"].includes(e.layer);

/** [x0,y0,z0,x1,y1,z1] of the building (site and context left out when there is anything else). */
export function buildingBox(scene) {
  const els = scene.elements.filter((e) => !isSite(e)); const use = els.length ? els : scene.elements;
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const e of use) for (const p of e.parts) for (const v of p.verts) for (let i = 0; i < 3; i++) { if (v[i] < b[i]) b[i] = v[i]; if (v[i] > b[i + 3]) b[i + 3] = v[i]; }
  return b[0] <= b[3] ? b : null;
}

/** Ground level: the ground-floor storey when the scene names one, else 0 when the model spans 0, else the building's lowest point. */
export function groundLevel(scene, box = buildingBox(scene)) {
  const L = (scene.levels || []).filter((l) => Number.isFinite(l.z));
  const named = L.filter((l) => /ground|begane|^0+\b|^00|\bgf\b|erdgeschoss|rez|stilt|level 0|level 1\b|^l0?1\b/i.test(l.name)).sort((a, b) => a.z - b.z)[0];
  if (named) return named.z; if (box && box[2] <= 0 && box[5] >= 0) return 0; return box ? box[2] : 0;
}

/** Floors to walk: each named level with its floor height, lowest first. */
function floors(scene, box) { const L = (scene.levels || []).filter((l) => Number.isFinite(l.z) && l.z >= box[2] - 0.01 && l.z < box[5] - 2).sort((a, b) => a.z - b.z); return L.length ? L : [{ name: "level", z: box[2] }]; }

/**
 * Free-space grid at height z: {nx, ny, x0, y0, cell, free(Uint8), clear(Float32 metres to the nearest obstacle)}.
 * Obstacles: any triangle that crosses z (doors excepted). Inside: covered by a slab, roof or covering within `cover` m above.
 */
export function freeGrid(scene, z, { box = buildingBox(scene), cell = 0.25, cover = 7 } = {}) {
  const pad = 1; const x0 = box[0] - pad, y0 = box[1] - pad; const nx = Math.ceil((box[3] - box[0] + 2 * pad) / cell), ny = Math.ceil((box[4] - box[1] + 2 * pad) / cell);
  if (nx * ny > 4e6) return freeGrid(scene, z, { box, cell: cell * 2, cover });
  const solid = new Uint8Array(nx * ny), roof = new Uint8Array(nx * ny);
  const mark = (x, y) => { const i = Math.floor((x - x0) / cell), j = Math.floor((y - y0) / cell); if (i >= 0 && j >= 0 && i < nx && j < ny) solid[j * nx + i] = 1; };
  for (const e of scene.elements) {
    if (isSite(e)) continue; const door = /Door/.test(e.ifc_class || ""); const top = /Slab|Roof|Covering|Plate|Stair|Beam/.test(e.ifc_class || "");
    for (const p of e.parts) { const V = p.verts;
      for (const f of p.faces) { const a = V[f[0]], b = V[f[1]], c = V[f[2]]; if (!a || !b || !c) continue;
        const zmin = Math.min(a[2], b[2], c[2]), zmax = Math.max(a[2], b[2], c[2]);
        if (!door && zmin < z && zmax > z) { // the triangle's cut line at height z
          const pts = []; for (const [p1, p2] of [[a, b], [b, c], [c, a]]) if ((p1[2] - z) * (p2[2] - z) < 0) { const t = (z - p1[2]) / (p2[2] - p1[2]); pts.push([p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t]); }
          if (pts.length === 2) { const d = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]); const n = Math.max(1, Math.ceil(d / (cell * 0.5))); for (let k = 0; k <= n; k++) mark(pts[0][0] + ((pts[1][0] - pts[0][0]) * k) / n, pts[0][1] + ((pts[1][1] - pts[0][1]) * k) / n); } }
        if (top && zmin > z && zmin < z + cover) { // covered from above: fill the triangle's plan
          const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0], c[0]) - x0) / cell)), i1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0], c[0]) - x0) / cell));
          const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1], c[1]) - y0) / cell)), j1 = Math.min(ny - 1, Math.floor((Math.max(a[1], b[1], c[1]) - y0) / cell));
          const den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]); if (Math.abs(den) < 1e-12) continue;
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const px = x0 + (i + 0.5) * cell, py = y0 + (j + 0.5) * cell;
            const l1 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / den, l2 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / den;
            if (l1 >= -0.01 && l2 >= -0.01 && l1 + l2 <= 1.01) roof[j * nx + i] = 1; } } } } }
  // close small gaps in the cover (slabs modelled between beams, joints), up to `close` cells
  const close = Math.max(1, Math.round(0.6 / cell)); const grow = (src, on) => { const out = new Uint8Array(src.length);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { let v = on ? 0 : 1; for (let dj = -close; dj <= close && v !== (on ? 1 : 0); dj++) for (let di = -close; di <= close; di++) { const a = i + di, b = j + dj; const s = a < 0 || b < 0 || a >= nx || b >= ny ? 0 : src[b * nx + a]; if (on ? s : !s) { v = on ? 1 : 0; break; } } out[j * nx + i] = v; } return out; };
  const covered = grow(grow(roof, true), false);
  const free = new Uint8Array(nx * ny); for (let k = 0; k < free.length; k++) free[k] = covered[k] && !solid[k] ? 1 : 0;
  // distance to the nearest non-free cell (two-pass chamfer transform, metres)
  const D = new Float32Array(nx * ny); const big = 1e9; const s2 = Math.SQRT2;
  for (let k = 0; k < D.length; k++) D[k] = free[k] ? big : 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const k = j * nx + i; if (!D[k]) continue; let d = D[k];
    if (i > 0) d = Math.min(d, D[k - 1] + 1); else d = Math.min(d, 1); if (j > 0) d = Math.min(d, D[k - nx] + 1); else d = Math.min(d, 1);
    if (i > 0 && j > 0) d = Math.min(d, D[k - nx - 1] + s2); if (i < nx - 1 && j > 0) d = Math.min(d, D[k - nx + 1] + s2); D[k] = d; }
  for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) { const k = j * nx + i; if (!D[k]) continue; let d = D[k];
    if (i < nx - 1) d = Math.min(d, D[k + 1] + 1); else d = Math.min(d, 1); if (j < ny - 1) d = Math.min(d, D[k + nx] + 1); else d = Math.min(d, 1);
    if (i < nx - 1 && j < ny - 1) d = Math.min(d, D[k + nx + 1] + s2); if (i > 0 && j < ny - 1) d = Math.min(d, D[k + nx - 1] + s2); D[k] = d; }
  for (let k = 0; k < D.length; k++) D[k] *= cell;
  // walking distance from open air (uncovered, not inside a wall): balconies, terraces and verandas are close to it, rooms are not
  const out = new Float32Array(nx * ny).fill(Infinity); const q = new Int32Array(nx * ny); let qh = 0, qt = 0;
  for (let k = 0; k < out.length; k++) if (!covered[k] && !solid[k]) { out[k] = 0; q[qt++] = k; }
  while (qh < qt) { const k = q[qh++]; const i = k % nx, j = (k / nx) | 0; for (const [a, b] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) { if (a < 0 || b < 0 || a >= nx || b >= ny) continue; const m = b * nx + a; if (solid[m] || out[m] !== Infinity) continue; out[m] = out[k] + cell; q[qt++] = m; } }
  return { nx, ny, x0, y0, cell, z, free, clear: D, outdoor: out };
}

// Dijkstra over walkable cells; cost prefers the middle of a room (1 + 1.5 / clearance per metre).
function dijkstra(G, start, walk) {
  const { nx, ny, cell, clear } = G; const dist = new Float64Array(nx * ny).fill(Infinity), prev = new Int32Array(nx * ny).fill(-1); dist[start] = 0;
  const heap = [[0, start]]; const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const N = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  while (heap.length) { const [d, k] = pop(); if (d > dist[k]) continue; const i = k % nx, j = (k / nx) | 0;
    for (const [di, dj, w] of N) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= nx || b >= ny) continue; const q = b * nx + a; if (!walk[q]) continue;
      const nd = d + w * cell * (1 + 1.5 / Math.max(0.2, clear[q])); if (nd < dist[q]) { dist[q] = nd; prev[q] = k; push([nd, q]); } } }
  return { dist, prev };
}

/** An eye-level route through one floor: {keys:[{pos,target}], length_m} or null when the floor has too little open space. */
export function interiorRoute(scene, floorZ, { box = buildingBox(scene), eye = 1.6, minClear = 0.38, maxLength = 70, keyEvery = 2.5, lookAhead = 3.5, indoor = 1.8 } = {}) {
  const G = freeGrid(scene, floorZ + eye, { box }); const { nx, ny, cell, clear } = G;
  const walk = new Uint8Array(nx * ny); let any = -1; let best = 0;
  // rooms only: leave out balconies and other covered space within `indoor` metres' walk of open air (when the floor has rooms at all)
  const fill = (deep) => { any = -1; best = 0; for (let k = 0; k < walk.length; k++) { walk[k] = G.free[k] && clear[k] >= minClear && G.outdoor[k] >= deep ? 1 : 0; if (walk[k] && clear[k] > best) { best = clear[k]; any = k; } } };
  fill(indoor); if (any < 0 || walk.reduce((n, w) => n + w, 0) * cell * cell < 12) fill(0);
  if (any < 0) return null;
  let r = dijkstra(G, any, walk); let a = any; for (let k = 0; k < walk.length; k++) if (r.dist[k] < Infinity && r.dist[k] > r.dist[a]) a = k;
  r = dijkstra(G, a, walk); let b = a; for (let k = 0; k < walk.length; k++) if (r.dist[k] < Infinity && r.dist[k] > r.dist[b]) b = k;
  const cells = []; for (let k = b; k >= 0; k = r.prev[k]) cells.push(k); if (cells.length < 2) return null;
  let pts = cells.map((k) => [G.x0 + ((k % nx) + 0.5) * cell, G.y0 + (((k / nx) | 0) + 0.5) * cell]);
  for (let it = 0; it < 4; it++) pts = pts.map((p, i) => (i === 0 || i === pts.length - 1 ? p : [(pts[i - 1][0] + 2 * p[0] + pts[i + 1][0]) / 4, (pts[i - 1][1] + 2 * p[1] + pts[i + 1][1]) / 4]));
  const acc = [0]; for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = Math.min(acc[acc.length - 1], maxLength); if (total < 6) return null;
  const at = (s) => { s = Math.max(0, Math.min(acc[acc.length - 1], s)); let i = 1; while (i < acc.length - 1 && acc[i] < s) i++; const t = (s - acc[i - 1]) / Math.max(1e-9, acc[i] - acc[i - 1]); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; };
  const z = floorZ + eye; const keys = []; const n = Math.max(2, Math.round(total / keyEvery));
  // look ahead along the route, but only as far as can be seen: at a corner the camera turns before it gets there instead of facing the wall
  const seen = (p, t) => { const d = Math.hypot(t[0] - p[0], t[1] - p[1]); const m = Math.max(1, Math.ceil(d / (cell * 0.5)));
    for (let k = 1; k <= m; k++) { const x = p[0] + ((t[0] - p[0]) * k) / m, y = p[1] + ((t[1] - p[1]) * k) / m; const i = Math.floor((x - G.x0) / cell), j = Math.floor((y - G.y0) / cell); if (i < 0 || j < 0 || i >= nx || j >= ny || !G.free[j * nx + i]) return false; } return true; };
  const ahead = (s, p) => { for (let L = lookAhead; L >= 1; L -= 0.5) { const t = at(s + L); if (Math.hypot(t[0] - p[0], t[1] - p[1]) >= 0.8 && seen(p, t)) return t; } return null; };
  for (let k = 0; k <= n; k++) { const s = (total * k) / n; const p = at(s); let t = ahead(s, p); if (!t) { const q = at(s - lookAhead); t = Math.hypot(q[0] - p[0], q[1] - p[1]) > 0.5 ? [2 * p[0] - q[0], 2 * p[1] - q[1]] : at(s + lookAhead); }
    if (Math.hypot(t[0] - p[0], t[1] - p[1]) < 2) { const dx = t[0] - p[0], dy = t[1] - p[1], l = Math.hypot(dx, dy) || 1; t = [p[0] + (dx / l) * 2, p[1] + (dy / l) * 2]; } // a steady aim distance
    keys.push({ pos: v3([p[0], p[1], z]), target: v3([t[0], t[1], z - 0.15]), fov: 62 }); }
  return { keys, length_m: r3(total), walkable_m2: r3(walk.reduce((s, w) => s + w, 0) * cell * cell), floor_z: r3(floorZ) };
}

/** Side of the building with the most doors on the lowest door level, as a unit vector in plan (default -y). */
export function frontDirection(scene, box = buildingBox(scene)) {
  const c = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2]; const doors = [];
  for (const e of scene.elements) { if (!/Door/.test(e.ifc_class || "")) continue; let sx = 0, sy = 0, sz = Infinity, n = 0; for (const p of e.parts) for (const v of p.verts) { sx += v[0]; sy += v[1]; sz = Math.min(sz, v[2]); n++; } if (n) doors.push([sx / n, sy / n, sz]); }
  if (!doors.length) return [0, -1];
  const zmin = Math.min(...doors.map((d) => d[2])); const low = doors.filter((d) => d[2] < zmin + 1.5);
  // the door nearest the outside: furthest from the centre, relative to the box half-size on that axis
  const hx = (box[3] - box[0]) / 2 || 1, hy = (box[4] - box[1]) / 2 || 1; let best = low[0], bs = -1;
  for (const d of low) { const s = Math.max(Math.abs(d[0] - c[0]) / hx, Math.abs(d[1] - c[1]) / hy); if (s > bs) { bs = s; best = d; } }
  const dx = (best[0] - c[0]) / hx, dy = (best[1] - c[1]) / hy; return Math.abs(dx) > Math.abs(dy) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dy) || -1];
}

/**
 * Viewpoints and walkthrough paths for a scene, ready for viz.json (source "auto"): {viewpoints, paths, ground_z, notes}.
 * opts: { interiorFloors: how many floors get an interior walk (default 1), speed (m/s indoors, default 1.1) }
 */
export function autoWalkthrough(scene, { interiorFloors = 1, speed = 1.1 } = {}) {
  const box = buildingBox(scene); if (!box) return { viewpoints: {}, paths: {}, ground_z: 0, notes: ["no geometry"] };
  const g = groundLevel(scene, box); const c = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2]; const H = box[5] - g; const W = box[3] - box[0], D = box[4] - box[1];
  const R = Math.max(W, D) / 2; const f = frontDirection(scene, box); const side = [-f[1], f[0]]; const ang0 = Math.atan2(f[1], f[0]);
  const mid = [c[0], c[1], g + H * 0.42]; const notes = []; const viewpoints = {}; const paths = {};
  const at = (a, dist, z) => [c[0] + Math.cos(a) * dist, c[1] + Math.sin(a) * dist, z];
  // a large site (a heavy federated model) is framed tighter: the 16:9 frame already spans its width at 1.6 radii
  const heroD = Math.max(R * (scene.light && R > 40 ? 1.6 : 2.4), H * 1.6) + 6;
  viewpoints["Hero"] = { pos: v3(at(ang0 - 0.6, heroD, g + Math.max(1.7, H * 0.35))), target: v3(mid), fov: 40, source: "auto" };
  viewpoints["Aerial"] = { pos: v3(at(ang0 + 0.7, heroD * 1.25, g + H * 1.6 + 10)), target: v3([c[0], c[1], g + H * 0.3]), fov: 40, source: "auto" };
  // drone: 150 degree arc, descending from high to mid height, always on the building's middle
  const droneKeys = []; for (let k = 0; k <= 5; k++) { const t = k / 5; droneKeys.push({ pos: v3(at(ang0 - 1.3 + 2.6 * t, heroD * (1.15 - 0.2 * t), g + H * (1.5 - 0.8 * t) + 6 * (1 - t))), target: v3([mid[0], mid[1], mid[2] - H * 0.1 * t]), fov: 40 }); }
  paths["Drone"] = { keys: droneKeys, duration: 14, ease: "smooth", source: "auto" };
  // approach: walk in from the front towards the entrance, eye level
  const eye = g + 1.7; const front = (dist, off = 0) => [c[0] + f[0] * dist + side[0] * off, c[1] + f[1] * dist + side[1] * off, eye];
  const fr = Math.abs(f[0]) ? W / 2 : D / 2; const start = fr + Math.max(18, R * 1.5), end = fr + 4;
  // a crane shot: starts high and far, glides down to first-floor height in front of the entrance side, so a
  // boundary wall or hedge never fills the frame (a walk at 1.7 m would look straight at it)
  const lift = [Math.max(8, H * 0.55), Math.max(5.5, H * 0.32), Math.max(4.5, H * 0.24)].map((h) => h - 1.7);
  const ap = [front(start, R * 0.35), front((start + end) / 2 + 3, R * 0.15), front(end + 4, 0)].map((p, i) => [p[0], p[1], p[2] + lift[i]]);
  const apKeys = ap.map((p, i) => ({ pos: v3(p), target: v3([c[0] + side[0] * R * 0.05 * (1 - i), c[1] + side[1] * R * 0.05 * (1 - i), g + H * (0.42 - 0.08 * i)]), fov: 50 }));
  paths["Approach"] = { keys: apKeys, duration: r3(Math.max(8, (start - end) / 2.2)), ease: "smooth", source: "auto" };
  viewpoints["Entrance"] = { pos: v3([...front(end + 12, R * 0.5).slice(0, 2), g + Math.max(5.5, H * 0.28)]), target: v3([c[0], c[1], g + H * 0.38]), fov: 50, source: "auto" };
  // interiors: the floors with the most open space first
  const tried = []; for (const fl of floors(scene, box)) { const wide = interiorRoute(scene, fl.z, { box, minClear: 0.9 }); const r = wide && wide.length_m >= 12 ? wide : interiorRoute(scene, fl.z, { box }); if (r) tried.push({ fl, r }); /* the main hall first: a route that stays 0.9 m from walls does not squeeze through doors into dark small rooms */ else notes.push(`${fl.name}: not enough open space for an interior walk`); }
  const score = (t) => t.r.walkable_m2 * (t.fl.z >= g - 0.5 ? 1 : 0.4); tried.sort((a, b) => score(b) - score(a)); // basements last
  const same = (a, b) => a.keys.length === b.keys.length && a.keys.every((k, i) => Math.hypot(k.pos[0] - b.keys[i].pos[0], k.pos[1] - b.keys[i].pos[1]) < 0.5); // typical floors: walk one of them
  const pick = []; for (const t of tried) if (pick.length < interiorFloors && !pick.some((p) => same(p.r, t.r))) pick.push(t);
  for (const { fl, r } of pick) { const name = `Interior ${fl.name}`.replace(/[^\w .()-]+/g, "-").slice(0, 56);
    paths[name] = { keys: r.keys, duration: r3(Math.max(6, r.length_m / speed)), ease: "linear", source: "auto", length_m: r.length_m, floor_z: r.floor_z };
    viewpoints[`${name} view`] = { ...r.keys[Math.floor(r.keys.length / 3)], floor_z: r.floor_z, source: "auto" }; }
  return { viewpoints, paths, ground_z: r3(g), front: f, box: v3(box), notes };
}

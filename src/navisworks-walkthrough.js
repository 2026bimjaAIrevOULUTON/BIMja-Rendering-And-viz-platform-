// Automatic walkthroughs planned from the open Navisworks model, and built back into Navisworks. MIT licence, see LICENSE.
//
//   1. analyseSite(site)        reads what the add-in found in the model (GET /api/site): grid levels, floors, doors, stairs,
//                               ramps, topography and roofs as boxes. Works out the levels, the ground level, the buildings,
//                               the main entrance and which stairs join which levels.
//   2. planWalkthrough(a, opt)  a route a visitor would take: a site overview from the air, the approach, the main entrance,
//                               then every level from the ground up through its doors, using the stairs between levels, and
//                               a closing aerial view. Each key has a time; walking keys move at walking speed (1.2 m/s) and
//                               the main views hold for a pause (2 s).
//   3. sampleWalkthrough(plan)  one camera per frame (smooth curve, eased stops), for Navisworks' renderer or Blender.
//   4. saveRequest(plan)        the request that writes the plan into Navisworks as a folder of saved viewpoints and a
//                               viewpoint animation (POST /api/viewpoints/save, always dry run first, see AGENTS.md).
//
// Frame: metres, z up, absolute model coordinates (no origin offset removed), the same as GET /api/site and as the
// positions the render endpoints take. Cameras are { pos, target, fov } with fov the vertical angle in degrees.
// The route joins stops with straight lines: it does not know where the walls are. Check it in Navisworks before rendering.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"; import { join, resolve, dirname } from "node:path";
import { bridgeCall, lookRotation, viewpointCamera } from "./navisworks.js";

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r3 = (n) => Math.round(n * 1000) / 1000; const v3r = (v) => v.map(r3);
const isBox = (b) => Array.isArray(b) && b.length === 6 && b.every(Number.isFinite) && b[3] >= b[0] && b[4] >= b[1] && b[5] >= b[2];
const sub = (a, b) => a.map((x, i) => x - b[i]); const add = (a, b) => a.map((x, i) => x + b[i]); const mul = (a, k) => a.map((x) => x * k);
const len = (v) => Math.hypot(...v); const unit = (v) => { const l = len(v); return l < 1e-9 ? v.map(() => 0) : v.map((x) => x / l); };
const dist = (a, b) => len(sub(a, b)); const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const centre = (b) => [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
const area = (b) => (b[3] - b[0]) * (b[4] - b[1]);
const rot2 = ([x, y], deg) => { const a = (deg * Math.PI) / 180; return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]; };

export const ROLES = ["floors", "doors", "stairs", "ramps", "topography", "roofs"];
export const DEFAULTS = Object.freeze({ eye_height: 1.6, walk_speed: 1.2, stair_speed: 0.6, approach_speed: 2.5, fly_speed: 8, pause_s: 2, fov: 60, aerial_fov: 45,
  max_stops_per_level: 10, exterior: true, interior: true, below_ground: false, building: "main" });

// ------------------------------------------------------------------ 1. site analysis
/** Clean a role list: only boxes, absolute metres. */
const boxes = (site, role) => (site?.elements?.[role] || []).filter((e) => isBox(e?.bbox)).map((e) => ({ name: String(e.name ?? "").slice(0, 120), bbox: e.bbox }));

/** Group numbers that lie within tol of each other (sorted), weighted. Returns [{ z, weight, count }]. */
function cluster1d(items, tol) {
  const s = [...items].sort((a, b) => a.z - b.z); const out = [];
  for (const it of s) { const last = out[out.length - 1];
    if (last && it.z - last.max <= tol) { last.sum += it.z * it.w; last.weight += it.w; last.count++; last.max = it.z; last.items.push(it); }
    else out.push({ sum: it.z * it.w, weight: it.w, count: 1, max: it.z, items: [it] }); }
  return out.map((c) => ({ z: c.sum / c.weight, weight: c.weight, count: c.count, items: c.items }));
}

/** Join boxes whose plan outlines touch or lie within gap of each other. Returns lists of indices. */
function clusterXY(bs, gap) {
  const parent = bs.map((_, i) => i); const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
    const a = bs[i], b = bs[j]; if (a[0] - gap <= b[3] && b[0] - gap <= a[3] && a[1] - gap <= b[4] && b[1] - gap <= a[4]) parent[find(i)] = find(j); }
  const groups = new Map(); bs.forEach((_, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); });
  return [...groups.values()];
}
const union = (bs) => bs.reduce((u, b) => [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.min(u[2], b[2]), Math.max(u[3], b[3]), Math.max(u[4], b[4]), Math.max(u[5], b[5])], [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);

/** Distance from a plan point to the edge of a plan box, and the outward direction of the nearest edge. */
function nearestEdge(p, b) {
  const edges = [[p[0] - b[0], [-1, 0]], [b[3] - p[0], [1, 0]], [p[1] - b[1], [0, -1]], [b[4] - p[1], [0, 1]]];
  edges.sort((x, y) => Math.abs(x[0]) - Math.abs(y[0])); return { d: Math.abs(edges[0][0]), n: edges[0][1] };
}

/**
 * What the model says about the site and the buildings on it. site is the add-in's GET /api/site answer:
 *   { units, model_bbox, grid_levels: [{name, elevation_m}], elements: { floors|doors|stairs|ramps|topography|roofs: [{name, bbox}] } }
 * bbox = [minx, miny, minz, maxx, maxy, maxz] in metres. Returns levels, ground, buildings (largest first, each with its
 * levels, entrances and stairs) and plain-language warnings about anything it had to guess.
 */
export function analyseSite(site) {
  if (!site || typeof site !== "object") fail("site analysis needs the add-in's /api/site answer");
  const warnings = []; const modelBox = isBox(site.model_bbox) ? site.model_bbox : null;
  const floors = boxes(site, "floors").filter((f) => f.bbox[5] - f.bbox[2] <= 3 && area(f.bbox) >= 2);
  const doors = boxes(site, "doors").filter((d) => d.bbox[5] - d.bbox[2] >= 1.2 && d.bbox[5] - d.bbox[2] <= 8);
  const stairs = [...boxes(site, "stairs"), ...boxes(site, "ramps")].filter((s) => s.bbox[5] - s.bbox[2] >= 1);
  const topo = boxes(site, "topography");
  if (!modelBox && !floors.length) fail("the site analysis found no geometry: is a model open, and are its items visible?", "no_geometry");

  // Levels: floor tops grouped by height (what is really built), named after the nearest grid level when there is one.
  const grid = (site.grid_levels || []).filter((l) => Number.isFinite(l?.elevation_m)).map((l) => ({ name: String(l.name ?? "").slice(0, 80), z: l.elevation_m })).sort((a, b) => a.z - b.z);
  let levels;
  if (floors.length) {
    const cl = cluster1d(floors.map((f) => ({ z: f.bbox[5], w: area(f.bbox), f })), 0.6); const big = Math.max(...cl.map((c) => c.weight));
    levels = cl.filter((c) => c.weight >= Math.max(20, big * 0.03)).map((c) => ({ z: c.z, area_m2: c.weight, floors: c.items.map((i) => i.f.bbox), from: "floors" }));
    if (!levels.length) levels = cl.map((c) => ({ z: c.z, area_m2: c.weight, floors: c.items.map((i) => i.f.bbox), from: "floors" }));
    for (const l of levels) { const g = grid.reduce((best, x) => (Math.abs(x.z - l.z) < Math.abs((best?.z ?? Infinity) - l.z) ? x : best), null);
      l.name = g && Math.abs(g.z - l.z) <= 0.75 ? g.name : `Level at ${r3(l.z)} m`; }
  } else if (grid.length) {
    levels = cluster1d(grid.map((g) => ({ z: g.z, w: 1, g })), 0.3).map((c) => ({ z: c.z, area_m2: null, floors: [], from: "grid levels", name: c.items[0].g.name }));
    warnings.push("No floors were found, so levels come from the grid levels and rooms are not known. Stops use the doors only.");
  } else {
    levels = [{ z: modelBox[2], area_m2: null, floors: [], from: "model box", name: "Ground" }];
    warnings.push("No floors and no grid levels were found: the whole model is treated as one level at its lowest point.");
  }
  levels.sort((a, b) => a.z - b.z); levels.forEach((l, i) => (l.index = i));

  // Buildings: floors that touch in plan (within 3 m) belong to one building. Small pads (< 30 m2) are left out.
  let buildings;
  if (floors.length) {
    buildings = clusterXY(floors.map((f) => f.bbox), 3).map((ids) => ({ floors: ids.map((i) => floors[i].bbox) }))
      .map((b) => ({ ...b, box: union(b.floors), area_m2: b.floors.reduce((s, f) => s + area(f), 0) })).filter((b) => b.area_m2 >= 30).sort((a, b) => b.area_m2 - a.area_m2);
    if (!buildings.length) buildings = [{ floors: floors.map((f) => f.bbox), box: union(floors.map((f) => f.bbox)), area_m2: floors.reduce((s, f) => s + area(f.bbox), 0) }];
  } else buildings = [{ floors: [], box: modelBox, area_m2: area(modelBox) }];
  const levelOf = (z, tol = 0.75) => levels.reduce((best, l) => (Math.abs(l.z - z) <= tol && (!best || Math.abs(l.z - z) < Math.abs(best.z - z)) ? l : best), null);

  const out = buildings.map((b, bi) => {
    const box = b.box; const inPlan = (c, pad) => c[0] >= box[0] - pad && c[0] <= box[3] + pad && c[1] >= box[1] - pad && c[1] <= box[4] + pad;
    const bl = levels.filter((l) => !l.floors.length || l.floors.some((f) => b.floors.some((g) => g === f)));
    const myDoors = doors.map((d) => ({ ...d, c: centre(d.bbox), level: levelOf(d.bbox[2]) })).filter((d) => d.level && inPlan(d.c, 1.5) && bl.includes(d.level));
    // Exterior doors sit on the outline of the building: within 1.5 m of its plan box.
    const exterior = myDoors.map((d) => ({ ...d, edge: nearestEdge(d.c, box) })).filter((d) => d.edge.d <= 1.5);
    // Ground level: the level with the most exterior doors; else the one nearest the top of the terrain; else the lowest big level.
    const topoNear = topo.filter((t) => t.bbox[0] <= box[3] + 30 && t.bbox[3] >= box[0] - 30 && t.bbox[1] <= box[4] + 30 && t.bbox[4] >= box[1] - 30);
    const topoZ = topoNear.length ? topoNear.map((t) => t.bbox[5]).sort((x, y) => x - y)[Math.floor(topoNear.length / 2)] : null;
    let ground, groundFrom;
    const byLevel = new Map(); for (const d of exterior) byLevel.set(d.level, (byLevel.get(d.level) || 0) + 1);
    if (byLevel.size) { const most = Math.max(...byLevel.values()); ground = [...byLevel].filter(([, n]) => n === most).map(([l]) => l).sort((x, y) => x.z - y.z)[0]; groundFrom = "the level with the most outside doors"; }
    else if (topoZ != null && bl.length) { ground = bl.reduce((best, l) => (Math.abs(l.z - topoZ) < Math.abs(best.z - topoZ) ? l : best)); groundFrom = "the level nearest the top of the terrain"; }
    else { const big = Math.max(...bl.map((l) => l.area_m2 || 0)); ground = bl.find((l) => (l.area_m2 || 0) >= big * 0.3) || bl[0] || levels[0]; groundFrom = "the lowest large level (no outside doors or terrain found)"; }
    // Main entrance: an outside door on the ground level, wide, with open space in front of it. Score = width + open space / 10.
    const room = (d) => { if (!modelBox) return 0; const n = d.edge.n; return n[0] < 0 ? box[0] - modelBox[0] : n[0] > 0 ? modelBox[3] - box[3] : n[1] < 0 ? box[1] - modelBox[1] : modelBox[4] - box[4]; };
    const others = buildings.filter((_, j) => j !== bi).map((o) => o.box);
    const blocked = (d) => others.some((o) => { const p = add(d.c.slice(0, 2), mul(d.edge.n, 15)); return p[0] >= o[0] && p[0] <= o[3] && p[1] >= o[1] && p[1] <= o[4]; });
    const entrances = exterior.filter((d) => d.level === ground).map((d) => ({ name: d.name, centre: v3r([d.c[0], d.c[1], ground.z]), outward: d.edge.n, width_m: r3(Math.max(d.bbox[3] - d.bbox[0], d.bbox[4] - d.bbox[1])),
      score: Math.max(d.bbox[3] - d.bbox[0], d.bbox[4] - d.bbox[1]) + Math.min(60, room(d)) / 10 - (blocked(d) ? 10 : 0) })).sort((x, y) => y.score - x.score);
    let entrance = entrances[0];
    if (!entrance) {
      // No outside door found: use the middle of the side of the building with the most open space in front of it.
      const sides = [[[-1, 0], [box[0], (box[1] + box[4]) / 2]], [[1, 0], [box[3], (box[1] + box[4]) / 2]], [[0, -1], [(box[0] + box[3]) / 2, box[1]]], [[0, 1], [(box[0] + box[3]) / 2, box[4]]]]
        .map(([n, p]) => ({ n, p, room: modelBox ? (n[0] < 0 ? box[0] - modelBox[0] : n[0] > 0 ? modelBox[3] - box[3] : n[1] < 0 ? box[1] - modelBox[1] : modelBox[4] - box[4]) : 0 })).sort((x, y) => y.room - x.room);
      entrance = { name: null, centre: v3r([...sides[0].p, ground.z]), outward: sides[0].n, width_m: null, score: 0, guessed: true };
    }
    const myStairs = stairs.map((s) => ({ name: s.name, bbox: s.bbox, c: centre(s.bbox) })).filter((s) => inPlan(s.c, 1))
      .map((s) => ({ name: s.name, centre: v3r(s.c), bbox: s.bbox, joins: bl.filter((l) => l.z >= s.bbox[2] - 0.75 && l.z <= s.bbox[5] + 0.75).map((l) => l.index) })).filter((s) => s.joins.length >= 2);
    return { index: bi, box: v3r(box.slice(0, 3)).concat(v3r(box.slice(3))), area_m2: Math.round(b.area_m2), levels: bl.map((l) => l.index), ground_level: ground.index, ground_from: groundFrom,
      terrain_z: topoZ != null ? r3(topoZ) : null, entrance, entrances: entrances.slice(0, 8), stairs: myStairs,
      doors: myDoors.map((d) => ({ name: d.name, centre: v3r([d.c[0], d.c[1], d.level.z]), level: d.level.index, outside: exterior.includes(d) || exterior.some((e) => e.name === d.name && dist(e.c, d.c) < 0.01) })) };
  });
  for (const b of out) {
    if (b.entrance.guessed) warnings.push(`Building ${b.index + 1}: no outside door was found on the ground level, so the entrance is placed in the middle of its most open side. Pick the real one with the entrance option.`);
    if (!b.stairs.length && b.levels.length > 1) warnings.push(`Building ${b.index + 1}: no stairs or ramps join its levels, so the walkthrough cuts from one level to the next.`);
  }
  if (!site.elements?.doors?.length) warnings.push("No doors were found (Revit category Doors or IFC IfcDoor). Stops inside use the middle of each floor instead.");
  return { units: site.units || null, model_box: modelBox, levels: levels.map(({ floors: f, ...l }) => ({ ...l, z: r3(l.z), area_m2: l.area_m2 == null ? null : Math.round(l.area_m2), floors: f.length })), buildings: out,
    counts: Object.fromEntries(ROLES.map((r) => [r, (site.elements?.[r] || []).length])), truncated: site.truncated || {}, warnings };
}

// ------------------------------------------------------------------ 2. route planning
/** Up to n points spread over the set: farthest point sampling from start. */
function spread(points, n, start) {
  if (points.length <= n) return points.slice(); const out = []; const d = points.map((p) => dist2(p.c, start));
  while (out.length < n) { let k = 0; for (let i = 1; i < d.length; i++) if (d[i] > d[k]) k = i; if (d[k] < 0) break; out.push(points[k]);
    for (let i = 0; i < d.length; i++) d[i] = d[i] < 0 ? d[i] : Math.min(d[i], dist2(points[i].c, points[k].c)); d[k] = -1; }
  return out;
}
/** Order stops as a short open path from start (nearest neighbour, then 2-opt), optionally ending at `end`. */
export function orderStops(stops, start, end = null) {
  const left = stops.slice(); const path = []; let at = start;
  while (left.length) { let k = 0; for (let i = 1; i < left.length; i++) if (dist2(left[i].c, at) < dist2(left[k].c, at)) k = i; at = left[k].c; path.push(left.splice(k, 1)[0]); }
  const P = (i) => (i < 0 ? { c: start } : i >= path.length ? (end ? { c: end } : null) : path[i]);
  const legLen = (i, j) => { const a = P(i), b = P(j); return a && b ? dist2(a.c, b.c) : 0; };
  for (let improved = true, guard = 0; improved && guard < 50; guard++) { improved = false;
    for (let i = 0; i < path.length - 1; i++) for (let j = i + 1; j < path.length; j++) {
      const before = legLen(i - 1, i) + legLen(j, j + 1), after = legLen(i - 1, j) + legLen(i, j + 1);
      if (after + 1e-6 < before) { path.splice(i, j - i + 1, ...path.slice(i, j + 1).reverse()); improved = true; } } }
  return path;
}

/**
 * Plan a walkthrough of one building (or all) from analyseSite's answer. Options (all optional): DEFAULTS, plus
 *   building: "main" | "all" | index,  levels: [level names or indices] to visit,  entrance: door name to enter by,
 *   start_cameras: [{name, pos, target, fov}] shown first (e.g. the model's own saved overview viewpoints).
 * Returns { name, keys: [{name, kind, pos, target, fov, t, pause, cut_before}], duration, summary, warnings }.
 */
export function planWalkthrough(analysis, opt = {}) {
  const o = { ...DEFAULTS, ...opt }; const warnings = [...(analysis.warnings || [])];
  for (const k of ["eye_height", "walk_speed", "stair_speed", "approach_speed", "fly_speed"]) if (!(o[k] > 0 && o[k] < 200)) fail(`${k} must be a positive number`);
  if (!(o.pause_s >= 0 && o.pause_s <= 30)) fail("pause_s must be 0 to 30 seconds"); if (!(o.max_stops_per_level >= 1 && o.max_stops_per_level <= 40)) fail("max_stops_per_level must be 1 to 40");
  const all = analysis.buildings || []; if (!all.length) fail("the analysis has no buildings");
  const chosen = o.building === "all" ? all : o.building === "main" || o.building == null ? [all[0]] : [all[Number(o.building)] || fail(`no building ${o.building}; there are ${all.length} (0 is the largest)`)];
  const L = analysis.levels; const keys = []; const eye = o.eye_height;
  const push = (k) => { if (!(len(sub(k.target, k.pos)) > 1e-6)) k.target = add(k.pos, [0, 1, 0]); keys.push({ fov: o.fov, pause: 0, speed: o.walk_speed, cut_before: false, ...k, pos: v3r(k.pos), target: v3r(k.target) }); };
  const wantLevel = (l) => !o.levels || o.levels.some((x) => x === l.index || x === l.name);

  for (const c of o.start_cameras || []) { if (!Array.isArray(c.pos) || !Array.isArray(c.target)) fail("start_cameras need pos and target"); push({ name: c.name || "Overview", kind: "overview", pos: c.pos, target: c.target, fov: c.fov || o.aerial_fov, pause: o.pause_s, speed: o.fly_speed, cut_before: keys.length > 0 }); }

  chosen.forEach((b, bn) => {
    const box = b.box; const g = L[b.ground_level].z; const top = Math.max(box[5], ...b.levels.map((i) => L[i].z + 3));
    const c = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, g + (top - g) * 0.4]; const diag = Math.hypot(box[3] - box[0], box[4] - box[1]);
    let ent = b.entrance; if (o.entrance) { ent = b.entrances.find((e) => e.name === o.entrance) || b.doors.filter((d) => d.name === o.entrance).map((d) => ({ name: d.name, centre: d.centre, outward: nearestEdge(d.centre, box).n }))[0];
      if (!ent) { warnings.push(`No door named "${o.entrance}" in building ${b.index + 1}; the main entrance is used.`); ent = b.entrance; } }
    const n = ent.outward; const E = ent.centre; const tag = chosen.length > 1 ? `B${b.index + 1} ` : "";
    if (o.exterior) {
      const R = diag * 0.75 + 25; const H = Math.max(25, (top - g) * 1.8, diag * 0.45);
      const a1 = rot2(n, 40), a2 = rot2(n, 10);
      push({ name: `${tag}Site overview`, kind: "aerial", pos: [c[0] + a1[0] * R, c[1] + a1[1] * R, g + H], target: c, fov: o.aerial_fov, pause: o.pause_s, speed: o.fly_speed, cut_before: keys.length > 0 });
      push({ name: `${tag}Fly in`, kind: "aerial", pos: [c[0] + a2[0] * R * 0.8, c[1] + a2[1] * R * 0.8, g + H * 0.55], target: [c[0], c[1], g + (top - g) * 0.3], fov: o.aerial_fov, speed: o.fly_speed });
      const far = Math.max(20, Math.min(60, diag * 0.4));
      push({ name: `${tag}Approach`, kind: "approach", pos: [E[0] + n[0] * far, E[1] + n[1] * far, g + eye + 4], target: [E[0], E[1], g + eye + 2.5], fov: o.aerial_fov, speed: o.fly_speed });
      push({ name: `${tag}Walk up`, kind: "approach", pos: [E[0] + n[0] * 10, E[1] + n[1] * 10, g + eye], target: [E[0], E[1], g + eye + 0.8], speed: o.approach_speed });
      push({ name: `${tag}Main entrance`, kind: "entrance", pos: [E[0] + n[0] * 2.5, E[1] + n[1] * 2.5, g + eye], target: [E[0] - n[0] * 6, E[1] - n[1] * 6, g + eye], pause: o.pause_s, speed: o.walk_speed });
    }
    if (!o.interior) return;
    let at = [E[0] - n[0] * 2, E[1] - n[1] * 2];
    push({ name: `${tag}Inside the entrance`, kind: "inside", pos: [at[0], at[1], g + eye], target: [E[0] - n[0] * 8, E[1] - n[1] * 8, g + eye], speed: o.walk_speed, cut_before: !o.exterior && keys.length > 0, pause: o.exterior ? 0 : o.pause_s });
    const order = b.levels.map((i) => L[i]).filter((l) => l.z >= g - 0.01 || o.below_ground).filter(wantLevel);
    const below = b.levels.map((i) => L[i]).filter((l) => l.z < g - 0.01); if (below.length && !o.below_ground) warnings.push(`Building ${b.index + 1}: ${below.length} level(s) below the ground level are not visited (below_ground: true visits them).`);
    const up = order.filter((l) => l.z >= g - 0.01).sort((x, y) => x.z - y.z); const down = order.filter((l) => l.z < g - 0.01).sort((x, y) => y.z - x.z);
    // A top level with no doors and no stairs up to it is the roof: leave it out unless the levels option names it.
    while (up.length > 1 && !o.levels) { const t = up[up.length - 1];
      if (b.doors.some((d) => d.level === t.index) || b.stairs.some((s) => s.joins.includes(t.index))) break;
      warnings.push(`Building ${b.index + 1}: ${t.name} has no doors and no stairs up to it, so it looks like the roof and is not visited (name it in levels to visit it).`); up.pop(); }
    const sequence = [...up, ...down];
    if (!sequence.length) { warnings.push(`Building ${b.index + 1}: none of the chosen levels are in it.`); return; }
    sequence.forEach((lv, li) => {
      const z = lv.z + eye; const next = sequence[li + 1];
      const stair = next ? b.stairs.filter((s) => s.joins.includes(lv.index) && s.joins.includes(next.index)).sort((x, y) => dist2(x.centre, at) - dist2(y.centre, at))[0] : null;
      if (li > 0) {
        const arrive = keys[keys.length - 1]; const prev = sequence[li - 1];
        const st = b.stairs.filter((s) => s.joins.includes(prev.index) && s.joins.includes(lv.index)).sort((x, y) => dist2(x.centre, at) - dist2(y.centre, at))[0];
        if (st) { at = st.centre.slice(0, 2); push({ name: `${tag}${lv.name}`, kind: "level", level: lv.name, pos: [at[0], at[1], z], target: add([at[0], at[1], z], [...unit(sub(c.slice(0, 2), at)), 0].map((v, i) => (i < 2 ? v * 6 : 0))), speed: o.stair_speed, pause: o.pause_s }); }
        else { push({ name: `${tag}${lv.name}`, kind: "level", level: lv.name, pos: [at[0], at[1], z], target: add([at[0], at[1], z], [...unit(sub(c.slice(0, 2), at)), 0].map((v, i) => (i < 2 ? v * 6 : 0))), cut_before: true, pause: o.pause_s });
          if (arrive) warnings.push(`Building ${b.index + 1}: no stairs join ${prev.name} and ${lv.name}; the walkthrough cuts between them.`); }
      } else { const k = keys[keys.length - 1]; k.pause = Math.max(k.pause, o.pause_s); k.level = lv.name; }
      // Stops on this level: its doors (the entrance door left out) or, with no doors, the middle of each floor.
      let stops = b.doors.filter((d) => d.level === lv.index && !(ent.name && d.name === ent.name && dist2(d.centre, E) < 0.5)).map((d) => ({ c: d.centre.slice(0, 2), name: d.name, kind: "door" }));
      if (!stops.length) stops = [{ c: [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2], name: "middle", kind: "floor" }];
      const end = stair ? stair.centre.slice(0, 2) : null;
      const route = orderStops(spread(stops, o.max_stops_per_level, at), at, end);
      route.forEach((s, si) => { const ahead = route[si + 1]?.c || end || add(s.c, sub(s.c, at)); const look = unit([...sub(ahead, s.c), 0]);
        push({ name: `${tag}${lv.name} - ${s.kind === "door" ? `door ${si + 1}` : "middle"}`, kind: s.kind, pos: [s.c[0], s.c[1], z], target: len(look) > 0 ? add([s.c[0], s.c[1], z], mul(look, 6)) : add([s.c[0], s.c[1], z], [0, 6, 0]), speed: o.walk_speed }); at = s.c; });
      if (stair) { const toward = unit([...sub(stair.centre.slice(0, 2), at), 0]); at = stair.centre.slice(0, 2);
        push({ name: `${tag}${lv.name} - stairs up`, kind: "stair", pos: [at[0], at[1], z], target: add([at[0], at[1], z + 1.5], mul(len(toward) > 0 ? toward : [0, 1, 0], 4)), speed: o.walk_speed }); }
    });
    if (o.exterior) { const R = diag * 0.75 + 30; const H = Math.max(30, (top - g) * 2.2, diag * 0.5); const a = rot2(n, 180 + 35);
      push({ name: `${tag}Closing view`, kind: "aerial", pos: [c[0] + a[0] * R, c[1] + a[1] * R, g + H], target: c, fov: o.aerial_fov, pause: o.pause_s + 1, cut_before: true, speed: o.fly_speed }); }
    if (bn < chosen.length - 1) keys[keys.length - 1].pause = o.pause_s;
  });
  if (keys.length < 2) fail("the plan has fewer than two stops: turn on exterior or interior, or choose other levels");
  // Times: each key's arrival time from the previous one at its own speed; cuts arrive instantly.
  let t = 0; keys.forEach((k, i) => { if (i > 0) { const p = keys[i - 1]; t += p.pause + (k.cut_before ? 0 : dist(p.pos, k.pos) / k.speed); } k.t = r3(t); });
  const last = keys[keys.length - 1]; const duration = r3(last.t + last.pause);
  if (duration > 1800) warnings.push(`The walkthrough is ${Math.round(duration / 60)} minutes long. Pick levels, lower max_stops_per_level or raise walk_speed for a shorter film.`);
  const levelNames = [...new Set(keys.filter((k) => k.level != null).map((k) => k.level))];
  return { format: "bimja-walkthrough-plan", version: 1, name: o.name || "BIMja walkthrough", frame: "metres, z up, absolute model coordinates", options: o, duration, keys,
    summary: { keys: keys.length, seconds: duration, buildings: chosen.map((b) => b.index), levels_visited: levelNames, stairs_used: keys.filter((k) => k.kind === "stair").length, cuts: keys.filter((k) => k.cut_before).length },
    warnings: [...new Set(warnings)], note: "Straight lines join the stops; the plan does not know where walls are. Preview it in Navisworks and move any key viewpoint that passes through a wall, then rebuild." };
}

// ------------------------------------------------------------------ 3. frames
const cr = (p0, p1, p2, p3, t) => { const t2 = t * t, t3 = t2 * t; return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3); };
const easeBoth = (u) => u * u * (3 - 2 * u), easeIn = (u) => 2 * u * u - u * u * u, easeOut = (u) => u + u * u - u * u * u;

/** The camera at time t (seconds) along a plan: Catmull-Rom through the keys of each unbroken run, eased into and out of stops. */
export function cameraAtTime(plan, t) {
  const K = plan.keys; if (t <= K[0].t) return { pos: K[0].pos, target: K[0].target, fov: K[0].fov };
  for (let i = 1; i < K.length; i++) {
    const a = K[i - 1], b = K[i]; const leave = a.t + a.pause;
    if (t < leave) return { pos: a.pos, target: a.target, fov: a.fov }; // holding at a stop
    if (t < b.t && !b.cut_before) {
      const raw = (t - leave) / Math.max(1e-9, b.t - leave); const startStop = i === 1 || a.pause > 0 || a.cut_before; const endStop = i === K.length - 1 || b.pause > 0 || K[i + 1]?.cut_before;
      const u = startStop && endStop ? easeBoth(raw) : startStop ? easeIn(raw) : endStop ? easeOut(raw) : raw;
      const P0 = i >= 2 && !a.cut_before ? K[i - 2].pos : a.pos, P3 = i + 1 < K.length && !K[i + 1].cut_before ? K[i + 1].pos : b.pos;
      const pos = [0, 1, 2].map((c) => cr(P0[c], a.pos[c], b.pos[c], P3[c], u));
      const da = unit(sub(a.target, a.pos)), db = unit(sub(b.target, b.pos)); let dir = unit(add(mul(da, 1 - u), mul(db, u))); if (len(dir) < 1e-6) dir = db;
      const reach = dist(a.target, a.pos) * (1 - u) + dist(b.target, b.pos) * u;
      return { pos, target: add(pos, mul(dir, reach)), fov: a.fov + (b.fov - a.fov) * u };
    }
    if (t < b.t) return { pos: a.pos, target: a.target, fov: a.fov }; // a cut: stay until the jump
  }
  const z = K[K.length - 1]; return { pos: z.pos, target: z.target, fov: z.fov };
}

/** One camera per frame: [{ pos, target, fov_v_deg }]. */
export function sampleWalkthrough(plan, fps = 24) {
  if (!(fps >= 1 && fps <= 60)) fail("fps must be 1 to 60"); checkPlan(plan);
  const n = Math.max(2, Math.round(plan.duration * fps) + 1); const out = [];
  for (let f = 0; f < n; f++) { const c = cameraAtTime(plan, Math.min(plan.duration, f / fps)); out.push({ pos: v3r(c.pos), target: v3r(c.target), fov_v_deg: r3(c.fov) }); }
  return out;
}

/** Throws a readable error if a plan (maybe edited by hand or by an agent) is not usable. */
export function checkPlan(plan) {
  if (!plan || plan.format !== "bimja-walkthrough-plan") fail("not a walkthrough plan (format bimja-walkthrough-plan): make one with navisworks_walkthrough_plan");
  if (!Array.isArray(plan.keys) || plan.keys.length < 2) fail("a plan needs two or more keys");
  plan.keys.forEach((k, i) => { const at = `keys[${i}]${k?.name ? ` (${k.name})` : ""}`;
    for (const f of ["pos", "target"]) if (!(Array.isArray(k[f]) && k[f].length === 3 && k[f].every(Number.isFinite))) fail(`${at}: ${f} must be [x, y, z] in metres`);
    if (!(k.fov > 5 && k.fov < 150)) fail(`${at}: fov is the vertical angle in degrees (5-150)`); if (!(k.t >= 0) || (i > 0 && k.t < plan.keys[i - 1].t)) fail(`${at}: t must be seconds from the start, never going back`);
    if (!(k.pause >= 0)) fail(`${at}: pause must be 0 or more seconds`); if (dist(k.pos, k.target) < 1e-6) fail(`${at}: pos and target are the same point`); });
  if (!(plan.duration >= plan.keys[plan.keys.length - 1].t)) fail("duration must be at least the last key's time");
  return plan;
}

/** Re-time a plan after its keys were moved: keeps names, kinds, pauses, cuts and speeds. */
export function retime(plan) {
  let t = 0; plan.keys.forEach((k, i) => { if (i > 0) { const p = plan.keys[i - 1]; t += (p.pause || 0) + (k.cut_before ? 0 : dist(p.pos, k.pos) / (k.speed || DEFAULTS.walk_speed)); } k.t = r3(t); });
  const l = plan.keys[plan.keys.length - 1]; plan.duration = r3(l.t + (l.pause || 0)); return plan;
}

// ------------------------------------------------------------------ 4. writing into Navisworks
const navCam = (k) => ({ position: v3r(k.pos), rotation: lookRotation(k.pos, k.target), fov_v_deg: r3(k.fov) });
const nwName = (s) => String(s).replace(/[\\/]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "view";

/**
 * The body of POST /api/viewpoints/save for a plan: a folder of the key viewpoints (numbered, editable in Navisworks) and,
 * unless animation is false, a viewpoint animation sampled every anim_step_s seconds with a cut (pause) at every stop.
 */
export function saveRequest(plan, { folder, animation = true, anim_step_s = 1, replace = false } = {}) {
  checkPlan(plan); if (!(anim_step_s >= 0.25 && anim_step_s <= 10)) fail("anim_step_s must be 0.25 to 10 seconds");
  const name = nwName(folder || plan.name || "BIMja walkthrough");
  const viewpoints = plan.keys.map((k, i) => ({ name: `${String(i + 1).padStart(2, "0")} ${nwName(k.name || k.kind || "view")}`, ...navCam(k) }));
  const body = { folder: name, replace: replace ? "folder" : "none", viewpoints };
  if (animation) {
    const keys = []; const cuts = []; const K = plan.keys;
    for (let i = 0; i < K.length; i++) {
      const k = K[i]; if (i > 0 && !k.cut_before) { const a = K[i - 1]; const from = a.t + a.pause; const steps = Math.max(1, Math.round((k.t - from) / anim_step_s));
        for (let s = 1; s < steps; s++) keys.push(navCam({ ...cameraAtTime(plan, from + ((k.t - from) * s) / steps) })); }
      keys.push(navCam(k)); if (k.pause > 0 || (K[i + 1]?.cut_before)) cuts.push({ after: keys.length - 1, delay_s: r3(Math.max(k.pause, 0.5)) });
    }
    if (keys.length > 5000) fail(`${keys.length} animation keys is too many; raise anim_step_s`);
    body.animation = { name: `${name} (animation)`, keys, cuts, duration_s: plan.duration };
  }
  return body;
}

// ------------------------------------------------------------------ the add-in calls, and plan files
/** The add-in's site facts for the open model (read only). */
export const siteFacts = (opts) => bridgeCall("/api/site", { timeoutMs: 10 * 60 * 1000, ...opts });

/** Where plans are kept: <linked BIMja project>/walkthroughs on this PC, when that folder can be reached from here. */
async function plansDir(opts) {
  try { const p = (await bridgeCall("/api/project", { timeoutMs: 15000, ...opts })).project; if (p && existsSync(p)) return join(p, "walkthroughs"); } catch { /* not linked or not on this PC */ }
  return null;
}
export function loadPlan(file) { if (!existsSync(file)) fail(`no plan file ${file}`); return checkPlan(JSON.parse(readFileSync(file, "utf8"))); }
export function savePlan(plan, file) { mkdirSync(dirname(resolve(file)), { recursive: true }); writeFileSync(file, JSON.stringify(plan, null, 1)); return resolve(file); }

/** Saved viewpoints by name ("Name" or "Folder/Name") from GET /api/viewpoints, as cameras for start_cameras. */
export async function namedCameras(names, opts) {
  if (!names?.length) return []; const r = await bridgeCall("/api/viewpoints", { timeoutMs: 60000, ...opts }); const off = r.origin_offset_m || [0, 0, 0];
  return names.map((nm) => { const parts = nm.split("/").map((s) => s.trim()).filter(Boolean);
    const hits = r.viewpoints.filter((v) => (parts.length === 1 ? v.name === parts[0] : [...(v.path || []), v.name].join("/") === parts.join("/")));
    if (!hits.length) fail(`no saved viewpoint named "${nm}" (navisworks_viewpoints lists them)`); if (hits.length > 1) fail(`${hits.length} saved viewpoints are named "${nm}"; give "Folder/${parts[parts.length - 1]}"`);
    if (hits[0].projection === "orthographic") fail(`"${nm}" is an orthographic view; a walkthrough needs perspective views`);
    const c = viewpointCamera(hits[0]); return { name: nm, pos: add(c.pos, off), target: add(c.target, off), fov: c.fov }; });
}

/** Analyse the open model (read only): levels, ground, buildings, entrances, stairs. */
export async function analyseOpenModel(_a = {}, opts) {
  const site = await siteFacts(opts); const a = analyseSite(site);
  return { ...a, buildings: a.buildings.map(({ doors, ...b }) => ({ ...b, doors: doors.length, outside_doors: doors.filter((d) => d.outside).length })), document: site.document || null };
}

/** Plan a walkthrough of the open model and keep it as a JSON file (in the linked project's walkthroughs folder by default). */
export async function planOpenModel(a = {}, opts) {
  const site = await siteFacts(opts); const analysis = analyseSite(site);
  const start_cameras = await namedCameras(a.start_viewpoints, opts);
  const plan = planWalkthrough(analysis, { ...a, start_cameras, start_viewpoints: undefined, out: undefined }); plan.document = site.document || null;
  let file = a.out; if (!file) { const d = await plansDir(opts); if (d) file = join(d, `${plan.name.replace(/[^\w.-]+/g, "-")}.plan.json`); }
  const saved = file ? savePlan(plan, file) : null;
  return { plan_file: saved, ...plan.summary, warnings: plan.warnings, note: plan.note, keys: plan.keys.map((k) => ({ name: k.name, kind: k.kind, t: k.t, pause: k.pause, pos: k.pos, cut_before: k.cut_before || undefined })),
    ...(saved ? {} : { plan, keep: "No linked project folder on this PC: pass this plan object back, or give out to keep it as a file." }),
    next: "navisworks_walkthrough_build with this plan (dry run first), then navisworks_walkthrough_render or play the animation in Navisworks." };
}

/** Write a plan into Navisworks: dry run (default) returns what would be written and a confirm code; apply needs that code. */
export async function buildInNavisworks(a = {}, opts) {
  const plan = a.plan ? checkPlan(a.plan) : a.plan_file ? loadPlan(a.plan_file) : fail("give plan_file (from navisworks_walkthrough_plan) or plan");
  const body = saveRequest(plan, { folder: a.folder, animation: a.animation !== false, anim_step_s: a.anim_step_s ?? 1, replace: !!a.replace });
  const dry = a.dry_run !== false; if (!dry && !a.confirm) fail("to write into Navisworks, first run with dry_run: true, show the person what it will write, and pass back its confirm code with dry_run: false");
  return bridgeCall("/api/viewpoints/save", { method: "POST", body: { ...body, dry_run: dry, ...(dry ? {} : { confirm: a.confirm }) }, timeoutMs: 10 * 60 * 1000, ...opts });
}

/** Save one viewpoint (new or replacing one with the same name in the folder), from a camera or the current view. */
export async function saveViewpoint(a = {}, opts) {
  if (!a.name) fail("name is required"); let cam;
  if (a.from_current) { const r = await bridgeCall("/api/viewpoints", { timeoutMs: 60000, ...opts }); const c = viewpointCamera(r.current); cam = { pos: c.pos, target: c.target, fov: c.fov }; }
  else { if (!(Array.isArray(a.pos) && a.pos.length === 3 && Array.isArray(a.target) && a.target.length === 3)) fail("give pos and target [x, y, z] in metres (absolute model coordinates, z up), or from_current: true");
    cam = { pos: a.pos, target: a.target, fov: a.fov ?? 60 }; }
  if (dist(cam.pos, cam.target) < 1e-6) fail("pos and target are the same point"); if (!(cam.fov > 5 && cam.fov < 150)) fail("fov is the vertical angle in degrees (5-150)");
  const dry = a.dry_run !== false; if (!dry && !a.confirm) fail("first run with dry_run: true and pass back its confirm code with dry_run: false");
  const body = { folder: a.folder ? nwName(a.folder) : null, replace: a.replace ? "viewpoints" : "none", viewpoints: [{ name: nwName(a.name), ...navCam(cam) }], dry_run: dry, ...(dry ? {} : { confirm: a.confirm }) };
  return bridgeCall("/api/viewpoints/save", { method: "POST", body, timeoutMs: 120000, ...opts });
}

const PLAN_OPTS = { name: { type: "string", description: "walkthrough name (also the Navisworks folder name)" }, building: { description: "\"main\" (largest, default), \"all\", or a building index from navisworks_site_analysis" },
  levels: { type: "array", items: {}, description: "level names or indices to visit (default: ground and every level above it)" }, entrance: { type: "string", description: "door name to enter by (default: the main entrance found)" },
  start_viewpoints: { type: "array", items: { type: "string" }, description: "saved viewpoints to show first, \"Name\" or \"Folder/Name\" (e.g. the model's own overview views)" },
  eye_height: { type: "number", description: "metres above the floor (default 1.6)" }, walk_speed: { type: "number", description: "m/s inside (default 1.2)" }, stair_speed: { type: "number", description: "m/s on stairs (default 0.6)" },
  approach_speed: { type: "number", description: "m/s walking up to the entrance (default 2.5)" }, fly_speed: { type: "number", description: "m/s in the air (default 8)" }, pause_s: { type: "number", description: "hold at each main view, seconds (default 2)" },
  fov: { type: "number", description: "vertical degrees inside (default 60)" }, max_stops_per_level: { type: "integer", description: "1-40 (default 10)" }, exterior: { type: "boolean" }, interior: { type: "boolean" }, below_ground: { type: "boolean" },
  out: { type: "string", description: "plan file to write (default: <linked project>\\walkthroughs\\<name>.plan.json)" } };
const CONFIRM = { dry_run: { type: "boolean", description: "default true: change nothing, return what would be written and a confirm code" }, confirm: { type: "string", description: "the confirm code from the dry run, with dry_run: false, after the person agreed" } };

/** MCP tools, added to src/mcp.js. */
export const NAVISWORKS_WALKTHROUGH_TOOLS = [
  { name: "navisworks_site_analysis", description: "Read the open Navisworks model (read only) and work out the site: levels (from floors, named after grid levels), the ground level, the buildings (largest first), each building's main entrance and outside doors, and the stairs between levels. Metres, z up, absolute model coordinates. Start here before planning a walkthrough.", inputSchema: { type: "object", properties: {} }, run: (a) => analyseOpenModel(a) },
  { name: "navisworks_walkthrough_plan", description: "Plan a full walkthrough of a building in the open Navisworks model: site overview from the air, fly in, approach and main entrance, then every level from the ground up through its doors, using stairs between levels, and a closing aerial view. Walks at 1.2 m/s and holds 2 s at the main views by default. Reads the model only; keeps the plan as a JSON file you can edit. Next: navisworks_walkthrough_build.", inputSchema: { type: "object", properties: PLAN_OPTS }, run: (a) => planOpenModel(a) },
  { name: "navisworks_walkthrough_build", description: "Write a walkthrough plan into the open Navisworks file as a folder of numbered key viewpoints and a viewpoint animation (one Undo step). Always call it first with dry_run: true (the default): nothing changes and it returns what would be written plus a confirm code. Show that to the person; only after they agree, call again with dry_run: false and confirm. replace: true replaces an existing folder of the same name.", inputSchema: { type: "object", properties: { plan_file: { type: "string" }, plan: { type: "object" }, folder: { type: "string", description: "folder name in Saved Viewpoints (default: the plan name)" }, animation: { type: "boolean", description: "also make a viewpoint animation (default true)" }, anim_step_s: { type: "number", description: "seconds between animation keys (default 1)" }, replace: { type: "boolean" }, ...CONFIRM } }, run: (a) => buildInNavisworks(a) },
  { name: "navisworks_viewpoint_save", description: "Create or update one saved viewpoint in the open Navisworks file. Give pos and target [x, y, z] in metres (absolute model coordinates, z up, as navisworks_viewpoints and navisworks_site_analysis report them) and fov (vertical degrees), or from_current: true for the view on screen. folder: put it in that folder (made if missing). replace: true replaces a viewpoint with the same name there. Dry run first (default), then dry_run: false with the confirm code after the person agreed.", inputSchema: { type: "object", properties: { name: { type: "string" }, folder: { type: "string" }, pos: { type: "array", items: { type: "number" } }, target: { type: "array", items: { type: "number" } }, fov: { type: "number" }, from_current: { type: "boolean" }, replace: { type: "boolean" }, ...CONFIRM }, required: ["name"] }, run: (a) => saveViewpoint(a) },
];

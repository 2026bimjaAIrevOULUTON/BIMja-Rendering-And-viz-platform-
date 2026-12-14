// Automatic presentation dressing for a BIMja render scene: the ground, a paved apron round the building and trees,
// so a model straight from IFC renders like a visualisation rather than a building floating on a green plane.
// Presentation only: none of it is model data and it never goes back into the scene.
import { buildingBox, groundLevel, freeGrid } from "./walkthrough.js";

const r3 = (n) => Math.round(n * 1000) / 1000;
const isSite = (e) => /^Ifc(GeographicElement|Site)$/i.test(e.ifc_class || "") || ["L", "C", "site"].includes(e.discipline);
const zRange = (e) => { let lo = Infinity, hi = -Infinity; for (const p of e.parts) for (const v of p.verts) { if (v[2] < lo) lo = v[2]; if (v[2] > hi) hi = v[2]; } return [lo, hi]; };

/**
 * Dressing for the Blender worker: {ground_z, surfaces, proc_trees}. The ground sits just under the model's own site
 * surfaces (mapped parcels, roads, landscape) so they show; with none it sits at the building's ground level.
 * opts: {trees: how many (default 14, 0 for none), seed, apron: metres of paving round the footprint (default 3),
 *        cameras: [{pos, target}] whose view must stay clear: massing or trees in the way are left out}
 */
export function autoDressing(scene, { trees = 14, seed = 7, apron = 3, cameras = [] } = {}) {
  const box = buildingBox(scene); if (!box) return { ground_z: 0 };
  const site = scene.elements.filter(isSite).map(zRange).filter(([lo]) => Number.isFinite(lo));
  const g = groundLevel(scene, box);
  // lowest site surface near the building's ground; ignore deep foundations and anything far below
  const near = site.filter(([lo, hi]) => hi <= g + 0.5 && lo >= g - 4);
  const groundZ = near.length ? Math.min(...near.map(([lo]) => lo)) - 0.03 : g;
  const pz = Math.max(groundZ, Math.min(g, box[2] + 0.5)); // apron top: at the building's base, never below the ground
  const surfaces = apron > 0 ? [{ rect: [box[0] - apron, box[1] - apron, box[3] + apron, box[4] + apron].map(r3), z0: r3(groundZ - 0.1), z1: r3(Math.min(pz, g) - 0.005), mat: "pavers" }] : [];
  let s = seed >>> 0; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const W = box[3] - box[0], D = box[4] - box[1]; const R = Math.max(W, D) / 2; const c = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2];
  const proc_trees = [];
  for (let i = 0, tries = 0; i < trees && tries < trees * 20; tries++) {
    const a = rnd() * 2 * Math.PI; const dist = R + apron + 4 + rnd() * Math.max(10, R); const x = c[0] + Math.cos(a) * dist * (W >= D ? 1.15 : 0.85), y = c[1] + Math.sin(a) * dist * (W >= D ? 0.85 : 1.15);
    if (x > box[0] - apron - 2 && x < box[3] + apron + 2 && y > box[1] - apron - 2 && y < box[4] + apron + 2) continue; // keep off the building and its apron
    if (proc_trees.some((t) => Math.hypot(t.at[0] - x, t.at[1] - y) < 4.5)) continue;
    if (cameras.some((cam) => blocks([x - 3, y - 3, groundZ + 2.5, x + 3, y + 3, groundZ + 12], cam.pos, cam.target, 0.85, cam.fov || 50))) continue;
    const kind = rnd() < 0.2 ? "conifer" : "broadleaf";
    proc_trees.push({ at: [r3(x), r3(y), r3(groundZ)], h: r3(6 + rnd() * 6), kind, variant: Math.floor(rnd() * 4) }); i++;
  }
  // neighbouring buildings from mapped footprints in the model: plain white massing (a presentation assumption, ~3 storeys)
  const context = [];
  for (const e of scene.elements) { if (!isSite(e) || !/footprint/i.test(e.name || "") || /overlap|project|planter/i.test(e.name || "")) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
    for (const p of e.parts) { for (const v of p.verts) { x0 = Math.min(x0, v[0]); y0 = Math.min(y0, v[1]); x1 = Math.max(x1, v[0]); y1 = Math.max(y1, v[1]); }
      for (const f of p.faces) { const a = p.verts[f[0]], b = p.verts[f[1]], c2 = p.verts[f[2]]; area += Math.abs((b[0] - a[0]) * (c2[1] - a[1]) - (c2[0] - a[0]) * (b[1] - a[1])) / 2; } }
    const ba = (x1 - x0) * (y1 - y0); if (!(ba > 20) || ba > 4000) continue; // top and bottom faces both counted: a filled rectangle gives ~2x
    if (area / ba < 0.7) continue; // only roughly rectangular footprints become boxes
    if (x1 > box[0] - 2 && x0 < box[3] + 2 && y1 > box[1] - 2 && y0 < box[4] + 2) continue;
    const h = 6 + (context.length % 3) * 2.5; const cb = [x0 - 0.5, y0 - 0.5, groundZ, x1 + 0.5, y1 + 0.5, groundZ + h];
    if (cameras.some((cam) => blocks(cb, cam.pos, cam.target, 1, cam.fov || 50))) continue;
    context.push({ box: [x0, y0, groundZ, x1, y1, groundZ + h].map(r3), color: "#e9e6df", windows: { rows: Math.round(h / 3.2), face: Math.abs((x0 + x1) / 2 - c[0]) > Math.abs((y0 + y1) / 2 - c[1]) ? ((x0 + x1) / 2 > c[0] ? "-x" : "+x") : ((y0 + y1) / 2 > c[1] ? "-y" : "+y") } }); }
  return { ground_z: r3(groundZ), surfaces, proc_trees, context, source: "auto" };
}

/**
 * Warm ceiling lights for the floors a walkthrough goes through (the worker turns them on when the look has
 * interior_lights): one soft panel per ~4.5 m of open floor, just under the ceiling. floorZ: the floor levels to light.
 */
export function interiorLights(scene, floorZs, { spacing = 4.5, power = 160, routes = [] } = {}) {
  const box = buildingBox(scene); if (!box) return [];
  const levels = (scene.levels || []).map((l) => l.z).filter(Number.isFinite).sort((a, b) => a - b); const rooms = [];
  for (const z of floorZs) { const next = levels.find((l) => l > z + 2.2); const ceil = Math.min(next ?? z + 3.2, z + 4) - 0.35;
    const G = freeGrid(scene, z + 1.6, { box }); const step = Math.max(1, Math.round(spacing / G.cell)); const n0 = rooms.length;
    const light = (k) => ({ at: [r3(G.x0 + ((k % G.nx) + 0.5) * G.cell), r3(G.y0 + (Math.floor(k / G.nx) + 0.5) * G.cell), r3(ceil)], power, size: 1.4, color: "#ffd9a8" });
    for (let j = Math.floor(step / 2); j < G.ny; j += step) for (let i = Math.floor(step / 2); i < G.nx; i += step) { const k = j * G.nx + i; if (G.free[k] && G.clear[k] >= 0.9) rooms.push(light(k)); }
    if (rooms.length === n0) { let best = -1; for (let k = 0; k < G.free.length; k++) if (G.free[k] && (best < 0 || G.clear[k] > G.clear[best])) best = k; if (best >= 0) rooms.push(light(best)); } } // small plans: one light in the most open spot
  // along each walkthrough: a light over the route wherever none is within 3 m, so the walk never goes into a dark room
  for (const r of routes) { const z = r.floor_z; const next = levels.find((l) => l > z + 2.2); const ceil = Math.min(next ?? z + 3.2, z + 4) - 0.35;
    for (const k of r.keys || []) { const [x, y] = k.pos; if (!rooms.some((o) => Math.abs(o.at[2] - ceil) < 1 && Math.hypot(o.at[0] - x, o.at[1] - y) < 3)) rooms.push({ at: [r3(x), r3(y), r3(ceil)], power, size: 1.4, color: "#ffd9a8" }); } }
  return rooms.slice(0, 400);
}

/** Elements that are design-option duplicates, placeholders or survey linework (OPTION, DO NOT USE, temporary, ghost, road centrelines). */
export const OPTION_NAMES = "\\b(option|do not use|temporary|ghost|placeholder)\\b|centreline|centerline|overlaps project";
export function autoHide(scene) {
  const re = new RegExp(OPTION_NAMES, "i"); const hit = scene.elements.filter((e) => re.test(e.name || ""));
  // ids too, so the real-time viewer can hide the same elements in model.frag (IFC GlobalIds for models imported from IFC)
  return hit.length ? { name_regex: OPTION_NAMES, classes: ["IfcSpace", "IfcOpeningElement"], count: hit.length, ids: hit.slice(0, 20000).map((e) => e.id) } : { classes: ["IfcSpace", "IfcOpeningElement"] };
}

/**
 * True when box [x0,y0,z0,x1,y1,z1] would stand in front of what the camera looks at: the camera is inside it, or a
 * point of it lies in the camera's view cone (16:9 frame, fov vertical degrees) nearer than `upto` of the target distance.
 */
function blocks(b, pos, target, upto = 1, fov = 50) {
  if (pos[0] >= b[0] && pos[0] <= b[3] && pos[1] >= b[1] && pos[1] <= b[4] && pos[2] >= b[2] && pos[2] <= b[5]) return true;
  const d = [target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]]; const L = Math.hypot(...d) || 1; const u = d.map((x) => x / L);
  const half = Math.atan(Math.tan((fov * Math.PI) / 360) * (16 / 9)) * 1.1; const cosH = Math.cos(half);
  const xs = [b[0], (b[0] + b[3]) / 2, b[3]], ys = [b[1], (b[1] + b[4]) / 2, b[4]], zs = [b[2], (b[2] + b[5]) / 2, b[5]];
  for (const x of xs) for (const y of ys) for (const z of zs) { const v = [x - pos[0], y - pos[1], z - pos[2]]; const l = Math.hypot(...v); if (!l) return true;
    const along = (v[0] * u[0] + v[1] * u[1] + v[2] * u[2]); if (along > 0 && along < L * upto && along / l > cosH) return true; }
  return false;
}

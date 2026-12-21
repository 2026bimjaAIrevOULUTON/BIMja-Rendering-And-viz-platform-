// The site's surroundings in the studio: buildings, roads, water and green from OpenStreetMap as plain massing around
// the model, and a map on the ground (OpenStreetMap's streets map, or satellite pictures from the person's own tile
// address and key). Placed by the site (latitude, longitude, north: site.set or site.align). The shapes and the tile
// maths are in site-context.js; the request to OpenStreetMap is made by the app on this PC (src/site-context.js).
//
// Nothing is fetched until the person presses a button here or runs a site.context command: a request tells the map
// service where the site is. The tile address with its key stays in this browser (never in the project file).
// A presentation backdrop, not a survey. MIT licence, see LICENSE.
import * as THREE from "three";
import { state, scene, runtime, dirty, shadowDirty, info, api, frameHooks } from "./render-studio.js";
import { sceneParts, saveLocal } from "./render-panels.js"; import "./render-interior.js"; /* the site itself is kept by the interior part, which loads first */
import { areaAround, anchored, contextFromOsm, tilePlan, tileUrl, checkTemplate, tileHost, OSM_CREDIT, OSM_TILES } from "./site-context.js";

const $ = (id) => document.getElementById(id), KEY = "bimja-render:imagery";
const boxOf = (b) => ({ min: [b.min.x, -b.max.z, b.min.y], max: [b.max.x, -b.min.z, b.max.y] });
const group = new THREE.Group(); group.name = "siteContext"; scene.add(group);
const ctx = { on: false, radius: 500, map: "none", area: null, counts: null, fetched_at: null, tiles: null }; state.context = ctx; state.credits = [];
const MAT = { buildings: new THREE.MeshStandardMaterial({ color: 0xe9e6df, roughness: 0.95 }), roads: new THREE.MeshStandardMaterial({ color: 0x4c4f55, roughness: 1 }), paths: new THREE.MeshStandardMaterial({ color: 0xb9b2a3, roughness: 1 }), water: new THREE.MeshStandardMaterial({ color: 0x6fa3c7, roughness: 0.35 }), green: new THREE.MeshStandardMaterial({ color: 0x7d9a62, roughness: 1 }) };
for (const [k, m] of Object.entries(MAT)) if (k !== "buildings") { m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = k === "green" ? -1 : k === "water" ? -2 : -4; }
const LIFT = { green: 0.02, water: 0.03, paths: 0.05, roads: 0.06 };
const imagery = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

function site() { if (!state.site) throw new Error("the site has no location yet: give its latitude and longitude, or place it from coordinates, first"); if (!runtime.models.length) throw new Error("open a model first"); return anchored(state.site, boxOf(state.modelBox)); }
const v3 = (p, z, out) => out.push(p[0], z, -p[1]); /* model x, y at height z, in three's frame (y up) */
function flat(rings, z) { const pos = []; for (const { ring } of rings) { const c = ring.map((p) => new THREE.Vector2(p[0], p[1])); for (const t of THREE.ShapeUtils.triangulateShape(c, [])) for (const i of t) v3(ring[i], z, pos); } return pos; }
function massing(buildings) { const pos = []; for (const { ring, height } of buildings) { const c = ring.map((p) => new THREE.Vector2(p[0], p[1])); for (const t of THREE.ShapeUtils.triangulateShape(c, [])) for (const i of t) v3(ring[i], height, pos);
    for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; v3(a, 0, pos); v3(b, 0, pos); v3(b, height, pos); v3(a, 0, pos); v3(b, height, pos); v3(a, height, pos); } } return pos; }
function ribbons(roads, z) { const pos = []; for (const { line, width } of roads) { const h = width / 2; for (let i = 0; i + 1 < line.length; i++) { let a = line[i], b = line[i + 1]; const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); if (l < 0.01) continue; const ux = dx / l, uy = dy / l, nx = -uy * h, ny = ux * h, e = i + 2 < line.length ? h * 0.5 : 0; b = [b[0] + ux * e, b[1] + uy * e]; /* a little past each bend, so the corner is filled */
      const q = [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]]; for (const k of [0, 1, 2, 0, 2, 3]) v3(q[k], z, pos); } } return pos; }
function mesh(pos, material, name, shadow) { if (!pos.length) return null; const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, material); m.name = name; m.castShadow = shadow; m.receiveShadow = true; m.userData.context = true; return m; }
function clear(names) { for (const o of [...group.children]) if (!names || names.includes(o.name)) { group.remove(o); o.geometry.dispose(); if (o.material.map) { o.material.map.dispose(); o.material.dispose(); } } }

let shapes = null; /* what OpenStreetMap gave, in the model's frame */
/** Other credits to show with the map's own (the live globe: render-earth.js). Each gives a list of lines. */
export const creditHooks = []; export const refreshCredits = () => credits();
function draw() { clear(["buildings", "roads", "paths", "water", "green"]); if (shapes) { const mapOn = ctx.map !== "none"; /* the map already shows roads, water and green: only the buildings stand on it */
    for (const m of [mesh(massing(shapes.buildings), MAT.buildings, "buildings", true), ...(mapOn ? [] : [mesh(flat(shapes.green, LIFT.green), MAT.green, "green", false), mesh(flat(shapes.water, LIFT.water), MAT.water, "water", false), mesh(ribbons(shapes.roads.filter((r) => r.kind === "path"), LIFT.paths), MAT.paths, "paths", false), mesh(ribbons(shapes.roads.filter((r) => r.kind === "road"), LIFT.roads), MAT.roads, "roads", false)])]) if (m) group.add(m); }
  credits(); shadowDirty(); dirty(); }
function credits() { const c = []; if (shapes || ctx.map === "streets") c.push(OSM_CREDIT); if (ctx.map === "imagery") { const i = imagery(); c.push(i.credit || `Imagery: ${tileHost(i.url)}`); } for (const h of creditHooks) for (const x of h()) if (!c.includes(x)) c.push(x); state.credits = c; const el = $("mapCredit"); if (el) { el.textContent = c.join(" · "); el.hidden = !c.length; } note(); }
function note() { const el = $("ctxNote"); if (!el) return; const n = ctx.counts; el.textContent = [shapes && n ? `Surroundings: ${n.buildings} buildings, ${n.roads} roads and paths, ${n.water} water, ${n.green} green areas within ${ctx.radius} m${n.on_site ? ` (${n.on_site} on the model's own footprint left out)` : ""}.` : ctx.on ? "The surroundings of this project are not on this PC yet: press Get the surroundings." : "", ctx.map !== "none" && ctx.tiles ? `Map: ${ctx.tiles.done} of ${ctx.tiles.total} tiles${ctx.tiles.failed ? `, ${ctx.tiles.failed} could not be loaded` : ""}.` : ""].filter(Boolean).join(" ") || "Nothing is fetched until you press a button here."; }

/** Ask for the surroundings (through the app on this PC) and draw them. `cache_only`: only what this PC already has. */
export async function getContext({ radius_m = ctx.radius, refresh = false, cache_only = false } = {}) {
  const s = site(), box = boxOf(state.modelBox), area = areaAround(s, box, radius_m), sig = sigOf(); const r = await (await api("/render-studio/site-context", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ south: area.south, west: area.west, north: area.north, east: area.east, refresh, cache_only }) })).json();
  if (sig !== sigOf()) throw new Error("the site was moved while its surroundings were asked for: ask again"); siteSig = sig; /* these belong to the site as it is now: only a later move takes them out */ shapes = contextFromOsm(r.osm, s, { skip: { min: [box.min[0], box.min[1]], max: [box.max[0], box.max[1]] } }); Object.assign(ctx, { on: true, radius: radius_m, area: { south: area.south, west: area.west, north: area.north, east: area.east }, counts: shapes.counts, fetched_at: r.fetched_at }); if ($("ctxRadius")) $("ctxRadius").value = String(radius_m);
  draw(); if (ctx.map !== "none") await setMap(ctx.map, { quiet: true }); saveLocal(); return { ...shapes.counts, radius_m, cached: !!r.cached, fetched_at: r.fetched_at, credit: OSM_CREDIT };
}
export function clearContext() { shapes = null; Object.assign(ctx, { on: false, counts: null, fetched_at: null }); draw(); saveLocal(); }

let mapRun = 0;
/** The map on the ground: "none", "streets" (OpenStreetMap) or "imagery" (the tile address typed in the studio). Resolves when the tiles are in. */
export async function setMap(kind, { radius_m = ctx.radius, quiet = false, load = loadTile } = {}) {
  if (!["none", "streets", "imagery"].includes(kind)) throw new Error("map: none, streets or imagery"); const run = ++mapRun; clear(["map"]); ctx.tiles = null;
  if (kind === "none") { ctx.map = "none"; if ($("ctxMap")) $("ctxMap").value = "none"; draw(); if (!quiet) saveLocal(); return { map: "none" }; }
  const s = site(), template = kind === "streets" ? OSM_TILES : checkTemplate(imagery().url || (() => { throw new Error("no tile address yet: type the address your imagery provider gives you (with your key) under Timeline, Site, Satellite pictures. It stays in this browser"); })());
  const area = areaAround(s, boxOf(state.modelBox), radius_m), plan = tilePlan(area, s, { max: 64, max_zoom: kind === "streets" ? 19 : 20 }), size = 256, canvas = document.createElement("canvas"); canvas.width = plan.nx * size; canvas.height = plan.ny * size; const g = canvas.getContext("2d"); g.fillStyle = "#d9d6cf"; g.fillRect(0, 0, canvas.width, canvas.height);
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; const n = plan.grid.n, pos = [], uv = [], idx = [];
  plan.grid.points.forEach((p, k) => { pos.push(p[0], 0.01, -p[1]); uv.push((k % (n + 1)) / n, 1 - Math.floor(k / (n + 1)) / n); }); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx); geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: tex, color: 0xd2d2d2, roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -30 })); /* in front of the studio's own ground disc at any distance; a little darker than the tiles, which are drawn for a screen, not for sunlight */ m.name = "map"; m.receiveShadow = true; m.userData.context = true; group.add(m);
  siteSig = sigOf(); ctx.map = kind; ctx.radius = radius_m; ctx.tiles = { total: plan.tiles.length, done: 0, failed: 0, zoom: plan.z }; if ($("ctxMap")) $("ctxMap").value = kind; draw(); if (!quiet) saveLocal();
  let next = 0; const worker = async () => { while (next < plan.tiles.length && run === mapRun) { const t = plan.tiles[next++]; try { const img = await load(tileUrl(template, t)); if (run !== mapRun) return; g.drawImage(img, t.col * size, t.row * size, size, size); ctx.tiles.done++; tex.needsUpdate = true; dirty(); } catch { ctx.tiles.failed++; } note(); } };
  await Promise.all(Array.from({ length: 6 }, worker)); if (run === mapRun && ctx.tiles.failed === ctx.tiles.total) { const host = tileHost(template); clear(["map"]); ctx.tiles = null; if (!quiet) { ctx.map = "none"; if ($("ctxMap")) $("ctxMap").value = "none"; } draw(); throw new Error(`no map tile could be loaded from ${host}: check the internet connection${kind === "imagery" ? ", the tile address and its key" : ""}`); }
  return { map: kind, tiles: ctx.tiles.done, failed: ctx.tiles.failed, zoom: plan.z, metres_per_pixel: Number(plan.metres_per_pixel.toFixed(2)), from: tileHost(template) };
}
function loadTile(url) { return new Promise((ok, no) => { const img = new Image(); img.crossOrigin = "anonymous"; img.referrerPolicy = "origin"; img.onload = () => ok(img); img.onerror = () => no(new Error("tile")); img.src = url; }); }
export function setImagery({ url, credit } = {}) { if (url) checkTemplate(url); try { if (url) localStorage.setItem(KEY, JSON.stringify({ url: String(url).trim(), credit: String(credit || "").slice(0, 120) })); else localStorage.removeItem(KEY); } catch { /* private window: it lasts until the page closes */ } credits(); }
export const contextState = () => ({ surroundings: !!shapes, radius_m: ctx.radius, map: ctx.map, counts: ctx.counts, fetched_at: ctx.fetched_at, tiles: ctx.tiles, credits: [...state.credits], imagery_address_set: !!imagery().url });

function sigOf() { return state.site ? JSON.stringify([state.site.lat, state.site.lon, state.site.north, state.site.at || null]) : ""; } let siteSig = ""; /* the site the surroundings and the map were made for */
frameHooks.push(() => { const y = state.groundZ ?? 0; if (group.position.y !== y) { group.position.y = y; dirty(); }
  const sig = sigOf(); if (sig !== siteSig) { siteSig = sig; if (group.children.length) { mapRun++; shapes = null; clear(); Object.assign(ctx, { on: false, map: "none", counts: null, tiles: null }); if ($("ctxMap")) $("ctxMap").value = "none"; credits(); const el = $("ctxNote"); if (el) el.textContent = "The site was moved: get the surroundings and the map again for the new place."; saveLocal(); dirty(); } } });
sceneParts.push({
  save: () => ({ context: { on: ctx.on, radius: ctx.radius, map: ctx.map } }),
  load: (s) => { mapRun++; shapes = null; clear(); const c = s.context || {}; Object.assign(ctx, { on: !!c.on, radius: c.radius >= 50 && c.radius <= 3000 ? c.radius : 500, map: ["streets", "imagery"].includes(c.map) ? c.map : "none", counts: null, tiles: null }); if ($("ctxRadius")) $("ctxRadius").value = String(ctx.radius); if ($("ctxMap")) $("ctxMap").value = ctx.map; credits();
    if (!state.site || !runtime.models.length) return; /* a saved project puts back what it had: the surroundings from this PC's own copy, the map from its service (the person turned it on for this project) */
    siteSig = sigOf(); (async () => { try { if (ctx.on) await getContext({ cache_only: true }); } catch { /* not on this PC: said in the note */ } try { if (ctx.map !== "none" && !group.getObjectByName("map")) await setMap(ctx.map, { quiet: true }); } catch { /* offline: the choice is kept for the next time */ } note(); })(); },
});

const say = (e) => info(String(e.message || e).replace(/^./, (c) => c.toUpperCase()));
if ($("ctxGet")) {
  const i = imagery(); $("ctxTiles").value = i.url || ""; $("ctxCredit").value = i.credit || ""; credits();
  $("ctxGet").onclick = async () => { $("ctxGet").disabled = true; info("Asking OpenStreetMap for the surroundings..."); try { const r = await getContext({ radius_m: Number($("ctxRadius").value) || 500, refresh: ctx.on }); info(`Surroundings in: ${r.buildings} buildings, ${r.roads} roads and paths${r.cached ? " (from this PC's copy)" : ""}. ${OSM_CREDIT}.`); } catch (e) { say(e); } finally { $("ctxGet").disabled = false; } };
  $("ctxClear").onclick = () => { clearContext(); setMap("none").catch(() => {}); info("Surroundings and map removed."); };
  $("ctxMap").onchange = async () => { try { if ($("ctxMap").value === "imagery") setImagery({ url: $("ctxTiles").value, credit: $("ctxCredit").value }); info($("ctxMap").value === "none" ? "" : "Loading the map..."); const r = await setMap($("ctxMap").value, { radius_m: Number($("ctxRadius").value) || 500 }); if (r.map !== "none") info(`Map in: ${r.tiles} tiles from ${r.from}, about ${r.metres_per_pixel} m a pixel.`); } catch (e) { $("ctxMap").value = ctx.map; say(e); } };
  for (const id of ["ctxTiles", "ctxCredit"]) $(id).addEventListener("change", () => { try { setImagery({ url: $("ctxTiles").value.trim(), credit: $("ctxCredit").value }); info($("ctxTiles").value.trim() ? "Tile address kept in this browser (not in the project file)." : "Tile address removed."); } catch (e) { say(e); } });
}
window.bimjaContext = { getContext, clearContext, setMap, setImagery, contextState, group };

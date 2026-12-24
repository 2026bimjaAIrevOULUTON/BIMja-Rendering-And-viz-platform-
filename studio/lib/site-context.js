// The site's surroundings from OpenStreetMap, and map tiles for the ground: plain maths and data shaping, no three.js,
// no browser, nothing fetched here (render-context.js draws it, src/site-context.js asks OpenStreetMap when the person
// presses the button). Tested in Node. MIT licence, see LICENSE.
//
// OpenStreetMap data is open data under the ODbL: it may be kept with the project and shown in pictures and films with
// the credit "© OpenStreetMap contributors". The surroundings are a presentation backdrop, not a survey.
import { siteMap } from "./geo.js"; import { building as made, placeBuildings, mergeBuildings, infill } from "./city.js";
export const OSM_CREDIT = "© OpenStreetMap contributors";
export const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const rad = Math.PI / 180, fail = (m) => { throw new Error(m); }, num = (v) => typeof v === "number" && Number.isFinite(v);

/** A site as the studio keeps it ({ lat, lon, north, at? }) with `at` filled in: the model point that sits at lat, lon. */
export const anchored = (site, box) => ({ lat: site.lat, lon: site.lon, north: site.north || 0, at: site.at || [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2] });

/** The area to ask for: latitude and longitude limits `radius_m` around the middle of the model's box. */
export function areaAround(site, box, radius_m = 500) {
  if (!(radius_m >= 50 && radius_m <= 3000)) fail("radius_m: 50 to 3000 metres around the model"); const s = anchored(site, box), map = siteMap(s), c = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2], r = radius_m + Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1]) / 2;
  if (r > 6000) fail("the model is too large for a site context request (more than 6 km with the radius): use a smaller radius"); const p = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([dx, dy]) => map.toLatLon(c[0] + dx, c[1] + dy)), f = (v) => Number(v.toFixed(5));
  return { south: f(Math.min(...p.map((q) => q.lat))), west: f(Math.min(...p.map((q) => q.lon))), north: f(Math.max(...p.map((q) => q.lat))), east: f(Math.max(...p.map((q) => q.lon))), centre: c, reach_m: r };
}
export function checkArea(a) { for (const k of ["south", "west", "north", "east"]) if (!num(a?.[k])) fail(`${k}: degrees`); if (!(a.south >= -85 && a.north <= 85 && a.south < a.north && a.west < a.east && a.west >= -180 && a.east <= 180)) fail("the area: south below north, west before east, in degrees");
  const h = (a.north - a.south) * 111320, w = (a.east - a.west) * 111320 * Math.cos(((a.north + a.south) / 2) * rad); if (h > 13000 || w > 13000) fail(`the area is ${(w / 1000).toFixed(1)} by ${(h / 1000).toFixed(1)} km: 13 km a side at most`); return { south: a.south, west: a.west, north: a.north, east: a.east }; }
/** The question for OpenStreetMap's Overpass service: buildings, roads, water, green, trees and street lamps in the area, with their outlines. */
export function overpassQuery(a) { const b = `(${a.south},${a.west},${a.north},${a.east})`;
  return `[out:json][timeout:45][maxsize:67108864];(way["building"]${b};relation["building"]["type"="multipolygon"]${b};way["highway"]${b};way["natural"~"^(water|wood|scrub|grassland)$"]${b};way["waterway"="riverbank"]${b};way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|basin|reservoir)$"]${b};way["leisure"~"^(park|garden|pitch|golf_course)$"]${b};node["natural"="tree"]${b};node["highway"="street_lamp"]${b};);out geom qt;`; }

const ROAD = { motorway: 15, trunk: 13, primary: 11, secondary: 9, tertiary: 7.5, motorway_link: 7, trunk_link: 7, primary_link: 6.5, secondary_link: 6, tertiary_link: 6, residential: 6, unclassified: 6, living_street: 5, service: 4, track: 3, pedestrian: 4, footway: 2, path: 1.5, cycleway: 2, steps: 2 };
const metres = (v) => { const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/i.exec(String(v ?? "")); if (!m) return null; const x = Number(m[1].replace(",", ".")); return m[2] && m[2] !== "m" ? x * 0.3048 : x; };
const area2 = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return a; }; /* twice the signed area: negative when counter-clockwise by this sum */
/**
 * OpenStreetMap's answer as shapes in the model's frame (metres): { buildings: [{ ring, height }], roads: [{ line, width, kind }],
 * water: [{ ring }], green: [{ ring }], trees: [[x, y]], lamps: [[x, y]], counts, credit }. Rings are closed outlines without the repeated last point,
 * counter-clockwise. A building whose middle lies inside `skip` (the model's own box: the project itself) is left out.
 */
export function contextFromOsm(osm, site, { skip = null, max = 40000 } = {}) {
  if (!osm || !Array.isArray(osm.elements)) fail("not an OpenStreetMap answer (elements missing)"); const map = siteMap({ lat: site.lat, lon: site.lon, north: site.north || 0, at: site.at || [0, 0] });
  const out = { buildings: [], roads: [], water: [], green: [], trees: [], lamps: [], counts: { buildings: 0, roads: 0, water: 0, green: 0, trees: 0, lamps: 0, on_site: 0, left_out: 0 }, credit: OSM_CREDIT };
  const pts = (geom) => { const p = []; for (const g of geom || []) { if (!num(g?.lat) || !num(g?.lon)) continue; const q = map.toModel(g.lat, g.lon); p.push([Number(q[0].toFixed(2)), Number(q[1].toFixed(2))]); } return p; };
  const ring = (geom) => { const p = pts(geom); if (p.length < 4) return null; const a = p[0], z = p[p.length - 1]; if (Math.hypot(a[0] - z[0], a[1] - z[1]) > 0.05) return null; p.pop(); if (p.length < 3 || Math.abs(area2(p)) < 2) return null; if (area2(p) > 0) p.reverse(); return p; };
  const inside = (r) => { if (!skip) return false; const cx = r.reduce((t, p) => t + p[0], 0) / r.length, cy = r.reduce((t, p) => t + p[1], 0) / r.length; return cx >= skip.min[0] && cx <= skip.max[0] && cy >= skip.min[1] && cy <= skip.max[1]; };
  const building = (geom, tags, id) => { const r = ring(geom); if (!r) return; if (inside(r)) { out.counts.on_site++; return; } if (tags.location === "underground") return; const kind = tags.building === "yes" ? (tags.amenity === "place_of_worship" ? "church" : tags.telecom === "data_center" ? "data_center" : tags.office ? "office" : tags.shop ? "retail" : "yes") : tags.building; out.buildings.push(made(r, { height: metres(tags.height), levels: Number(tags["building:levels"]) || null, min_height: metres(tags.min_height), min_level: Number(tags["building:min_level"]) || null, kind, name: tags.name, color: tags["building:colour"], roof: tags["roof:colour"] }, id)); };
  let total = 0;
  for (const e of osm.elements) { const t = e?.tags || {}; if (total >= max) { out.counts.left_out++; continue; }
    if (e.type === "relation" && t.building) { for (const m of e.members || []) if (m.type === "way" && m.role !== "inner" && m.geometry) { building(m.geometry, t, e.id); total++; } continue; }
    if (e.type === "node") { if (num(e.lat) && num(e.lon)) { const q = map.toModel(e.lat, e.lon).map((v) => Number(v.toFixed(2))); if (!inside([q])) { (t.natural === "tree" ? out.trees : out.lamps).push(q); total++; } } continue; }
    if (e.type !== "way" || !e.geometry) continue;
    if (t.building && t.building !== "no") { building(e.geometry, t, e.id); total++; }
    else if (t.highway && ROAD[t.highway] && t.area !== "yes" && t.tunnel !== "yes") { const line = pts(e.geometry); if (line.length >= 2) { const lanes = Number(t.lanes); out.roads.push({ line, width: Number(Math.min(40, Math.max(1, metres(t.width) ?? (lanes > 0 ? Math.max(ROAD[t.highway], lanes * 3.3) : ROAD[t.highway]))).toFixed(1)), kind: /footway|path|cycleway|steps|pedestrian/.test(t.highway) ? "path" : "road", cls: t.highway, ...(t.name ? { name: t.name.slice(0, 80) } : {}) }); total++; } }
    else if (t.natural === "water" || t.waterway === "riverbank" || t.landuse === "basin" || t.landuse === "reservoir") { const r = ring(e.geometry); if (r) { out.water.push({ ring: r }); total++; } }
    else if (t.natural || t.landuse || t.leisure) { const r = ring(e.geometry); if (r) { out.green.push({ ring: r }); total++; } } }
  for (const k of ["buildings", "roads", "water", "green", "trees", "lamps"]) out.counts[k] = out[k].length; return out;
}
/**
 * The city as the studio draws it: OpenStreetMap's shapes (may be null), buildings of a file of open data (they win where
 * both have one), and indicative infill when asked for. Counts say how many heights were guessed and how many blocks were made up.
 */
export function cityShapes(osm, file, site, { skip = null, reach = Infinity, centre = [0, 0], fill = false } = {}) {
  const base = osm ? contextFromOsm(osm, site, { skip }) : { ...contextFromOsm({ elements: [] }, site), credit: null }, out = { ...base, credits: osm ? [OSM_CREDIT] : [] }; if (file) { const f = placeBuildings(file.buildings, siteMap(anchoredOr(site)), { skip, reach, centre }); const m = mergeBuildings(f.buildings, base.buildings); out.buildings = m.buildings; out.counts.from_file = f.buildings.length; out.counts.on_site = Math.max(out.counts.on_site, f.on_site); if (!out.credits.includes(file.credit)) out.credits.push(file.credit); }
  if (fill) { const add = infill(out, { skip }); out.buildings = [...out.buildings, ...add]; out.counts.infill = add.length; if (add.length) out.credits.push("Grey blocks: indicative, not mapped buildings"); }
  out.counts.buildings = out.buildings.length - (out.counts.infill || 0); out.counts.heights_guessed = out.buildings.filter((b) => b.guessed && !b.infill).length; return out;
}
const anchoredOr = (s) => ({ lat: s.lat, lon: s.lon, north: s.north || 0, at: s.at || [0, 0] });

// ---------------------------------------------------------------- map tiles (web mercator, the usual z / x / y)
const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z, tileY = (lat, z) => ((1 - Math.log(Math.tan(lat * rad) + 1 / Math.cos(lat * rad)) / Math.PI) / 2) * 2 ** z;
const lonOf = (x, z) => (x / 2 ** z) * 360 - 180, latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / rad;
/**
 * The tiles that cover `area` at the finest zoom that needs `max` tiles or fewer (zoom 19 at most), and where the
 * picture they make lies in the model: { z, x0, y0, nx, ny, tiles: [{ z, x, y, col, row }], grid: { n, points: [[x, y]] } }.
 * `grid` is (n + 1) by (n + 1) model points over the picture, row by row from its top left, so the map is laid out true
 * to the model's north angle.
 */
export function tilePlan(area, site, { max = 64, max_zoom = 19, n = 12 } = {}) {
  const a = checkArea(area), map = siteMap({ lat: site.lat, lon: site.lon, north: site.north || 0, at: site.at || [0, 0] }); let z = max_zoom, x0, x1, y0, y1;
  for (; z >= 1; z--) { x0 = Math.floor(tileX(a.west, z)); x1 = Math.floor(tileX(a.east, z)); y0 = Math.floor(tileY(a.north, z)); y1 = Math.floor(tileY(a.south, z)); if ((x1 - x0 + 1) * (y1 - y0 + 1) <= max) break; }
  const nx = x1 - x0 + 1, ny = y1 - y0 + 1, tiles = []; for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) tiles.push({ z, x: x0 + c, y: y0 + r, col: c, row: r });
  const points = []; for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) points.push(map.toModel(latOf(y0 + (ny * j) / n, z), lonOf(x0 + (nx * i) / n, z)));
  return { z, x0, y0, nx, ny, tiles, grid: { n, points }, metres_per_pixel: (156543.03392 * Math.cos(((a.north + a.south) / 2) * rad)) / 2 ** z };
}
/** A tile address from a template such as https://tile.openstreetmap.org/{z}/{x}/{y}.png (also {-y} and {s}). */
export function tileUrl(template, t) { return checkTemplate(template).replace(/\{z\}/g, t.z).replace(/\{x\}/g, t.x).replace(/\{y\}/g, t.y).replace(/\{-y\}/g, 2 ** t.z - 1 - t.y).replace(/\{s\}/g, "abc"[(t.x + t.y) % 3]); }
export function checkTemplate(template) { const s = String(template ?? "").trim(); let u; try { u = new URL(s.replace(/\{[-a-z]+\}/g, "0")); } catch { fail("the tile address is not a web address: it looks like https://example.com/tiles/{z}/{x}/{y}.jpg?key=..."); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(127\.0\.0\.1|localhost)$/.test(u.hostname))) fail("the tile address must start with https://"); if (!/\{z\}/.test(s) || !/\{x\}/.test(s) || !/\{-?y\}/.test(s)) fail("the tile address needs {z}, {x} and {y} where the tile's numbers go"); return s; }
/** The provider of a tile address, as a short name for the note beside the map (never the key). */
export const tileHost = (template) => { try { return new URL(String(template).replace(/\{[-a-z]+\}/g, "0")).hostname; } catch { return ""; } };

// Open building data from a file on this PC for the city builder: Overture Maps buildings, Microsoft building footprints
// and Google Open Buildings, as GeoJSON, GeoJSON lines or CSV with WKT outlines, also gzipped. Only what lies around the
// site is kept, next to the OpenStreetMap copy, so that a saved project opens with it again. Nothing is sent anywhere.
// MIT licence, see LICENSE.
import { createReadStream, statSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"; import { createGunzip } from "node:zlib"; import { createInterface } from "node:readline"; import { Readable } from "node:stream"; import { createHash } from "node:crypto"; import { join, isAbsolute, basename } from "node:path";
import { checkArea } from "../studio/lib/site-context.js"; import { contextDir } from "./site-context.js";

const fail = (m, code = "bad_buildings") => { throw Object.assign(new Error(m), { code }); }, ID = /^[a-f0-9]{20}$/, MAX_WHOLE = 256 * 1024 * 1024, MAX_KEPT = 60000;
export const NAMES = /\.(geojson|json|geojsonl|geojsons|ndjson|jsonl|csv)(\.gz)?$/i;
const numb = (...v) => { for (const x of v) { const n = typeof x === "number" ? x : parseFloat(x); if (Number.isFinite(n) && n > 0) return n; } return null; };
function shape(props = {}) { const p = props || {}, names = typeof p.names === "string" ? (() => { try { return JSON.parse(p.names); } catch { return null; } })() : p.names; if (p.is_underground === true) return null;
  return { h: numb(p.height, p.Height, p.HEIGHT, p["building:height"], p.building_height), l: numb(p.num_floors, p["building:levels"], p.levels, p.floors), m: numb(p.min_height), k: String(p.class || p.subtype || (p.building && p.building !== "yes" ? p.building : "") || "").toLowerCase() || null, n: names?.primary || p.name || null, c: p.facade_color || p["building:colour"] || null, r: p.roof_color || p["roof:colour"] || null }; }
function ringsOf(g) { return g?.type === "Polygon" ? [g.coordinates?.[0]] : g?.type === "MultiPolygon" ? (g.coordinates || []).map((c) => c?.[0]) : []; }
function wktRings(s) { const m = /^\s*(MULTI)?POLYGON\s*Z?\s*\(\s*\(([\s\S]*)\)\s*\)\s*$/i.exec(String(s)); if (!m) return []; const body = m[1] ? m[2].replace(/^\s*\(/, "").replace(/\)\s*$/, "") : m[2]; return (m[1] ? body.split(/\)\s*\)\s*,\s*\(\s*\(/) : [body]).map((x) => x.split(")")[0].split(",").map((c) => c.trim().split(/\s+/).slice(0, 2).map(Number))); }
const cells = (line) => { const o = []; let c = "", q = false; for (let i = 0; i < line.length; i++) { const x = line[i]; if (q) { if (x === '"') { if (line[i + 1] === '"') { c += x; i++; } else q = false; } else c += x; } else if (x === '"') q = true; else if (x === ",") { o.push(c); c = ""; } else c += x; } o.push(c); return o; };

/** The features at the start of a piece of a collection, "{...},{...}]}": a list, or null when it is not whole features up to the end of the piece or of the list. */
function featuresIn(text) {
  const out = []; let i = 0;
  while (i < text.length) { if (/[\s,]/.test(text[i])) { i++; continue; } if (text[i] === "]") break; if (text[i] !== "{") return null;
    let depth = 0, q = false, j = i; for (; j < text.length; j++) { const x = text[j]; if (q) { if (x === "\\") j++; else if (x === '"') q = false; } else if (x === '"') q = true; else if (x === "{") depth++; else if (x === "}" && !--depth) break; }
    if (j >= text.length) return null; let f; try { f = JSON.parse(text.slice(i, j + 1)); } catch { return null; } if (f?.type !== "Feature") return null; out.push(f); i = j + 1; }
  return out.length ? out : null;
}
/** Read building outlines from lines of text. -> { buildings: [{ p: [[lat, lon]], h, l, m, k, n, c, r }], read, outside, unsure, credit } */
export async function readBuildings(lines, area, name = "") {
  const a = checkArea(area), out = []; let read = 0, outside = 0, unsure = 0, kept = "", header = null, n = 0, overture = false, ms = false, lined = 0, missed = false;
  const add = (rings, d) => { read++; if (!d) return; for (const r of rings) { if (!Array.isArray(r) || r.length < 4) continue; const p = r.map((c) => [Number(c[1]), Number(c[0])]); if (p.some(([la, lo]) => !Number.isFinite(la) || !Number.isFinite(lo))) continue; if (Math.abs(p[0][0]) > 90 || Math.abs(p[0][1]) > 180) fail("the outlines are not in degrees of latitude and longitude: save the file as GeoJSON in WGS 84 (EPSG:4326)");
      if (p[0][0] < a.south || p[0][0] > a.north || p[0][1] < a.west || p[0][1] > a.east) { outside++; continue; } if (p[0][0] === p.at(-1)[0] && p[0][1] === p.at(-1)[1]) p.pop(); if (p.length < 3) continue; if (out.length >= MAX_KEPT) fail(`more than ${MAX_KEPT} buildings within 3 km of the site: cut the file down first`, "too_large"); out.push({ p, ...Object.fromEntries(Object.entries(d).filter(([, v]) => v != null)) }); } };
  const feature = (f) => { if (f?.type !== "Feature") return; const p = f.properties || {}; if (Array.isArray(p.sources) || p.theme === "buildings") overture = true; else if ("confidence" in p && "height" in p) ms = true; add(ringsOf(f.geometry), shape(p)); };
  for await (const raw of lines) { const line = raw.trim(); if (!line) continue; n++;
    if (n === 1 && !line.startsWith("{") && !line.startsWith("[")) { header = cells(line.replace(/^\uFEFF/, "")).map((c) => c.trim().toLowerCase()); if (!header.some((h) => /^(geometry|wkt|geom)$/.test(h))) fail("this file is neither GeoJSON nor a CSV with a geometry column"); continue; }
    if (header) { const c = cells(line), o = Object.fromEntries(header.map((h, i) => [h, c[i]])); if (o.confidence !== undefined && Number(o.confidence) < 0.65) { read++; unsure++; continue; } add(wktRings(o.geometry ?? o.wkt ?? o.geom), shape(o)); continue; }
    const start = /^(?:.*?"features"\s*:\s*)?\[\s*(\{.*)$/.exec(line), one = /^,?\s*\{\s*"[^"]+"/.test(line) && !/^\{\s*"type"\s*:\s*"FeatureCollection"/.test(line), found = one ? featuresIn(line) : start ? featuresIn(start[1]) : null; if (found) { found.forEach(feature); lined += found.length; continue; }
    if (/"type"\s*:\s*"Feature"/.test(line)) missed = true; if (!lined || kept.length < 1e6) { kept += `${raw}\n`; if (kept.length > MAX_WHOLE) fail("the file is too large to read in one piece: save it as GeoJSON lines (one building a line) or cut it to the area around the site", "too_large"); } }
  if (!header && lined && missed) fail("some buildings of this file are laid out over several lines and others are not, so they could not all be read: save it as GeoJSON lines (one building a line)");
  if (!header && !lined) { let j; try { j = JSON.parse(kept); } catch (e) { fail(`the file is not GeoJSON: ${String(e.message).slice(0, 100)}`); } if (!Array.isArray(j?.features)) fail("the file has no building outlines (a GeoJSON FeatureCollection, one feature a line, or a CSV with a geometry column)"); j.features.forEach(feature); }
  const google = header?.includes("full_plus_code"); if (/microsoft|quadkey/i.test(name)) ms = true;
  return { buildings: out, read, outside, unsure, credit: overture ? "© OpenStreetMap contributors, Overture Maps Foundation" : google ? "Google Open Buildings (CC BY 4.0)" : ms ? "Microsoft Building Footprints (ODbL)" : `Buildings: ${name.replace(NAMES, "").slice(0, 60) || "file"}` };
}
const fileOf = (id) => { if (!ID.test(String(id))) fail("not a kept building file", "not_kept"); return join(contextDir(), `buildings-${id}.json`); };
/** { path } a file on this PC, or { name, text }; with the area. Keeps what lies around the site -> { id, name, count, ... } */
export async function importBuildings({ path, name, stream, credit, ...area }) {
  checkArea(area); if (path != null) { if (!isAbsolute(String(path))) fail("buildings_file: the full path of the file on this PC"); name = basename(String(path)); if (!NAMES.test(name)) fail("a building file is .geojson, .json, .geojsonl, .ndjson or .csv, also with .gz"); if (!existsSync(path) || !statSync(path).isFile()) fail(`no such file: ${path}`, "no_such_file"); stream = createReadStream(path); }
  name = basename(String(name || "buildings.geojson")).slice(0, 120); if (!NAMES.test(name)) fail("a building file is .geojson, .json, .geojsonl, .ndjson or .csv, also with .gz"); let src = stream; if (/\.gz$/i.test(name)) { src = createGunzip(); stream.on("error", (e) => src.destroy(e)); stream.pipe(src); }
  const lines = createInterface({ input: src, crlfDelay: Infinity }); let r; try { r = await Promise.race([readBuildings(lines, area, name), new Promise((_, no) => src.once("error", (e) => no(Object.assign(new Error(`the file could not be read: ${e.message}`), { code: "bad_buildings" }))))]); } finally { lines.close(); stream.destroy?.(); }
  if (!r.buildings.length) fail(`the file has no building within 3 km of the site (${r.read} read): check the site's latitude and longitude, and that the file covers it`, "nothing_here");
  const kept = { name, credit: String(credit || r.credit).slice(0, 160), buildings: r.buildings }, text = JSON.stringify(kept), id = createHash("sha256").update(text).digest("hex").slice(0, 20); mkdirSync(contextDir(), { recursive: true }); writeFileSync(fileOf(id), text);
  return { id, ...kept, count: r.buildings.length, read: r.read, outside: r.outside, unsure: r.unsure };
}
export function keptBuildings(id) { const f = fileOf(id); if (!existsSync(f)) fail("the building file of this project is not on this PC: add it again", "not_kept"); const j = JSON.parse(readFileSync(f, "utf8")); return { id, ...j, count: j.buildings.length }; }
/** The agent's routes: POST /api/render-studio/buildings?south&west&north&east&name (the file's bytes), POST .../buildings/import { path, credit?, area }, GET .../buildings/<id>. */
export function buildingRoutes({ json, readBody }) {
  return async (req, res, p, url) => { const at = "/api/render-studio/buildings"; if (p !== at && !p.startsWith(`${at}/`)) return false;
    try { if (p === at && req.method === "POST") { const q = url.searchParams, area = Object.fromEntries(["south", "west", "north", "east"].map((k) => [k, Number(q.get(k))])); checkArea(area); const b = await readBody(req, 300 * 1024 * 1024); return json(res, 200, await importBuildings({ name: q.get("name"), credit: q.get("credit"), stream: Readable.from([b]), ...area })); }
      if (p === `${at}/import` && req.method === "POST") { const b = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}"); return json(res, 200, await importBuildings({ path: b.path ?? "", credit: b.credit, south: b.south, west: b.west, north: b.north, east: b.east })); }
      if (req.method === "GET") return json(res, 200, keptBuildings(p.slice(at.length + 1))); return json(res, 404, { error: "unknown buildings endpoint" }); }
    catch (e) { return json(res, e.code === "not_kept" || e.code === "no_such_file" ? 404 : e.status || 400, { error: e.message, code: e.code || "error" }); } };
}

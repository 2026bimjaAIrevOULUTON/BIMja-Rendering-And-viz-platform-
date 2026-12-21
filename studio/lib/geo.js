// Georeferencing: where the model sits on the Earth, worked out from the coordinates a file or a survey reports.
// Plain maths, no three.js, no browser, nothing looked up: it is tested in Node. MIT licence, see LICENSE.
//
//  - UTM (WGS84 / EPSG:326xx north, 327xx south), latitude and longitude (EPSG:4326) and web mercator (EPSG:3857) to
//    and from latitude and longitude. Other coordinate systems are not built in: give two or more survey points with
//    their latitude and longitude instead, which works for any system.
//  - alignSite: survey points known in the model and on the map give the site's latitude, longitude and north angle,
//    with what is left over at each point (the residuals), so a wrong point or wrong units show.
//  - siteMap: metres in the model to latitude and longitude and back, for the map and the site context.
//
// The model frame is metres, z up. `north` is the angle the sun and the globe use (bimja-plan.js sunDirection):
// true north in the model is (-sin north, cos north), true east is (cos north, sin north).
const rad = Math.PI / 180, A = 6378137, F = 1 / 298.257223563, N = F / (2 - F), K0 = 0.9996;
const AA = (A / (1 + N)) * (1 + N * N / 4 + N ** 4 / 64);
const ALPHA = [N / 2 - (2 * N * N) / 3 + (5 * N ** 3) / 16, (13 * N * N) / 48 - (3 * N ** 3) / 5, (61 * N ** 3) / 240];
const BETA = [N / 2 - (2 * N * N) / 3 + (37 * N ** 3) / 96, (N * N) / 48 + N ** 3 / 15, (17 * N ** 3) / 480];
const DELTA = [2 * N - (2 * N * N) / 3 - 2 * N ** 3, (7 * N * N) / 3 - (8 * N ** 3) / 5, (56 * N ** 3) / 15];
const fail = (m) => { throw new Error(m); }, num = (v) => typeof v === "number" && Number.isFinite(v);

/** Transverse Mercator (Krüger series, good to a millimetre within a few thousand km of the central meridian). */
export function tmForward(lat, lon, lon0, k0 = 1) {
  const p = lat * rad, l = (lon - lon0) * rad, c = (2 * Math.sqrt(N)) / (1 + N), t = Math.sinh(Math.atanh(Math.sin(p)) - c * Math.atanh(c * Math.sin(p)));
  const xi = Math.atan2(t, Math.cos(l)), eta = Math.atanh(Math.sin(l) / Math.sqrt(1 + t * t)); let x = eta, y = xi;
  ALPHA.forEach((a, i) => { const j = 2 * (i + 1); x += a * Math.cos(j * xi) * Math.sinh(j * eta); y += a * Math.sin(j * xi) * Math.cosh(j * eta); });
  return [k0 * AA * x, k0 * AA * y];
}
export function tmInverse(x, y, lon0, k0 = 1) {
  const xi = y / (k0 * AA), eta = x / (k0 * AA); let xp = xi, ep = eta;
  BETA.forEach((b, i) => { const j = 2 * (i + 1); xp -= b * Math.sin(j * xi) * Math.cosh(j * eta); ep -= b * Math.cos(j * xi) * Math.sinh(j * eta); });
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep)); let p = chi; DELTA.forEach((d, i) => { p += d * Math.sin(2 * (i + 1) * chi); });
  return { lat: p / rad, lon: lon0 + Math.atan2(Math.sinh(ep), Math.cos(xp)) / rad };
}
export const utmZone = (lon) => Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
export function utmFromLatLon(lat, lon, zone = utmZone(lon), south = lat < 0) { const [x, y] = tmForward(lat, lon, zone * 6 - 183, K0); return { easting: x + 500000, northing: y + (south ? 10000000 : 0), zone, south }; }
export function latLonFromUtm(easting, northing, zone, south = false) { return tmInverse(easting - 500000, northing - (south ? 10000000 : 0), zone * 6 - 183, K0); }

/**
 * A coordinate system as files and surveys name it: "EPSG:32643", "32643", "UTM 43N", "WGS 84 / UTM zone 43N",
 * "UTM zone 33 south", "EPSG:4326", "WGS84", "EPSG:3857". Returns { kind: "utm", zone, south, name } or
 * { kind: "latlon" | "webmercator", name }. Throws with what to do when the system is not built in.
 */
export function parseCrs(text) {
  const s = String(text ?? "").trim(), u = s.toUpperCase(); if (!s) fail("crs: name the coordinate system, for example EPSG:32643 or UTM 43N");
  const code = /^(?:EPSG[:\s]*)?(\d{4,5})$/.exec(u.replace(/^URN:OGC:DEF:CRS:EPSG:[\d.]*:/, "EPSG:")); const utm = (zone, south) => (zone >= 1 && zone <= 60 ? { kind: "utm", zone, south, name: `WGS 84 / UTM zone ${zone}${south ? "S" : "N"} (EPSG:${(south ? 32700 : 32600) + zone})` } : fail(`crs: UTM zones run from 1 to 60, not ${zone}`));
  if (code) { const c = Number(code[1]); if (c === 4326 || c === 4979) return { kind: "latlon", name: "WGS 84 latitude and longitude (EPSG:4326)" }; if (c === 3857 || c === 900913) return { kind: "webmercator", name: "Web Mercator (EPSG:3857)" }; if (c > 32600 && c <= 32660) return utm(c - 32600, false); if (c > 32700 && c <= 32760) return utm(c - 32700, true);
    fail(`crs: EPSG:${c} is not built in (built in: UTM on WGS 84 as EPSG:32601 to 32660 and 32701 to 32760, EPSG:4326, EPSG:3857). Give two or more survey points with their latitude and longitude instead: that works for any coordinate system`); }
  if (/^(WGS\s*-?\s*84|LAT\w*\s*[,/ ]?\s*LON\w*|GEOGRAPHIC)$/.test(u)) return { kind: "latlon", name: "WGS 84 latitude and longitude (EPSG:4326)" }; if (/WEB\s*MERCATOR|PSEUDO.?MERCATOR/.test(u)) return { kind: "webmercator", name: "Web Mercator (EPSG:3857)" };
  const m = /UTM\D{0,12}?(\d{1,2})\s*(NORTH|SOUTH|[C-HJ-NP-X])?\b/.exec(u); if (m) { const b = m[2] || "N"; return utm(Number(m[1]), b === "SOUTH" || (b.length === 1 && b < "N")); }
  fail(`crs: "${s.slice(0, 60)}" is not a coordinate system this knows (UTM zones such as "UTM 43N" or EPSG:32643, EPSG:4326, EPSG:3857). Give two or more survey points with their latitude and longitude instead`);
}
/** Coordinates in a system (from parseCrs) as latitude and longitude. */
export function toLatLon(crs, x, y) {
  if (!num(x) || !num(y)) fail("coordinates: two numbers");
  if (crs.kind === "utm") { if (!(x >= 100000 && x <= 900000 && y >= 0 && y <= 10000000)) fail(`easting ${x}, northing ${y}: not UTM metres (an easting is between 100,000 and 900,000, a northing between 0 and 10,000,000)`); return latLonFromUtm(x, y, crs.zone, crs.south); }
  if (crs.kind === "webmercator") return { lat: (2 * Math.atan(Math.exp(y / A)) - Math.PI / 2) / rad, lon: x / A / rad };
  if (!(Math.abs(y) <= 90 && Math.abs(x) <= 180)) fail(`longitude ${x}, latitude ${y}: not degrees`); return { lat: y, lon: x };
}
/** Degrees from true north to grid north (east positive) of a UTM zone at a place. */
export function gridConvergence(lat, lon, zone = utmZone(lon)) { const u = utmFromLatLon(lat, lon, zone, false), q = latLonFromUtm(u.easting, u.northing + 100, zone, false), [e, n] = tmForward(q.lat, q.lon, lon); const o = tmForward(lat, lon, lon); return Math.atan2(e - o[0], n - o[1]) / rad; }

/**
 * Metres in the model to and from latitude and longitude, for a site { lat, lon, north, at }: `at` is the model point
 * [x, y] that sits at lat, lon (default 0, 0). Flat map around the site (a transverse Mercator centred on it): right
 * to a millimetre over a site, a few centimetres at 50 km.
 */
export function siteMap({ lat, lon, north = 0, at = [0, 0] }) {
  const c = Math.cos(north * rad), s = Math.sin(north * rad), o = tmForward(lat, lon, lon)[1]; /* the site's own northing from the equator */
  return { toLatLon: (x, y) => { const dx = x - at[0], dy = y - at[1]; return tmInverse(dx * c + dy * s, o - dx * s + dy * c, lon); }, toModel: (la, lo) => { const [e, n] = tmForward(la, lo, lon); return [at[0] + e * c - (n - o) * s, at[1] + e * s + (n - o) * c]; } };
}

/**
 * Where the model sits, from survey points or from the coordinate system the model is drawn in.
 *   points      [{ name?, model: [x, y], easting, northing } | { name?, model: [x, y], latitude, longitude }]
 *               the same point in the model (metres) and on the map. One point needs `north`; two or more give north.
 *   crs         the system of easting and northing (see parseCrs)
 *   model_crs   instead of points: the model's own x, y are eastings and northings of this system (shared coordinates)
 *   offset      [dx, dy] added to model x, y to get eastings and northings (when the export moved the model; default 0, 0)
 *   box         { min: [x, y], max: [x, y] } of the model, needed with model_crs
 *   north       the north angle when one point is given (default 0)
 * Returns { site: { latitude, longitude, north, at }, points: [{ name, residual_m }], rms_m, max_m, scale, crs, warnings }.
 * The model is never scaled: `scale` is what the points say one model metre is on the ground (1 when units agree).
 */
export function alignSite({ points, crs, model_crs, offset = [0, 0], box, north } = {}) {
  const warnings = []; let sys = null, pts;
  if (model_crs != null) { sys = parseCrs(model_crs); if (sys.kind !== "utm" && sys.kind !== "webmercator") fail("model_crs: a system in metres (UTM); a model is not drawn in degrees"); if (!box || !box.min || !box.max) fail("model_crs: needs the model's box");
    if (!(Array.isArray(offset) && num(offset[0]) && num(offset[1]))) fail("offset: [dx, dy] in metres"); const [x0, y0] = box.min, [x1, y1] = box.max, mx = (x0 + x1) / 2, my = (y0 + y1) / 2, h = Math.max(50, (x1 - x0) / 2, (y1 - y0) / 2);
    if (sys.kind === "utm" && !(mx + offset[0] - h >= 100000 && mx + offset[0] + h <= 900000 && my + offset[1] - h >= 0)) fail(`model_crs: the model's middle would have easting ${Math.round(mx + offset[0])}, northing ${Math.round(my + offset[1])}, which is not a UTM coordinate (eastings run from 100,000 to 900,000). The model is not drawn in that system: give the offset the export took off, or survey points`);
    pts = [[mx, my, "middle"], [mx - h, my - h, "south-west"], [mx + h, my - h, "south-east"], [mx + h, my + h, "north-east"], [mx - h, my + h, "north-west"]].map(([x, y, name]) => ({ name, model: [x, y], ...toLatLon(sys, x + offset[0], y + offset[1]) }));
  } else {
    if (!Array.isArray(points) || !points.length) fail("points: one or more survey points, each { model: [x, y], easting, northing } or { model: [x, y], latitude, longitude } (or model_crs when the model is drawn in map coordinates)"); if (points.length > 500) fail("points: 500 at most");
    pts = points.map((p, i) => { const name = String(p?.name ?? `point ${i + 1}`).slice(0, 80); if (!Array.isArray(p?.model) || !num(p.model[0]) || !num(p.model[1])) fail(`${name}: model: [x, y] in metres`);
      if (num(p.latitude) && num(p.longitude)) { if (!(Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180)) fail(`${name}: latitude -90 to 90, longitude -180 to 180`); return { name, model: [p.model[0], p.model[1]], lat: p.latitude, lon: p.longitude }; }
      if (num(p.easting) && num(p.northing)) { sys ||= parseCrs(crs ?? fail(`${name}: easting and northing need crs (for example EPSG:32643); or give latitude and longitude`)); try { return { name, model: [p.model[0], p.model[1]], ...toLatLon(sys, p.easting, p.northing) }; } catch (e) { fail(`${name}: ${e.message}`); } }
      fail(`${name}: give easting and northing (with crs), or latitude and longitude`); });
  }
  // a flat map around the middle of the points, then the turn and shift that fit the model onto it best (least squares)
  const n = pts.length, lat0 = pts.reduce((t, p) => t + p.lat, 0) / n, lon0 = pts.reduce((t, p) => t + p.lon, 0) / n, o = tmForward(lat0, lon0, lon0)[1];
  const w = pts.map((p) => { const [e, nn] = tmForward(p.lat, p.lon, lon0); return [e, nn - o]; }), mz = [0, 1].map((k) => pts.reduce((t, p) => t + p.model[k], 0) / n), mw = [0, 1].map((k) => w.reduce((t, q) => t + q[k], 0) / n);
  let re = 0, im = 0, zz = 0; pts.forEach((p, i) => { const zx = p.model[0] - mz[0], zy = p.model[1] - mz[1], wx = w[i][0] - mw[0], wy = w[i][1] - mw[1]; re += zx * wx + zy * wy; im += zx * wy - zy * wx; zz += zx * zx + zy * zy; });
  let theta, scale = 1; const spread = Math.sqrt(zz / n);
  if (n === 1 || spread < 0.5) { if (n > 1) warnings.push("the points are less than a metre apart in the model: they cannot give north, so the north angle given (or 0) is used"); theta = -(num(north) ? north : 0) * rad; if (n === 1 && !num(north)) warnings.push("one point gives the place but not the direction: north is taken as 0 (the model's y axis points north). Give north, or a second point"); }
  else { theta = Math.atan2(im, re); scale = Math.hypot(re, im) / zz; if (spread < 20) warnings.push(`the points are only ${(spread * 2).toFixed(0)} m apart: north from them is rough. Points far apart across the site give a better angle`); }
  const c = Math.cos(theta), s = Math.sin(theta), res = pts.map((p, i) => { const zx = p.model[0] - mz[0], zy = p.model[1] - mz[1]; return Math.hypot(mw[0] + zx * c - zy * s - w[i][0], mw[1] + zx * s + zy * c - w[i][1]); });
  const rms = Math.sqrt(res.reduce((t, r) => t + r * r, 0) / n), max = Math.max(...res), at = tmInverse(mw[0], mw[1] + o, lon0);
  if (Math.abs(scale - 1) > 0.002) { const unit = [[0.3048, "feet"], [0.001, "millimetres"], [0.01, "centimetres"], [0.0254, "inches"], [1000, "kilometres"]].find(([f]) => Math.abs(scale / f - 1) < 0.02 || Math.abs(scale * f - 1) < 0.02);
    warnings.push(`the points say one model metre is ${scale.toPrecision(4)} m on the ground${unit ? ` (looks like a mix-up with ${unit[1]})` : ""}: the model is not scaled, so check the units of the points`); }
  if (n >= 2 && rms > 0.5 && model_crs == null) { const worst = pts[res.indexOf(max)]; warnings.push(`the points disagree by ${rms.toFixed(2)} m on average; ${worst.name} is furthest off (${max.toFixed(2)} m). Check the points${n < 3 ? "" : ", that one first"}`); }
  let nd = -theta / rad; nd = ((nd + 180) % 360 + 360) % 360 - 180;
  return { site: { latitude: Number(at.lat.toFixed(8)), longitude: Number(at.lon.toFixed(8)), north: Number(nd.toFixed(4)), at: [Number(mz[0].toFixed(3)), Number(mz[1].toFixed(3))] }, points: pts.map((p, i) => ({ name: p.name, residual_m: Number(res[i].toFixed(3)) })), rms_m: Number(rms.toFixed(3)), max_m: Number(max.toFixed(3)), scale: Number(scale.toFixed(6)), crs: sys ? sys.name : "latitude and longitude", warnings };
}
/** Does a model box look like it is drawn in UTM metres (eastings and northings)? For the hint in the studio. */
export function looksLikeUtm(box) { if (!box?.min || !box?.max) return false; const x = (box.min[0] + box.max[0]) / 2, y = (box.min[1] + box.max[1]) / 2; return x > 100000 && x < 900000 && y > 1000 && y < 10000000 && Math.abs(y) > 50000; }

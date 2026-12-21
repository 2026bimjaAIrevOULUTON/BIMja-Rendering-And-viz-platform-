// The site introduction: the camera comes down from space to a view of the model, and the Earth is drawn under it
// (render-globe.js). This file is the plain maths: where the camera is at each moment, and how a direction in the model
// maps to a direction on the Earth. No three.js, no browser: it is tested in Node. MIT licence, see LICENSE.
//
// The model frame is metres, z up. Its y axis is project north; `north` is the same angle the sun uses
// (bimja-plan.js sunDirection): true north in the model is (-sin north, cos north), true east is (cos north, sin north).
export const EARTH_R = 6371000;
const rad = Math.PI / 180, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), smooth = (u) => { u = clamp(u, 0, 1); return u * u * u * (u * (u * 6 - 15) + 10); };

/** The site's own directions on the Earth (unit vectors, Earth-centred, z through the north pole, x through 0°N 0°E). */
export function siteFrame(lat, lon) {
  const p = lat * rad, l = lon * rad; return { up: [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)], east: [-Math.sin(l), Math.cos(l), 0], north: [-Math.sin(p) * Math.cos(l), -Math.sin(p) * Math.sin(l), Math.cos(p)] };
}
/** A direction of the model (z up) as a direction on the Earth, for a site at lat, lon whose project north is `north` degrees from true north. */
export function modelToEarth(v, { lat, lon, north = 0 }) {
  const f = siteFrame(lat, lon), n = north * rad, e = v[0] * Math.cos(n) + v[1] * Math.sin(n), t = -v[0] * Math.sin(n) + v[1] * Math.cos(n); return [0, 1, 2].map((i) => e * f.east[i] + t * f.north[i] + v[2] * f.up[i]);
}
/** Latitude and longitude of the point of the Earth straight under a point of the model (metres from `site`, the model point that sits at lat, lon). */
export function latLonOf(point, { lat, lon, north = 0, site = [0, 0, 0] }) {
  const f = siteFrame(lat, lon), d = modelToEarth([point[0] - site[0], point[1] - site[1], point[2] - site[2]], { lat, lon, north }), p = f.up.map((u, i) => u + d[i] / EARTH_R), len = Math.hypot(...p);
  return { lat: Math.asin(p[2] / len) / rad, lon: Math.atan2(p[1], p[0]) / rad, altitude_m: (len - 1) * EARTH_R };
}
/**
 * Where the camera is `u` (0..1) of the way through the intro: { position, target, fov, distance_m }.
 *   end      the view the intro arrives at: { position, target, fov } in the model
 *   from_km  how far from the site it starts (default 20,000 km: the whole Earth in the picture)
 *   tilt     degrees the first view is tilted: the camera starts south of the site (north of it with a negative
 *            tilt), so north is up in the picture, and the Earth turns under it as it comes down (default 25)
 *   north    the model's north angle (see above)
 * The distance shrinks by the same factor every moment (a logarithmic descent: a steady zoom, as map tools do it); the
 * camera turns to the end view's side over the last stretch (below 40 times the end distance).
 */
export function introCamera({ end, from_km = 20000, tilt = 25, north = 0 }, u) {
  const T = end.target, v = [0, 1, 2].map((i) => end.position[i] - T[i]), D1 = Math.max(1, Math.hypot(...v)), D0 = Math.max(D1 * 2, from_km * 1000), e = smooth(u), dist = D0 * (D1 / D0) ** e;
  const tilt1 = Math.acos(clamp(v[2] / D1, -1, 1)), az1 = Math.atan2(v[1], v[0]), n = north * rad, south = Math.atan2(-Math.cos(n), Math.sin(n)) + (tilt < 0 ? Math.PI : 0); /* the compass side the camera starts on, as an angle in the model's x, y */
  const near = D1 * 40 < D0 ? D1 * 40 : Math.sqrt(D0 * D1), w = smooth(Math.log(near / dist) / Math.log(near / D1)); /* 0 above `near`, 1 at the end view */
  const high = (Math.abs(tilt) * (1 - smooth(e / 0.6)) + 2) * rad, t = high + (tilt1 - high) * w; let da = az1 - south; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; const az = south + da * w;
  const dir = [Math.sin(t) * Math.cos(az), Math.sin(t) * Math.sin(az), Math.cos(t)]; return { position: [0, 1, 2].map((i) => T[i] + dir[i] * dist), target: [...T], fov: end.fov || 50, distance_m: dist };
}
/** The intro as stops of a video (a stop every `step` seconds), so it plays, renders, trims and splits like any clip. */
export function introKeys(intro, { seconds = 12, step = 0.25 } = {}) {
  if (!(seconds >= 2 && seconds <= 600)) throw new Error("seconds: 2 to 600"); const n = Math.max(8, Math.round(seconds / step)); return Array.from({ length: n + 1 }, (_, i) => { const c = introCamera(intro, i / n); return { position: c.position, target: c.target, fov: c.fov, d: i ? seconds / n : 0 }; });
}
/** A site as typed: numbers checked, with the reason when one is wrong. */
export function checkSite({ latitude, longitude, north = 0, at } = {}) {
  if (!(Number.isFinite(latitude) && latitude >= -90 && latitude <= 90)) throw new Error("latitude: -90 to 90 degrees (north is positive)"); if (!(Number.isFinite(longitude) && longitude >= -180 && longitude <= 180)) throw new Error("longitude: -180 to 180 degrees (east is positive)");
  if (!Number.isFinite(north)) throw new Error("north: degrees"); if (at != null && !(Array.isArray(at) && Number.isFinite(at[0]) && Number.isFinite(at[1]))) throw new Error("at: [x, y], the model point that sits at the latitude and longitude");
  return { lat: latitude, lon: longitude, north, ...(at ? { at: [at[0], at[1]] } : {}) }; /* without `at` the middle of the model sits there */
}

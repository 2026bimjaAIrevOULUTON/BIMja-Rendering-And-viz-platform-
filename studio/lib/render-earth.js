// The live globe under the model: the real Earth, streamed while the person looks, in place of the studio's own sky and
// ground. Map pictures (OpenStreetMap's streets map, or satellite pictures from the person's own tile address) are laid
// on the globe; with the person's own Google key, Google's Photorealistic 3D Tiles instead. The model stands on it at
// the site (latitude, longitude, north: site.set or site.align), so flying up shows the district, the country and the
// planet with the model in its place.
//
// The globe is drawn by 3d-tiles-renderer (NASA-AMMOS, Apache-2.0, copied to vendor/3d-tiles-renderer) into a picture
// of its own that becomes the scene's background, so the model's own drawing stays as it is. It is behind the model,
// never in front of it. Nothing is fetched until the person turns the globe on here or runs a site.context command:
// tile requests tell the map service where the site is and what is being looked at. Keys and tile addresses stay in
// this browser (never in the project file). Google's tiles are for looking, not for renders: a rendered picture or film
// leaves them out (their terms). A presentation backdrop, not a survey. MIT licence, see LICENSE.
import * as THREE from "three";
import { renderer, camera, state, runtime, dirty, info, frameHooks } from "./render-studio.js";
import { sceneParts, saveLocal, finalHooks, keepHooks } from "./render-panels.js"; import { creditHooks, refreshCredits, arcgisAddress, setArcgisKey } from "./render-context.js"; import { ARCGIS_CREDIT, ARCGIS_ZOOM, askArcgis } from "./arcgis.js";
import { setOver } from "./render-globe.js"; import { anchored, checkTemplate, tileHost, OSM_CREDIT, OSM_TILES } from "./site-context.js";

const $ = (id) => document.getElementById(id), KEY = "bimja-render:imagery", GKEY = "bimja-render:google-key", SOURCES = ["off", "streets", "nasa", "arcgis", "imagery", "google"], R = 6378137;
const boxOf = (b) => ({ min: [b.min.x, -b.max.z, b.min.y], max: [b.max.x, -b.min.z, b.max.y] });
const imagery = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
let memKey = ""; const googleKey = () => { try { return localStorage.getItem(GKEY) || memKey; } catch { return memKey; } };
const earth = { source: "off", lift: 0 }; state.earth = earth;
/* NASA's daily satellite picture of the whole Earth (GIBS, VIIRS true colour, about 250 m a pixel): open, no key. It is what the planet looked like yesterday, clouds included. Too coarse for a site, so near the ground the streets map takes over. */
const NASA_CREDIT = "NASA EOSDIS GIBS", NASA_ZOOM = 9, nasaDay = () => new Date(Date.now() - 36 * 3600 * 1000).toISOString().slice(0, 10) /* a day that is complete everywhere */;
export const nasaUrl = (z, x, y, day = nasaDay()) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${day}/GoogleMapsCompatible_Level9/${z}/${y}/${x}.jpg`;
let L = null, tiles = null, target = null, last = "", version = 0, run = 0, terrain = 0, placed = "", failed = 0, loaded = 0, hidden = false, credit = [];
const earthScene = new THREE.Scene(), earthCam = new THREE.PerspectiveCamera(), fog = new THREE.Fog(0xb8cce0, 1, 2), SKY = new THREE.Color(0.6, 0.74, 0.92), SPACE = new THREE.Color(0.004, 0.006, 0.012); earthScene.background = new THREE.Color(); earthScene.add(new THREE.HemisphereLight(0xffffff, 0xb0b0b0, 3));
async function lib() { if (!L) { const [a, b, c] = await Promise.all([import("3d-tiles-renderer"), import("3d-tiles-renderer/plugins"), import("3d-tiles-renderer/core/plugins")]); L = { TilesRenderer: a.TilesRenderer, ELLIPSOID: a.WGS84_ELLIPSOID, GeneratedSurfacePlugin: b.GeneratedSurfacePlugin, XYZTilesOverlay: b.XYZTilesOverlay, GLTFExtensionsPlugin: b.GLTFExtensionsPlugin, TileCompressionPlugin: b.TileCompressionPlugin, GoogleCloudAuthPlugin: c.GoogleCloudAuthPlugin }; } return L; }

const _f = new THREE.Matrix4(), _b = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _p = new THREE.Vector3(), _size = new THREE.Vector2(), _carto = {}, _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const where = () => anchored(state.site, boxOf(state.modelBox)), sigOf = () => (state.site ? JSON.stringify([where(), state.groundZ, terrain, earth.lift]) : "");
/** Put the globe where the site is: the point at the site's latitude and longitude lies under the model's anchor, up is up, and true north is the site's north. */
function place() {
  const s = where(), n = (s.north * Math.PI) / 180, cs = Math.cos(n), sn = Math.sin(n); L.ELLIPSOID.getEastNorthUpFrame((s.lat * Math.PI) / 180, (s.lon * Math.PI) / 180, terrain + earth.lift, _f); /* columns: east, north, up on the Earth, and the place itself */
  _b.makeBasis(_x.set(cs, 0, -sn), _y.set(-sn, 0, -cs), _z.set(0, 1, 0)).setPosition(s.at[0], state.groundZ ?? 0, -s.at[1]); /* the same three directions in the view: the model's (x, y, z) is the view's (x, z, -y) */
  const g = tiles.group; g.matrixAutoUpdate = false; g.matrix.multiplyMatrices(_b, _inv.copy(_f).invert()); g.matrixWorldNeedsUpdate = true; g.updateMatrixWorld(true); _inv.copy(g.matrixWorld).invert();
}
/** Height of a point of the view above the globe's surface (the ellipsoid), in metres. */
function heightOf(v) { L.ELLIPSOID.getPositionToCartographic(_p.copy(v).applyMatrix4(_inv), _carto); return _carto.height; }
const busy = () => { const s = tiles?.stats; return !!s && s.downloading + s.parsing + (s.queued || 0) > 0; };
function draw(cam) {
  if (!tiles || hidden) return; const sig = sigOf(); if (!sig) return; if (sig !== placed) { placed = sig; place(); version++; } renderer.getDrawingBufferSize(_size);
  const key = `${_size.x}x${_size.y}|${version}|${cam.matrixWorld.elements.join(",")}|${cam.projectionMatrix.elements.join(",")}`; if (key === last) return; last = key; if (target.width !== _size.x || target.height !== _size.y) target.setSize(_size.x, _size.y);
  cam.matrixWorld.decompose(earthCam.position, earthCam.quaternion, earthCam.scale); earthCam.updateMatrixWorld(true);
  const h = Math.max(1, heightOf(earthCam.position) - terrain), horizon = Math.sqrt(h * (2 * R + h)), near = Math.min(Math.max(h * 0.05, 0.3), 2e6), far = horizon * 1.15 + 20000, e = earthCam.projectionMatrix.copy(cam.projectionMatrix).elements; /* the studio camera's own picture (also its shift between the samples of a render), with a depth range that reaches the horizon */
  if (e[11] === -1) { e[10] = -(far + near) / (far - near); e[14] = (-2 * far * near) / (far - near); } earthCam.projectionMatrixInverse.copy(earthCam.projectionMatrix).invert(); earthCam.near = near; earthCam.far = far;
  const air = Math.exp(-h / 12000); earthScene.background.copy(SPACE).lerp(SKY, air); fog.color.setRGB(0.74, 0.82, 0.92); fog.near = horizon * 0.2; fog.far = horizon * 1.6; earthScene.fog = air > 0.05 ? fog : null; /* haze to the horizon while in the air; from space the Earth is clear */
  tiles.setResolution(earthCam, _size.x, _size.y); tiles.update();
  const was = renderer.getRenderTarget(), auto = renderer.autoClear; renderer.autoClear = true; renderer.setRenderTarget(target); renderer.render(earthScene, earthCam); renderer.setRenderTarget(was); renderer.autoClear = auto;
}
const ray = new THREE.Raycaster(), DOWN = new THREE.Vector3(0, -1, 0);
/** The globe's own surface under the model's anchor, as a height in the view (null while nothing is loaded there). */
function surfaceAt() { if (!tiles || !sigOf()) return null; const s = where(); ray.set(_p.set(s.at[0], (state.groundZ ?? 0) + 9000, -s.at[1]), DOWN); ray.far = 60000; ray.firstHitOnly = true; tiles.group.updateMatrixWorld(true); const hit = ray.intersectObject(tiles.group, true)[0]; return hit ? hit.point.y : null; }
/** Google's tiles have real ground heights: bring the ground under the model's anchor to the model's own ground. */
function settleGround() { if (earth.source !== "google") return; const y = surfaceAt(); if (y == null) return; const d = y - (state.groundZ ?? 0) + earth.lift; /* lift: the model that much above the globe's ground */ if (Math.abs(d) > 0.05) { terrain += d; version++; dirty(); } }
function credits() {
  const c = []; if (tiles && !hidden) { if (earth.source === "streets") c.push(OSM_CREDIT); else if (earth.source === "nasa") c.push(NASA_CREDIT, OSM_CREDIT); else if (earth.source === "arcgis") c.push(ARCGIS_CREDIT); else if (earth.source === "imagery") { const i = imagery(); c.push(i.credit || `Imagery: ${tileHost(i.url)}`); } else if (earth.source === "google") { const a = tiles.getAttributions([]).filter((x) => x.type === "string").map((x) => String(x.value)).join("; "); c.push(`Google${a ? `: ${a.length > 160 ? `${a.slice(0, 160)}...` : a}` : ""}`); } } credit = c; refreshCredits(); note();
}
creditHooks.push(() => credit);
function note(text) { const el = $("earthNote"); if (!el) return; el.textContent = text || (earth.source === "off" ? "Off. Turning it on fetches map pictures for what you look at, which tells the map service where the site is." : !tiles ? "The globe of this project starts when its map service can be reached." : `${earth.source === "google" ? "Google 3D tiles: for looking only, rendered pictures and films leave them out." : "Map pictures on the real globe, also in rendered pictures and films."} ${busy() ? "Loading..." : `${loaded} tiles in.`}${failed ? ` ${failed} could not be loaded.` : ""}`); }
function dispose() { if (tiles) { earthScene.remove(tiles.group); try { tiles.dispose(); } catch { /* already gone */ } tiles = null; } if (target) { target.dispose(); target = null; } last = placed = ""; failed = loaded = 0; terrain = 0; credit = []; }
function ui() { if ($("earthSrc")) { $("earthSrc").value = earth.source; $("earthLift").value = String(earth.lift); } }

/** The live globe: "off", "streets" (OpenStreetMap), "arcgis" (Esri World Imagery with the key typed in the studio), "imagery" (the tile address typed in the studio) or "google" (Google 3D tiles with the key typed in the studio). */
export async function setEarth(source, { quiet = false, lift, rewrite = null } = {}) {
  if (!SOURCES.includes(source)) throw new Error("globe: off, streets, nasa, arcgis, imagery or google"); if (lift != null) { if (!(Math.abs(lift) <= 9000)) throw new Error("lift_m: at most 9000 metres up or down"); earth.lift = Number(lift); } const my = ++run;
  if (source === "off") { const was = earth.source; dispose(); earth.source = "off"; ui(); if (was !== "off" || !quiet) setOver(null); credits(); if (!quiet) saveLocal(); return { globe: "off" }; }
  if (!state.site) throw new Error("the site has no location yet: give its latitude and longitude, or place it from coordinates, first"); if (!runtime.models.length) throw new Error("open a model first");
  const url = source === "streets" || source === "nasa" ? OSM_TILES : source === "arcgis" ? arcgisAddress() : source === "imagery" ? checkTemplate(imagery().url || (() => { throw new Error("no tile address yet: type the address your imagery provider gives you (with your key) under Timeline, Site, Satellite pictures. It stays in this browser"); })()) : null;
  const key = source === "google" ? googleKey() || (() => { throw new Error("no Google key yet: type your own Google Map Tiles API key under Timeline, Site, Live globe. It stays in this browser"); })() : null;
  const day = nasaDay(), far = (u) => { const m = /\/(\d+)\/(\d+)\/(\d+)\.png/.exec(u); return m && Number(m[1]) <= NASA_ZOOM ? nasaUrl(m[1], m[2], m[3], day) : u; }, pre = source === "nasa" ? (u) => (rewrite ? rewrite(far(u)) : far(u)) : rewrite;
  if (source === "arcgis" && !rewrite) { const why = await askArcgis(url.replace("{z}", "0").replace("{y}", "0").replace("{x}", "0")); if (why) throw new Error(why); if (my !== run) return { globe: earth.source }; } /* a wrong key is said at once, not as an empty globe */
  await lib(); if (my !== run) return { globe: earth.source }; dispose(); target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: true }); tiles = new L.TilesRenderer();
  if (source === "google") { const { DRACOLoader } = await import("three/addons/loaders/DRACOLoader.js"); if (my !== run) return { globe: earth.source }; tiles.registerPlugin(new L.GoogleCloudAuthPlugin({ apiToken: key, autoRefreshToken: true })); tiles.registerPlugin(new L.GLTFExtensionsPlugin({ dracoLoader: new DRACOLoader().setDecoderPath(new URL("../vendor/three/examples/jsm/libs/draco/gltf/", import.meta.url).href) })); tiles.registerPlugin(new L.TileCompressionPlugin()); }
  else tiles.registerPlugin(new L.GeneratedSurfacePlugin({ applyOverlayTexture: true, overlay: new L.XYZTilesOverlay({ url, levels: source === "imagery" ? 21 : source === "arcgis" ? ARCGIS_ZOOM + 1 : 20, color: 0xd8d8d8, ...(pre ? { preprocessURL: pre } : {}) }) })); /* a little darker than the tiles, which are drawn for a screen, not for sunlight */
  if (source !== "google") { tiles.errorTarget = 2; tiles.parseQueue.maxJobs = 16; /* a map tile is one small picture: several at a time, and no finer than the screen shows */ }
  const t = tiles, bump = () => { if (t !== tiles) return; version++; dirty(); };
  t.addEventListener("needs-update", bump); t.addEventListener("load-model", () => { if (t !== tiles) return; loaded++; bump(); }); t.addEventListener("load-error", () => { if (t !== tiles) return; failed++; note(); }); t.addEventListener("tiles-load-end", () => { if (t !== tiles) return; settleGround(); credits(); bump(); });
  t.setCamera(earthCam); earthScene.add(t.group); earth.source = source; ui(); setOver({ get texture() { return target?.texture ?? null; }, draw }); credits(); if (!quiet) saveLocal(); dirty();
  return { globe: source, from: source === "google" ? "tile.googleapis.com" : source === "nasa" ? `gibs.earthdata.nasa.gov (satellite pictures of ${day}) and ${tileHost(url)}` : tileHost(url), ...(source === "google" ? { renders: "left out of rendered pictures and films (Google's terms): they show the studio's own ground, the surroundings and the map" } : {}) };
}
/** Wait until the globe has what the camera sees (true), or the time is up (false). */
export async function earthSettle(ms = 8000) {
  if (!tiles || hidden || !sigOf()) return true; const t0 = performance.now(); let quiet = 0;
  for (;;) { last = ""; draw(camera); for (const q of [tiles.downloadQueue, tiles.parseQueue, tiles.processNodeQueue]) q?.tryRunJobs?.(); /* not at the pace of the screen: a render is waiting */ quiet = busy() ? 0 : quiet + 1; if (quiet >= 2) return true; if (performance.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 60)); }
}
export function setGoogleKey(key) { key = String(key || "").trim(); if (key && !/^[\w-]{20,100}$/.test(key)) throw new Error("that does not look like a Google API key"); memKey = key; try { if (key) localStorage.setItem(GKEY, key); else localStorage.removeItem(GKEY); } catch { /* private window: it lasts until the page closes */ } }
export const earthState = () => ({ globe: earth.source, running: !!tiles, loading: busy(), tiles_loaded: loaded, tiles_failed: failed, lift_m: earth.lift, google_key_set: !!googleKey(), in_renders: !!tiles && earth.source !== "google" });

/* a rendered picture waits for the globe's pictures at its own size; Google's tiles are left out of it */
const over = () => ({ get texture() { return target?.texture ?? null; }, draw }), hide = () => { if (!tiles || earth.source !== "google" || hidden) return false; hidden = true; setOver(null); credits(); return true; }, show = () => { if (!hidden) return; hidden = false; last = ""; if (tiles) setOver(over()); credits(); };
finalHooks.push({ before: async () => { if (!tiles || hide()) return; if (earth.source !== "google" && !(await earthSettle(20000))) state.earthLate = (state.earthLate || 0) + 1; }, after: show });
keepHooks.push({ hide, show }); /* thumbnails of views and clips are saved with the project: Google's tiles stay out of them too */
frameHooks.push(() => { if (tiles && !state.site) setEarth("off", { quiet: true }).catch(() => {}); else if (tiles && !hidden && sigOf() !== placed) dirty(); /* the site or the model moved: the globe follows */ });
sceneParts.push({
  save: () => ({ earth: { source: earth.source, lift: earth.lift } }),
  load: (s) => { const e = s.earth || {}, src = SOURCES.includes(e.source) ? e.source : "off"; earth.lift = Math.abs(e.lift) <= 9000 ? Number(e.lift) : 0; run++; dispose(); setOver(null); earth.source = src; ui(); credits();
    if (src !== "off" && state.site && runtime.models.length) setEarth(src, { quiet: true }).catch(() => note()); /* a saved project puts back the globe the person turned on for it; without its key or address on this PC it stays off until they give it */ },
});

const say = (e) => info(String(e.message || e).replace(/^./, (c) => c.toUpperCase()));
if ($("earthSrc")) {
  $("earthKey").value = googleKey(); ui(); note();
  $("earthSrc").onchange = async () => { const src = $("earthSrc").value; try { if (src === "google") setGoogleKey($("earthKey").value); if (src === "arcgis") setArcgisKey($("arcgisKey").value); const r = await setEarth(src); info(r.globe === "off" ? "Live globe off." : `Live globe on: ${r.globe === "google" ? "Google 3D tiles (for looking only)" : `pictures from ${r.from}`}. Fly up to see the site in its place.`); } catch (e) { ui(); say(e); } };
  $("earthKey").addEventListener("change", () => { try { setGoogleKey($("earthKey").value); info($("earthKey").value.trim() ? "Google key kept in this browser (not in the project file)." : "Google key removed."); } catch (e) { say(e); } });
  $("earthLift").addEventListener("change", () => { const v = Number($("earthLift").value) || 0; if (!(Math.abs(v) <= 9000)) return say(new Error("at most 9000 metres up or down")); earth.lift = v; version++; saveLocal(); dirty(); });
}
window.bimjaEarth = { setEarth, nasaUrl, earthSettle, earthState, setGoogleKey, surfaceAt, probe: (v) => { L.ELLIPSOID.getPositionToCartographic(_p.set(v[0], v[2], -v[1]).applyMatrix4(_inv), _carto); return { lat: (_carto.lat * 180) / Math.PI, lon: (_carto.lon * 180) / Math.PI, height: _carto.height }; }, tiles: () => tiles };

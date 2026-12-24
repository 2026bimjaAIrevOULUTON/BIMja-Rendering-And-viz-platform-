// Site context for the rendering studio: asks OpenStreetMap (the Overpass service) for the buildings, roads, water and
// green around a site, when the person presses the button in the studio or runs a site.context command. The answer is
// kept on this PC (next to the app's own state), so the same area is not asked for twice and a saved project opens
// without the internet.
//
// What leaves the PC: the area's limits (four numbers of latitude and longitude). That tells the service where the site
// is, which is why it only runs on the person's own action. No model data, no names, no token. OpenStreetMap data is
// ODbL: credit "© OpenStreetMap contributors". MIT licence, see LICENSE.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"; import { createHash } from "node:crypto"; import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url";
import { checkArea, overpassQuery, OSM_CREDIT } from "../studio/lib/site-context.js"; import { stateFile } from "./studio.js";

const PKG = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"));
const AGENT = `BIMjaRender/${PKG.version} (+https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-)`; // the service asks every app to name itself
export const overpassUrl = () => process.env.BIMJA_OVERPASS_URL || "https://overpass-api.de/api/interpreter";
export const contextDir = () => process.env.BIMJA_SITE_CONTEXT_DIR || join(dirname(stateFile()), "site-context");
const fileOf = (a) => join(contextDir(), `${createHash("sha1").update([a.south, a.west, a.north, a.east].map((v) => v.toFixed(5)).join(",")).digest("hex").slice(0, 20)}.json`);

/** { south, west, north, east, cache_only?, refresh? } -> { osm, cached, fetched_at, credit, source } | throws { code } */
export async function siteContext(body, { fetchImpl = fetch } = {}) {
  let a; try { a = checkArea(body); } catch (e) { throw Object.assign(e, { code: "bad_arg" }); } const file = fileOf(a);
  if (!body.refresh && existsSync(file)) { try { const j = JSON.parse(readFileSync(file, "utf8")); if (j.v >= 2 || body.cache_only) return { osm: j.osm, cached: true, fetched_at: j.fetched_at, credit: OSM_CREDIT, source: j.source }; } catch { /* a broken file: ask again */ } }
  if (body.cache_only) throw Object.assign(new Error("the site context of this area is not on this PC yet: get it with the button (it asks OpenStreetMap for the area)"), { code: "not_cached" });
  try { return await ask(a, file, fetchImpl); } catch (e) { if (existsSync(file) && !body.refresh) { try { const j = JSON.parse(readFileSync(file, "utf8")); return { osm: j.osm, cached: true, fetched_at: j.fetched_at, credit: OSM_CREDIT, source: j.source }; } catch { /* a broken file */ } } throw e; } /* a copy from an earlier version has no trees and lamps: better than nothing when the service can't be reached */
}
async function ask(a, file, fetchImpl) {
  const url = overpassUrl(); let r;
  try { r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": AGENT, Accept: "application/json" }, body: `data=${encodeURIComponent(overpassQuery(a))}`, signal: AbortSignal.timeout(90000) }); }
  catch (e) { throw Object.assign(new Error(`OpenStreetMap's service (${new URL(url).hostname}) could not be reached: ${e.name === "TimeoutError" ? "no answer in 90 s" : e.cause?.code || e.message}. Check the internet connection of this PC (an office network may block it) and try again`), { code: "unreachable", retryable: true }); }
  if (r.status === 429 || r.status === 504) throw Object.assign(new Error(`OpenStreetMap's service is busy (HTTP ${r.status}): try again in a minute`), { code: "busy", retryable: true });
  if (!r.ok) throw Object.assign(new Error(`OpenStreetMap's service answered HTTP ${r.status}`), { code: "service_error", retryable: r.status >= 500 });
  let osm; try { osm = await r.json(); } catch { throw Object.assign(new Error("OpenStreetMap's service did not answer with data (it may be overloaded): try again in a minute"), { code: "service_error", retryable: true }); }
  if (!Array.isArray(osm?.elements)) throw Object.assign(new Error("OpenStreetMap's answer has no elements"), { code: "service_error" });
  if (osm.remark && /runtime error|timed out|out of memory/i.test(osm.remark)) throw Object.assign(new Error(`OpenStreetMap could not answer for this area (${String(osm.remark).slice(0, 120)}): use a smaller radius`), { code: "too_large" });
  const keep = { elements: osm.elements.map((e) => ({ type: e.type, id: e.id, tags: e.tags, ...(e.type === "node" ? { lat: e.lat, lon: e.lon } : {}), ...(e.geometry ? { geometry: e.geometry } : {}), ...(e.members ? { members: e.members.filter((m) => m.geometry).map((m) => ({ type: m.type, role: m.role, geometry: m.geometry })) } : {}) })) };
  const fetched_at = new Date().toISOString(), source = new URL(url).hostname; try { mkdirSync(contextDir(), { recursive: true }); writeFileSync(file, JSON.stringify({ v: 2, area: a, fetched_at, source, credit: OSM_CREDIT, osm: keep })); } catch { /* not kept: it still shows now */ }
  return { osm: keep, cached: false, fetched_at, credit: OSM_CREDIT, source };
}
/** The agent's route: POST /api/render-studio/site-context. */
export function siteContextRoutes({ json, readBody }) {
  return async (req, res, p) => { if (p !== "/api/render-studio/site-context" || req.method !== "POST") return false;
    try { const b = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8") || "{}"); return json(res, 200, await siteContext(b)); }
    catch (e) { return json(res, e.code === "bad_arg" ? 400 : e.code === "not_cached" ? 404 : 502, { error: e.message, code: e.code || "error", retryable: !!e.retryable }); } };
}

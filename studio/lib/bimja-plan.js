// Which .bimja cells the studio should hold in full detail, given the camera: pure functions, no three.js, so `npm test`
// checks them (tests/bimja-studio.mjs). The runtime (bimja-runtime.js) calls planCells a few times a second while the camera moves.
//
// The rule that keeps the screen whole: a cell's overview stays drawn until its detail is on the GPU, and comes back
// before its detail is removed. planCells only decides what to load and what may be let go; the swap is atomic in the runtime.

/** Distance from point p to box b ([minX, minY, minZ, maxX, maxY, maxZ]); 0 inside. */
export const boxDistance = (b, p) => Math.hypot(Math.max(b[0] - p[0], 0, p[0] - b[3]), Math.max(b[1] - p[1], 0, p[1] - b[4]), Math.max(b[2] - p[2], 0, p[2] - b[5]));
export const boxRadius = (b) => Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2;

/**
 * Score every cell (how large it looks, more if it is in view) and choose the detail set.
 * cells: [{ key, bbox, triangles, state: "overview" | "loading" | "detail", lastUsed }]
 * camera: point in the model frame. inView(bbox) -> boolean. budget: placed triangles to hold in detail (the GPU's share).
 * minSize: cells that look smaller than this (radius / distance) stay as overview.
 * finalView: for a picture that is being rendered: every cell in view is wanted in detail however small it looks (the budget still holds).
 * Returns { want: keys to load, best first; drop: keys whose detail may be removed, least useful first; keep: Set of keys in the detail set; used: triangles of the set }.
 */
export function planCells(cells, camera, { inView = () => true, budget = 15_000_000, minSize = 0.004, outOfViewWeight = 0.25, hold = 1.3, finalView = false } = {}) {
  const scored = cells.map((c) => { const d = boxDistance(c.bbox, camera), r = boxRadius(c.bbox); const size = r / Math.max(d, r * 0.25, 0.5); const view = inView(c.bbox);
    return { c, score: size * (view ? 1 : outOfViewWeight), size, view }; }).sort((a, b) => b.score - a.score);
  const keep = new Set(); let used = 0;
  for (const s of scored) { if (s.size < minSize) { if (!finalView) break; if (!s.view) continue; } if (used + s.c.triangles > budget && keep.size) continue; keep.add(s.c.key); used += s.c.triangles; }
  const want = scored.filter((s) => keep.has(s.c.key) && s.c.state === "overview").map((s) => s.c.key);
  // detail outside the set is kept while the held triangles stay under budget * hold (moving back and forth reloads nothing), then let go, worst first
  let held = 0; for (const c of cells) if (c.state === "detail" || c.state === "loading") held += c.triangles;
  const drop = []; const loose = scored.filter((s) => !keep.has(s.c.key) && s.c.state === "detail").reverse();
  for (const s of loose) { if (held <= budget * hold && (s.size >= minSize || (finalView && s.view))) break; drop.push(s.c.key); held -= s.c.triangles; }
  return { want, drop, keep, used };
}

/** A simple least-recently-used byte cache (the runtime keeps compressed pages in one). */
export class ByteCache {
  constructor(limit) { this.limit = limit; this.map = new Map(); this.bytes = 0; }
  get(k) { const v = this.map.get(k); if (v) { this.map.delete(k); this.map.set(k, v); } return v?.value; }
  set(k, value, size) { if (this.map.has(k)) { this.bytes -= this.map.get(k).size; this.map.delete(k); } this.map.set(k, { value, size }); this.bytes += size;
    for (const [key, v] of this.map) { if (this.bytes <= this.limit || this.map.size <= 1) break; this.map.delete(key); this.bytes -= v.size; } }
  has(k) { return this.map.has(k); }
}

/** Offsets that line up batches exported with different origin offsets: each model moves by (its offset - the first model's). */
export function batchShift(manifests, ref = manifests[0]?.origin_offset_m || [0, 0, 0]) { return manifests.map((m) => { const o = m.origin_offset_m || [0, 0, 0]; return [o[0] - ref[0], o[1] - ref[1], o[2] - ref[2]]; }); }

/**
 * Sun direction in the model frame (x east, y north, z up) for a latitude, day of the year and local solar hour, turned by
 * north_deg (the angle of true north from the model's +Y, clockwise, as Revit's project north). Returns { dir: [x, y, z], elevation, azimuth } in degrees.
 * A standard approximation (declination from the day, hour angle 15 degrees per hour): good to a degree or so, plenty for a render.
 */
export function sunDirection({ lat = 28.6, day = 172, hour = 10.5, north = 0 } = {}) {
  const rad = Math.PI / 180, decl = -23.44 * Math.cos((2 * Math.PI / 365) * (day + 10)) * rad, h = (hour - 12) * 15 * rad, phi = lat * rad;
  const el = Math.asin(Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(h));
  let az = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) + Math.PI; // from north, clockwise
  az -= north * rad; const ce = Math.cos(el);
  return { dir: [Math.sin(az) * ce, Math.cos(az) * ce, Math.sin(el)], elevation: el / rad, azimuth: ((az / rad) % 360 + 360) % 360 };
}

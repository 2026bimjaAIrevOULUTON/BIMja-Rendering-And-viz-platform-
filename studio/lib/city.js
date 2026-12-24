// The city builder: building kinds, heights and tints, street frontage infill, and merging a file of open building
// data with OpenStreetMap. Plain maths and data shaping, no three.js, no browser, nothing fetched (render-context.js
// draws it, src/open-buildings.js reads the file). Tested in Node. MIT licence, see LICENSE.
//
// What is real and what is not: footprints, road lines, trees and lamps are as mapped. A height is real where the data
// has one, and otherwise worked out from the storeys or guessed from the kind of building (`guessed`). Pavements and
// infill blocks are indicative: made up from the road lines so that a street does not look empty, never a survey.

/** Storeys to assume for a kind of building that has neither a height nor a number of storeys. */
const STOREYS = { house: 2, detached: 2, semidetached_house: 2, terrace: 2, bungalow: 1, residential: 3, apartments: 5, dormitory: 4, hotel: 6, office: 6, commercial: 4, retail: 2, supermarket: 1.5, industrial: 2.5, warehouse: 2.5, factory: 3, data_center: 3, hospital: 5, school: 3, university: 4, college: 3, public: 3, civic: 3, government: 4, church: 4, cathedral: 7, chapel: 3, mosque: 4, temple: 4, train_station: 3, stadium: 6, parking: 4, garage: 1, garages: 1, carport: 1, shed: 1, hut: 1, roof: 1.3, kiosk: 1, greenhouse: 1.2, barn: 2, transformer_tower: 2, service: 1, construction: 2, medical: 4, education: 3, entertainment: 3, religious: 4, transportation: 3, outbuilding: 1, agricultural: 2, military: 2 };
const GROUP = [[/house|detached|terrace|bungalow|hut|cabin/, "house"], [/residential|apartments|dormitory|hotel/, "residential"], [/office|commercial|government|civic|public|hospital|medical|university|college|school|education|train_station|transportation|entertainment|stadium/, "office"], [/retail|supermarket|kiosk/, "retail"], [/industrial|warehouse|factory|data_center|garage|carport|shed|parking|service|barn|greenhouse|agricultural|transformer|outbuilding|roof|construction|military/, "industrial"], [/church|cathedral|chapel|mosque|temple|religious|shrine|synagogue/, "worship"]];
/** Wall tints of each group: quiet colours, so the project itself stays what one looks at. */
export const TINTS = { house: ["#cdb694", "#b99a75", "#d6c8ae", "#a9835f"], residential: ["#c9b797", "#b8a282", "#a8998a", "#d2c3a6"], office: ["#9fb0ba", "#8a9ca8", "#b4bfc4", "#7d919f"], retail: ["#c8b48f", "#b7a68a", "#d1c2a2"], industrial: ["#a9adae", "#969c9f", "#b7b7b0"], worship: ["#d4c190", "#dccba4"], other: ["#c2b7a3", "#b3a893", "#cfc6b4", "#a79f90"], infill: ["#8b8d8f"] };
export const groupOf = (kind) => GROUP.find(([re]) => re.test(String(kind || "")))?.[1] || "other";
export const hash = (n) => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, r1 = (v) => Number(v.toFixed(1));
const COLOURS = { white: "#eeeeea", grey: "#b9bbbc", gray: "#b9bbbc", brown: "#a98467", red: "#b5695a", yellow: "#e3cf95", beige: "#e2d6bd", black: "#55575a", blue: "#9db4c8", green: "#a5b79a", silver: "#c9cdd0", orange: "#d3a075", pink: "#dfbfb9" };
const colour = (c) => (HEX.test(String(c || "")) ? String(c).toLowerCase() : COLOURS[String(c || "").toLowerCase()] || null);

/** Heights of one building from what the data says: { height, min, guessed }. Metres above the ground; `min` is where it starts (a bridge building). */
export function heightsOf({ height = null, levels = null, min_height = null, min_level = null, kind = "" } = {}) {
  const per = groupOf(kind) === "industrial" ? 4.5 : groupOf(kind) === "office" ? 3.8 : 3.2, real = height > 0 ? height : levels > 0 ? levels * per + 0.6 : null, h = Math.min(850, Math.max(2.5, real ?? (STOREYS[kind] ?? 2.5) * per));
  const min = min_height > 0 ? min_height : min_level > 0 ? min_level * per : 0; return { height: r1(h), min: min < h - 0.5 ? r1(min) : 0, guessed: real == null };
}
/** One building as the studio draws it. `seed` keeps its tint the same every time. */
export function building(ring, d = {}, seed = 0) { const h = heightsOf(d), g = d.infill ? "infill" : groupOf(d.kind), t = TINTS[g]; return { ring, height: h.height, ...(h.min ? { min: h.min } : {}), ...(h.guessed ? { guessed: true } : {}), kind: d.kind && d.kind !== "yes" ? String(d.kind).slice(0, 40) : null, group: g, ...(d.name ? { name: String(d.name).slice(0, 80) } : {}), color: colour(d.color) || t[Math.floor(hash(seed) * t.length) % t.length], roof: colour(d.roof), ...(d.infill ? { infill: true } : {}) }; }

export const middle = (r) => { let x = 0, y = 0; for (const p of r) { x += p[0]; y += p[1]; } return [x / r.length, y / r.length]; };
export const inRing = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
const segDist = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
/** Things by the squares of a grid they touch, so that a neighbourhood is found without looking at the whole city. */
export function gridOf(size = 50) { const m = new Map(), k = (x, y) => `${x},${y}`, cells = (b) => { const o = []; for (let i = Math.floor(b[0] / size); i <= Math.floor(b[2] / size); i++) for (let j = Math.floor(b[1] / size); j <= Math.floor(b[3] / size); j++) o.push(k(i, j)); return o; };
  return { add(box, v) { for (const c of cells(box)) m.has(c) ? m.get(c).push(v) : m.set(c, [v]); }, near(box) { const s = new Set(); for (const c of cells(box)) for (const v of m.get(c) || []) s.add(v); return s; } }; }
const boxOfRing = (r) => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, y] of r) { if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y; } return b; };

/** Two lists of buildings as one: everything of `first`, and those of `more` that stand where `first` has nothing. */
export function mergeBuildings(first, more) { const g = gridOf(); for (const b of first) g.add(boxOfRing(b.ring), b); const out = [...first]; let same = 0;
  for (const b of more) { const c = middle(b.ring), box = boxOfRing(b.ring); if ([...g.near(box)].some((o) => inRing(c, o.ring) || inRing(middle(o.ring), b.ring))) same++; else out.push(b); } return { buildings: out, same }; }

/** Buildings read from a file (latitude and longitude rings: src/open-buildings.js) in the model's frame. `skip` as in contextFromOsm. */
export function placeBuildings(list, map, { skip = null, reach = Infinity, centre = [0, 0] } = {}) { const out = []; let on_site = 0; for (const [i, b] of list.entries()) { const ring = b.p.map(([lat, lon]) => { const q = map.toModel(lat, lon); return [Number(q[0].toFixed(2)), Number(q[1].toFixed(2))]; }); let a = 0; for (let k = 0, j = ring.length - 1; k < ring.length; j = k++) a += ring[j][0] * ring[k][1] - ring[k][0] * ring[j][1]; if (ring.length < 3 || Math.abs(a) < 4) continue; if (a < 0) ring.reverse();
    const c = middle(ring); if (Math.max(Math.abs(c[0] - centre[0]), Math.abs(c[1] - centre[1])) > reach) continue; if (skip && c[0] >= skip.min[0] && c[0] <= skip.max[0] && c[1] >= skip.min[1] && c[1] <= skip.max[1]) { on_site++; continue; } out.push(building(ring, { height: b.h, levels: b.l, min_height: b.m, kind: b.k, name: b.n, color: b.c, roof: b.r }, i + 1)); } return { buildings: out, on_site }; }

/**
 * Indicative blocks along the streets where the data has no building: made up, so each one is marked `infill`. They keep
 * clear of roads, buildings, green, water and the project's own footprint (`skip`).
 */
export function infill({ roads, buildings, green, water }, { skip = null, max = 6000 } = {}) {
  const g = gridOf(), out = [], R = 6.2; for (const b of [...buildings, ...green, ...water]) g.add(boxOfRing(b.ring), { ring: b.ring }); for (const r of roads) for (let i = 0; i + 1 < r.line.length; i++) { const [a, b] = [r.line[i], r.line[i + 1]], h = r.width / 2 + R + 1.2; g.add([Math.min(a[0], b[0]) - h, Math.min(a[1], b[1]) - h, Math.max(a[0], b[0]) + h, Math.max(a[1], b[1]) + h], { a, b, h }); }
  const free = (c) => { if (skip && c[0] > skip.min[0] - 12 && c[0] < skip.max[0] + 12 && c[1] > skip.min[1] - 12 && c[1] < skip.max[1] + 12) return false; for (const o of g.near([c[0] - R, c[1] - R, c[0] + R, c[1] + R])) { if (o.a) { if (segDist(c, o.a, o.b) < o.h - 0.01) return false; } else if (inRing(c, o.ring) || o.ring.some((p, i) => segDist(c, p, o.ring[(i + 1) % o.ring.length]) < R + 1)) return false; } return true; };
  for (const [n, r] of roads.entries()) { if (!/^(residential|living_street|unclassified|tertiary|secondary)$/.test(r.cls || "")) continue; let carry = 8;
    for (let i = 0; i + 1 < r.line.length; i++) { const [ax, ay] = r.line[i], [bx, by] = r.line[i + 1], len = Math.hypot(bx - ax, by - ay); if (len < 0.01) continue; const ux = (bx - ax) / len, uy = (by - ay) / len; let s = carry;
      for (; s <= len; s += 13) for (const side of [1, -1]) { if (out.length >= max) return out; const d = r.width / 2 + R + 2.4, c = [ax + ux * s - uy * d * side, ay + uy * s + ux * d * side]; if (!free(c)) continue; const seed = n * 7919 + Math.round(s) * 31 + side + i * 101, w = 4.6 + hash(seed) * 0.9, q = 4 + hash(seed + 1) * 1.4;
        const ring = [[-w, -q], [w, -q], [w, q], [-w, q]].map(([a, b]) => [Number((c[0] + ux * a - uy * b).toFixed(2)), Number((c[1] + uy * a + ux * b).toFixed(2))]); const b = building(ring, { levels: 2 + Math.floor(hash(seed + 2) * 3), kind: "residential", infill: true }, seed); out.push(b); g.add(boxOfRing(ring), { ring }); }
      carry = s - len; } } return out;
}

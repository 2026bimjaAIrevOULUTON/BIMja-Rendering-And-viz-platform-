// Annotations of the rendering studio: labels, numbered pins, dimensions, areas, routes and titles, anchored to points of
// the model and drawn over the picture. The same drawing is used in the view, in photos, in videos and in films, so what
// the person sees is what is rendered. Plain maths and a 2D canvas context: no three.js, no page (render-annotate.js has
// those), so `npm test` checks it (tests/annotations.mjs). MIT licence, see LICENSE.
//
// An annotation:
//   { name, kind, text, detail, at: [x, y, z], points: [[x, y, z], ...], color, size, offset: [dx, dy] | null,
//     place, measure, number, behind, visible, when: { view, video, clip, from, to }, select }
// Positions are metres in the model's own frame, z up. offset is where the middle of a label sits from its point, as a share
// of the picture's height (x to the right, y down), so it holds at every picture size; null: the studio finds a free place.

export const KINDS = ["label", "pin", "dimension", "area", "route", "title"];
export const PLACES = ["top-left", "top", "top-right", "centre", "bottom-left", "bottom", "bottom-right"];
export const SIZES = { small: 0.8, medium: 1, large: 1.4 };
export const COLORS = { label: "#f0b25a", pin: "#f0b25a", dimension: "#5ab4f0", area: "#5fd08a", route: "#ff7a59", title: "#f0b25a" };
const NEAR = 0.05, FADE_S = 0.4, FONT = "Inter, 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";

const isPoint = (p) => Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const bad = (message) => { throw new Error(message); };

/** How many points a kind needs: [least, most]. */
export const POINTS = { label: [1, 1], pin: [1, 1], dimension: [2, 2], area: [3, 200], route: [2, 200], title: [0, 0] };

/** An annotation with every field checked and its defaults filled in. Throws a plain message when it cannot be drawn. */
export function normalizeAnnotation(a) {
  if (!a || typeof a !== "object") bad("an annotation is an object");
  const kind = a.kind || "label"; if (!KINDS.includes(kind)) bad(`kind: one of ${KINDS.join(", ")}`);
  const name = String(a.name ?? "").trim().slice(0, 80); if (!name) bad("an annotation needs a name");
  const points = (a.points || (a.at ? [a.at] : [])).map((p) => { if (!isPoint(p)) bad("a point is [x, y, z] in metres"); return [...p]; });
  const [least, most] = POINTS[kind];
  if (points.length < least) bad(`a ${kind} needs ${least === 1 ? "a point" : `${least} points`}${points.length ? ` (${points.length} given)` : ""}`);
  if (points.length > most) bad(most ? `a ${kind} takes ${most} point${most === 1 ? "" : "s"} at most` : `a ${kind} has no point in the model: it is placed on the picture (place)`);
  const text = String(a.text ?? "").slice(0, 300), detail = String(a.detail ?? "").slice(0, 600);
  if (!text.trim() && ["label", "title"].includes(kind)) bad(`a ${kind} needs text`);
  const color = a.color || COLORS[kind]; if (!/^#[0-9a-f]{6}$/i.test(color)) bad("color: #rrggbb");
  const offset = Array.isArray(a.offset) && a.offset.length === 2 && a.offset.every(Number.isFinite) ? a.offset.map((v) => clamp(v, -2, 2)) : null;
  const when = {}; for (const k of ["view", "video", "clip"]) if (a.when?.[k]) when[k] = String(a.when[k]).slice(0, 200);
  for (const k of ["from", "to"]) if (a.when?.[k] != null) { const v = Number(a.when[k]); if (!(v >= 0)) bad(`when.${k}: seconds, 0 or more`); when[k] = v; }
  if (when.from != null && when.to != null && !(when.to > when.from)) bad("when.to must be later than when.from");
  if ((when.from != null || when.to != null) && !when.video && !when.clip) bad("when.from and when.to are seconds of a video or a clip: say which one (when.video or when.clip)");
  return { name, kind, text, detail, points, color: color.toLowerCase(), size: SIZES[a.size] ? a.size : "medium", offset,
    place: PLACES.includes(a.place) ? a.place : "bottom-left", measure: ["direct", "horizontal", "vertical"].includes(a.measure) ? a.measure : "direct",
    number: Number.isInteger(a.number) && a.number > 0 && a.number < 1000 ? a.number : null, behind: ["show", "fade", "hide"].includes(a.behind) ? a.behind : "show",
    visible: a.visible !== false, when: Object.keys(when).length ? when : null, ...(a.select ? { select: a.select } : {}) };
}

/** The length a dimension shows, in metres. */
export function measured(a) { const [p, q] = a.points, d = sub(q, p); return a.measure === "vertical" ? Math.abs(d[2]) : a.measure === "horizontal" ? Math.hypot(d[0], d[1]) : Math.hypot(...d); }
/** The ends of the line a dimension draws: the points themselves, or level or upright from the first one. */
export function dimensionLine(a) { const [p, q] = a.points; return a.measure === "horizontal" ? [p, [q[0], q[1], p[2]]] : a.measure === "vertical" ? [[q[0], q[1], p[2]], q] : [p, q]; }
export const metres = (v) => (v >= 100 ? `${v.toFixed(1)} m` : v >= 1 ? `${v.toFixed(2)} m` : `${Math.round(v * 1000)} mm`);
/** Area of a ring in plan, in square metres. */
export function planArea(points) { let s = 0; points.forEach((p, i) => { const q = points[(i + 1) % points.length]; s += p[0] * q[1] - q[0] * p[1]; }); return Math.abs(s) / 2; }
export function routeLength(points) { let s = 0; for (let i = 1; i < points.length; i++) s += Math.hypot(...sub(points[i], points[i - 1])); return s; }
/** The words an annotation shows: { text, detail }. {length} and {area} are filled in from its points. */
export function wordsOf(a) {
  const fill = (s) => s.replace(/\{length\}/g, () => (a.kind === "dimension" ? metres(measured(a)) : a.kind === "route" ? metres(routeLength(a.points)) : "")).replace(/\{area\}/g, () => (a.kind === "area" ? `${Math.round(planArea(a.points)).toLocaleString("en")} m²` : ""));
  return { text: fill(a.text || (a.kind === "dimension" ? "{length}" : "")), detail: fill(a.detail || "") };
}

const inside = (t, from, to) => {
  if (from != null && t < from) return 0; if (to != null && t > to) return 0;
  const a = from == null ? 1 : (t - from) / FADE_S, b = to == null ? 1 : (to - t) / FADE_S; return clamp(Math.min(a, b), 0, 1);
};
/**
 * How strongly an annotation shows, 0 to 1. now: { view, video, video_t, clip, clip_t, intro, editing }: what is being
 * looked at or rendered. An annotation without `when` always shows, but not in the site intro (from space every label
 * would sit on one spot). With `when` it shows in that view, video or clip only; while the person edits it is drawn faint.
 */
export function strength(a, now = {}) {
  if (a.visible === false) return 0; const w = a.when; if (!w) return now.intro ? 0 : 1;
  let s = 0;
  if (w.view && now.view && same(w.view, now.view)) s = 1;
  if (w.video && now.video && same(w.video, now.video)) s = Math.max(s, inside(now.video_t || 0, w.from, w.to));
  if (w.clip && now.clip && same(w.clip, now.clip)) s = Math.max(s, inside(now.clip_t || 0, w.from, w.to));
  return s || (now.editing ? 0.4 : 0);
}

// ---------------------------------------------------------------- projection. cam: { position, right, up, forward (unit vectors in the model frame), fov (vertical, degrees), aspect }
/** A camera from where it stands and what it looks at. */
export function cameraFrom({ position, target, fov = 50 }, aspect) {
  const d = sub(target, position), l = Math.hypot(...d) || 1, f = d.map((v) => v / l); let r = [f[1], -f[0], 0]; const n = Math.hypot(...r);
  r = n < 1e-6 ? [1, 0, 0] : r.map((v) => v / n); const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return { position, right: r, up: u, forward: f, fov, aspect };
}
const toCam = (cam, p) => { const d = sub(p, cam.position); return [dot(d, cam.right), dot(d, cam.up), dot(d, cam.forward)]; };
const toPixel = (cam, c, W, H) => { const k = H / 2 / Math.tan((cam.fov * Math.PI) / 360); return [W / 2 + (c[0] / c[2]) * k, H / 2 - (c[1] / c[2]) * k]; };
/** Where a point is in the picture, in pixels, or null when it is behind the camera. */
export function project(cam, p, W, H) { const c = toCam(cam, p); return c[2] > NEAR ? toPixel(cam, c, W, H) : null; }
/** A line of points in the picture, cut where it passes behind the camera: a list of pieces. closed: one ring (a filled area). */
export function projectLine(cam, points, W, H, closed = false) {
  const P = points.map((p) => toCam(cam, p)), cross = (a, b) => mix(a, b, (NEAR * 1.01 - a[2]) / (b[2] - a[2]));
  if (closed) { const out = []; P.forEach((a, i) => { const b = P[(i + 1) % P.length], ia = a[2] > NEAR, ib = b[2] > NEAR; if (ia) out.push(a); if (ia !== ib) out.push(cross(a, b)); }); return out.length >= 3 ? [out.map((c) => toPixel(cam, c, W, H))] : []; }
  const pieces = []; let piece = [];
  for (let i = 0; i + 1 < P.length; i++) { const a = P[i], b = P[i + 1], ia = a[2] > NEAR, ib = b[2] > NEAR; if (!ia && !ib) continue;
    if (!piece.length) piece.push(ia ? a : cross(a, b)); piece.push(ib ? b : cross(a, b)); if (!ib) { pieces.push(piece); piece = []; } }
  if (piece.length) pieces.push(piece); return pieces.map((l) => l.map((c) => toPixel(cam, c, W, H)));
}

// ---------------------------------------------------------------- words on the picture
function wrap(g, text, width) {
  const lines = [];
  for (const part of String(text).split(/\n/)) { let line = "";
    for (const word of part.split(/\s+/).filter(Boolean)) { const next = line ? `${line} ${word}` : word; if (line && g.measureText(next).width > width) { lines.push(line); line = word; } else line = next; }
    lines.push(line); }
  return lines;
}
/** The box of a label's words: { w, h, lines: [{ text, y, font, dim }] }. u: pixels per unit (1 at 1080p). */
function block(g, { text, detail }, u, { big = 21, small = 15, width = 330 } = {}) {
  const pad = 11 * u, lines = []; let w = 0, y = pad;
  const add = (s, px, weight, dim) => { if (!s) return; const font = `${weight} ${px * u}px ${FONT}`; g.font = font; for (const l of wrap(g, s, width * u)) { w = Math.max(w, g.measureText(l).width); lines.push({ text: l, y: y + px * u * 0.62, font, dim }); y += px * u * 1.28; } };
  add(text, big, 650, false); if (text && detail) y += 2 * u; add(detail, small, 450, true);
  return { w: w + pad * 2, h: y + pad * 0.75, pad, lines };
}
function rounded(g, x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
const luminance = (hex) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
const alphaOf = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`; };
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** The places a label tries around its point, nearest first: up and to the right, up and to the left, then lower and further out. */
const SPOTS = []; for (const reach of [1, 1.8, 2.8, 4]) for (const [x, y] of [[1, -1], [-1, -1], [1, 0.9], [-1, 0.9], [0.2, -1.6], [0.2, 1.5]]) SPOTS.push([x * reach, y * reach]);
/** A box with its corner nearest the point put (dx, dy) pixels away from it. */
const boxAt = (p, dx, dy, b) => ({ x: p[0] + dx - (dx < 0 ? b.w : 0), y: p[1] + dy - b.h / 2, w: b.w, h: b.h });

/**
 * Draw the annotations over a picture. g: a 2D context of W x H pixels that already holds the picture (or is clear, over
 * the view). Options:
 *   now        what is being looked at or rendered (strength)
 *   scale      1: sizes for this picture; the view passes more, so words stay readable in a small window
 *   section    { min, max }: points outside the section box are left out with the parts they point at
 *   hidden     (a) => true when the model stands in front of its point (for behind: fade, hide)
 *   selected   the name of the one being edited
 *   memory     a Map kept from frame to frame of one video, so labels move to a new place smoothly instead of jumping; dt: seconds since the last frame
 *   avoid      boxes that are taken already (the bars over the view)
 * Returns what was drawn: [{ name, kind, box: { x, y, w, h } | null, anchor: [x, y] | null, strength }].
 */
export function drawAnnotations(g, W, H, cam, list, { now = {}, scale = 1, section = null, hidden = null, selected = null, memory = null, dt = 0, avoid = [] } = {}) {
  const U = Math.sqrt((W * H) / (1920 * 1080)) * scale, drawn = [], taken = [...avoid]; g.save(); g.textBaseline = "middle"; g.lineJoin = g.lineCap = "round";
  const cut = (p) => section && p.some((v, i) => v < section.min[i] - 1 || v > section.max[i] + 1);
  const words = (b, x, y, ink, dim) => { for (const l of b.lines) { g.font = l.font; g.fillStyle = l.dim ? dim : ink; g.fillText(l.text, x + b.pad, y + l.y); } };
  const chip = (box, b, color, u, on) => { rounded(g, box.x, box.y, box.w, box.h, 7 * u); g.shadowColor = "rgba(0,0,0,.35)"; g.shadowBlur = 10 * u; g.fillStyle = "rgba(17,22,30,.9)"; g.fill(); g.shadowBlur = 0; g.shadowColor = "transparent";
    g.save(); g.clip(); g.fillStyle = color; g.fillRect(box.x, box.y, 4 * u, box.h); g.restore(); if (on) { g.strokeStyle = "#ffffff"; g.lineWidth = 2 * u; rounded(g, box.x, box.y, box.w, box.h, 7 * u); g.stroke(); } words(b, box.x, box.y, "#ffffff", "rgba(222,229,238,.86)"); };
  const stroke = (pieces, color, width) => { for (const [c, w] of [["rgba(10,14,20,.6)", width + 2.5 * U], [color, width]]) { g.strokeStyle = c; g.lineWidth = w; for (const l of pieces) { g.beginPath(); l.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke(); } } };
  // what each one shows, and where its point is
  const rows = [];
  for (const a of list) {
    let s = strength(a, now); if (s <= 0) continue; if (a.points.length && a.points.every(cut)) continue;
    if (a.behind !== "show" && hidden && a.points.length) { const want = hidden(a) ? (a.behind === "hide" ? 0 : 0.25) : 1; const m = memory?.get(a.name); const seen = m?.seen == null || !dt ? want : m.seen + (want - m.seen) * (1 - Math.exp(-dt * 8)); if (memory) memory.set(a.name, { ...(m || {}), seen }); s *= seen; if (s < 0.02) continue; }
    rows.push({ a, s, u: U * SIZES[a.size], words: wordsOf(a) });
  }
  // first the lines and areas, under every label
  for (const r of rows) { const { a, s, u } = r; g.globalAlpha = s;
    if (a.kind === "area") { const [ring] = projectLine(cam, a.points, W, H, true); if (!ring) continue; g.beginPath(); ring.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath(); g.fillStyle = alphaOf(a.color, 0.3); g.fill(); stroke([[...ring, ring[0]]], a.color, 2.5 * u);
      r.point = project(cam, a.points.reduce((t, p) => t.map((v, i) => v + p[i] / a.points.length), [0, 0, 0]), W, H); }
    else if (a.kind === "route") { const pieces = projectLine(cam, a.points, W, H); stroke(pieces, a.color, 5 * u); const last = pieces.at(-1), end = project(cam, a.points.at(-1), W, H);
      if (end && last?.length > 1) { let q = last.at(-2); for (let i = last.length - 2; i >= 0 && Math.hypot(end[0] - q[0], end[1] - q[1]) < 8 * u; i--) q = last[i]; const t = Math.atan2(end[1] - q[1], end[0] - q[0]), h = 17 * u; g.fillStyle = a.color; g.beginPath(); g.moveTo(end[0] + Math.cos(t) * h * 0.6, end[1] + Math.sin(t) * h * 0.6); for (const d of [2.5, -2.5]) g.lineTo(end[0] + Math.cos(t + d) * h, end[1] + Math.sin(t + d) * h); g.closePath(); g.fill(); }
      r.point = project(cam, a.points[0], W, H); }
    else if (a.kind === "dimension") { const ends = dimensionLine(a), pieces = projectLine(cam, ends, W, H); if (a.measure === "horizontal") stroke(projectLine(cam, [ends[1], a.points[1]], W, H), a.color, 1.2 * u); if (a.measure === "vertical") stroke(projectLine(cam, [ends[0], a.points[0]], W, H), a.color, 1.2 * u); stroke(pieces, a.color, 2.5 * u);
      const line = pieces[0]; if (line) { const [p, q] = [line[0], line.at(-1)], t = Math.atan2(q[1] - p[1], q[0] - p[0]) + Math.PI / 2, k = 8 * u; for (const e of [p, q]) stroke([[[e[0] - Math.cos(t) * k, e[1] - Math.sin(t) * k], [e[0] + Math.cos(t) * k, e[1] + Math.sin(t) * k]]], a.color, 2.5 * u); r.point = mix(p, q, 0.5); r.centred = true; } }
    else if (a.kind !== "title") r.point = project(cam, a.points[0], W, H);
  }
  // titles keep their place on the picture; then labels put by hand; then the others find a free place
  const spot = (p) => p && p[0] > -W * 0.05 && p[0] < W * 1.05 && p[1] > -H * 0.05 && p[1] < H * 1.05;
  for (const r of rows.filter((x) => x.a.kind === "title")) { const { a, s, u } = r; g.globalAlpha = s; const mid = a.place === "centre", b = block(g, r.words, u, mid ? { big: 64, small: 28, width: 1300 } : { big: 38, small: 21, width: 820 }), m = 54 * U;
    let y = a.place.startsWith("top") ? m : mid ? (H - b.h) / 2 : H - m - b.h; const x = a.place.endsWith("left") ? m : a.place.endsWith("right") ? W - m - b.w : (W - b.w) / 2; const box = { x: clamp(x, 0, Math.max(0, W - b.w)), y, w: b.w, h: b.h };
    for (let k = 0; k < 6; k++) { const hit = taken.find((t) => overlap(t, box)); if (!hit) break; box.y = a.place.startsWith("top") || mid ? hit.y + hit.h + 10 * U : hit.y - box.h - 10 * U; } // two titles in one place stand one above the other
    chip(box, b, a.color, u, a.name === selected); taken.push(box); drawn.push({ name: a.name, kind: a.kind, box, anchor: null, strength: s }); }
  const later = []; const labels = rows.filter((x) => x.a.kind !== "title" && spot(x.point)).sort((x, y) => (y.a.offset ? 1 : 0) - (x.a.offset ? 1 : 0));
  for (const r of labels) { const { a, u } = r; const pin = a.kind === "pin" ? 17 * u : 0; if (pin) taken.push({ x: r.point[0] - pin, y: r.point[1] - pin, w: pin * 2, h: pin * 2 }); }
  for (const r of labels) { const { a, u, point: p } = r; const b = r.words.text || r.words.detail ? block(g, r.words, u) : null; r.b = b; if (!b) { later.push(r); continue; }
    if (a.offset) { const box = { x: p[0] + a.offset[0] * H - b.w / 2, y: p[1] + a.offset[1] * H - b.h / 2, w: b.w, h: b.h }; r.box = box; taken.push(box); later.push(r); continue; }
    if (r.centred) { const box = { x: p[0] - b.w / 2, y: p[1] - b.h / 2, w: b.w, h: b.h }; if (!taken.some((t) => overlap(t, box))) { r.box = box; taken.push(box); later.push(r); continue; } }
    const reach = 44 * u + (a.kind === "pin" ? 8 * u : 0), m = memory?.get(a.name); let best = null;
    SPOTS.forEach(([x, y], i) => { const box = boxAt(p, x * reach, y * reach, b); let cost = i * 0.04 * b.w * b.h; for (const t of taken) cost += overlap(t, box) * 3; const out = b.w * b.h - overlap(box, { x: 0, y: 0, w: W, h: H }); cost += out * 4; if (m?.i === i) cost -= 0.35 * b.w * b.h; if (!best || cost < best.cost) best = { cost, i, d: [x * reach, y * reach], box }; });
    let box = best.box; if (memory) { const was = m?.rel, want = [box.x - p[0], box.y - p[1]], k = was && dt ? 1 - Math.exp(-dt * 6) : 1, rel = was ? mix(was, want, k) : want; memory.set(a.name, { ...(memory.get(a.name) || {}), i: best.i, rel }); box = { ...box, x: p[0] + rel[0], y: p[1] + rel[1] }; }
    r.box = box; taken.push(box); later.push(r); }
  for (const r of later) if (r.box && !(r.centred && r.point[0] > r.box.x && r.point[0] < r.box.x + r.box.w && r.point[1] > r.box.y && r.point[1] < r.box.y + r.box.h)) { const { a, s, u, point: p, box } = r; g.globalAlpha = s; const e = [clamp(p[0], box.x, box.x + box.w), clamp(p[1], box.y, box.y + box.h)]; stroke([[p, e]], a.color, 2 * u); }
  for (const r of later) { const { a, s, u, point: p, box, b } = r; g.globalAlpha = s; const on = a.name === selected;
    if (a.kind === "pin") { g.beginPath(); g.arc(p[0], p[1], 17 * u, 0, 7); g.fillStyle = a.color; g.fill(); g.lineWidth = 2.5 * u; g.strokeStyle = on ? "#ffffff" : "rgba(10,14,20,.75)"; g.stroke(); g.font = `700 ${18 * u}px ${FONT}`; g.fillStyle = luminance(a.color) > 0.5 ? "#141a22" : "#ffffff"; g.textAlign = "center"; g.fillText(String(a.number ?? "•"), p[0], p[1] + u); g.textAlign = "left"; }
    else if (a.kind === "label") { g.beginPath(); g.arc(p[0], p[1], 5 * u, 0, 7); g.fillStyle = a.color; g.fill(); g.lineWidth = 2 * u; g.strokeStyle = "rgba(10,14,20,.75)"; g.stroke(); }
    if (box) chip(box, b, a.color, u, on); drawn.push({ name: a.name, kind: a.kind, box: box || null, anchor: p, strength: s }); }
  g.restore(); return drawn;
}

/** What to tell the person about how the annotations came out in a picture: [{ name, problem }]. */
export function layoutProblems(drawn, W, H) {
  const out = []; drawn.forEach((d, i) => { if (!d.box) return; const area = d.box.w * d.box.h; if (area - overlap(d.box, { x: 0, y: 0, w: W, h: H }) > area * 0.05) out.push({ name: d.name, problem: "runs outside the picture" });
    for (const e of drawn.slice(i + 1)) if (e.box && overlap(d.box, e.box) > Math.min(area, e.box.w * e.box.h) * 0.08) out.push({ name: d.name, problem: `lies over "${e.name}"` }); });
  return out;
}

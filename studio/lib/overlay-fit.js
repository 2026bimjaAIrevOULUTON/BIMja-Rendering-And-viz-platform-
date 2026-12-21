// Reference pictures on the site (a site plan, an aerial photo, a page of a PDF saved as a picture): the maths that
// lays a picture over the model from control points. A control point is one place known in the picture (pixels from
// its top left corner) and in the model (x, y in metres). Three or more give the picture's shift, turn and one scale
// (a similarity: the picture is never sheared or stretched); what is left over at each point is reported, and points
// marked "check" are left out of the fit and only measured, as an independent check.
//
// Only the picture is placed. The model, its geometry and its shared coordinates are never moved or scaled.
// A picture placed this way is a visual reference, not a survey. Plain data, no three.js: also used by Node and the tests.
// MIT licence, see LICENSE.

const r3 = (v) => Number(Number(v).toFixed(3)), r6 = (v) => Number(Number(v).toFixed(6));
const pair = (v, what) => { if (!Array.isArray(v) || v.length < 2 || !v.slice(0, 2).every((n) => typeof n === "number" && Number.isFinite(n))) throw new Error(`${what} must be two numbers`); return [v[0], v[1]]; };

/** A placement as kept with the project: { scale (metres a pixel), rotation (degrees, anticlockwise seen from above), origin ([x, y] of the picture's top left corner) }. */
export function checkPlacement(t) {
  if (!t || typeof t !== "object") throw new Error("a placement has scale, rotation and origin"); const scale = Number(t.scale), rotation = Number(t.rotation) || 0, origin = pair(t.origin, "origin");
  if (!(scale > 1e-9 && scale < 1e6)) throw new Error("scale must be metres a pixel, above 0"); return { scale: Number(scale.toPrecision(10)), rotation: r6(((rotation % 360) + 540) % 360 - 180), origin: origin.map(r3) };
}
/** Where a pixel of the picture lies in the model: [x, y] in metres. */
export function pixelToModel(t, p) { const a = (t.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), u = p[0], v = -p[1]; /* pixels count down, the model's y counts up */ return [t.origin[0] + t.scale * (c * u - s * v), t.origin[1] + t.scale * (s * u + c * v)]; }
/** The pixel of the picture that lies over a model point. */
export function modelToPixel(t, m) { const a = (t.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), dx = (m[0] - t.origin[0]) / t.scale, dy = (m[1] - t.origin[1]) / t.scale; return [c * dx + s * dy, -(-s * dx + c * dy)]; }
/** The picture's four corners in the model (top left, top right, bottom right, bottom left) and its middle. */
export function corners(t, width, height) { return { corners: [[0, 0], [width, 0], [width, height], [0, height]].map((p) => pixelToModel(t, p).map(r3)), centre: pixelToModel(t, [width / 2, height / 2]).map(r3), width_m: r3(width * t.scale), height_m: r3(height * t.scale) }; }

/** A picture not placed yet: flat over the model's footprint, north up, a little larger than the model. */
export function defaultPlacement(width, height, box) {
  const w = box ? box.max[0] - box.min[0] : 100, h = box ? box.max[1] - box.min[1] : 100, cx = box ? (box.min[0] + box.max[0]) / 2 : 0, cy = box ? (box.min[1] + box.max[1]) / 2 : 0;
  const scale = Math.max(Math.max(w, 1) / width, Math.max(h, 1) / height) * 1.2; return checkPlacement({ scale, rotation: 0, origin: [cx - (width * scale) / 2, cy + (height * scale) / 2] });
}
/** The same placement turned (degrees), scaled (a factor) or moved ([dx, dy] metres); turning and scaling keep the picture's middle where it is. */
export function adjustPlacement(t, width, height, { rotate = 0, scale_by = 1, move = [0, 0] } = {}) {
  const mid = pixelToModel(t, [width / 2, height / 2]), n = { scale: t.scale * scale_by, rotation: t.rotation + rotate, origin: [0, 0] }, off = pixelToModel({ ...n, origin: [0, 0] }, [width / 2, height / 2]);
  n.origin = [mid[0] - off[0] + move[0], mid[1] - off[1] + move[1]]; return checkPlacement(n);
}

function similarity(pts, mirrored = false) { // least squares: model = origin + scale * R(angle) * (u, -v); mirrored: the picture flipped left to right first
  const q = pts.map((p) => [mirrored ? -p.image[0] : p.image[0], -p.image[1]]), n = pts.length, cq = [0, 0], cm = [0, 0];
  for (let i = 0; i < n; i++) { cq[0] += q[i][0] / n; cq[1] += q[i][1] / n; cm[0] += pts[i].model[0] / n; cm[1] += pts[i].model[1] / n; }
  let a = 0, b = 0, d = 0; for (let i = 0; i < n; i++) { const x = q[i][0] - cq[0], y = q[i][1] - cq[1], mx = pts[i].model[0] - cm[0], my = pts[i].model[1] - cm[1]; a += x * mx + y * my; b += x * my - y * mx; d += x * x + y * y; }
  if (!(d > 1e-9)) throw new Error("the control points are all at one place in the picture"); const scale = Math.hypot(a, b) / d, ang = Math.atan2(b, a), c = Math.cos(ang), s = Math.sin(ang);
  const t = { scale, rotation: (ang * 180) / Math.PI, origin: [cm[0] - scale * (c * cq[0] - s * cq[1]), cm[1] - scale * (s * cq[0] + c * cq[1])] };
  let sum = 0; for (let i = 0; i < n; i++) { const x = t.origin[0] + scale * (c * q[i][0] - s * q[i][1]), y = t.origin[1] + scale * (s * q[i][0] + c * q[i][1]); sum += (x - pts[i].model[0]) ** 2 + (y - pts[i].model[1]) ** 2; }
  return { t, rms: Math.sqrt(sum / n) };
}

/**
 * Place a picture from control points.
 * points: [{ name?, image: [u, v] pixels from the top left, model: [x, y] metres, check?: true (measured only, not used) }]
 * width, height: the picture's size in pixels (when known: points outside it are refused).
 * Returns { placement, points: [{ name, image, model, placed: [x, y], off_m, check }], control: { count, rms_m, max_m },
 *   check: { count, rms_m, max_m } | null, span_m, quality: "good" | "fair" | "poor", warnings }.
 */
export function fitOverlay({ points, width = null, height = null } = {}) {
  if (!Array.isArray(points)) throw new Error("points: a list of control points, each with image [u, v] in pixels and model [x, y] in metres");
  const all = points.map((p, i) => { if (!p || typeof p !== "object") throw new Error(`point ${i + 1} must be an object`); const name = String(p.name || `point ${i + 1}`).slice(0, 80), image = pair(p.image, `${name}: image`), model = pair(p.model, `${name}: model`);
    if (width && height && (image[0] < 0 || image[1] < 0 || image[0] > width || image[1] > height)) throw new Error(`${name}: image [${image}] is outside the picture (${width} by ${height} pixels)`); return { name, image, model, check: p.check === true }; });
  const used = all.filter((p) => !p.check); if (used.length < 3) throw new Error(`three control points or more are needed to place a picture (${used.length} given${all.length > used.length ? `, besides ${all.length - used.length} check point${all.length - used.length === 1 ? "" : "s"}` : ""}): a place known in the picture and in the model each`);
  const warnings = [], fit = similarity(used), t = checkPlacement(fit.t);
  // points on one line (or nearly) fix the turn and the scale only along that line
  { const n = used.length; let cx = 0, cy = 0; for (const p of used) { cx += p.image[0] / n; cy += p.image[1] / n; } let xx = 0, yy = 0, xy = 0; for (const p of used) { const x = p.image[0] - cx, y = p.image[1] - cy; xx += x * x; yy += y * y; xy += x * y; }
    const tr = xx + yy, det = xx * yy - xy * xy, small = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det)), large = tr - small; if (large > 0 && small / large < 0.0025) warnings.push("the control points lie nearly on one line in the picture: add one well away from that line, or the fit is weak across it"); }
  for (let i = 0; i < used.length; i++) for (let j = i + 1; j < used.length; j++) if (Math.hypot(used[i].image[0] - used[j].image[0], used[i].image[1] - used[j].image[1]) < 2) warnings.push(`${used[i].name} and ${used[j].name} are at the same place in the picture`);
  const out = all.map((p) => { const placed = pixelToModel(t, p.image); return { name: p.name, image: p.image.map(r3), model: p.model.map(r3), placed: placed.map(r3), off_m: r3(Math.hypot(placed[0] - p.model[0], placed[1] - p.model[1])), ...(p.check ? { check: true } : {}) }; });
  const stat = (list) => (list.length ? { count: list.length, rms_m: r3(Math.sqrt(list.reduce((s, p) => s + p.off_m ** 2, 0) / list.length)), max_m: r3(Math.max(...list.map((p) => p.off_m))) } : null);
  const control = stat(out.filter((p) => !p.check)), check = stat(out.filter((p) => p.check)); let span = 0; for (const a of used) for (const b of used) span = Math.max(span, Math.hypot(a.model[0] - b.model[0], a.model[1] - b.model[1]));
  const worst = Math.max(control.max_m, check ? check.max_m : 0), quality = worst <= Math.max(0.5, span * 0.005) ? "good" : worst <= Math.max(2, span * 0.02) ? "fair" : "poor";
  try { const flip = similarity(used, true); if (flip.rms < fit.rms * 0.2 && fit.rms > Math.max(0.5, span * 0.02)) warnings.push("the points fit far better with the picture mirrored: the picture may be flipped, or two points were swapped"); } catch { /* cannot be: the plain fit passed */ }
  if (quality === "poor") { const bad = [...out].sort((a, b) => b.off_m - a.off_m)[0]; warnings.push(`the points do not agree: ${bad.name} is ${bad.off_m} m off (the points span ${r3(span)} m). A wrong point, a picture that is not drawn to one scale (a perspective photo), or model units that are not metres`); }
  if (used.length === 3 && !check) warnings.push("three points always fit closely: add a fourth as a check point (check: true) to see how well the picture really fits");
  if (check && check.max_m > Math.max(1, control.max_m * 4, span * 0.01)) warnings.push(`the check points are further off (${check.max_m} m) than the control points (${control.max_m} m): the fit may hold only near the control points`);
  warnings.push("a picture placed from points is a visual reference, not a survey: do not read coordinates or distances for engineering from it");
  return { placement: t, points: out, control, check, span_m: r3(span), quality, warnings };
}

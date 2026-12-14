// Line and point geometry from Navisworks (issue #10): grid lines, set-out lines, centrelines, survey points, 2D details
// placed in the model, and line-only MEP or reference items. They have no surface, so anything that only draws surfaces
// (IFC triangulated face sets, so Fragments; mesh renderers) would show nothing. This turns them into thin geometry that
// still looks like a line or a dot: a square rod along each segment and a small octahedron at each point.
// Scene parts carry linework as { verts, faces: [], edges: [[a, b], ...] } or { verts, faces: [], points: [i, ...] }.

export const LINE_RADIUS_M = 0.01;  // half-width of a rod: 2 cm wide, visible at building scale, thin next to a wall
export const POINT_RADIUS_M = 0.025; // a 5 cm dot

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a); return l > 0 ? a.map((v) => v / l) : null; };

/**
 * Linework -> closed triangle mesh { verts, faces, rods, dots }. Zero-length segments and out-of-range indices are skipped
 * (and not counted); everything else becomes exactly one rod (8 vertices, 12 triangles) or one dot (6 vertices, 8 triangles).
 */
export function lineworkMesh(verts, edges = [], points = [], { lineRadius = LINE_RADIUS_M, pointRadius = POINT_RADIUS_M } = {}) {
  const V = [], F = []; let rods = 0, dots = 0; const ok = (i) => Number.isInteger(i) && i >= 0 && i < verts.length;
  for (const [i, j] of edges) {
    if (!ok(i) || !ok(j)) continue; const a = verts[i], b = verts[j]; const d = norm(sub(b, a)); if (!d) continue;
    // Two directions across the segment: any vector not parallel to it, then square it up.
    const u = norm(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), w = cross(d, u);
    const o = V.length; const corner = (p, su, sw) => V.push([0, 1, 2].map((k) => p[k] + (u[k] * su + w[k] * sw) * lineRadius));
    for (const p of [a, b]) { corner(p, 1, 1); corner(p, -1, 1); corner(p, -1, -1); corner(p, 1, -1); }
    for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; F.push([o + k, o + n, o + 4 + n], [o + k, o + 4 + n, o + 4 + k]); }
    F.push([o, o + 2, o + 1], [o, o + 3, o + 2], [o + 4, o + 5, o + 6], [o + 4, o + 6, o + 7]); rods++;
  }
  for (const i of points) {
    if (!ok(i)) continue; const c = verts[i], r = pointRadius, o = V.length;
    V.push([c[0] + r, c[1], c[2]], [c[0] - r, c[1], c[2]], [c[0], c[1] + r, c[2]], [c[0], c[1] - r, c[2]], [c[0], c[1], c[2] + r], [c[0], c[1], c[2] - r]);
    for (const [x, y] of [[0, 2], [2, 1], [1, 3], [3, 0]]) F.push([o + x, o + y, o + 4], [o + y, o + x, o + 5]); dots++;
  }
  return { verts: V, faces: F, rods, dots };
}

/** True when a scene part holds linework (edges or points) rather than, or as well as, faces. */
export const hasLinework = (p) => (p.edges?.length || 0) + (p.points?.length || 0) > 0;

/** A part's surfaces plus its linework as rods and dots: what a surface-only consumer should draw. */
export function surfaceOf(p, opts) {
  if (!hasLinework(p)) return p;
  const lw = lineworkMesh(p.verts, p.edges || [], p.points || [], opts); const o = p.verts.length;
  return { ...p, verts: [...p.verts, ...lw.verts], faces: [...(p.faces || []), ...lw.faces.map((f) => f.map((i) => i + o))], edges: undefined, points: undefined };
}

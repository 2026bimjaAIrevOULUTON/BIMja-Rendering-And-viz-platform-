// Instances and level of detail for heavy scenes.
//
// A scene part may hold `prototypes`: { id: { verts, faces } }, meshes stored once. An element's part then reads
// { material, proto: id, matrix: [12 numbers] } instead of verts and faces: the prototype placed by a row-major 3x4
// matrix (rotation | translation) in the scene frame (metres, z up). The Navisworks add-in writes repeated items
// (racks, cooling units, generators) that way (navisworks/src/Core/Simplifier.cs), and the Blender worker renders them
// as instances, so a rack used 4,000 times costs its triangles once.
//
// Level of detail: far from every camera, fine detail is smaller than a pixel. lodPart merges corners closer than the
// size of a few pixels at that distance (vertex clustering), in steps of doubling cell size, so the same prototype at
// the same distance reuses one lighter copy.

/** Apply a 3x4 row-major matrix to a point. */
export const apply34 = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[3], m[4] * v[0] + m[5] * v[1] + m[6] * v[2] + m[7], m[8] * v[0] + m[9] * v[1] + m[10] * v[2] + m[11]];

/**
 * A glTF node's world matrix (column-major 4x4, y up) as a scene-frame matrix (3x4 row-major, z up) for prototype
 * vertices already converted to the scene frame: S = C^T G C, with C the scene-to-glTF map (x, y, z) -> (x, z, -y).
 */
export function gltfToScene(g) {
  const G = (r, c) => g[c * 4 + r]; // glTF element at row r, column c
  // C: scene -> glTF. Rows of C: [1,0,0], [0,0,1], [0,-1,0]. S = C^T G C.
  const C = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]; const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { let s = 0; for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) s += C[a][i] * G(a, b) * C[b][j]; S[i][j] = s; }
  const t = [G(0, 3), G(1, 3), G(2, 3)]; const ts = [t[0], -t[2], t[1]];
  const r = (n) => Math.round(n * 1e6) / 1e6;
  return [r(S[0][0]), r(S[0][1]), r(S[0][2]), r(ts[0]), r(S[1][0]), r(S[1][1]), r(S[1][2]), r(ts[1]), r(S[2][0]), r(S[2][1]), r(S[2][2]), r(ts[2])];
}

const boxCache = new WeakMap();
/** Box of a prototype in its own frame. */
export function protoBox(proto) {
  let b = boxCache.get(proto); if (b) return b;
  b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const v of proto.verts) for (let i = 0; i < 3; i++) { if (v[i] < b[i]) b[i] = v[i]; if (v[i] > b[i + 3]) b[i + 3] = v[i]; }
  boxCache.set(proto, b); return b;
}
/** World box of a part: its verts, or its prototype's box corners placed by its matrix. */
export function partBox(p, protos) {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const add = (v) => { for (let i = 0; i < 3; i++) { if (v[i] < b[i]) b[i] = v[i]; if (v[i] > b[i + 3]) b[i + 3] = v[i]; } };
  if (p.proto == null) { for (const v of p.verts || []) add(v); return b; }
  const pr = protos?.[p.proto]; if (!pr) return b; const q = protoBox(pr);
  for (let k = 0; k < 8; k++) add(apply34(p.matrix, [k & 1 ? q[3] : q[0], k & 2 ? q[4] : q[1], k & 4 ? q[5] : q[2]]));
  return b;
}
/** Triangles a part places. */
export const partFaces = (p, protos) => (p.proto == null ? p.faces.length : protos?.[p.proto]?.faces.length || 0);
/** A prototype part as plain verts and faces (for cutting by a section box, or a consumer that knows no instances). */
export function expandPart(p, protos) {
  if (p.proto == null) return p; const pr = protos?.[p.proto]; const { proto, matrix, ...rest } = p;
  if (!pr) return { ...rest, verts: [], faces: [] };
  const r4 = (n) => Math.round(n * 1e4) / 1e4;
  return { ...rest, verts: pr.verts.map((v) => apply34(matrix, v).map(r4)), faces: pr.faces };
}

/** Vertex clustering: corners in the same cell of size `cell` become one, at their average; degenerate and repeated triangles go. */
export function clusterMesh(verts, faces, cell) {
  const map = new Map(), sum = [], cnt = [], remap = new Int32Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i]; const k = `${Math.floor(v[0] / cell)},${Math.floor(v[1] / cell)},${Math.floor(v[2] / cell)}`;
    let j = map.get(k); if (j === undefined) { j = cnt.length; map.set(k, j); sum.push(0, 0, 0); cnt.push(0); }
    sum[j * 3] += v[0]; sum[j * 3 + 1] += v[1]; sum[j * 3 + 2] += v[2]; cnt[j]++; remap[i] = j;
  }
  const r4 = (n) => Math.round(n * 1e4) / 1e4;
  const out = cnt.map((c, j) => [r4(sum[j * 3] / c), r4(sum[j * 3 + 1] / c), r4(sum[j * 3 + 2] / c)]);
  const seen = new Set(), F = [];
  for (const f of faces) for (let k = 1; k + 1 < f.length; k++) {
    const a = remap[f[0]], b = remap[f[k]], c = remap[f[k + 1]]; if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(","); if (seen.has(key)) continue; seen.add(key); F.push([a, b, c]);
  }
  // drop vertices no face uses
  const used = new Int32Array(out.length).fill(-1), V = [];
  for (const f of F) for (let k = 0; k < 3; k++) { if (used[f[k]] < 0) { used[f[k]] = V.length; V.push(out[f[k]]); } f[k] = used[f[k]]; }
  return { verts: V, faces: F };
}

/** Distance from a point to a box (0 inside). */
const boxDist = (b, p) => Math.hypot(Math.max(b[0] - p[0], 0, p[0] - b[3]), Math.max(b[1] - p[1], 0, p[1] - b[4]), Math.max(b[2] - p[2], 0, p[2] - b[5]));

/**
 * Level of detail for one scene part, in place. cameras: points the scene is seen from (viewpoints, points along the
 * walkthroughs). tolerance: radians one merged cell may span as seen from the nearest camera (default about 3 pixels
 * of a 1920 pixel wide, 60 degree view). base: the smallest cell worth merging at (metres). Returns counts.
 */
export function lodScene(scene, cameras, { tolerance = 0.0015, base = 0.01, maxLevel = 10 } = {}) {
  const stats = { parts: 0, lightened: 0, removed: 0, triangles_before: 0, triangles_after: 0 };
  if (!cameras?.length) return stats;
  const protos = scene.prototypes || (scene.prototypes = {});
  const level = (b) => { let d = Infinity; for (const c of cameras) { const x = boxDist(b, c); if (x < d) d = x; } const cell = d * tolerance; if (!(cell >= base)) return 0; return Math.min(maxLevel, Math.floor(Math.log2(cell / base)) + 1); };
  const keep = [];
  for (const e of scene.elements) {
    const parts = [];
    for (const p of e.parts) {
      stats.parts++; const before = partFaces(p, protos); stats.triangles_before += before;
      const b = partBox(p, protos); const k = b[0] <= b[3] ? level(b) : 0;
      if (!k) { parts.push(p); stats.triangles_after += before; continue; }
      const cell = base * 2 ** (k - 1);
      if (p.proto != null) {
        const id = `${p.proto}@${k}`;
        if (!protos[id]) { const pr = protos[p.proto]; protos[id] = clusterMesh(pr.verts, pr.faces, cell); }
        if (!protos[id].faces.length) { stats.removed++; continue; }
        parts.push({ ...p, proto: id }); stats.triangles_after += protos[id].faces.length; if (protos[id].faces.length < before) stats.lightened++;
      } else {
        const m = clusterMesh(p.verts, p.faces, cell);
        if (!m.faces.length) { stats.removed++; continue; }
        parts.push({ ...p, ...m }); stats.triangles_after += m.faces.length; if (m.faces.length < before) stats.lightened++;
      }
    }
    if (parts.length) { e.parts = parts; keep.push(e); }
  }
  scene.elements = keep;
  // prototypes nothing refers to any more
  const used = new Set(); for (const e of keep) for (const p of e.parts) if (p.proto != null) used.add(p.proto);
  for (const id of Object.keys(protos)) if (!used.has(id)) delete protos[id];
  return stats;
}

/** Camera points for level of detail: viewpoint positions and points every `step` metres along each walkthrough's keys. */
export function cameraPoints(viewpoints = [], paths = [], step = 5) {
  const pts = []; for (const v of viewpoints) if (v?.pos) pts.push(v.pos);
  for (const p of paths) { const k = (p?.keys || []).map((q) => q.pos).filter(Boolean);
    for (let i = 0; i < k.length; i++) { pts.push(k[i]); if (i + 1 < k.length) { const n = Math.min(200, Math.ceil(Math.hypot(k[i + 1][0] - k[i][0], k[i + 1][1] - k[i][1], k[i + 1][2] - k[i][2]) / step));
      for (let s = 1; s < n; s++) pts.push([0, 1, 2].map((c) => k[i][c] + (k[i + 1][c] - k[i][c]) * s / n)); } } }
  return pts;
}

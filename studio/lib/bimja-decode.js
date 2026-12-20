// .bimja decoding, shared by the browser (the rendering studio and its worker) and Node (src/bimja.js, the tests).
// No dependencies and no Node or DOM APIs: every function takes bytes (Uint8Array) and returns typed arrays, so the same
// code runs in a Web Worker and in `npm test`. The format is specified in docs/BIMJA-FORMAT.md; the writers are
// src/bimja.js (Node) and navisworks/src/Core/BimjaWriter.cs (the Navisworks add-in).
//
// A .bimja file: 16-byte header, chunks, the JSON manifest, a 16-byte trailer that says where the manifest is.
// Model frame everywhere: metres, +Z up, the manifest's origin_offset_m already removed.

export const MAGIC = [0x42, 0x49, 0x4d, 0x4a, 0x41, 0x00]; // "BIMJA\0"
export const TRAILER_MAGIC = [0x42, 0x4a, 0x41, 0x21]; // "BJA!"
export const HEADER_BYTES = 16, TRAILER_BYTES = 16, VERSION = 1, FORMAT = "bimja";
const fail = (m) => { throw Object.assign(new Error(`.bimja: ${m}`), { code: "bad_arg" }); };
const dv = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const pad4 = (n) => (n + 3) & ~3;

/** Check the 16-byte header; returns the format version. */
export function readHeader(b) {
  if (!b || b.length < HEADER_BYTES) fail("file too short");
  for (let i = 0; i < MAGIC.length; i++) if (b[i] !== MAGIC[i]) fail("not a .bimja file (the first bytes are not BIMJA)");
  const v = dv(b).getUint16(6, true); if (v !== VERSION) fail(`format version ${v} (this reader knows version ${VERSION})`);
  return v;
}

/** The last 16 bytes: { offset, length } of the manifest. */
export function readTrailer(b) {
  if (!b || b.length !== TRAILER_BYTES) fail("trailer must be 16 bytes");
  for (let i = 0; i < 4; i++) if (b[12 + i] !== TRAILER_MAGIC[i]) fail("file is cut short or not a .bimja file (no BJA! at the end)");
  const d = dv(b); const offset = d.getUint32(0, true) + d.getUint32(4, true) * 2 ** 32; const length = d.getUint32(8, true);
  return { offset, length };
}

/** Parse and check the manifest JSON. fileSize: the file's byte length, to check chunk ranges. */
export function parseManifest(b, fileSize = Infinity) {
  const m = JSON.parse(new TextDecoder().decode(b));
  if (m.format !== FORMAT) fail(`manifest format is ${m.format}, expected ${FORMAT}`);
  if (m.version !== VERSION) fail(`manifest version ${m.version}`);
  for (const k of ["chunks", "materials", "cells", "pages"]) if (!Array.isArray(m[k])) fail(`manifest.${k} must be a list`);
  const names = new Map();
  for (const c of m.chunks) { if (!(c.offset >= HEADER_BYTES) || !(c.length >= 0) || c.offset + c.length > fileSize) fail(`chunk ${c.name} lies outside the file`);
    if (c.codec !== "raw" && c.codec !== "gzip") fail(`chunk ${c.name}: codec ${c.codec}`); names.set(c.name, c); }
  m.chunkByName = names;
  return m;
}

/** A chunk's entry, or an error naming it. */
export const chunkOf = (m, name) => m.chunkByName?.get(name) || m.chunks.find((c) => c.name === name) || fail(`no chunk ${name}`);

// ------------------------------------------------------------------ geometry pages
/**
 * A page of prototypes (meshes stored once). Returns Map id -> { positions: Float32Array (x, y, z), indices: Uint32Array | Uint16Array }.
 * Positions are in the prototype's own frame; an instance's matrix places them in the model.
 */
export function decodePage(b) {
  const d = dv(b); const count = d.getUint32(0, true); let o = 4; const out = new Map();
  for (let k = 0; k < count; k++) {
    const id = d.getUint32(o, true), vc = d.getUint32(o + 4, true), ic = d.getUint32(o + 8, true), pe = d.getUint8(o + 12), ie = d.getUint8(o + 13);
    const org = [d.getFloat32(o + 16, true), d.getFloat32(o + 20, true), d.getFloat32(o + 24, true)], st = [d.getFloat32(o + 28, true), d.getFloat32(o + 32, true), d.getFloat32(o + 36, true)];
    o += 40; let positions;
    if (pe === 0) { positions = new Float32Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + vc * 12)); o += vc * 12; }
    else if (pe === 1) { const q = new Uint16Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + vc * 6)); positions = new Float32Array(vc * 3);
      for (let i = 0; i < vc * 3; i++) positions[i] = org[i % 3] + q[i] * st[i % 3]; o = pad4(o + vc * 6); }
    else fail(`prototype ${id}: position encoding ${pe}`);
    let indices; if (ie === 0) { indices = new Uint32Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + ic * 4)); o += ic * 4; }
    else if (ie === 1) { indices = new Uint16Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + ic * 2)); o = pad4(o + ic * 2); }
    else fail(`prototype ${id}: index encoding ${ie}`);
    if (o > b.length) fail(`page is cut short at prototype ${id}`);
    out.set(id, { positions, indices });
  }
  return out;
}

/** The page index (into manifest.pages) holding a prototype id: pages hold consecutive ids. */
export function pageOfProto(m, id) {
  let lo = 0, hi = m.pages.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1, p = m.pages[mid]; if (id < p.first) hi = mid - 1; else if (id >= p.first + p.count) lo = mid + 1; else return mid; }
  return fail(`prototype ${id} is in no page`);
}

// ------------------------------------------------------------------ cells (instances)
/** A cell's instances: { count, element: Uint32Array, proto: Uint32Array, material: Uint32Array, matrix: Float32Array (12 per instance, row-major 3x4) }. */
export function decodeCell(b) {
  const d = dv(b); const n = d.getUint32(0, true); const need = 4 + n * 12 + n * 48; if (b.length < need) fail("cell is cut short");
  const copy = (off, len, T) => new T(b.buffer.slice(b.byteOffset + off, b.byteOffset + off + len * T.BYTES_PER_ELEMENT));
  return { count: n, element: copy(4, n, Uint32Array), proto: copy(4 + n * 4, n, Uint32Array), material: copy(4 + n * 8, n, Uint32Array), matrix: copy(4 + n * 12, n * 12, Float32Array) };
}

// ------------------------------------------------------------------ overview (the whole model, always on screen)
/** The overview chunk: [{ cell, positions: Float32Array (model frame), colors: Uint8Array (RGBA), indices }]. */
export function decodeOverview(b) {
  const d = dv(b); const n = d.getUint32(0, true); let o = 4; const out = [];
  for (let k = 0; k < n; k++) {
    const cell = d.getUint32(o, true), vc = d.getUint32(o + 4, true), ic = d.getUint32(o + 8, true), flags = d.getUint32(o + 12, true);
    const org = [d.getFloat32(o + 16, true), d.getFloat32(o + 20, true), d.getFloat32(o + 24, true)], st = [d.getFloat32(o + 28, true), d.getFloat32(o + 32, true), d.getFloat32(o + 36, true)]; o += 40;
    const q = new Uint16Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + vc * 6)); o = pad4(o + vc * 6);
    const positions = new Float32Array(vc * 3); for (let i = 0; i < vc * 3; i++) positions[i] = org[i % 3] + q[i] * st[i % 3];
    const colors = new Uint8Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + vc * 4)); o += vc * 4;
    let indices; if (flags & 1) { indices = new Uint16Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + ic * 2)); o = pad4(o + ic * 2); }
    else { indices = new Uint32Array(b.buffer.slice(b.byteOffset + o, b.byteOffset + o + ic * 4)); o += ic * 4; }
    if (o > b.length) fail(`overview is cut short at cell ${cell}`);
    out.push({ cell, positions, colors, indices });
  }
  return out;
}

// ------------------------------------------------------------------ a cell, ready to draw
/**
 * Turn a decoded cell and its prototypes into draw batches, so a cell costs a few draw calls whatever it holds:
 *  - merged: every prototype used fewer than `repeat` times in the cell is placed and merged, one batch per material
 *    (positions in the model frame, normals, box-projected uvs at 1 m, and triElement: the element of each triangle for picking);
 *  - instanced: a prototype used `repeat` times or more stays one mesh drawn by instancing, one batch per prototype and material
 *    (matrices as column-major 4x4, the way three.js and WebGL take them; elements: the element of each instance).
 * materialOf(instanceIndex, materialIndex) may return another material index (the studio's material rules); hidden(element) leaves elements out.
 */
export function buildCellBatches(cell, protos, { repeat = 8, materialOf = null, hidden = null, maxMergedVertices = 4_000_000 } = {}) {
  const uses = new Map(); const keep = new Uint8Array(cell.count);
  for (let i = 0; i < cell.count; i++) { if (hidden && hidden(cell.element[i])) continue; if (!protos.get(cell.proto[i])) continue; keep[i] = 1; uses.set(cell.proto[i], (uses.get(cell.proto[i]) || 0) + 1); }
  const mat = (i) => (materialOf ? materialOf(i, cell.material[i]) : cell.material[i]);
  const merged = new Map(), inst = new Map();
  for (let i = 0; i < cell.count; i++) {
    if (!keep[i]) continue; const p = cell.proto[i], m = mat(i);
    if (uses.get(p) >= repeat) { const k = `${p}|${m}`; let g = inst.get(k); if (!g) inst.set(k, (g = { proto: p, material: m, list: [] })); g.list.push(i); }
    else { let g = merged.get(m); if (!g) merged.set(m, (g = { material: m, list: [], vertices: 0, indices: 0 })); const pr = protos.get(p); g.list.push(i); g.vertices += pr.positions.length / 3; g.indices += pr.indices.length; }
  }
  const out = { merged: [], instanced: [], triangles: 0, drawCalls: 0 };
  for (const g of merged.values()) {
    // split very large batches so one buffer stays a sensible size
    let start = 0;
    while (start < g.list.length) {
      let vc = 0, icount = 0, end = start;
      while (end < g.list.length) { const pr = protos.get(cell.proto[g.list[end]]); const v = pr.positions.length / 3; if (end > start && vc + v > maxMergedVertices) break; vc += v; icount += pr.indices.length; end++; }
      const positions = new Float32Array(vc * 3), normals = new Float32Array(vc * 3), uvs = new Float32Array(vc * 2), indices = vc > 65535 ? new Uint32Array(icount) : new Uint16Array(icount), triElement = new Uint32Array(icount / 3);
      let vo = 0, io = 0;
      for (let k = start; k < end; k++) {
        const i = g.list[k], pr = protos.get(cell.proto[i]), M = cell.matrix.subarray(i * 12, i * 12 + 12), P = pr.positions, n = P.length / 3;
        for (let v = 0; v < n; v++) { const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2], w = (vo + v) * 3;
          positions[w] = M[0] * x + M[1] * y + M[2] * z + M[3]; positions[w + 1] = M[4] * x + M[5] * y + M[6] * z + M[7]; positions[w + 2] = M[8] * x + M[9] * y + M[10] * z + M[11]; }
        const I = pr.indices; for (let t = 0; t < I.length; t++) indices[io + t] = I[t] + vo;
        triElement.fill(cell.element[i], io / 3, (io + I.length) / 3); vo += n; io += I.length;
      }
      faceNormalsAndUvs(positions, indices, normals, uvs);
      out.merged.push({ material: g.material, positions, normals, uvs, indices, triElement }); out.triangles += icount / 3; out.drawCalls++;
      start = end;
    }
  }
  for (const g of inst.values()) {
    const pr = protos.get(g.proto); const matrices = new Float32Array(g.list.length * 16), elements = new Uint32Array(g.list.length);
    g.list.forEach((i, k) => { const M = cell.matrix.subarray(i * 12, i * 12 + 12), o = k * 16; // row-major 3x4 -> column-major 4x4
      matrices[o] = M[0]; matrices[o + 1] = M[4]; matrices[o + 2] = M[8]; matrices[o + 3] = 0; matrices[o + 4] = M[1]; matrices[o + 5] = M[5]; matrices[o + 6] = M[9]; matrices[o + 7] = 0;
      matrices[o + 8] = M[2]; matrices[o + 9] = M[6]; matrices[o + 10] = M[10]; matrices[o + 11] = 0; matrices[o + 12] = M[3]; matrices[o + 13] = M[7]; matrices[o + 14] = M[11]; matrices[o + 15] = 1; elements[k] = cell.element[i]; });
    const n = pr.positions.length / 3; const normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2); const positions = pr.positions.slice(); const indices = pr.indices.slice();
    faceNormalsAndUvs(positions, indices, normals, uvs);
    out.instanced.push({ proto: g.proto, material: g.material, positions, normals, uvs, indices, matrices, elements }); out.triangles += (indices.length / 3) * g.list.length; out.drawCalls++;
  }
  return out;
}

/**
 * Vertex normals (area weighted) and box-projected uvs (metres, on the two axes across the dominant normal), so a texture
 * such as concrete, asphalt or grass lies at real scale on any element without uvs from the source.
 */
export function faceNormalsAndUvs(P, I, N, UV) {
  N.fill(0);
  for (let t = 0; t + 2 < I.length; t += 3) { const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; } }
  for (let v = 0; v < N.length; v += 3) { const l = Math.hypot(N[v], N[v + 1], N[v + 2]) || 1; N[v] /= l; N[v + 1] /= l; N[v + 2] /= l;
    const ax = Math.abs(N[v]), ay = Math.abs(N[v + 1]), az = Math.abs(N[v + 2]), u = (v / 3) * 2;
    if (az >= ax && az >= ay) { UV[u] = P[v]; UV[u + 1] = P[v + 1]; } else if (ax >= ay) { UV[u] = P[v + 1]; UV[u + 1] = P[v + 2]; } else { UV[u] = P[v]; UV[u + 1] = P[v + 2]; } }
}

// ------------------------------------------------------------------ helpers the studio and tools share
/** A viewpoint's camera: { position, target, up, fov } from either a target or a Navisworks rotation (quaternion [A, B, C, D], D scalar, turning a camera that looks down -Z with +Y up). */
export function viewpointCamera(vp, lookDistance = 20) {
  const pos = vp.position; let target = vp.target, up = vp.up || [0, 0, 1];
  if (!target && vp.rotation) { const [x, y, z, w] = vp.rotation; const n = Math.hypot(x, y, z, w) || 1; const q = [x / n, y / n, z / n, w / n];
    const rot = (v) => { const [qx, qy, qz, qw] = q; // v + 2w (q x v) + 2 q x (q x v)
      const cx = qy * v[2] - qz * v[1], cy = qz * v[0] - qx * v[2], cz = qx * v[1] - qy * v[0];
      return [v[0] + 2 * (qw * cx + qy * cz - qz * cy), v[1] + 2 * (qw * cy + qz * cx - qx * cz), v[2] + 2 * (qw * cz + qx * cy - qy * cx)]; };
    const f = rot([0, 0, -1]); up = rot([0, 1, 0]); const d = vp.focal_m || lookDistance; target = [pos[0] + f[0] * d, pos[1] + f[1] * d, pos[2] + f[2] * d]; }
  return { position: pos, target: target || [pos[0], pos[1] + 10, pos[2]], up, fov: vp.fov_v_deg || 50 };
}

/** Bytes of a chunk -> decoded bytes. inflate(bytes) -> Promise<Uint8Array> | Uint8Array is supplied by the caller (zlib in Node, DecompressionStream in a browser). */
export async function chunkBytes(entry, raw, inflate) { return entry.codec === "gzip" ? await inflate(raw) : raw; }

/** A browser's gzip inflate (DecompressionStream). */
export async function browserInflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/**
 * Open a .bimja through a random-access reader: read(offset, length) -> Promise<Uint8Array>. Works on a File or Blob in the
 * browser (file.slice), on HTTP range requests, or on a Node file handle. Returns { manifest, chunk(name) -> Promise<Uint8Array> (decoded) }.
 */
export async function openBimjaReader(read, size, inflate = browserInflate) {
  readHeader(await read(0, HEADER_BYTES));
  const t = readTrailer(await read(size - TRAILER_BYTES, TRAILER_BYTES)); if (t.offset + t.length > size - TRAILER_BYTES) fail("manifest lies outside the file");
  const manifest = parseManifest(await read(t.offset, t.length), size);
  const chunk = async (name) => { const e = chunkOf(manifest, name); return chunkBytes(e, await read(e.offset, e.length), inflate); };
  const json = async (name) => JSON.parse(new TextDecoder().decode(await chunk(name)));
  return { manifest, chunk, json, size };
}

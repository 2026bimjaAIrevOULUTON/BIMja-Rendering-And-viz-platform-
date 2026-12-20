// .bimja: BIMja's own model package for the local rendering studio (spec: docs/BIMJA-FORMAT.md).
// This file is the Node writer and reader. The Navisworks add-in writes the same format in C#
// (navisworks/src/Core/BimjaWriter.cs); decoding is shared with the browser (studio/lib/bimja-decode.js).
//
// What the writer does at save:
//  1. spatial cells: instances are split along the longest axis at their triangle median until a cell holds about
//     cell_triangles placed triangles (so the studio loads detail cell by cell, nearest and largest first);
//  2. pages: prototypes (meshes stored once) are renumbered in order of first use by the cells and packed into pages,
//     so one cell needs few pages; positions are 16-bit quantised when that keeps them within half a millimetre;
//  3. overview: one light, merged mesh per cell (large elements simplified by vertex clustering, small elements as
//     coarse blocks), within overview_triangles for the whole model. The studio draws it first and keeps it on screen
//     wherever detail has not arrived yet, so there are never empty areas or flicker while moving.
import { openSync, writeSync, closeSync, readSync, fstatSync, mkdirSync } from "node:fs"; import { dirname } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib"; import { createHash, randomUUID } from "node:crypto";
import { MAGIC, TRAILER_MAGIC, HEADER_BYTES, VERSION, FORMAT, openBimjaReader, decodeCell, decodePage, decodeOverview } from "../studio/lib/bimja-decode.js";
export { decodeCell, decodePage, decodeOverview, buildCellBatches, viewpointCamera, pageOfProto } from "../studio/lib/bimja-decode.js";
export const BIMJA_EXT = /\.bimja$/i; export const isBimja = (f) => BIMJA_EXT.test(String(f || ""));
const fail = (m) => { throw Object.assign(new Error(`.bimja: ${m}`), { code: "bad_arg" }); };

/** Defaults the writers share (the C# writer uses the same numbers). */
export const DEFAULTS = { cell_triangles: 1_000_000, cell_instances: 65_536, page_bytes: 4 << 20, overview_triangles: 2_000_000, quantize_max_extent_m: 32 };

class Grow { // a growable typed array
  constructor(T, n = 1024) { this.T = T; this.a = new T(n); this.length = 0; }
  push(...v) { if (this.length + v.length > this.a.length) { const b = new this.T(Math.max(this.a.length * 2, this.length + v.length)); b.set(this.a); this.a = b; } for (const x of v) this.a[this.length++] = x; }
  view() { return this.a.subarray(0, this.length); }
}
const hex = (c) => (typeof c === "string" ? c : "#" + [0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(1, c?.[i] ?? 0.75)) * 255).toString(16).padStart(2, "0")).join(""));
const rgb = (h) => { const s = String(h || "#bfbfbf").replace("#", ""); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) || 0); };

export class BimjaWriter {
  /**
   * opts: generator, document { title, file }, source { from, file, navisworks, add_in }, origin_offset_m, batch { set, index, count, name, key },
   * simplify (the add-in's report), warnings.
   */
  constructor(opts = {}) {
    this.opts = opts; this.materials = []; this.matKey = new Map(); this.elements = []; this.properties = []; this.protos = []; this.viewpoints = [];
    this.inst = { element: new Grow(Uint32Array), proto: new Grow(Uint32Array), material: new Grow(Uint32Array), matrix: new Grow(Float32Array, 12 * 1024) };
    this.dedupe = new Map();
  }
  /** A material (shared by colour, opacity and name); returns its index. */
  material({ name, color = "#bfbfbf", opacity = 1, roughness = 0.8, metalness = 0 } = {}) {
    const c = hex(color), op = Math.round(Math.max(0, Math.min(1, opacity)) * 1000) / 1000, key = `${c}|${op}|${name || ""}`;
    let i = this.matKey.get(key); if (i === undefined) { i = this.materials.length; this.matKey.set(key, i); this.materials.push({ name: name || `colour ${c}`, color: c, opacity: op, roughness, metalness }); }
    return i;
  }
  /** An element (one Navisworks item, IFC element or GLB actor): { id, name, class, category, discipline, layer, source, path, type, properties }. Returns its index. */
  element({ properties, ...rec }) { this.elements.push(rec); this.properties.push(properties && Object.keys(properties).length ? properties : null); return this.elements.length - 1; }
  /** A mesh stored once, in its own frame: positions Float32Array (x, y, z), indices. Returns its id. */
  prototype(positions, indices) {
    const P = Float32Array.from(positions), I = Uint32Array.from(indices); const n = P.length / 3;
    if (!n || I.length < 3 || I.length % 3) fail("a prototype needs vertices and whole triangles"); for (const k of I) if (k >= n) fail("index out of range");
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; for (let v = 0; v < P.length; v += 3) for (let c = 0; c < 3; c++) { if (P[v + c] < box[c]) box[c] = P[v + c]; if (P[v + c] > box[c + 3]) box[c + 3] = P[v + c]; }
    this.protos.push({ positions: P, indices: I, box, triangles: I.length / 3 }); return this.protos.length - 1;
  }
  /** Place a prototype: matrix is row-major 3x4 (rotation | translation) in the model frame (metres, z up); default identity. */
  instance(element, proto, material, matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]) {
    if (!this.elements[element]) fail(`no element ${element}`); if (!this.protos[proto]) fail(`no prototype ${proto}`); if (!this.materials[material]) fail(`no material ${material}`);
    if (matrix.length !== 12) fail("matrix must have 12 numbers (row-major 3x4)");
    this.inst.element.push(element); this.inst.proto.push(proto); this.inst.material.push(material); this.inst.matrix.push(...matrix);
  }
  /**
   * A mesh already in model coordinates: stored relative to its box corner, and placed. dedupe (default on): the same
   * shape, size and material moved elsewhere reuses the stored mesh (translation only, matched to the millimetre).
   */
  addMesh(element, positions, indices, material, { dedupe = true } = {}) {
    const P = positions, n = P.length / 3; if (!n) return; const min = [Infinity, Infinity, Infinity]; for (let v = 0; v < P.length; v += 3) for (let c = 0; c < 3; c++) if (P[v + c] < min[c]) min[c] = P[v + c];
    const local = new Float32Array(P.length); for (let v = 0; v < P.length; v += 3) for (let c = 0; c < 3; c++) local[v + c] = P[v + c] - min[c];
    let proto;
    if (dedupe) { const h = createHash("sha1"); const q = new Int32Array(local.length); for (let k = 0; k < local.length; k++) q[k] = Math.round(local[k] * 1000);
      h.update(Buffer.from(q.buffer)); h.update(Buffer.from(Uint32Array.from(indices).buffer)); const key = `${h.digest("hex")}|${material}`; proto = this.dedupe.get(key);
      if (proto === undefined) { proto = this.prototype(local, indices); this.dedupe.set(key, proto); } }
    else proto = this.prototype(local, indices);
    this.instance(element, proto, material, [1, 0, 0, min[0], 0, 1, 0, min[1], 0, 0, 1, min[2]]);
  }
  /** A saved viewpoint: { name, path, position, target | rotation, up, fov_v_deg, focal_m } in the model frame. */
  viewpoint(v) { this.viewpoints.push(v); }

  /** Write the file. Returns the manifest's stats. */
  save(file, options = {}) {
    const o = { ...DEFAULTS, ...options }; const N = this.inst.element.length; if (!N) fail("nothing to write: no instances");
    const E = this.inst.element.view(), PR = this.inst.proto.view(), MA = this.inst.material.view(), MX = this.inst.matrix.view();
    // world boxes and triangles of each instance
    const ibox = new Float64Array(N * 6), itri = new Float64Array(N); const model = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < N; i++) { const b = worldBox(this.protos[PR[i]].box, MX.subarray(i * 12, i * 12 + 12)); ibox.set(b, i * 6); itri[i] = this.protos[PR[i]].triangles; for (let c = 0; c < 3; c++) { if (b[c] < model[c]) model[c] = b[c]; if (b[c + 3] > model[c + 3]) model[c + 3] = b[c + 3]; } }
    // element boxes
    const ebox = this.elements.map(() => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    for (let i = 0; i < N; i++) { const b = ebox[E[i]]; for (let c = 0; c < 3; c++) { if (ibox[i * 6 + c] < b[c]) b[c] = ibox[i * 6 + c]; if (ibox[i * 6 + c + 3] > b[c + 3]) b[c + 3] = ibox[i * 6 + c + 3]; } }
    // 1. cells
    const cellsIdx = splitCells(N, ibox, itri, o.cell_triangles, o.cell_instances);
    // 2. renumber prototypes by first use, pack pages
    const newId = new Int32Array(this.protos.length).fill(-1), order = [];
    for (const list of cellsIdx) for (const i of list) if (newId[PR[i]] < 0) { newId[PR[i]] = order.length; order.push(PR[i]); }
    const pages = []; let cur = null;
    for (let k = 0; k < order.length; k++) { const p = this.protos[order[k]]; const bytes = 40 + p.positions.length * 4 + p.indices.length * 4;
      if (!cur || (cur.bytes + bytes > o.page_bytes && cur.ids.length)) { cur = { first: k, ids: [], bytes: 4 }; pages.push(cur); } cur.ids.push(order[k]); cur.bytes += bytes; }
    const pageOf = new Int32Array(order.length); pages.forEach((pg, pi) => { for (let k = 0; k < pg.ids.length; k++) pageOf[pg.first + k] = pi; });

    const fd = (mkdirSync(dirname(file), { recursive: true }), openSync(file, "w")); let pos = 0; const chunks = [];
    const put = (b) => { writeSync(fd, b); pos += b.length; };
    const chunk = (name, raw, gzip = true) => { const pad = (8 - (pos % 8)) % 8; if (pad) put(Buffer.alloc(pad)); const data = gzip ? gzipSync(raw, { level: 6 }) : raw; chunks.push({ name, offset: pos, length: data.length, codec: gzip ? "gzip" : "raw", size: raw.length }); put(data); };
    try {
      const head = Buffer.alloc(HEADER_BYTES); Buffer.from(MAGIC).copy(head, 0); head.writeUInt16LE(VERSION, 6); put(head);
      const pageList = pages.map((pg, pi) => { const name = `page-${pi}`; chunk(name, encodePage(pg.ids.map((id, k) => ({ id: pg.first + k, ...this.protos[id] })), o.quantize_max_extent_m)); return { chunk: name, first: pg.first, count: pg.ids.length }; });
      const cells = cellsIdx.map((list, ci) => { const name = `cell-${ci}`; const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; let tris = 0; const pgs = new Set();
        const buf = Buffer.alloc(4 + list.length * 60); buf.writeUInt32LE(list.length, 0);
        list.forEach((i, k) => { buf.writeUInt32LE(E[i], 4 + k * 4); buf.writeUInt32LE(newId[PR[i]], 4 + list.length * 4 + k * 4); buf.writeUInt32LE(MA[i], 4 + list.length * 8 + k * 4);
          for (let c = 0; c < 12; c++) buf.writeFloatLE(MX[i * 12 + c], 4 + list.length * 12 + (k * 12 + c) * 4);
          tris += itri[i]; pgs.add(pageOf[newId[PR[i]]]); for (let c = 0; c < 3; c++) { if (ibox[i * 6 + c] < b[c]) b[c] = ibox[i * 6 + c]; if (ibox[i * 6 + c + 3] > b[c + 3]) b[c + 3] = ibox[i * 6 + c + 3]; } });
        chunk(name, buf); return { id: ci, chunk: name, bbox: b.map(r3), instances: list.length, triangles: tris, pages: [...pgs].sort((x, y) => x - y) }; });
      // 3. overview
      const ov = buildOverview({ cells, cellsIdx, ibox, PR, MA, MX, protos: this.protos, materials: this.materials, model, budget: o.overview_triangles });
      chunk("overview", ov.bytes);
      const elements = this.elements.map((e, k) => ({ ...e, bbox: Number.isFinite(ebox[k][0]) ? ebox[k].map(r3) : null }));
      chunk("elements", Buffer.from(JSON.stringify(elements)));
      chunk("properties", Buffer.from(JSON.stringify(this.properties)));
      let placed = 0; for (let i = 0; i < N; i++) placed += itri[i]; let stored = 0; for (const id of order) stored += this.protos[id].triangles;
      const manifest = { format: FORMAT, version: VERSION, generator: this.opts.generator || "BIMja Render", created: new Date().toISOString(), units: "m", up: "+Z",
        origin_offset_m: this.opts.origin_offset_m || [0, 0, 0], document: this.opts.document || null, source: this.opts.source || null,
        batch: { set: this.opts.batch?.set || randomUUID(), index: this.opts.batch?.index ?? 1, count: this.opts.batch?.count ?? 1, name: this.opts.batch?.name || this.opts.document?.title || "model", key: this.opts.batch?.key || null },
        bbox: model.map(r3), stats: { elements: this.elements.length, instances: N, prototypes: order.length, triangles_placed: placed, triangles_stored: stored, cells: cells.length, pages: pages.length, overview_triangles: ov.triangles, overview_grid_m: r3(ov.grid) },
        materials: this.materials, viewpoints: this.viewpoints, pages: pageList, cells, overview: { chunk: "overview", triangles: ov.triangles, grid_m: r3(ov.grid) },
        simplify: this.opts.simplify || null, warnings: this.opts.warnings || [], chunks,
        note: "Presentation geometry for visualisation. Not a survey or engineering output." };
      const pad = (8 - (pos % 8)) % 8; if (pad) put(Buffer.alloc(pad)); const mOff = pos; const mBytes = Buffer.from(JSON.stringify(manifest)); put(mBytes);
      const tr = Buffer.alloc(16); tr.writeUInt32LE(mOff % 2 ** 32, 0); tr.writeUInt32LE(Math.floor(mOff / 2 ** 32), 4); tr.writeUInt32LE(mBytes.length, 8); Buffer.from(TRAILER_MAGIC).copy(tr, 12); put(tr);
      return { file, bytes: pos, ...manifest.stats };
    } finally { closeSync(fd); }
  }
}

const r3 = (n) => Math.round(n * 1000) / 1000;
/** World box of a local box placed by a row-major 3x4 matrix. */
export function worldBox(b, M) {
  const o = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 8; k++) { const x = k & 1 ? b[3] : b[0], y = k & 2 ? b[4] : b[1], z = k & 4 ? b[5] : b[2];
    const w = [M[0] * x + M[1] * y + M[2] * z + M[3], M[4] * x + M[5] * y + M[6] * z + M[7], M[8] * x + M[9] * y + M[10] * z + M[11]];
    for (let c = 0; c < 3; c++) { if (w[c] < o[c]) o[c] = w[c]; if (w[c] > o[c + 3]) o[c + 3] = w[c]; } }
  return o;
}

/** Split instances into cells: along the longest axis of their centres, at the triangle median, until a cell is small enough. Returns lists of instance indices. */
export function splitCells(N, ibox, itri, maxTris, maxInst) {
  const out = []; const all = new Uint32Array(N); for (let i = 0; i < N; i++) all[i] = i; const stack = [all];
  while (stack.length) {
    const list = stack.pop(); let tris = 0; for (const i of list) tris += itri[i];
    if ((tris <= maxTris && list.length <= maxInst) || list.length < 2) { out.push(list); continue; }
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const i of list) for (let c = 0; c < 3; c++) { const m = (ibox[i * 6 + c] + ibox[i * 6 + c + 3]) / 2; if (m < lo[c]) lo[c] = m; if (m > hi[c]) hi[c] = m; }
    const ax = [0, 1, 2].reduce((a, c) => (hi[c] - lo[c] > hi[a] - lo[a] ? c : a), 0);
    const sorted = Array.from(list).sort((a, b) => ibox[a * 6 + ax] + ibox[a * 6 + ax + 3] - ibox[b * 6 + ax] - ibox[b * 6 + ax + 3]);
    let acc = 0, cut = 1; for (let k = 0; k < sorted.length - 1; k++) { acc += itri[sorted[k]]; if (acc >= tris / 2) { cut = k + 1; break; } cut = k + 1; }
    stack.push(Uint32Array.from(sorted.slice(cut)), Uint32Array.from(sorted.slice(0, cut)));
  }
  // nearest-first is not known here; keep them in a stable spatial order (the split order)
  return out.reverse();
}

/** Encode a page: [{ id, positions, indices, box }] (see docs/BIMJA-FORMAT.md, Pages). */
export function encodePage(list, quantizeMax = DEFAULTS.quantize_max_extent_m) {
  const parts = []; const count = Buffer.alloc(4); count.writeUInt32LE(list.length, 0); parts.push(count);
  for (const p of list) {
    const vc = p.positions.length / 3, ic = p.indices.length, b = p.box; const ext = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2]); const q = ext <= quantizeMax; const i16 = vc <= 65535;
    const h = Buffer.alloc(40); h.writeUInt32LE(p.id, 0); h.writeUInt32LE(vc, 4); h.writeUInt32LE(ic, 8); h.writeUInt8(q ? 1 : 0, 12); h.writeUInt8(i16 ? 1 : 0, 13);
    const st = [0, 1, 2].map((c) => (b[c + 3] - b[c]) / 65535 || 1e-9);
    if (q) for (let c = 0; c < 3; c++) { h.writeFloatLE(b[c], 16 + c * 4); h.writeFloatLE(st[c], 28 + c * 4); }
    parts.push(h);
    if (q) { const a = new Uint16Array(vc * 3); for (let k = 0; k < a.length; k++) a[k] = Math.max(0, Math.min(65535, Math.round((p.positions[k] - b[k % 3]) / st[k % 3]))); parts.push(Buffer.from(a.buffer)); if ((vc * 6) % 4) parts.push(Buffer.alloc(2)); }
    else parts.push(Buffer.from(Float32Array.from(p.positions).buffer));
    if (i16) { parts.push(Buffer.from(Uint16Array.from(p.indices).buffer)); if ((ic * 2) % 4) parts.push(Buffer.alloc(2)); } else parts.push(Buffer.from(Uint32Array.from(p.indices).buffer));
  }
  return Buffer.concat(parts);
}

/** Vertex clustering on typed arrays: corners in the same cell of size g become one (their average); degenerate and repeated triangles go. */
export function clusterTyped(P, I, g) {
  const map = new Map(), sum = [], cnt = [], remap = new Int32Array(P.length / 3);
  for (let v = 0; v < remap.length; v++) { const k = `${Math.floor(P[v * 3] / g)},${Math.floor(P[v * 3 + 1] / g)},${Math.floor(P[v * 3 + 2] / g)}`;
    let j = map.get(k); if (j === undefined) { j = cnt.length; map.set(k, j); sum.push(0, 0, 0); cnt.push(0); } sum[j * 3] += P[v * 3]; sum[j * 3 + 1] += P[v * 3 + 1]; sum[j * 3 + 2] += P[v * 3 + 2]; cnt[j]++; remap[v] = j; }
  const seen = new Set(), F = [];
  for (let t = 0; t + 2 < I.length; t += 3) { const a = remap[I[t]], b = remap[I[t + 1]], c = remap[I[t + 2]]; if (a === b || b === c || a === c) continue;
    const lo = Math.min(a, b, c), hi = Math.max(a, b, c), key = `${lo},${a + b + c - lo - hi},${hi}`; if (seen.has(key)) continue; seen.add(key); F.push(a, b, c); }
  const used = new Int32Array(cnt.length).fill(-1), V = [];
  for (let k = 0; k < F.length; k++) { const j = F[k]; if (used[j] < 0) { used[j] = V.length / 3; V.push(sum[j * 3] / cnt[j], sum[j * 3 + 1] / cnt[j], sum[j * 3 + 2] / cnt[j]); } F[k] = used[j]; }
  return { positions: Float32Array.from(V), indices: Uint32Array.from(F) };
}

const BOX_TRIS = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
/**
 * The overview: large elements (at least 2 grid cells across) simplified by clustering at the grid; smaller ones (down to a
 * quarter of a grid cell) as one block per occupied grid cell. The grid starts at 1/400 of the model's diagonal and grows
 * until the whole overview fits the triangle budget.
 */
export function buildOverview({ cells, cellsIdx, ibox, PR, MA, MX, protos, materials, model, budget }) {
  const diag = Math.hypot(model[3] - model[0], model[4] - model[1], model[5] - model[2]) || 1; let g = Math.min(10, Math.max(0.05, diag / 400)); const cache = new Map();
  const coarse = (p, grid) => { const k = `${p}|${grid}`; let c = cache.get(k); if (!c) { c = clusterTyped(protos[p].positions, protos[p].indices, grid); cache.set(k, c); } return c; };
  const size = (i) => Math.max(ibox[i * 6 + 3] - ibox[i * 6], ibox[i * 6 + 4] - ibox[i * 6 + 1], ibox[i * 6 + 5] - ibox[i * 6 + 2]);
  const voxKey = (i, grid) => `${Math.floor((ibox[i * 6] + ibox[i * 6 + 3]) / 2 / grid)},${Math.floor((ibox[i * 6 + 1] + ibox[i * 6 + 4]) / 2 / grid)},${Math.floor((ibox[i * 6 + 2] + ibox[i * 6 + 5]) / 2 / grid)}`;
  for (let pass = 0; pass < 12; pass++) {
    let tris = 0; const vox = new Set();
    for (const list of cellsIdx) for (const i of list) { const s = size(i); if (s >= 2 * g) tris += coarse(PR[i], g).indices.length / 3; else if (s >= g / 4) vox.add(voxKey(i, g)); }
    tris += vox.size * 12; if (tris <= budget || pass === 11) break; g *= 1.5; cache.clear();
  }
  const parts = []; const head = Buffer.alloc(4); head.writeUInt32LE(cells.length, 0); parts.push(head); let total = 0;
  cells.forEach((cell, ci) => {
    const P = [], C = [], I = []; const vox = new Map();
    for (const i of cellsIdx[ci]) {
      const s = size(i), m = materials[MA[i]], col = [...rgb(m.color), Math.round((m.opacity ?? 1) * 255)];
      if (s >= 2 * g) { const c = coarse(PR[i], g); const M = MX.subarray(i * 12, i * 12 + 12); const base = P.length / 3;
        for (let v = 0; v < c.positions.length; v += 3) { const x = c.positions[v], y = c.positions[v + 1], z = c.positions[v + 2];
          P.push(M[0] * x + M[1] * y + M[2] * z + M[3], M[4] * x + M[5] * y + M[6] * z + M[7], M[8] * x + M[9] * y + M[10] * z + M[11]); C.push(...col); }
        for (const k of c.indices) I.push(base + k); }
      else if (s >= g / 4) { const k = voxKey(i, g); let b = vox.get(k); if (!b) vox.set(k, (b = { box: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], col: [0, 0, 0, 0], n: 0 }));
        const [vx, vy, vz] = k.split(",").map(Number); for (let c = 0; c < 3; c++) { const lo = [vx, vy, vz][c] * g, hi = lo + g; b.box[c] = Math.min(b.box[c], Math.max(lo, ibox[i * 6 + c])); b.box[c + 3] = Math.max(b.box[c + 3], Math.min(hi, ibox[i * 6 + c + 3])); }
        for (let c = 0; c < 4; c++) b.col[c] += col[c]; b.n++; }
    }
    for (const b of vox.values()) { const base = P.length / 3; const col = b.col.map((x) => Math.round(x / b.n));
      for (let k = 0; k < 8; k++) { P.push(k & 1 ? b.box[3] : b.box[0], k & 2 ? b.box[4] : b.box[1], k & 4 ? b.box[5] : b.box[2]); C.push(...col); } for (const t of BOX_TRIS) I.push(base + t); }
    const vc = P.length / 3, ic = I.length; total += ic / 3; const bb = cell.bbox; const st = [0, 1, 2].map((c) => (bb[c + 3] - bb[c] + 0.002) / 65535 || 1e-9); const org = [0, 1, 2].map((c) => bb[c] - 0.001);
    const h = Buffer.alloc(40); h.writeUInt32LE(ci, 0); h.writeUInt32LE(vc, 4); h.writeUInt32LE(ic, 8); h.writeUInt32LE(vc <= 65535 ? 1 : 0, 12); for (let c = 0; c < 3; c++) { h.writeFloatLE(org[c], 16 + c * 4); h.writeFloatLE(st[c], 28 + c * 4); } parts.push(h);
    const q = new Uint16Array(vc * 3); for (let k = 0; k < q.length; k++) q[k] = Math.max(0, Math.min(65535, Math.round((P[k] - org[k % 3]) / st[k % 3]))); parts.push(Buffer.from(q.buffer)); if ((vc * 6) % 4) parts.push(Buffer.alloc(2));
    parts.push(Buffer.from(Uint8Array.from(C).buffer));
    if (vc <= 65535) { parts.push(Buffer.from(Uint16Array.from(I).buffer)); if ((ic * 2) % 4) parts.push(Buffer.alloc(2)); } else parts.push(Buffer.from(Uint32Array.from(I).buffer));
    cell.overview = { vertices: vc, triangles: ic / 3 };
  });
  return { bytes: Buffer.concat(parts), triangles: total, grid: g };
}

// ------------------------------------------------------------------ reading
/** Open a .bimja file on this PC: { manifest, chunk(name), json(name), cell(id), page(index), overview(), elements(), close() }. */
export async function openBimja(file) {
  const fd = openSync(file, "r"); const size = fstatSync(fd).size;
  const read = async (off, len) => { const b = Buffer.alloc(len); let got = 0; while (got < len) { const n = readSync(fd, b, got, len - got, off + got); if (!n) break; got += n; } return new Uint8Array(b.buffer, b.byteOffset, got); };
  try {
    const r = await openBimjaReader(read, size, (b) => new Uint8Array(gunzipSync(b)));
    return { ...r, file, cell: async (id) => decodeCell(await r.chunk(r.manifest.cells[id].chunk)), page: async (k) => decodePage(await r.chunk(r.manifest.pages[k].chunk)),
      overview: async () => decodeOverview(await r.chunk("overview")), elements: () => r.json("elements"), properties: () => r.json("properties"), close: () => closeSync(fd) };
  } catch (e) { closeSync(fd); throw e; }
}

/** A short report of a .bimja file, for `bimja-render bimja inspect` and the bimja_inspect tool. */
export async function inspectBimja(file) {
  const b = await openBimja(file);
  try { const m = b.manifest; const big = [...m.cells].sort((x, y) => y.triangles - x.triangles)[0];
    return { file, bytes: b.size, batch: m.batch, generator: m.generator, source: m.source, bbox: m.bbox, origin_offset_m: m.origin_offset_m, stats: m.stats, materials: m.materials.length,
      viewpoints: m.viewpoints.map((v) => v.name), largest_cell: big ? { id: big.id, triangles: big.triangles, instances: big.instances } : null, simplify: m.simplify, warnings: m.warnings }; }
  finally { b.close(); }
}

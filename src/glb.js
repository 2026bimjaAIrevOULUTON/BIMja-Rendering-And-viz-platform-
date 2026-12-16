// Minimal glTF 2.0 binary (GLB) reader and writer, with no dependencies.
// Used by the Navisworks bridge: the add-in writes model.glb, and Node turns it into a BIMja render scene.
// Reads triangle meshes (indexed or not), node transforms (matrix or TRS), base colour and opacity, and node extras.
// Not supported: Draco or meshopt compression, sparse accessors, quantised positions (the add-in writes none of these).

const GLB_MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
import { openSync, readSync, fstatSync, closeSync } from "node:fs";
const fail = (m) => { throw Object.assign(new Error(`GLB: ${m}`), { code: "bad_arg" }); };

/** Parse a GLB buffer into { json, bin }. */
export function parseGlb(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 20 || b.readUInt32LE(0) !== GLB_MAGIC) fail("not a binary glTF (.glb) file");
  if (b.readUInt32LE(4) !== 2) fail(`glTF version ${b.readUInt32LE(4)} (only 2 is supported)`);
  let at = 12, json = null, bin = null; const end = Math.min(b.readUInt32LE(8), b.length);
  while (at + 8 <= end) { const len = b.readUInt32LE(at), type = b.readUInt32LE(at + 4), body = b.subarray(at + 8, at + 8 + len);
    if (type === JSON_CHUNK) json = parseBigJson(body); else if (type === BIN_CHUNK && !bin) bin = body; at += 8 + len; }
  if (!json) fail("no JSON chunk");
  checkExtensions(json);
  return { json, bin, bytes: bin ? (start, len) => bin.subarray(start, start + len) : null };
}
const checkExtensions = (json) => { for (const e of json.extensionsRequired || []) fail(`needs the ${e} extension, which this reader does not support (export without compression)`); };

/**
 * Open a GLB file without reading it into memory: only the JSON chunk is read now, and mesh data is read range by range
 * as it is needed. Works for files over 2 GB (Node cannot read those in one piece) and keeps memory low for heavy models.
 * Returns { json, bytes(start, len), close() }; pass it to eachGlbMesh.
 */
export function openGlb(file) {
  const fd = openSync(file, "r"); const size = fstatSync(fd).size; const head = Buffer.alloc(20);
  const read = (buf, pos) => { let got = 0; while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, pos + got); if (!n) break; got += n; } return got; };
  try {
    if (read(head, 0) < 20 || head.readUInt32LE(0) !== GLB_MAGIC) fail("not a binary glTF (.glb) file");
    if (head.readUInt32LE(4) !== 2) fail(`glTF version ${head.readUInt32LE(4)} (only 2 is supported)`);
    let at = 12, json = null, binAt = -1, binLen = 0; const end = Math.min(head.readUInt32LE(8) || size, size); const ch = Buffer.alloc(8);
    while (at + 8 <= end) { read(ch, at); const len = ch.readUInt32LE(0), type = ch.readUInt32LE(4);
      if (type === JSON_CHUNK) { const body = Buffer.alloc(len); read(body, at + 8); json = parseBigJson(body); }
      else if (type === BIN_CHUNK && binAt < 0) { binAt = at + 8; binLen = len; }
      at += 8 + len; }
    if (!json) fail("no JSON chunk"); checkExtensions(json);
    const bytes = binAt < 0 ? null : (start, len) => { if (start + len > binLen) fail("accessor runs past the binary chunk"); const b = Buffer.allocUnsafe(len); read(b, binAt + start); return b; };
    return { json, bytes, size, close: () => closeSync(fd) };
  } catch (e) { closeSync(fd); throw e; }
}

// The JSON chunk of a heavy export can pass 512 MB (about 700 bytes per Navisworks item), more than one JavaScript string
// can hold. These two read and write it with each item of the top-level arrays (nodes, meshes, accessors ...) on its own.
const BIG_JSON = 256 * 1024 * 1024;
/** JSON.parse for a Buffer of any size: a top-level object whose array values are parsed item by item. */
export function parseBigJson(b) {
  if (b.length < BIG_JSON) return JSON.parse(b.toString("utf8"));
  let i = 0; const ws = () => { while (i < b.length && (b[i] === 32 || b[i] === 10 || b[i] === 13 || b[i] === 9)) i++; };
  const end = () => { // index just past the JSON value starting at i (strings, nesting and escapes respected)
    let depth = 0, str = false;
    for (let k = i; k < b.length; k++) { const c = b[k];
      if (str) { if (c === 92) k++; else if (c === 34) { str = false; if (!depth) return k + 1; } continue; }
      if (c === 34) { str = true; continue; } if (c === 123 || c === 91) { depth++; continue; }
      if (c === 125 || c === 93) { if (!depth) return k; if (!--depth) return k + 1; continue; }
      if (!depth && (c === 44 || c === 32 || c === 10 || c === 13 || c === 9)) return k; }
    return b.length; };
  const value = () => { const e = end(); const v = JSON.parse(b.toString("utf8", i, e)); i = e; return v; };
  ws(); if (b[i] !== 123) return JSON.parse(b.toString("utf8")); i++; const out = {};
  for (;;) { ws(); if (b[i] === 125) break; const key = value(); ws(); if (b[i] !== 58) fail("bad JSON chunk"); i++; ws();
    if (b[i] === 91) { i++; const arr = []; for (;;) { ws(); if (b[i] === 93) { i++; break; } arr.push(value()); ws(); if (b[i] === 44) i++; } out[key] = arr; }
    else out[key] = value();
    ws(); if (b[i] === 44) i++; }
  return out;
}
/** JSON.stringify to a Buffer of any size, the same way round. */
export function bigJsonBuffer(o) {
  const parts = []; let first = true; parts.push(Buffer.from("{"));
  for (const [k, v] of Object.entries(o)) { if (v === undefined) continue; parts.push(Buffer.from(`${first ? "" : ","}${JSON.stringify(k)}:`)); first = false;
    if (Array.isArray(v)) { let batch = []; let len = 0; parts.push(Buffer.from("["));
      v.forEach((x, n) => { const s = (n ? "," : "") + JSON.stringify(x); batch.push(s); len += s.length; if (len > 1 << 24) { parts.push(Buffer.from(batch.join(""))); batch = []; len = 0; } });
      parts.push(Buffer.from(batch.join("") + "]")); }
    else parts.push(Buffer.from(JSON.stringify(v))); }
  parts.push(Buffer.from("}")); return Buffer.concat(parts);
}

function readAccessor({ json, bytes }, index) {
  const a = json.accessors?.[index] || fail(`accessor ${index} missing`); if (a.sparse) fail("sparse accessors are not supported");
  const n = COMPONENTS[a.type] || fail(`accessor type ${a.type}`); const T = ARRAYS[a.componentType] || fail(`component type ${a.componentType}`);
  const out = new T(a.count * n); if (a.bufferView == null || !a.count) return out; // all zeros, as the spec says
  const v = json.bufferViews[a.bufferView]; if ((v.buffer ?? 0) !== 0 || !bytes) fail("only the GLB's own binary chunk is supported");
  const start = (v.byteOffset || 0) + (a.byteOffset || 0), size = T.BYTES_PER_ELEMENT, stride = v.byteStride || n * size;
  const span = (a.count - 1) * stride + n * size; const raw = bytes(start, span);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const get = { 5120: "getInt8", 5121: "getUint8", 5122: "getInt16", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" }[a.componentType];
  for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) out[i * n + c] = dv[get](i * stride + c * size, true);
  return out;
}

/** Triangle count of a GLB from its accessors alone (no mesh data read): used to pick the streaming path for heavy models. */
export function glbTriangles({ json }) {
  const per = (json.meshes || []).map((m) => (m.primitives || []).reduce((t, p) => { if ((p.mode ?? 4) !== 4 || p.attributes?.POSITION == null) return t;
    const a = json.accessors?.[p.indices ?? p.attributes.POSITION]; return t + Math.floor((a?.count || 0) / 3); }, 0));
  return (json.nodes || []).reduce((t, n) => t + (n.mesh != null ? per[n.mesh] || 0 : 0), 0);
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Column-major 4x4 multiply, as glTF stores matrices. */
export function mat4mul(a, b) { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; }
function nodeMatrix(n) {
  if (n.matrix) return n.matrix; const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1], [tx, ty, tz] = n.translation || [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0, 2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
}
const toHex = (c) => "#" + [0, 1, 2].map((i) => Math.round(Math.max(0, Math.min(1, c[i] ?? 0.8)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h) => { const s = String(h || "#cccccc").replace("#", ""); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) / 255); };

/**
 * Read every triangle mesh in the default scene, in world coordinates (the glTF frame: metres, +Y up).
 * Returns [{ name, extras, node, color: "#rrggbb", opacity, material: name, positions: Float32Array, indices: Uint32Array }].
 * One entry per node and primitive; node extras (element id, category, properties) are passed through.
 */
export function readGlbMeshes(buf) {
  const g = parseGlb(buf), out = []; eachGlbMesh(g, (m) => out.push(m));
  return { meshes: out, asset: g.json.asset || {}, extras: g.json.scenes?.[g.json.scene ?? 0]?.extras || g.json.extras || {} };
}

/** Call f(mesh) for every triangle mesh, one at a time, in node order: { json, bytes } from parseGlb or openGlb. */
export function eachGlbMesh(g, f) { for (const m of glbMeshes(g)) f(m); }

/**
 * The same meshes as a generator, so a caller can await work (such as writing a Fragments part) between meshes.
 * release: drop each node, mesh and accessor from json once nothing still to come uses it, so a heavy export's JSON
 * (over a gigabyte in memory for a million items) shrinks as it is read. json is not usable afterwards.
 * instances: a mesh placed by more than one node (the add-in's repeated parts) is yielded with proto (its id), matrix
 * (the node's world matrix, glTF column-major) and its own untransformed positions and indices, read on first use.
 */
export function* glbMeshes(g, { release = false, instances = false } = {}) {
  const { json } = g; const uses = new Map(); if (instances) for (const n of json.nodes || []) if (n.mesh != null) uses.set(n.mesh, (uses.get(n.mesh) || 0) + 1); const left = release ? new Map() : null; const bump = (m, k, d) => m.set(k, (m.get(k) || 0) + d);
  if (release) { for (const n of json.nodes || []) if (n.mesh != null) bump(left, `m${n.mesh}`, 1);
    for (const [mi, me] of (json.meshes || []).entries()) if (left.has(`m${mi}`)) for (const p of me.primitives) for (const a of [p.attributes?.POSITION, p.indices]) if (a != null) bump(left, `a${a}`, 1); }
  const done = (i, n) => { if (!release) return; json.nodes[i] = null; if (n.mesh == null) return; bump(left, `m${n.mesh}`, -1); if (left.get(`m${n.mesh}`) > 0) return;
    for (const p of json.meshes[n.mesh].primitives) for (const a of [p.attributes?.POSITION, p.indices]) if (a != null) { bump(left, `a${a}`, -1); if (left.get(`a${a}`) <= 0) json.accessors[a] = null; }
    json.meshes[n.mesh] = { primitives: [] }; };
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes || []).map((_, i) => i).filter((i) => !(json.nodes || []).some((n) => n.children?.includes(i)));
  const visit = function* (i, parent, depth) {
    if (depth > 256) fail("node tree too deep"); const n = json.nodes[i]; const m = mat4mul(parent, nodeMatrix(n));
    if (n.mesh != null) for (const p of json.meshes[n.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) continue; // triangles only; lines and points are skipped
      if (p.attributes?.POSITION == null) continue;
      const mat = p.material != null ? json.materials?.[p.material] : null; const pbr = mat?.pbrMetallicRoughness || {}; const c = pbr.baseColorFactor || [0.8, 0.8, 0.8, 1];
      const head = { name: n.name || json.meshes[n.mesh].name || `node${i}`, node: i, extras: { ...(json.meshes[n.mesh].extras || {}), ...(n.extras || {}) }, color: toHex(c),
        opacity: mat?.alphaMode === "BLEND" ? c[3] : 1, material: mat?.name || null, roughness: pbr.roughnessFactor ?? null, metalness: pbr.metallicFactor ?? null };
      if (instances && uses.get(n.mesh) > 1) {
        // A mesh placed by more than one node: yield it untransformed, with the node's world matrix, and read it only when asked.
        const pa = p.attributes.POSITION, ia = p.indices; const count = json.accessors[ia ?? pa].count; let lp = null, li = null;
        yield ({ ...head, proto: `${n.mesh}.${json.meshes[n.mesh].primitives.indexOf(p)}`, matrix: m, triangles: Math.floor(count / 3),
          get positions() { return lp || (lp = Float32Array.from(readAccessor(g, pa))); },
          get indices() { return li || (li = ia != null ? Uint32Array.from(readAccessor(g, ia)) : Uint32Array.from({ length: json.accessors[pa].count }, (_, k) => k)); } });
        continue;
      }
      const local = readAccessor(g, p.attributes.POSITION); const pos = new Float32Array(local.length);
      for (let k = 0; k < local.length; k += 3) { const x = local[k], y = local[k + 1], z = local[k + 2];
        pos[k] = m[0] * x + m[4] * y + m[8] * z + m[12]; pos[k + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; pos[k + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]; }
      const idx = p.indices != null ? Uint32Array.from(readAccessor(g, p.indices)) : Uint32Array.from({ length: pos.length / 3 }, (_, k) => k);
      yield ({ ...head, positions: pos, indices: idx });
    }
    const kids = n.children || []; done(i, n);
    for (const c of kids) yield* visit(c, m, depth + 1);
  };
  for (const r of roots) yield* visit(r, IDENTITY, 0);
}

/**
 * Write a GLB from meshes [{ name, extras?, positions, indices, color?: "#rrggbb", opacity?, material? }] (positions in metres, +Y up).
 * Materials are shared by colour, opacity and name. The C# add-in writes the same layout (navisworks/src/Core/GlbWriter.cs).
 * Instances: meshes with the same `share` key reuse the first one's geometry, each placed by its own `matrix` (glTF
 * column-major 4x4), the way the add-in writes repeated parts.
 */
export function writeGlb(meshes, { generator = "BIMja Render", extras } = {}) {
  const json = { asset: { version: "2.0", generator }, scene: 0, scenes: [{ nodes: [], ...(extras ? { extras } : {}) }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] };
  const chunks = []; let len = 0; const mats = new Map(); const shared = new Map();
  const view = (arr, target) => { const pad = (4 - (len % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); len += pad; } const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: len, byteLength: b.length, target }); chunks.push(b); len += b.length; return json.bufferViews.length - 1; };
  for (const m of meshes) {
    const node = (mesh) => { json.nodes.push({ name: m.name, mesh, ...(m.matrix ? { matrix: [...m.matrix] } : {}), ...(m.extras ? { extras: m.extras } : {}) }); json.scenes[0].nodes.push(json.nodes.length - 1); };
    if (m.share != null && shared.has(m.share)) { node(shared.get(m.share)); continue; }
    const pos = Float32Array.from(m.positions), idx = Uint32Array.from(m.indices); if (!pos.length || !idx.length) continue;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < pos.length; k++) { const c = k % 3; if (pos[k] < min[c]) min[c] = pos[k]; if (pos[k] > max[c]) max[c] = pos[k]; }
    json.accessors.push({ bufferView: view(pos, 34962), componentType: 5126, count: pos.length / 3, type: "VEC3", min, max });
    json.accessors.push({ bufferView: view(idx, 34963), componentType: 5125, count: idx.length, type: "SCALAR" });
    const op = m.opacity ?? 1, key = `${m.color || "#cccccc"}|${op}|${m.material || ""}`;
    if (!mats.has(key)) { mats.set(key, json.materials.length); json.materials.push({ name: m.material || `colour ${m.color || "#cccccc"}`, doubleSided: true, ...(op < 1 ? { alphaMode: "BLEND" } : {}),
      pbrMetallicRoughness: { baseColorFactor: [...fromHex(m.color), op], metallicFactor: 0, roughnessFactor: 0.8 } }); }
    json.meshes.push({ name: m.name, primitives: [{ attributes: { POSITION: json.accessors.length - 2 }, indices: json.accessors.length - 1, material: mats.get(key), mode: 4 }] });
    if (m.share != null) shared.set(m.share, json.meshes.length - 1); node(json.meshes.length - 1);
  }
  const pad = (4 - (len % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); len += pad; } json.buffers[0].byteLength = len;
  let js = bigJsonBuffer(json); if (js.length % 4) js = Buffer.concat([js, Buffer.alloc(4 - (js.length % 4), 0x20)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(GLB_MAGIC, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + (len ? 8 + len : 0), 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(js.length, 0); jh.writeUInt32LE(JSON_CHUNK, 4);
  const parts = [head, jh, js]; if (len) { const bh = Buffer.alloc(8); bh.writeUInt32LE(len, 0); bh.writeUInt32LE(BIN_CHUNK, 4); parts.push(bh); for (const c of chunks) parts.push(c); }
  return Buffer.concat(parts);
}

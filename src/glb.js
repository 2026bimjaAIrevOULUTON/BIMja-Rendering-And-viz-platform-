// Minimal glTF 2.0 binary (GLB) reader and writer, with no dependencies.
// Used by the Navisworks bridge: the add-in writes model.glb, and Node turns it into a BIMja render scene.
// Reads triangle meshes (indexed or not), node transforms (matrix or TRS), base colour and opacity, and node extras.
// Not supported: Draco or meshopt compression, sparse accessors, quantised positions (the add-in writes none of these).

const GLB_MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const fail = (m) => { throw Object.assign(new Error(`GLB: ${m}`), { code: "bad_arg" }); };

/** Parse a GLB buffer into { json, bin }. */
export function parseGlb(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length < 20 || b.readUInt32LE(0) !== GLB_MAGIC) fail("not a binary glTF (.glb) file");
  if (b.readUInt32LE(4) !== 2) fail(`glTF version ${b.readUInt32LE(4)} (only 2 is supported)`);
  let at = 12, json = null, bin = null; const end = Math.min(b.readUInt32LE(8), b.length);
  while (at + 8 <= end) { const len = b.readUInt32LE(at), type = b.readUInt32LE(at + 4), body = b.subarray(at + 8, at + 8 + len);
    if (type === JSON_CHUNK) json = JSON.parse(body.toString("utf8")); else if (type === BIN_CHUNK && !bin) bin = body; at += 8 + len; }
  if (!json) fail("no JSON chunk");
  for (const e of json.extensionsRequired || []) fail(`needs the ${e} extension, which this reader does not support (export without compression)`);
  return { json, bin };
}

function readAccessor({ json, bin }, index) {
  const a = json.accessors?.[index] || fail(`accessor ${index} missing`); if (a.sparse) fail("sparse accessors are not supported");
  const n = COMPONENTS[a.type] || fail(`accessor type ${a.type}`); const T = ARRAYS[a.componentType] || fail(`component type ${a.componentType}`);
  const out = new T(a.count * n); if (a.bufferView == null) return out; // all zeros, as the spec says
  const v = json.bufferViews[a.bufferView]; if ((v.buffer ?? 0) !== 0 || !bin) fail("only the GLB's own binary chunk is supported");
  const start = (v.byteOffset || 0) + (a.byteOffset || 0), size = T.BYTES_PER_ELEMENT, stride = v.byteStride || n * size;
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const get = { 5120: "getInt8", 5121: "getUint8", 5122: "getInt16", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" }[a.componentType];
  for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) out[i * n + c] = dv[get](start + i * stride + c * size, true);
  return out;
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
  const g = parseGlb(buf), { json } = g, out = [];
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes || []).map((_, i) => i).filter((i) => !(json.nodes || []).some((n) => n.children?.includes(i)));
  const visit = (i, parent, depth) => {
    if (depth > 256) fail("node tree too deep"); const n = json.nodes[i]; const m = mat4mul(parent, nodeMatrix(n));
    if (n.mesh != null) for (const p of json.meshes[n.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) continue; // triangles only; lines and points are skipped
      if (p.attributes?.POSITION == null) continue;
      const local = readAccessor(g, p.attributes.POSITION); const pos = new Float32Array(local.length);
      for (let k = 0; k < local.length; k += 3) { const x = local[k], y = local[k + 1], z = local[k + 2];
        pos[k] = m[0] * x + m[4] * y + m[8] * z + m[12]; pos[k + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]; pos[k + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]; }
      const idx = p.indices != null ? Uint32Array.from(readAccessor(g, p.indices)) : Uint32Array.from({ length: pos.length / 3 }, (_, k) => k);
      const mat = p.material != null ? json.materials?.[p.material] : null; const pbr = mat?.pbrMetallicRoughness || {}; const f = pbr.baseColorFactor || [0.8, 0.8, 0.8, 1];
      out.push({ name: n.name || json.meshes[n.mesh].name || `node${i}`, node: i, extras: { ...(json.meshes[n.mesh].extras || {}), ...(n.extras || {}) }, color: toHex(f),
        opacity: mat?.alphaMode === "BLEND" ? f[3] : 1, material: mat?.name || null, roughness: pbr.roughnessFactor ?? null, metalness: pbr.metallicFactor ?? null, positions: pos, indices: idx });
    }
    for (const c of n.children || []) visit(c, m, depth + 1);
  };
  for (const r of roots) visit(r, IDENTITY, 0);
  return { meshes: out, asset: json.asset || {}, extras: json.scenes?.[json.scene ?? 0]?.extras || json.extras || {} };
}

/**
 * Write a GLB from meshes [{ name, extras?, positions, indices, color?: "#rrggbb", opacity?, material? }] (positions in metres, +Y up).
 * Materials are shared by colour, opacity and name. The C# add-in writes the same layout (navisworks/src/Core/GlbWriter.cs).
 */
export function writeGlb(meshes, { generator = "BIMja Render", extras } = {}) {
  const json = { asset: { version: "2.0", generator }, scene: 0, scenes: [{ nodes: [], ...(extras ? { extras } : {}) }], nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] };
  const chunks = []; let len = 0; const mats = new Map();
  const view = (arr, target) => { const pad = (4 - (len % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); len += pad; } const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: len, byteLength: b.length, target }); chunks.push(b); len += b.length; return json.bufferViews.length - 1; };
  for (const m of meshes) {
    const pos = Float32Array.from(m.positions), idx = Uint32Array.from(m.indices); if (!pos.length || !idx.length) continue;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < pos.length; k++) { const c = k % 3; if (pos[k] < min[c]) min[c] = pos[k]; if (pos[k] > max[c]) max[c] = pos[k]; }
    json.accessors.push({ bufferView: view(pos, 34962), componentType: 5126, count: pos.length / 3, type: "VEC3", min, max });
    json.accessors.push({ bufferView: view(idx, 34963), componentType: 5125, count: idx.length, type: "SCALAR" });
    const op = m.opacity ?? 1, key = `${m.color || "#cccccc"}|${op}|${m.material || ""}`;
    if (!mats.has(key)) { mats.set(key, json.materials.length); json.materials.push({ name: m.material || `colour ${m.color || "#cccccc"}`, doubleSided: true, ...(op < 1 ? { alphaMode: "BLEND" } : {}),
      pbrMetallicRoughness: { baseColorFactor: [...fromHex(m.color), op], metallicFactor: 0, roughnessFactor: 0.8 } }); }
    json.meshes.push({ name: m.name, primitives: [{ attributes: { POSITION: json.accessors.length - 2 }, indices: json.accessors.length - 1, material: mats.get(key), mode: 4 }] });
    json.nodes.push({ name: m.name, mesh: json.meshes.length - 1, ...(m.extras ? { extras: m.extras } : {}) }); json.scenes[0].nodes.push(json.nodes.length - 1);
  }
  const pad = (4 - (len % 4)) % 4; if (pad) { chunks.push(Buffer.alloc(pad)); len += pad; } json.buffers[0].byteLength = len;
  let js = Buffer.from(JSON.stringify(json), "utf8"); if (js.length % 4) js = Buffer.concat([js, Buffer.alloc(4 - (js.length % 4), 0x20)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(GLB_MAGIC, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + (len ? 8 + len : 0), 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(js.length, 0); jh.writeUInt32LE(JSON_CHUNK, 4);
  const parts = [head, jh, js]; if (len) { const bh = Buffer.alloc(8); bh.writeUInt32LE(len, 0); bh.writeUInt32LE(BIN_CHUNK, 4); parts.push(bh, ...chunks); }
  return Buffer.concat(parts);
}

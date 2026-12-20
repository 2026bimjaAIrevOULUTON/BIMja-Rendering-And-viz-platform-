// glTF/GLB in the studio's browser view (studio/lib/scene3d.js flattenGltf): an invented GLB (no client data) with rows of
// racks drawn by EXT_mesh_gpu_instancing, a plain slab and a mirrored, moved copy, parsed with three's own GLTFLoader.
// Every instance must reach the view (the old flatten drew one rack of 2,400) and the bounds must cover all of them.
import assert from "node:assert/strict";

let THREE, GLTFLoader, flattenGltf, designBBox;
try { THREE = await import("three"); ({ GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js")); ({ flattenGltf, designBBox } = await import("../studio/lib/scene3d.js")); }
catch { console.log("glb view: three is not installed (run npm install); skipped"); process.exit(0); }

const NX = 60, NZ = 40; // 2,400 racks, 1.25 m apart in rows 3 m apart (glTF is y up)
function instancedGlb() {
  const f32 = (a) => Buffer.from(Float32Array.from(a).buffer), u32 = (a) => Buffer.from(Uint32Array.from(a).buffer);
  const box = [0, 0, 0, 0.6, 0, 0, 0.6, 0, 1.1, 0, 0, 1.1, 0, 2.2, 0, 0.6, 2.2, 0, 0.6, 2.2, 1.1, 0, 2.2, 1.1];
  const idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  const tr = []; for (let i = 0; i < NX; i++) for (let j = 0; j < NZ; j++) tr.push(i * 1.25, 0, -j * 3);
  const slab = [-1, -0.3, 1, NX * 1.25 + 1, -0.3, 1, NX * 1.25 + 1, -0.3, -NZ * 3 - 1, -1, -0.3, -NZ * 3 - 1];
  const blobs = [f32(box), u32(idx), f32(tr), f32(slab), u32([0, 1, 2, 0, 2, 3])]; const views = []; let bin = Buffer.alloc(0);
  blobs.forEach((b, k) => { bin = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]); views.push({ buffer: 0, byteOffset: bin.length, byteLength: b.length, ...(k === 2 ? {} : { target: k % 2 ? 34963 : 34962 }) }); bin = Buffer.concat([bin, b]); });
  const json = { asset: { version: "2.0", generator: "BIMja Render test" }, extensionsUsed: ["EXT_mesh_gpu_instancing"], scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    nodes: [{ name: "racks", mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }, { name: "slab", mesh: 1 },
      { name: "mirrored rack", mesh: 0, matrix: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 200, 0, -50, 1] }], // mirrored in x and moved 200 m east
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }, { primitives: [{ attributes: { POSITION: 3 }, indices: 4 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [0.6, 2.2, 1.1] }, { bufferView: 1, componentType: 5125, count: idx.length, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: NX * NZ, type: "VEC3" }, { bufferView: 3, componentType: 5126, count: 4, type: "VEC3", min: [-1, -0.3, -NZ * 3 - 1], max: [NX * 1.25 + 1, -0.3, 1] },
      { bufferView: 4, componentType: 5125, count: 6, type: "SCALAR" }], bufferViews: views, buffers: [{ byteLength: bin.length }] };
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]); bin = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.writeUInt32LE(type, 4); return b; };
  const all = Buffer.concat([head, ch(js.length, 0x4e4f534a), js, ch(bin.length, 0x004e4942), bin]); return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

const gltf = await new Promise((res, rej) => new GLTFLoader().parse(instancedGlb(), "", res, rej));
const root = new THREE.Group(); gltf.scene.rotation.x = Math.PI / 2; root.add(gltf.scene); root.updateMatrixWorld(true); // as studio/app.js opens a glTF (y up -> z up)
const flat = flattenGltf(root); flat.updateMatrixWorld(true);
const inst = flat.children.filter((o) => o.isInstancedMesh); assert.equal(inst.length, 1, "the instanced racks stay one InstancedMesh");
assert.equal(inst[0].count, NX * NZ, `every rack instance is drawn (${inst[0].count} of ${NX * NZ})`);
assert.equal(flat.children.length, 3, "racks, slab and the mirrored rack");
const [x0, y0, z0, x1, y1, z1] = designBBox(flat);
assert.ok(x0 <= -1 && x1 >= 199 && x1 <= 201, `bounds reach the moved copy: x ${x0}..${x1}`); // mirrored: 200 - 0.6 .. 200
assert.ok(y0 <= 0 && y1 >= NZ * 3 - 0.5, `bounds cover every row of racks: y ${y0}..${y1}`); // glTF -z is model +y
assert.ok(Math.abs(z1 - 2.2) < 0.01 && Math.abs(z0 + 0.3) < 0.01, `heights: ${z0}..${z1}`); // racks 2.2 m tall on 0, slab at -0.3
const s = inst[0].boundingSphere; assert.ok(s && s.radius > 70, "the culling sphere covers all instances, so no rack is culled when all are on screen");
const mir = flat.children.find((o) => /mirrored/.test(o.userData.name)); assert.ok(mir.matrixWorld.determinant() < 0, "the mirrored copy keeps its mirror (faces drawn the right way round)");
console.log(`glb view OK: ${inst[0].count} instanced racks kept, mirrored and moved copies placed, bounds and culling sphere over every instance`);

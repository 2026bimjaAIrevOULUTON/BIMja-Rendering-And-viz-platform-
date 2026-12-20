// .bimja runtime for the local rendering studio (three.js). Opens one or more .bimja files (batches federate in place) and keeps
// the screen whole while it streams:
//   1. the overview of every model loads first and is always drawn: the whole site is on screen in seconds;
//   2. cells near and large in view load their full detail in a worker (bimja-worker.js), within a triangle budget;
//   3. a cell's overview is hidden in the same frame its detail is added, and shown again before its detail is removed,
//      so there is never an empty area, and detail never flickers in and out (planCells keeps a margin before letting go).
// Model frame (metres, +Z up) sits under one group turned to three's +Y up. Format: docs/BIMJA-FORMAT.md.
import * as THREE from "three";
import { openBimjaReader, decodeOverview, browserInflate } from "./bimja-decode.js";
import { planCells, ByteCache, batchShift } from "./bimja-plan.js";

/** A random-access reader for a File or Blob picked in the browser. */
export const fileSource = (file) => ({ name: file.name, size: file.size, read: async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer()) });
/** A reader over HTTP range requests (the studio's own server: /api/bimja/file). */
export const urlSource = (name, url, size, headers = {}) => ({ name, size, read: async (o, n) => { const r = await fetch(url, { headers: { ...headers, Range: `bytes=${o}-${o + n - 1}` } }); if (!r.ok) throw new Error(`HTTP ${r.status} reading ${name}`); return new Uint8Array(await r.arrayBuffer()); } });

const toThree = (b) => new THREE.Box3(new THREE.Vector3(b[0], b[2], -b[4]), new THREE.Vector3(b[3], b[5], -b[1]));

export class BimjaRuntime {
  /**
   * opts: scene, camera, materialFor(model, materialId) -> THREE.Material, onChange() (ask for a frame), budget (placed triangles in detail),
   * repeat (instances of one mesh in a cell before it is drawn by instancing), concurrency.
   */
  constructor({ scene, camera, materialFor, onChange = () => {}, budget = 15_000_000, repeat = 8, concurrency = 2 } = {}) {
    Object.assign(this, { scene, camera, materialFor, onChange, budget, repeat, concurrency });
    this.root = new THREE.Group(); this.root.name = "bimja"; this.root.rotation.x = -Math.PI / 2; scene.add(this.root);
    this.models = []; this.loading = 0; this.queue = []; this.raw = new ByteCache(256 * 1024 * 1024); this.nextId = 1; this.pending = new Map();
    this.worker = new Worker(new URL("./bimja-worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }) => { const p = this.pending.get(data.id); if (!p) return; this.pending.delete(data.id); data.type === "error" ? p.no(new Error(data.error)) : p.ok(data.batches); };
    this.overviewMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    this.frustum = new THREE.Frustum(); this.lastPlan = 0; this.stats = { cells: 0, detail: 0, loading: 0, triangles: 0, overview: 0, errors: 0 };
  }

  /** Open a .bimja (a source from fileSource or urlSource). Returns the model. */
  async add(source) {
    const r = await openBimjaReader(source.read, source.size, browserInflate); const m = r.manifest;
    const model = { id: `m${this.nextId++}`, name: source.name, source, reader: r, manifest: m, group: new THREE.Group(), cells: [], elements: null, properties: null };
    model.group.name = source.name; this.root.add(model.group); this.models.push(model);
    const shift = batchShift(this.models.map((x) => x.manifest)); this.models.forEach((x, k) => x.group.position.set(...shift[k]));
    const ov = decodeOverview(await r.chunk(m.overview?.chunk || "overview")); const byCell = new Map(ov.map((o) => [o.cell, o]));
    for (const info of m.cells) {
      const cell = { key: `${model.id}:${info.id}`, model, info, bbox: info.bbox, triangles: info.triangles, state: "overview", detail: null, overview: null, lastUsed: 0, box3: null };
      const o = byCell.get(info.id);
      if (o && o.indices.length) { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(o.positions, 3)); g.setAttribute("color", new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(o.colors, 4), 3, 0, true)); // RGB of the RGBA colours g.setIndex(new THREE.BufferAttribute(o.indices, 1)); g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, this.overviewMaterial); mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { overview: true, cell }; cell.overview = mesh; model.group.add(mesh); this.stats.overview += o.indices.length / 3; }
      model.cells.push(cell);
    }
    this.stats.cells += model.cells.length; this.onChange(); this.plan(true);
    return model;
  }

  /** Remove every model. */
  clear() { for (const m of this.models) { this.worker.postMessage({ type: "forget", model: m.id }); m.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); this.root.remove(m.group); }
    this.models = []; this.queue = []; this.stats = { cells: 0, detail: 0, loading: 0, triangles: 0, overview: 0, errors: 0 }; this.onChange(); }

  /** The models' box in three's frame. */
  box() { const b = new THREE.Box3(); this.root.updateMatrixWorld(true); for (const m of this.models) for (const c of m.cells) b.union(this.cellBox(c)); return b; }
  cellBox(c) { if (!c.box3) { c.box3 = toThree(c.bbox); c.box3.translate(new THREE.Vector3(c.model.group.position.x, c.model.group.position.z, -c.model.group.position.y)); } return c.box3; }
  /** The camera's position in the model frame. */
  cameraModel() { const p = this.camera.position; return [p.x, -p.z, p.y]; }

  /** Decide what to load and let go; call it every frame (it runs a few times a second at most). */
  plan(force = false) {
    const now = performance.now(); if (!force && now - this.lastPlan < 150) return; this.lastPlan = now;
    if (!this.models.length) return;
    this.camera.updateMatrixWorld(); this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    const all = this.models.flatMap((m) => m.cells.map((c) => { const s = m.group.position; return { key: c.key, cell: c, bbox: [c.bbox[0] + s.x, c.bbox[1] + s.y, c.bbox[2] + s.z, c.bbox[3] + s.x, c.bbox[4] + s.y, c.bbox[5] + s.z], triangles: c.triangles, state: c.state }; }));
    const byKey = new Map(all.map((x) => [x.key, x.cell]));
    const { want, drop } = planCells(all, this.cameraModel(), { budget: this.budget, inView: (b) => this.frustum.intersectsBox(toThree(b)) });
    for (const k of drop) this.unload(byKey.get(k));
    this.queue = want.map((k) => byKey.get(k));
    this.pump();
  }

  pump() { while (this.loading < this.concurrency && this.queue.length) { const c = this.queue.shift(); if (c.state === "overview") this.load(c); } }

  async chunkRaw(model, name) { const key = `${model.id}:${name}`; let b = this.raw.get(key); if (b) return b; const e = model.reader.manifest.chunkByName.get(name); b = { codec: e.codec, bytes: await model.source.read(e.offset, e.length) }; this.raw.set(key, b, e.length); return b; }

  async load(c) {
    c.state = "loading"; this.loading++; this.stats.loading = this.loading; const m = c.model; const version = m.overrides || 0;
    try {
      const cell = await this.chunkRaw(m, c.info.chunk); const pages = []; for (const p of c.info.pages) pages.push({ index: p, ...(await this.chunkRaw(m, m.manifest.pages[p].chunk)) });
      const id = this.nextId++; const batches = await new Promise((ok, no) => { this.pending.set(id, { ok, no }); this.worker.postMessage({ type: "cell", id, model: m.id, repeat: this.repeat, cell: { codec: cell.codec, bytes: cell.bytes }, pages: pages.map((p) => ({ index: p.index, codec: p.codec, bytes: p.bytes })) }); });
      if (c.state !== "loading" || !this.models.includes(m)) return; // cleared or let go meanwhile
      if ((m.overrides || 0) !== version) { c.state = "overview"; this.plan(true); return; } // built with old materials: load again
      const g = this.buildDetail(m, batches); g.userData = { cell: c }; c.detail = g; c.drawn = batches.triangles;
      m.group.add(g); if (c.overview) c.overview.visible = false; // the swap: detail in, overview out, same frame
      c.state = "detail"; this.stats.detail++; this.stats.triangles += batches.triangles; this.onChange();
    } catch (e) { console.warn("bimja cell", c.key, e); this.stats.errors++; if (c.state === "loading") c.state = "overview"; }
    finally { this.loading--; this.stats.loading = this.loading; this.pump(); }
  }

  unload(c) {
    if (!c || c.state !== "detail") return; if (c.overview) c.overview.visible = true; // overview back first
    c.model.group.remove(c.detail); c.detail.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); c.detail = null; c.state = "overview";
    this.stats.detail--; this.stats.triangles -= c.drawn || 0; this.onChange();
  }

  buildDetail(model, b) {
    const g = new THREE.Group();
    for (const x of b.merged) { const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(x.positions, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(x.normals, 3)); geo.setAttribute("uv", new THREE.BufferAttribute(x.uvs, 2)); geo.setIndex(new THREE.BufferAttribute(x.indices, 1)); geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.materialFor(model, x.material)); mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { model, triElement: x.triElement, material: x.material }; g.add(mesh); }
    for (const x of b.instanced) { const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(x.positions, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(x.normals, 3)); geo.setAttribute("uv", new THREE.BufferAttribute(x.uvs, 2)); geo.setIndex(new THREE.BufferAttribute(x.indices, 1));
      const n = x.elements.length; const mesh = new THREE.InstancedMesh(geo, this.materialFor(model, x.material), n); mesh.instanceMatrix.array.set(x.matrices); mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere();
      mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { model, elements: x.elements, material: x.material }; g.add(mesh); }
    return g;
  }

  /** Re-run the materials and visibility rules: send them to the worker and rebuild the cells in detail (their overview covers the gap). */
  setOverrides(model, { material, hidden } = {}) {
    model.overrides = (model.overrides || 0) + 1; this.worker.postMessage({ type: "overrides", model: model.id, material, hidden });
    for (const c of model.cells) if (c.state === "detail") { this.unload(c); }
    this.plan(true);
  }

  /** The element under a screen point: { model, element, point } or null. Uses detail where loaded (overview cells are not pickable). */
  pick(raycaster) {
    const targets = []; for (const m of this.models) for (const c of m.cells) if (c.detail) targets.push(c.detail);
    const hit = raycaster.intersectObjects(targets, true)[0]; if (!hit) return null; const u = hit.object.userData;
    const element = u.triElement ? u.triElement[hit.faceIndex] : u.elements ? u.elements[hit.instanceId] : null;
    return element == null ? null : { model: u.model, element, point: hit.point };
  }

  /** Element records of a model (loaded on first use). */
  async elements(model) { if (!model.elements) model.elements = await model.reader.json("elements"); return model.elements; }
  async properties(model) { if (!model.properties) model.properties = await model.reader.json("properties"); return model.properties; }

  /** Wait until nothing is loading or queued (for scripted renders: every cell the camera needs is in detail). */
  async settle(timeoutMs = 120000) { const t0 = performance.now(); this.plan(true); while ((this.loading || this.queue.length) && performance.now() - t0 < timeoutMs) { await new Promise((r) => setTimeout(r, 50)); this.plan(true); } return !this.loading && !this.queue.length; }
}

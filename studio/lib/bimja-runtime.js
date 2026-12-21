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
const SRGB = new Float32Array(256); for (let i = 0; i < 256; i++) { const c = i / 255; SRGB[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
/** RGBA bytes (sRGB) -> linear RGB floats, three per vertex. */
function linearColors(rgba) { const n = rgba.length / 4, out = new Float32Array(n * 3); for (let i = 0; i < n; i++) { out[i * 3] = SRGB[rgba[i * 4]]; out[i * 3 + 1] = SRGB[rgba[i * 4 + 1]]; out[i * 3 + 2] = SRGB[rgba[i * 4 + 2]]; } return out; }

export class BimjaRuntime {
  /**
   * opts: scene, camera, materialFor(model, materialId) -> THREE.Material, onChange() (ask for a frame), budget (placed triangles in detail),
   * repeat (instances of one mesh in a cell before it is drawn by instancing), concurrency.
   * style: set to a function (material, overview) -> material to draw every part with another material than its own (the
   * display styles: white model, hidden line, x-ray); call restyle() after changing it. null draws the materials as they are.
   */
  constructor({ scene, camera, materialFor, onChange = () => {}, budget = 15_000_000, repeat = 8, concurrency = 2 } = {}) {
    Object.assign(this, { scene, camera, materialFor, onChange, budget, repeat, concurrency });
    this.highlight = new Map(); // model -> Uint8Array, 1 for each element drawn highlighted (the selection)
    this.highlightMaterial = new THREE.MeshBasicMaterial({ color: 0xff1a1a, transparent: true, opacity: 0.78, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: false });
    this.root = new THREE.Group(); this.root.name = "bimja"; this.root.rotation.x = -Math.PI / 2; scene.add(this.root);
    this.models = []; this.loading = 0; this.queue = []; this.raw = new ByteCache(256 * 1024 * 1024); this.nextId = 1; this.pending = new Map();
    this.worker = new Worker(new URL("./bimja-worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data }) => { const p = this.pending.get(data.id); if (!p) return; this.pending.delete(data.id); data.type === "error" ? p.no(new Error(data.error)) : p.ok(data.batches); };
    this.overviewMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    this.frustum = new THREE.Frustum(); this.lastPlan = 0; this.stats = { cells: 0, detail: 0, loading: 0, triangles: 0, overview: 0, errors: 0 };
    this.style = null;
  }
  /** The material a part is drawn with: its own, or what the display style makes of it. */
  drawn(material, overview = false) { return this.style ? this.style(material, overview) || material : material; }
  /** Give every mesh on screen the material the current style draws it with. Geometry stays as it is, so this is instant. */
  restyle() {
    for (const m of this.models) m.group.traverse((o) => { if (!o.isMesh) return; const u = o.userData;
      if (u.overview) o.material = this.drawn(this.overviewMaterial, true); else if (u.model && u.material != null) o.material = this.drawn(this.materialFor(u.model, u.material)); });
    this.onChange();
  }

  /** Open a .bimja (a source from fileSource or urlSource). Returns the model. */
  async add(source) {
    const r = await openBimjaReader(source.read, source.size, browserInflate); const m = r.manifest;
    const model = { id: `m${this.nextId++}`, name: source.name, source, reader: r, manifest: m, group: new THREE.Group(), cells: [], elements: null, properties: null };
    model.group.name = source.name; this.root.add(model.group); this.models.push(model);
    if (this.models.length === 1 || !this.origin) this.origin = [...(m.origin_offset_m || [0, 0, 0])]; // the scene's frame: where the first model stands. It stays when that model is removed, so views, videos and the section box keep their place
    this.place();
    const ov = decodeOverview(await r.chunk(m.overview?.chunk || "overview")); const byCell = new Map(ov.map((o) => [o.cell, o]));
    for (const info of m.cells) {
      const cell = { key: `${model.id}:${info.id}`, model, info, bbox: info.bbox, triangles: info.triangles, state: "overview", detail: null, overview: null, lastUsed: 0, box3: null };
      const o = byCell.get(info.id);
      if (o && o.indices.length) { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(o.positions, 3)); g.setAttribute("color", new THREE.BufferAttribute(linearColors(o.colors), 3)); // the file's sRGB bytes as linear RGB, so the overview has the same colours as the detail
        g.setIndex(new THREE.BufferAttribute(o.indices, 1)); g.computeVertexNormals();
        const mesh = new THREE.Mesh(g, this.drawn(this.overviewMaterial, true)); mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { overview: true, cell }; cell.overview = mesh; model.group.add(mesh); this.stats.overview += o.indices.length / 3; }
      model.cells.push(cell);
    }
    for (const x of this.models) for (const c of x.cells) c.box3 = null; // batches may have moved to line up
    this.stats.cells += model.cells.length; this.onChange(); this.plan(true);
    return model;
  }

  /** Remove one model from the scene (the others stay where they are). */
  remove(model) {
    const k = this.models.indexOf(model); if (k < 0) return; for (const c of model.cells) { this.dropHighlight(c); if (c.state === "detail") { this.stats.detail--; this.stats.triangles -= c.drawn || 0; } c.state = "gone"; }
    this.worker.postMessage({ type: "forget", model: model.id }); model.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); }); this.root.remove(model.group);
    this.models.splice(k, 1); this.highlight.delete(model); this.queue = this.queue.filter((c) => c.model !== model); this.stats.cells -= model.cells.length; this.stats.overview -= model.cells.reduce((n, c) => n + (c.overview ? c.overview.geometry.index.count / 3 : 0), 0);
    if (!this.models.length) this.origin = null;
    this.place(); this.onChange(); this.plan(true);
  }
  /** Put every model where it stands in the scene's frame (models exported with different origin offsets line up). */
  place() { if (!this.models.length) return; const shift = batchShift(this.models.map((x) => x.manifest), this.origin || undefined); this.models.forEach((x, i) => { x.group.position.set(...shift[i]); for (const c of x.cells) c.box3 = null; }); }
  /** Use a frame saved with a project ([x, y, z], an origin offset in metres): what was saved in it (views, videos, section box) is in place again whichever model is opened first. */
  setOrigin(o) { if (!Array.isArray(o) || o.length !== 3 || !o.every(Number.isFinite) || !this.models.length) return false; if (this.origin && o.every((v, i) => Math.abs(v - this.origin[i]) < 1e-6)) return false; this.origin = [...o]; this.place(); this.onChange(); this.plan(true); return true; }
  /** Remove every model. */
  clear() { for (const m of [...this.models]) this.remove(m); this.origin = null; this.queue = []; this.stats = { cells: 0, detail: 0, loading: 0, triangles: 0, overview: 0, errors: 0 }; this.onChange(); }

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
    const all = this.models.filter((m) => m.group.visible).flatMap((m) => m.cells.map((c) => { const s = m.group.position; return { key: c.key, cell: c, bbox: [c.bbox[0] + s.x, c.bbox[1] + s.y, c.bbox[2] + s.z, c.bbox[3] + s.x, c.bbox[4] + s.y, c.bbox[5] + s.z], triangles: c.triangles, state: c.state }; }));
    const byKey = new Map(all.map((x) => [x.key, x.cell]));
    const { want, drop } = planCells(all, this.cameraModel(), { budget: this.budget, inView: (b) => this.frustum.intersectsBox(toThree(b)), finalView: this.final > 0 });
    for (const k of drop) this.unload(byKey.get(k));
    this.queue = want.map((k) => byKey.get(k)).filter((c) => !(c.retryAt > now)); // a cell that failed to load waits before it is tried again
    this.pump();
  }

  pump() { while (this.loading < this.concurrency && this.queue.length) { const c = this.queue.shift(); if (c.state === "overview") this.load(c); } }

  async chunkRaw(model, name) { const key = `${model.id}:${name}`; let b = this.raw.get(key); if (b) return b; const e = model.reader.manifest.chunkByName.get(name); b = { codec: e.codec, bytes: await model.source.read(e.offset, e.length) }; this.raw.set(key, b, e.length); return b; }

  async load(c) {
    c.state = "loading"; this.loading++; this.stats.loading = this.loading; const m = c.model; const version = m.overrides || 0;
    try {
      const cell = await this.chunkRaw(m, c.info.chunk); const pages = []; for (const p of c.info.pages) pages.push({ index: p, ...(await this.chunkRaw(m, m.manifest.pages[p].chunk)) });
      const id = this.nextId++; const batches = await new Promise((ok, no) => { this.pending.set(id, { ok, no }); this.worker.postMessage({ type: "cell", id, model: m.id, repeat: this.repeat, cell: { codec: cell.codec, bytes: cell.bytes }, pages: pages.map((p) => ({ index: p.index, codec: p.codec, bytes: p.bytes })) }); });
      if (c.state !== "loading" || !this.models.includes(m)) return; // removed or let go meanwhile
      if ((m.overrides || 0) !== version) { c.state = "overview"; this.plan(true); return; } // built with old materials: load again
      const g = this.buildDetail(m, batches); g.userData = { cell: c }; c.detail = g; c.drawn = batches.triangles;
      m.group.add(g); if (c.overview) c.overview.visible = false; // the swap: detail in, overview out, same frame
      c.state = "detail"; this.stats.detail++; this.stats.triangles += batches.triangles; this.buildHighlight(c); this.onChange();
      c.fails = 0;
    } catch (e) { console.warn("bimja cell", c.key, e); this.stats.errors++; c.fails = (c.fails || 0) + 1;
      if (c.state === "loading") { if (c.fails >= 3) { c.state = "failed"; this.stats.failed = (this.stats.failed || 0) + 1; this.onChange(); } else { c.state = "overview"; c.retryAt = performance.now() + 500 * 2 ** c.fails; } } } // three tries, then it stays as its overview and is not asked for again (retryFailed)
    finally { this.loading--; this.stats.loading = this.loading; this.pump(); }
  }

  unload(c) {
    if (!c || c.state !== "detail") return; if (c.overview) c.overview.visible = true; // overview back first
    this.dropHighlight(c); c.model.group.remove(c.detail); c.detail.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); }); c.detail = null; c.state = "overview";
    this.stats.detail--; this.stats.triangles -= c.drawn || 0; this.onChange();
  }

  buildDetail(model, b) {
    const g = new THREE.Group();
    for (const x of b.merged) { const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(x.positions, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(x.normals, 3)); geo.setAttribute("uv", new THREE.BufferAttribute(x.uvs, 2)); geo.setIndex(new THREE.BufferAttribute(x.indices, 1)); geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, this.drawn(this.materialFor(model, x.material))); mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { model, triElement: x.triElement, material: x.material }; g.add(mesh); }
    for (const x of b.instanced) { const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(x.positions, 3)); geo.setAttribute("normal", new THREE.BufferAttribute(x.normals, 3)); geo.setAttribute("uv", new THREE.BufferAttribute(x.uvs, 2)); geo.setIndex(new THREE.BufferAttribute(x.indices, 1));
      const n = x.elements.length; const mesh = new THREE.InstancedMesh(geo, this.drawn(this.materialFor(model, x.material)), n); mesh.instanceMatrix.array.set(x.matrices); mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere();
      mesh.castShadow = mesh.receiveShadow = true; mesh.userData = { model, elements: x.elements, material: x.material }; g.add(mesh); }
    return g;
  }

  /** Re-run the materials and visibility rules: send them to the worker and rebuild the cells in detail (their overview covers the gap). */
  setOverrides(model, { material, auto, keep, hidden } = {}) {
    model.overrides = (model.overrides || 0) + 1; this.worker.postMessage({ type: "overrides", model: model.id, material, auto, keep, hidden });
    for (const c of model.cells) if (c.state === "detail") { this.unload(c); }
    this.plan(true);
  }

  /**
   * The element under a screen point: { model, element, point } or null. Uses detail where loaded (overview cells are not pickable).
   * Cells are tried nearest first along the ray and the search stops at the first cell behind the nearest hit, so a click on a
   * heavy model does not walk every triangle in detail. quick: for navigation (the point a drag turns around): gives up after
   * about 30 ms and skips the second, thorough pass; the caller then falls back to the model's box.
   */
  pick(raycaster, { quick = false } = {}) {
    const ray = raycaster.ray, at = new THREE.Vector3(), cand = [], t0 = performance.now();
    for (const m of this.models) if (m.group.visible) for (const c of m.cells) if (c.detail) { const b = this.cellBox(c); if (b.containsPoint(ray.origin)) cand.push({ c, d: 0 }); else if (ray.intersectBox(b, at)) cand.push({ c, d: at.distanceTo(ray.origin) }); }
    cand.sort((a, b) => a.d - b.d); let hit = null;
    for (const x of cand) { if (hit && x.d > hit.distance) break; if (quick && performance.now() - t0 > 30) break; const h = raycaster.intersectObject(x.c.detail, true)[0]; if (h && (!hit || h.distance < hit.distance)) hit = h; }
    if (!hit && !quick) { const all = []; for (const x of cand) all.push(x.c.detail); hit = raycaster.intersectObjects(all, true)[0] || null; } // geometry reaching outside its cell's box
    if (!hit) return null; const u = hit.object.userData;
    const element = u.triElement ? u.triElement[hit.faceIndex] : u.elements ? u.elements[hit.instanceId] : null;
    const own = u.model && u.material != null ? this.materialFor(u.model, u.material) : hit.object.material; // the part's own material, whatever style it is drawn in
    return element == null ? null : { model: u.model, element, point: hit.point, material: own?.name || null };
  }

  // ---------------------------------------------------------------- the selection, drawn highlighted
  /** Highlight these elements of a model (a Set or list of element indices; none clears it). Cells in detail show it; others show it once their detail loads. */
  setHighlight(model, elements) {
    const list = elements ? [...elements] : []; if (list.length) { let max = model.manifest.stats?.elements || 0; for (const e of list) if (e >= max) max = e + 1; const mask = new Uint8Array(max); for (const e of list) mask[e] = 1; this.highlight.set(model, mask); } else this.highlight.delete(model); // a byte per element: quick to test for every triangle in detail
    for (const c of model.cells) this.buildHighlight(c); this.onChange();
  }
  clearHighlight() { for (const m of [...this.highlight.keys()]) this.setHighlight(m, null); }
  dropHighlight(c) { const g = c.highlight; if (!g) return; c.model.group.remove(g); for (const o of g.children) { if (o.isInstancedMesh) o.dispose(); else { o.geometry.deleteAttribute("position"); o.geometry.deleteAttribute("normal"); o.geometry.dispose(); } } c.highlight = null; }
  buildHighlight(c) {
    this.dropHighlight(c); const mask = this.highlight.get(c.model); if (!mask || !c.detail) return; const g = new THREE.Group(); g.renderOrder = 5; const set = { has: (e) => mask[e] === 1 };
    for (const mesh of c.detail.children) { const u = mesh.userData;
      if (u.triElement) { const te = u.triElement, src = mesh.geometry.index.array; let n = 0; for (let t = 0; t < te.length; t++) if (set.has(te[t])) n++; if (!n) continue;
        const idx = new src.constructor(n * 3); let o = 0; for (let t = 0; t < te.length; t++) if (set.has(te[t])) { idx[o++] = src[t * 3]; idx[o++] = src[t * 3 + 1]; idx[o++] = src[t * 3 + 2]; }
        const geo = new THREE.BufferGeometry(); geo.setAttribute("position", mesh.geometry.attributes.position); geo.setAttribute("normal", mesh.geometry.attributes.normal); geo.setIndex(new THREE.BufferAttribute(idx, 1)); /* position and normal are shared with the cell's mesh, not copied */ geo.boundingSphere = mesh.geometry.boundingSphere; const h = new THREE.Mesh(geo, this.highlightMaterial); h.renderOrder = 5; g.add(h); }
      else if (u.elements) { const pick = []; for (let k = 0; k < u.elements.length; k++) if (set.has(u.elements[k])) pick.push(k); if (!pick.length) continue;
        const h = new THREE.InstancedMesh(mesh.geometry, this.highlightMaterial, pick.length); const M = new THREE.Matrix4(); pick.forEach((k, i) => { mesh.getMatrixAt(k, M); h.setMatrixAt(i, M); }); h.instanceMatrix.needsUpdate = true; h.computeBoundingSphere(); h.renderOrder = 5; g.add(h); } }
    if (g.children.length) { c.highlight = g; c.model.group.add(g); }
  }
  /** The box of some elements in three's frame (from the element records' boxes), or null: to look at a selection. */
  async elementsBox(model, list) { const els = await this.elements(model); const b = new THREE.Box3(); const s = model.group.position; for (const e of list) { const bb = els[e]?.bbox; if (!bb) continue; b.union(toThree([bb[0] + s.x, bb[1] + s.y, bb[2] + s.z, bb[3] + s.x, bb[4] + s.y, bb[5] + s.z])); } return b.isEmpty() ? null : b; }

  /** Element records of a model (loaded on first use). */
  async elements(model) { if (!model.elements) model.elements = await model.reader.json("elements"); return model.elements; }
  async properties(model) { if (!model.properties) model.properties = await model.reader.json("properties"); return model.properties; }

  /** Try again the cells that failed to load (after the file is back, or when the person asks). */
  retryFailed() { let n = 0; for (const m of this.models) for (const c of m.cells) { if (c.state === "failed") { c.state = "overview"; n++; } c.fails = 0; c.retryAt = 0; } this.stats.failed = 0; if (n) this.plan(true); return n; }
  /** For a picture being rendered (count up before, down after): every cell in view is wanted in detail, however small it looks. */
  setFinal(on) { this.final = Math.max(0, (this.final || 0) + (on ? 1 : -1)); this.plan(true); }
  /** How complete the picture on screen is: the cells in view, how many are in detail, drawn simplified (their overview: over the detail budget, or too small to matter), still loading, or failed to load. */
  readiness() {
    this.camera.updateMatrixWorld(); this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)); const r = { in_view: 0, detail: 0, simplified: 0, loading: 0, failed: 0 };
    for (const m of this.models) if (m.group.visible) for (const c of m.cells) { if (!this.frustum.intersectsBox(this.cellBox(c))) continue; r.in_view++; if (c.state === "detail") r.detail++; else if (c.state === "failed") r.failed++; else if (c.state === "loading" || this.queue.includes(c)) r.loading++; else r.simplified++; }
    return { ...r, complete: r.detail === r.in_view };
  }
  /** Wait until nothing is loading or queued (for scripted renders: every cell the camera needs is in detail). */
  async settle(timeoutMs = 120000) { const t0 = performance.now(); const waiting = () => this.loading || this.queue.length || this.models.some((m) => m.cells.some((c) => c.retryAt > performance.now() && c.state === "overview")); this.plan(true); while (waiting() && performance.now() - t0 < timeoutMs) { await new Promise((r) => setTimeout(r, 50)); this.plan(true); } return !waiting(); }
}

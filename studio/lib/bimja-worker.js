// Web Worker for the rendering studio: inflates and decodes .bimja cells and pages, and builds draw batches
// (studio/lib/bimja-decode.js), so the page stays smooth while detail streams in. Decoded pages are cached here.
import { decodeCell, decodePage, buildCellBatches, browserInflate } from "./bimja-decode.js";

const pages = new Map(); let pageBytes = 0; const PAGE_LIMIT = 768 * 1024 * 1024; // decoded prototypes kept for reuse by neighbouring cells
const overrides = new Map(); // model id -> { material, auto: Int32Array (per element, -1 = none), keep: Uint8Array (per file material), hidden: Uint8Array }
const inflate = (e) => (e.codec === "gzip" ? browserInflate(e.bytes) : e.bytes);

function cachePage(key, map, size) {
  pages.set(key, { map, size }); pageBytes += size;
  for (const [k, v] of pages) { if (pageBytes <= PAGE_LIMIT || pages.size <= 1) break; pages.delete(k); pageBytes -= v.size; }
}

self.onmessage = async ({ data }) => {
  if (data.type === "overrides") { overrides.set(data.model, { material: data.material || null, auto: data.auto || null, keep: data.keep || null, hidden: data.hidden || null }); return; }
  if (data.type === "forget") { for (const k of [...pages.keys()]) if (k.startsWith(`${data.model}:`)) { pageBytes -= pages.get(k).size; pages.delete(k); } overrides.delete(data.model); return; }
  if (data.type !== "cell") return;
  try {
    const cell = decodeCell(await inflate(data.cell)); const protos = new Map();
    for (const p of data.pages) { const key = `${data.model}:${p.index}`; let e = pages.get(key);
      if (e) { pages.delete(key); pages.set(key, e); } else { const raw = await inflate(p); e = { map: decodePage(raw), size: raw.length * 1.6 }; cachePage(key, e.map, e.size); }
      for (const [id, pr] of e.map) protos.set(id, pr); }
    const ov = overrides.get(data.model);
    const b = buildCellBatches(cell, protos, { repeat: data.repeat || 8,
      // a rule wins; else a material edited in the material editor stays itself; else the automatic material; else the file's own
      materialOf: ov?.material || ov?.auto ? (i, m) => { const e = cell.element[i]; const o = ov.material ? ov.material[e] : -1; if (o >= 0) return o; if (ov.keep && ov.keep[m]) return m; const a = ov.auto ? ov.auto[e] : -1; return a >= 0 ? a : m; } : null,
      hidden: ov?.hidden ? (e) => ov.hidden[e] === 1 : null });
    const t = []; for (const g of b.merged) t.push(g.positions.buffer, g.normals.buffer, g.uvs.buffer, g.indices.buffer, g.triElement.buffer);
    for (const g of b.instanced) t.push(g.positions.buffer, g.normals.buffer, g.uvs.buffer, g.indices.buffer, g.matrices.buffer, g.elements.buffer);
    self.postMessage({ type: "cell", id: data.id, batches: b }, t);
  } catch (e) { self.postMessage({ type: "error", id: data.id, error: e.message || String(e) }); }
};

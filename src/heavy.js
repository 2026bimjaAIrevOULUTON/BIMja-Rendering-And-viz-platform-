// Heavy models: what lets a large federated Navisworks export (tens of millions of triangles) reach the web viewer.
//
// The normal path builds the whole scene in memory and writes scene.json, model.ifc and model.frag in one piece. Past a
// few million triangles that breaks: Node cannot make a JSON or IFC string over about 512 MB, so the export stopped
// before the Fragments step and the viewer had nothing to open. The heavy path instead:
//   - reads model.glb range by range (openGlb), never the whole file;
//   - writes scene.json element by element (for Blender), and scene-index.ndjson: one line per element with its
//     bounding box, which Node reads instead of the full geometry for viewpoints, sketched paths and update diffs;
//   - writes the Fragments model in parts (fragments/part-001.frag ...), each made from its own small IFC, listed in
//     fragments/index.json. The viewer opens every part into one scene.
import { openSync, writeSync, closeSync, readFileSync, existsSync, rmSync, statSync } from "node:fs"; import { join } from "node:path";

export const SCENE_INDEX = "scene-index.ndjson";
export const PARTS_DIR = "fragments";
export const PARTS_INDEX = "index.json";
export const PARTS_FORMAT = "bimja-fragments-parts";
/** Exports with more triangles than this take the heavy path (BIMJA_HEAVY_TRIANGLES overrides). */
export const heavyTriangles = () => Number(process.env.BIMJA_HEAVY_TRIANGLES) || 3_000_000;
/** Triangles per Fragments part (BIMJA_FRAGMENT_PART_TRIANGLES overrides). Each part's IFC stays well under Node's string limit. */
export const partTriangles = () => Number(process.env.BIMJA_FRAGMENT_PART_TRIANGLES) || 1_500_000;

/** Buffered writes to a file, so a scene of any size is written without one big string. */
export function fileWriter(file) {
  const fd = openSync(file, "w"); let buf = [], len = 0, bytes = 0;
  const flush = () => { if (!len) return; const b = Buffer.from(buf.join("")); writeSync(fd, b); bytes += b.length; buf = []; len = 0; };
  return { write(s) { buf.push(s); len += s.length; if (len > 8 * 1024 * 1024) flush(); }, close() { flush(); closeSync(fd); return bytes; } };
}

/** One index line: what Node needs about an element without its triangles. */
export function indexLine(el, bbox, triangles) {
  const o = { id: el.id, name: el.name, ifc_class: el.ifc_class, discipline: el.discipline, bbox, triangles };
  for (const k of ["material", "render_material", "color", "category", "source_layer", "source_file"]) if (el[k] != null) o[k] = el[k];
  return o;
}

/** A box (8 corners, 12 triangles) standing in for an element's geometry in a light scene. */
export function boxPart([x0, y0, z0, x1, y1, z1], material = null) {
  return { material, verts: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    faces: [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]] };
}

/** Each line of an NDJSON file, parsed, without turning the whole file into one string. */
export function* ndjsonLines(file) {
  const b = readFileSync(file); let at = 0;
  while (at < b.length) { let nl = b.indexOf(10, at); if (nl < 0) nl = b.length; if (nl > at) yield JSON.parse(b.toString("utf8", at, nl)); at = nl + 1; }
}

/**
 * The light scene of a heavy project: every element with a box for its geometry (from scene-index.ndjson). Good for
 * camera work (viewpoints, walkthrough framing, sketched paths, floors) and update diffs; not for rendering.
 */
export function readLightScene(dir) {
  let head = null; const elements = [];
  for (const o of ndjsonLines(join(dir, SCENE_INDEX))) {
    if (o._scene) { head = o._scene; continue; }
    const { bbox, triangles, ...el } = o; el.parts = bbox ? [boxPart(bbox, el.material || null)] : []; el.triangles = triangles; elements.push(el);
  }
  return { ...(head || { format: "bimja-render-scene", version: 1, units: "m", up: "z", levels: [], materials: {} }), elements, light: true };
}
/** True when the project in dir was written by the heavy path (its scene.json is only for Blender). */
export const isHeavy = (dir) => existsSync(join(dir, SCENE_INDEX));
/** Ids of the elements in a project, read from the index when the project is heavy. */
export function projectIds(dir, sceneFile) {
  if (isHeavy(dir)) { const ids = []; for (const o of ndjsonLines(join(dir, SCENE_INDEX))) if (!o._scene) ids.push(o.id); return ids; }
  return JSON.parse(readFileSync(sceneFile, "utf8")).elements.map((e) => e.id);
}
/** The project's Fragments: { kind: "single", file } (model.frag), { kind: "parts", index, parts } or null. */
export function projectFragments(dir) {
  const idx = join(dir, PARTS_DIR, PARTS_INDEX);
  if (existsSync(idx)) { const j = JSON.parse(readFileSync(idx, "utf8")); return { kind: "parts", index: idx, parts: j.parts.length, bytes: j.bytes, triangles: j.triangles }; }
  const f = join(dir, "model.frag"); return existsSync(f) ? { kind: "single", file: f, bytes: statSync(f).size } : null;
}
/** Remove what the other path wrote, so the viewer never opens a stale model. */
export function clearHeavy(dir) { rmSync(join(dir, SCENE_INDEX), { force: true }); rmSync(join(dir, PARTS_DIR), { recursive: true, force: true }); }
export function clearSingle(dir) { for (const f of ["model.frag", "model.ifc"]) rmSync(join(dir, f), { force: true }); }

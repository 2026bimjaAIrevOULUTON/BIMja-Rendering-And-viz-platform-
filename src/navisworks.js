// Navisworks bridge, Node side. The add-in in navisworks/ runs inside Navisworks Manage or Simulate on Windows and
// exports the current selection to a folder:
//   model.glb        glTF 2.0 binary, metres, +Y up (the glTF frame), one node per Navisworks item with extras
//   manifest.json    format "bimja-navisworks-export", units, origin offset, counts, warnings, and (version 2) whether the
//                    export is complete: every selected item is either in model.glb or listed under omitted with a reason
//   viewpoints.json  saved viewpoints (folders become walkthroughs), in the model frame: metres, z up, offset removed
// This module talks to that add-in over 127.0.0.1, and turns an export folder into a BIMja render scene, shots and
// render jobs, and optionally an IFC4 file and a Fragments (.frag) model for the web viewer. See docs/NAVISWORKS-BRIDGE.md.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs"; import { join, resolve, isAbsolute } from "node:path"; import { homedir } from "node:os";
import { readGlbMeshes } from "./glb.js"; import { sceneToIfc } from "./ifc.js"; import { ifcToFragments, fragmentsAvailable } from "./fragments.js";
import { autoShots } from "../studio/lib/shots.js";

export const EXPORT_FORMAT = "bimja-navisworks-export";
export const BRIDGE_PORT = 7790;
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r4 = (n) => Math.round(n * 1e4) / 1e4;

// ------------------------------------------------------------------ categories -> IFC class, discipline, render role
// Tested against the item's Revit or Navisworks category first, then its class, type and parent names. First match wins.
// `part` is a part material the Blender worker knows (PART_ROLE in blender/cycles_render.py), used by the presentation look.
export const CATEGORY_RULES = [
  [/mullion/i, "IfcMember", "A", "Frame"], [/curtain|glazing|glass/i, "IfcCurtainWall", "A", "Curtain"], [/window|skylight/i, "IfcWindow", "A", "Window"],
  [/door/i, "IfcDoor", "A", "Door"], [/railing|handrail|balustrade|guardrail/i, "IfcRailing", "A", "Rail"], [/stair|landing/i, "IfcStair", "A", "Stair"],
  [/ramp/i, "IfcRamp", "A", null], [/roof|soffit|fascia|gutter/i, "IfcRoof", "A", null], [/ceiling/i, "IfcCovering", "A", null],
  [/column/i, "IfcColumn", "S", null], [/framing|beam|joist|brac|truss|girder/i, "IfcBeam", "S", null], [/foundation|footing|pile|pad/i, "IfcFooting", "S", null],
  [/floor|slab|deck/i, "IfcSlab", "S", null], [/wall|partition/i, "IfcWall", "A", null],
  [/duct|air terminal/i, "IfcDuctSegment", "M", null], [/pipe|plumbing|sprinkler|fitting/i, "IfcPipeSegment", "M", null], [/cable tray|conduit/i, "IfcCableCarrierSegment", "E", null],
  [/lighting|luminaire|light fixture/i, "IfcLightFixture", "E", null], [/furniture|casework|furnishing|seating/i, "IfcFurniture", "A", "Timber"],
  [/topograph|toposolid|terrain|site|planting|tree|hardscape/i, "IfcGeographicElement", "L", null], [/mechanical|electrical|equipment/i, "IfcBuildingElementProxy", "M", null],
];
/** Map what Navisworks says about an item to { ifc_class, discipline, part }. */
export function classify(info = {}) {
  const texts = [info.category, info.class_name, info.type, ...(info.parents || [])].filter((s) => typeof s === "string" && s);
  for (const t of texts) for (const [re, ifc_class, discipline, part] of CATEGORY_RULES) if (re.test(t)) return { ifc_class, discipline, part };
  return { ifc_class: "IfcBuildingElementProxy", discipline: "A", part: null };
}

// ------------------------------------------------------------------ export folder -> BIMja render scene
/**
 * Read an export folder: { dir, manifest, glb (path), viewpoints, completeness }.
 * An export that left items out (manifest complete: false) is refused with code "incomplete_export" until someone looks
 * at the omissions and accepts them (acceptExport, `bimja-render navisworks accept <dir>`), or allowIncomplete is passed.
 * Exports from add-ins older than this check (manifest version 1) carry no completeness record: they are read as before,
 * with a warning that nothing confirms they are complete.
 */
export function readExport(dir, { allowIncomplete = false } = {}) {
  dir = resolve(dir); if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`export folder not found: ${dir}`);
  const glb = join(dir, "model.glb"); if (!existsSync(glb)) fail(`no model.glb in ${dir} (export a selection from Navisworks first)`);
  const read = (f) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : null);
  const manifest = read("manifest.json") || { format: EXPORT_FORMAT, version: 1, note: "no manifest.json: assumed metres and no origin offset" };
  if (manifest.format && manifest.format !== EXPORT_FORMAT) fail(`manifest.json format is ${manifest.format}, expected ${EXPORT_FORMAT}`);
  const completeness = exportCompleteness(manifest);
  if (completeness.status === "incomplete" && !allowIncomplete) {
    const first = (manifest.omitted || []).slice(0, 5).map((o) => `${o.name || o.id}: ${o.reason}`).join("; ");
    fail(`this Navisworks export left out ${completeness.omitted} of ${completeness.selected ?? "?"} selected items (${first}${completeness.omitted > 5 ? "; ..." : ""}). ` +
      `Nothing was changed. Check the list under omitted in ${join(dir, "manifest.json")}, then either fix the selection in Navisworks and send again, ` +
      `or accept the export as it is with \`bimja-render navisworks accept "${dir}"\` (MCP: navisworks_accept_export).`, "incomplete_export");
  }
  return { dir, manifest, glb, viewpoints: read("viewpoints.json")?.viewpoints || [], completeness };
}

/** What the manifest says about completeness: { status: complete | incomplete | accepted | unknown, omitted, selected, accepted_by }. */
export function exportCompleteness(m) {
  if (!m || !(m.version >= 2) || m.complete === undefined) return { status: "unknown", omitted: null, selected: m?.items ?? null, note: "exported before completeness was recorded (manifest version 1): send again from the updated add-in to check that nothing was left out" };
  const base = { omitted: m.omitted_count ?? (m.omitted || []).length, selected: m.selected_items ?? null };
  if (m.complete) return { status: "complete", ...base };
  if (m.accepted_incomplete) return { status: "accepted", ...base, accepted_by: m.accepted_incomplete.by, accepted_at: m.accepted_incomplete.at };
  return { status: "incomplete", ...base };
}

/** Record that someone looked at an incomplete export's omissions and chose to use it anyway. Returns the completeness. */
export function acceptExport(dir, { by = "user", reason } = {}) {
  const f = join(resolve(dir), "manifest.json"); if (!existsSync(f)) fail(`no manifest.json in ${dir}`);
  const m = JSON.parse(readFileSync(f, "utf8")); if (m.format !== EXPORT_FORMAT) fail(`${f} is not a Navisworks export manifest`);
  const c = exportCompleteness(m); if (c.status === "complete" || c.status === "unknown") return { ...c, changed: false };
  m.accepted_incomplete = { by: String(by).slice(0, 80), at: new Date().toISOString(), ...(reason ? { reason: String(reason).slice(0, 300) } : {}) };
  writeFileSync(f, JSON.stringify(m, null, 2)); return { ...exportCompleteness(m), changed: true };
}

/**
 * GLB meshes -> BIMja render scene (metres, z up). One element per Navisworks item (node extras.id), one part per mesh.
 * materials: "model" keeps the Navisworks colours (transparent ones render as glass);
 *            "presentation" drops them so the Blender worker picks materials from the IFC class (plaster walls, glass windows).
 */
export function exportToScene(dir, { materials = "model", project, allowIncomplete = false } = {}) {
  if (!["model", "presentation"].includes(materials)) fail("materials must be model or presentation");
  const ex = readExport(dir, { allowIncomplete }); const glb = readGlbMeshes(readFileSync(ex.glb)); const m = ex.manifest;
  checkAgainstManifest(glb, m);
  const scene = { format: "bimja-render-scene", version: 1, project: project || m.document?.title || m.source?.file || "Navisworks selection", units: "m", up: "z", levels: [], materials: {}, elements: [],
    source: { from: "navisworks", file: m.source?.file || null, exported: m.exported || null, origin_offset_m: m.origin_offset_m || [0, 0, 0], completeness: ex.completeness.status, note: "Presentation geometry exported from Navisworks. Not a survey or engineering output." } };
  const byId = new Map(); let triangles = 0, lines = 0, points = 0; const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const add = (me, i, kind) => {
    const x = me.extras || {}; const id = String(x.id ?? `nw${me.node ?? i}`).slice(0, 80);
    let el = byId.get(id);
    if (!el) { const c = classify(x); const mid = `nw-${me.color.slice(1)}${me.opacity < 1 ? `-t${Math.round(me.opacity * 100)}` : ""}`;
      if (materials === "model" && !scene.materials[mid]) scene.materials[mid] = { name: me.material && !/^colour /.test(me.material) ? me.material : `Navisworks colour ${me.color}`, color: me.color, opacity: r4(me.opacity), roughness: 0.7 };
      el = { id, name: String(x.name || me.name || id).slice(0, 200), ifc_class: c.ifc_class, discipline: c.discipline, material: x.material || null,
        render_material: materials === "model" ? mid : null, ...(materials === "model" ? { color: me.color } : {}),
        category: x.category || null, source_layer: x.layer || null, source_file: x.source_file || null, parts: [], _part: c.part };
      byId.set(id, el); scene.elements.push(el); }
    // Line and point parts keep only the vertices they use, so they do not carry the item's surface vertices too.
    const p = me.positions, remap = new Map(), verts = [];
    const vi = (k) => { let n = remap.get(k); if (n === undefined) { n = verts.length; remap.set(k, n); const v = [r4(p[k * 3]), r4(-p[k * 3 + 2]), r4(p[k * 3 + 1])]; verts.push(v);
      for (let c = 0; c < 3; c++) { if (v[c] < bbox[c]) bbox[c] = v[c]; if (v[c] > bbox[c + 3]) bbox[c + 3] = v[c]; } } return n; };
    const part = { material: materials === "presentation" ? el._part || x.material || null : x.material || el._part || null, verts, faces: [] };
    const idx = me.indices;
    if (kind === "triangles") { for (let k = 0; k < p.length / 3; k++) vi(k); // surfaces keep every vertex in order, as before
      for (let k = 0; k + 2 < idx.length; k += 3) part.faces.push([idx[k], idx[k + 1], idx[k + 2]]); triangles += part.faces.length; }
    else if (kind === "lines") { part.edges = []; for (let k = 0; k + 1 < idx.length; k += 2) part.edges.push([vi(idx[k]), vi(idx[k + 1])]); lines += part.edges.length; part.linework = true; }
    else { part.points = []; for (let k = 0; k < idx.length; k++) part.points.push(vi(idx[k])); points += part.points.length; part.linework = true; }
    el.parts.push(part);
  };
  // Node order keeps each item's parts together, whatever kind they are.
  const all = [...glb.meshes.map((me) => [me, "triangles"]), ...glb.lines.map((me) => [me, "lines"]), ...glb.points.map((me) => [me, "points"])].sort((a, b) => (a[0].node ?? 0) - (b[0].node ?? 0));
  all.forEach(([me, kind], i) => add(me, i, kind));
  for (const el of scene.elements) { delete el._part; if (el.parts.every((p) => p.linework)) el.linework_only = true; }
  const warnings = [...(m.warnings || [])]; const span = bbox[3] - bbox[0] + bbox[4] - bbox[1];
  if (ex.completeness.status === "unknown") warnings.push(ex.completeness.note);
  if (ex.completeness.status === "accepted") warnings.push(`${ex.completeness.omitted} selected items were left out of this export; accepted by ${ex.completeness.accepted_by} at ${ex.completeness.accepted_at}`);
  if (lines || points) warnings.push(`${lines} line segments and ${points} points kept as linework (${scene.elements.filter((e) => e.linework_only).length} elements are linework only); renders draw them as thin rods and dots`);
  if (!scene.elements.length) warnings.push("the export has no geometry (was anything selected?)");
  else if (span > 20000) warnings.push(`the model spans ${Math.round(span)} m: check units (manifest says ${m.units?.source || "unknown"}, scale ${m.units?.to_metres ?? "?"})`);
  else if (span < 0.05) warnings.push("the model is smaller than 5 cm: check units");
  return { scene, triangles, lines, points, completeness: ex.completeness, bbox: scene.elements.length ? bbox.map((n) => Math.round(n * 100) / 100) : null, warnings, viewpoints: ex.viewpoints, manifest: m };
}

/**
 * The GLB must hold what the manifest says it does. A mismatch means a damaged or mixed-up export folder (a model.glb
 * from one send next to the manifest of another), so it is refused rather than half-imported.
 */
export function checkAgainstManifest(glb, m) {
  if (!m || !(m.version >= 2)) return;
  const want = m.primitives || {}; const got = glb.counts; const diffs = [];
  for (const k of ["triangles", "lines", "points"]) if (want[k] != null && Number(want[k]) !== got[k]) diffs.push(`${k}: manifest ${want[k]}, model.glb ${got[k]}`);
  if (m.items != null && Number(m.items) !== got.nodes) diffs.push(`items: manifest ${m.items}, model.glb ${got.nodes}`);
  if (diffs.length) fail(`model.glb does not match manifest.json (${diffs.join("; ")}). The export folder is damaged or mixed up: send again from Navisworks.`, "export_mismatch");
}

// ------------------------------------------------------------------ viewpoints -> cameras, shots, jobs
/** Rotate v by unit quaternion q = [x, y, z, w]. */
export function rotate([x, y, z, w], v) { const n = Math.hypot(x, y, z, w) || 1; x /= n; y /= n; z /= n; w /= n;
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])]; }
/**
 * A Navisworks viewpoint -> { pos, target, up, fov }. Navisworks: Rotation3D (A, B, C, D) is a quaternion with D the scalar part,
 * applied to a camera that looks down -Z with +Y up; HeightField is the vertical field of view in radians (perspective).
 */
export function viewpointCamera(vp, { lookDistance = 10 } = {}) {
  const pos = vp.position; if (!Array.isArray(pos) || pos.length !== 3) fail(`viewpoint ${vp.name || "?"}: position [x, y, z] missing`);
  const q = vp.rotation || [0, 0, 0, 1]; const dir = rotate(q, [0, 0, -1]), up = rotate(q, [0, 1, 0]);
  const d = vp.focal_m > 0.5 && vp.focal_m < 2000 ? vp.focal_m : lookDistance;
  const fovDeg = vp.fov_v_deg ?? (vp.height_field_rad != null ? (vp.height_field_rad * 180) / Math.PI : 45);
  return { pos: pos.map(r4), target: pos.map((p, i) => r4(p + dir[i] * d)), up: up.map(r4), fov: Math.round(Math.max(6, Math.min(140, fovDeg)) * 100) / 100, orthographic: vp.projection === "orthographic" };
}
/** The Navisworks rotation (quaternion [A, B, C, D]) of a level camera at pos looking at target: the inverse of viewpointCamera. */
export function lookRotation(pos, target) {
  const f = [0, 1, 2].map((i) => target[i] - pos[i]); const fl = Math.hypot(...f) || 1; f.forEach((v, i) => (f[i] = v / fl));
  let r = [f[1], -f[0], 0]; const rl = Math.hypot(...r); r = rl < 1e-9 ? [1, 0, 0] : r.map((v) => v / rl); const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const m = [[r[0], u[0], -f[0]], [r[1], u[1], -f[1]], [r[2], u[2], -f[2]]]; const t = m[0][0] + m[1][1] + m[2][2]; let q; // columns: camera x, y, z in the model frame
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, s / 4]; }
  else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2; q = [s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s]; }
  else if (m[1][1] > m[2][2]) { const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2; q = [(m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s]; }
  else { const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2; q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4, (m[1][0] - m[0][1]) / s]; }
  return q.map((v) => Math.round(v * 1e6) / 1e6);
}
const shotName = (s, used) => { let n = String(s || "view").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "view"; let k = n, i = 2; while (used.has(k)) k = `${n}-${i++}`; used.add(k); return k; };

/**
 * Saved viewpoints -> shots. Every viewpoint becomes a still; every folder with two or more viewpoints becomes one walkthrough
 * (a path shot through them in order, at walking speed). Orthographic views are skipped (they have no eye position to walk from).
 */
export function viewpointsToShots(viewpoints, { speed = 1.4, minKeySeconds = 2 } = {}) {
  const used = new Set(), stills = [], paths = [], folders = new Map(), skipped = [];
  for (const vp of viewpoints || []) {
    if (vp.projection === "orthographic") { skipped.push(vp.name); continue; }
    const cam = viewpointCamera(vp); stills.push({ kind: "still", name: shotName(vp.name, used), pos: cam.pos, target: cam.target, fov: cam.fov });
    const folder = (vp.path || []).join(" / "); if (folder) { if (!folders.has(folder)) folders.set(folder, []); folders.get(folder).push(cam); }
  }
  for (const [folder, cams] of folders) {
    if (cams.length < 2) continue; let dist = 0; for (let i = 1; i < cams.length; i++) dist += Math.hypot(...[0, 1, 2].map((c) => cams[i].pos[c] - cams[i - 1].pos[c]));
    const duration = Math.round(Math.min(600, Math.max(dist / speed, minKeySeconds * (cams.length - 1), 3)) * 10) / 10;
    paths.push({ kind: "path", name: shotName(`walk-${folder}`, used), duration, ease: "smooth", keys: cams.map((c) => ({ pos: c.pos, target: c.target, fov: c.fov })) });
  }
  return { stills, paths, skipped };
}

/** Render jobs for a converted scene: viewpoint stills and walkthrough videos, or suggested shots when there are no viewpoints. */
export function jobsFor(sceneFile, { stills, paths }, bbox, { look = "daylight", quality = "draft" } = {}) {
  const jobs = {}; const auto = bbox ? autoShots(bbox) : [];
  const s = stills.length ? stills : auto.filter((x) => x.kind === "still"); const p = paths.length ? paths : auto.filter((x) => x.kind === "path" || x.kind === "orbit");
  if (s.length) jobs.stills = { name: "navisworks-stills", scene: sceneFile, look, output: { kind: "stills", width: 1920, height: 1080, quality }, shots: s };
  if (p.length) jobs.walkthrough = { name: "navisworks-walkthrough", scene: sceneFile, look, output: { kind: "video", width: 1280, height: 720, fps: 24, quality }, shots: p };
  const pano = auto.find((x) => x.kind === "panorama"); if (pano) jobs.panorama = { name: "navisworks-panorama", scene: sceneFile, look, output: { kind: "panorama", width: 4096, height: 2048, quality }, shots: [pano] };
  return jobs;
}

/**
 * Export folder -> scene.json, jobs/*.json and (fragments: true) model.ifc + model.frag, all written next to the export
 * unless `out` is given. Returns what was written and anything to check.
 */
export async function importExport(dir, { out, materials = "model", fragments = false, look, quality, allowIncomplete = false } = {}) {
  const r = exportToScene(dir, { materials, allowIncomplete }); const outDir = resolve(out || dir); mkdirSync(join(outDir, "jobs"), { recursive: true });
  const sceneFile = join(outDir, "scene.json"); writeFileSync(sceneFile, JSON.stringify(r.scene));
  const shots = viewpointsToShots(r.viewpoints); const jobs = jobsFor(sceneFile, shots, r.bbox, { look, quality }); const jobFiles = {};
  for (const [k, j] of Object.entries(jobs)) { jobFiles[k] = join(outDir, "jobs", `${k}.json`); writeFileSync(jobFiles[k], JSON.stringify(j, null, 1)); }
  const result = { scene: sceneFile, elements: r.scene.elements.length, triangles: r.triangles, lines: r.lines, points: r.points, completeness: r.completeness, bbox: r.bbox, viewpoints: r.viewpoints.length, stills: shots.stills.length, walkthroughs: shots.paths.length,
    skipped_orthographic: shots.skipped, jobs: jobFiles, warnings: r.warnings, next: "render_estimate then render_start with one of the job files (bimja-render render <job.json>)" };
  if (fragments) {
    const ifc = sceneToIfc(r.scene); result.ifc = join(outDir, "model.ifc"); writeFileSync(result.ifc, ifc.text);
    if (await fragmentsAvailable()) { result.fragments = join(outDir, "model.frag"); writeFileSync(result.fragments, await ifcToFragments(Buffer.from(ifc.text))); }
    else result.warnings.push("model.ifc written, but no model.frag: run `npm install` to add @thatopen/fragments and web-ifc, then import again");
  }
  return result;
}

// ------------------------------------------------------------------ the add-in's local API
/** Where the add-in said it listens: BIMJA_NAVISWORKS_URL/TOKEN, else the file it writes at start (%LOCALAPPDATA%\BIMja\navisworks-bridge.json). */
export function bridgeInfo(env = process.env) {
  let info = null;
  if (env.BIMJA_NAVISWORKS_URL) info = { url: env.BIMJA_NAVISWORKS_URL, token: env.BIMJA_NAVISWORKS_TOKEN || "", from: "environment" };
  else { const f = env.BIMJA_NAVISWORKS_BRIDGE_FILE || join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "BIMja", "navisworks-bridge.json");
    if (existsSync(f)) { const j = JSON.parse(readFileSync(f, "utf8")); info = { url: j.url, token: j.token, from: f, navisworks: j.navisworks, started: j.started }; } }
  if (!info) return null;
  const u = new URL(info.url); if (!["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) || u.protocol !== "http:") fail(`the Navisworks bridge must be on this PC (http://127.0.0.1); got ${u.origin}`);
  return info;
}
const HOW_TO = "Open Navisworks Manage or Simulate with the BIMja bridge add-in installed (docs/NAVISWORKS-BRIDGE.md). It writes %LOCALAPPDATA%\\BIMja\\navisworks-bridge.json when it starts. From WSL or another folder, set BIMJA_NAVISWORKS_URL and BIMJA_NAVISWORKS_TOKEN.";
export async function bridgeCall(path, { method = "GET", body, timeoutMs = 15 * 60 * 1000, env } = {}) {
  const info = bridgeInfo(env); if (!info) fail(`Navisworks bridge not found. ${HOW_TO}`, "not_connected");
  let res; try { res = await fetch(new URL(path, info.url), { method, headers: { Authorization: `Bearer ${info.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { fail(`Navisworks bridge at ${info.url} did not answer (${e.cause?.code || e.name}). Is Navisworks open? ${HOW_TO}`, "not_connected"); }
  const text = await res.text(); let j; try { j = JSON.parse(text); } catch { j = { error: text.slice(0, 300) }; }
  if (!res.ok) fail(`Navisworks bridge: ${j.error || res.status}`, res.status === 400 ? "bad_arg" : "bridge_error"); return j;
}
export async function navisworksStatus(opts) {
  try { return { connected: true, ...(await bridgeCall("/api/health", { timeoutMs: 5000, ...opts })) }; }
  catch (e) { return { connected: false, reason: e.message }; }
}
/** Ask the add-in to export the current selection, then convert it. out_dir must be an absolute folder on the Navisworks PC. */
export async function exportSelection({ name, out_dir, include_hidden = false, properties = "basic", convert = true, materials, fragments = false } = {}, opts) {
  if (out_dir && !isAbsolute(out_dir)) fail("out_dir must be an absolute folder on the PC running Navisworks");
  const r = await bridgeCall("/api/export", { method: "POST", body: { name, out_dir, include_hidden, properties }, ...opts });
  if (!convert || !r.dir || !existsSync(r.dir)) return { export: r, note: convert ? "The export folder is not visible from here; run navisworks_import on the PC that has it." : undefined };
  return { export: r, import: await importExport(r.dir, { materials, fragments }) };
}

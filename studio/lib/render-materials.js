// Materials in the rendering studio: a library of physically based materials (studio/lib/material-rules.js: the presets the
// Blender renders use, plus the studio's own) with textures drawn on this PC (no downloads), the model's own materials drawn
// under their Navisworks names with the library's look when the name says what they are ("Asphalt - Wet"), automatic
// materials by component (roads as asphalt, glazing as glass, slabs as concrete...), and rules that pick elements by material,
// category, class, layer, name, tree branch, batch or source and give them a material. Saved with the studio project.
import * as THREE from "three";
import { STUDIO_LIBRARY, lookForName } from "./material-rules.js";
export { LIBRARY, LIBRARY_BASE, libraryId, RULE_FIELDS, ruleMatches, resolveModel } from "./material-resolve.js";
const ALL = STUDIO_LIBRARY;

// ---------------------------------------------------------------- textures drawn on a canvas, tiled in metres (the studio's uvs are metres)
const TILE_M = { concrete: 2, plaster: 1.5, brick: 0.9, timber: 1.2, stone: 1.5, granite: 1, paving: 1.2, grass: 2.5, asphalt: 2, gravel: 1.2, sand: 2, soil: 2, cobble: 1, panels: 2.4, block: 0.8, slate: 1.2, brushed: 1, rust: 2, seams: 1.6, corrugated: 0.6, rooftile: 1.2, planks: 1.2, tiles: 1.2, fabric: 0.5 };
const texCache = new Map();
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
/** The texture of a pattern in a colour, 512 pixels square; small: a quick 128 pixel version for the pictures in the lists and the picker. */
function patternCanvas(pattern, base, small = false) {
  const n = 512, k = small ? 0.25 : 1, c = document.createElement("canvas"); c.width = c.height = n * k; const g = c.getContext("2d"); g.scale(k, k); const r = rng(pattern.length * 7919); const col = new THREE.Color(base);
  const shade = (k) => `rgb(${Math.round(Math.min(255, col.r * 255 * k))},${Math.round(Math.min(255, col.g * 255 * k))},${Math.round(Math.min(255, col.b * 255 * k))})`;
  g.fillStyle = shade(1); g.fillRect(0, 0, n, n);
  const speckle = (count, size, spread) => { if (small) { count = Math.ceil(count / 10); size *= 3; } for (let i = 0; i < count; i++) { g.fillStyle = shade(1 + (r() - 0.5) * spread); g.fillRect(r() * n, r() * n, size * (0.5 + r()), size * (0.5 + r())); } };
  const blobs = (count, lo, hi, a, b) => { if (small) { count = Math.ceil(count / 4); lo *= 2; hi *= 2; } for (let i = 0; i < count; i++) { g.fillStyle = shade(a + r() * (b - a)); g.beginPath(); g.arc(r() * n, r() * n, lo + r() * (hi - lo), 0, Math.PI * 2); g.fill(); } };
  const bond = (cols, rows, joint, gap, lo, hi) => { g.fillStyle = shade(joint); g.fillRect(0, 0, n, n); const bw = n / cols, bh = n / rows; for (let y = 0; y < rows; y++) for (let x = -1; x <= cols; x++) { g.fillStyle = shade(lo + r() * (hi - lo)); g.fillRect(x * bw + (y % 2 ? bw / 2 : 0) + gap, y * bh + gap, bw - 2 * gap, bh - 2 * gap); } };
  const grid = (cols, rows, joint, gap, lo, hi) => { g.fillStyle = shade(joint); g.fillRect(0, 0, n, n); const bw = n / cols, bh = n / rows; for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { g.fillStyle = shade(lo + r() * (hi - lo)); g.fillRect(x * bw + gap, y * bh + gap, bw - 2 * gap, bh - 2 * gap); } };
  if (pattern === "brick") { bond(4, 12, 1.45, 3, 0.85, 1.15); speckle(4000, 2, 0.2); }
  else if (pattern === "block") { bond(4, 8, 0.62, 2, 0.9, 1.1); speckle(5000, 2, 0.15); }
  else if (pattern === "slate") { bond(4, 8, 0.55, 1.5, 0.8, 1.2); for (let i = 0; i < 500; i++) { g.fillStyle = shade(0.9 + r() * 0.25); g.fillRect(r() * n, r() * n, 1, 10 + r() * 30); } }
  else if (pattern === "rooftile") { const rows = 8, cols = 8, bw = n / cols, bh = n / rows; for (let y = 0; y < rows; y++) { for (let x = -1; x <= cols; x++) { const x0 = x * bw + (y % 2 ? bw / 2 : 0); const k = 0.85 + r() * 0.3; const gr = g.createLinearGradient(x0, 0, x0 + bw, 0); gr.addColorStop(0, shade(k * 0.72)); gr.addColorStop(0.5, shade(k * 1.12)); gr.addColorStop(1, shade(k * 0.72)); g.fillStyle = gr; g.fillRect(x0, y * bh, bw, bh); } g.fillStyle = shade(0.45); g.fillRect(0, (y + 1) * bh - 4, n, 4); } }
  else if (pattern === "timber") { for (let x = 0; x < n; x += 2) { g.fillStyle = shade(0.82 + 0.25 * Math.abs(Math.sin(x * 0.07 + Math.sin(x * 0.013) * 4))); g.fillRect(x, 0, 2, n); } for (let p = 0; p < 6; p++) { g.fillStyle = shade(0.7); g.fillRect(0, (p * n) / 6, n, 2); } }
  else if (pattern === "planks") { const rows = 6, bh = n / rows; for (let y = 0; y < rows; y++) { const k = 0.86 + r() * 0.28, ph = r() * 9; for (let yy = 0; yy < bh; yy += 2) { g.fillStyle = shade(k * (0.9 + 0.16 * Math.abs(Math.sin(yy * 0.35 + ph + Math.sin(yy * 0.05) * 3)))); g.fillRect(0, y * bh + yy, n, 2); } g.fillStyle = shade(0.42); g.fillRect(0, y * bh, n, 2.5); g.fillRect(Math.floor(r() * n), y * bh, 2.5, bh); } }
  else if (pattern === "paving") { speckle(6000, 3, 0.25); g.strokeStyle = shade(0.6); g.lineWidth = 4; for (let k = 0; k <= 4; k++) { g.beginPath(); g.moveTo(0, (k * n) / 4); g.lineTo(n, (k * n) / 4); g.stroke(); g.beginPath(); g.moveTo((k * n) / 4, 0); g.lineTo((k * n) / 4, n); g.stroke(); } }
  else if (pattern === "tiles") { grid(4, 4, 0.72, 2, 0.96, 1.04); speckle(1500, 2, 0.06); }
  else if (pattern === "panels") { grid(2, 2, 0.5, 2, 0.95, 1.05); speckle(5000, 2, 0.08); }
  else if (pattern === "cobble") { g.fillStyle = shade(0.45); g.fillRect(0, 0, n, n); const cols = 8, rows = 8, bw = n / cols, bh = n / rows; for (let y = 0; y < rows; y++) for (let x = -1; x <= cols; x++) { g.fillStyle = shade(0.8 + r() * 0.45); g.beginPath(); g.ellipse(x * bw + (y % 2 ? bw / 2 : 0) + bw / 2, y * bh + bh / 2, bw * (0.4 + r() * 0.07), bh * (0.38 + r() * 0.08), 0, 0, Math.PI * 2); g.fill(); } speckle(3000, 2, 0.2); }
  else if (pattern === "gravel") { g.fillStyle = shade(0.6); g.fillRect(0, 0, n, n); blobs(3200, 3, 9, 0.65, 1.4); }
  else if (pattern === "sand") speckle(42000, 1.6, 0.2);
  else if (pattern === "soil") { blobs(260, 6, 30, 0.75, 1.2); speckle(22000, 3, 0.5); }
  else if (pattern === "asphalt") { speckle(26000, 2.4, 0.45); blobs(900, 1, 2.6, 1.3, 2.1); }
  else if (pattern === "rust") { blobs(420, 8, 46, 0.62, 1.4); speckle(14000, 2, 0.35); }
  else if (pattern === "brushed") { for (let y = 0; y < n; y++) { g.fillStyle = shade(0.9 + r() * 0.2); g.fillRect(0, y, n, 1); } for (let i = 0; i < 160; i++) { g.fillStyle = shade(1.12); g.fillRect(r() * n, r() * n, 40 + r() * 200, 1); } }
  else if (pattern === "seams") { speckle(3000, 2, 0.06); for (let k = 0; k < 4; k++) { const x = (k * n) / 4 + n / 8; g.fillStyle = shade(0.55); g.fillRect(x + 3, 0, 5, n); g.fillStyle = shade(1.3); g.fillRect(x - 3, 0, 6, n); } }
  else if (pattern === "corrugated") { for (let x = 0; x < n; x++) { g.fillStyle = shade(0.72 + 0.4 * (0.5 + 0.5 * Math.sin((x * Math.PI * 2 * 8) / n))); g.fillRect(x, 0, 1, n); } }
  else if (pattern === "fabric") { for (let y = 0; y < n; y += 4) for (let x = 0; x < n; x += 4) { g.fillStyle = shade(((x + y) / 4) % 2 ? 0.86 + r() * 0.1 : 1.04 + r() * 0.1); g.fillRect(x, y, 4, 4); } speckle(9000, 2, 0.2); }
  else if (pattern === "grass") speckle(30000, 3, 0.55);
  else if (pattern === "granite") speckle(25000, 2, 0.9);
  else if (pattern === "stone") { for (let i = 0; i < 60; i++) { g.fillStyle = shade(0.85 + r() * 0.3); g.beginPath(); g.arc(r() * n, r() * n, 20 + r() * 60, 0, Math.PI * 2); g.fill(); } speckle(5000, 2, 0.2); }
  else speckle(pattern === "plaster" ? 12000 : 20000, pattern === "plaster" ? 2 : 3, pattern === "plaster" ? 0.12 : 0.3); // concrete, plaster
  return c;
}
function textured(pattern, color, tile) {
  const size = tile || TILE_M[pattern] || 2; const key = `${pattern}|${color}|${size}`; if (texCache.has(key)) return texCache.get(key);
  const cv = patternCanvas(pattern, color); const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; const s = 1 / size; map.repeat.set(s, s); map.anisotropy = 8;
  const bump = new THREE.CanvasTexture(cv); bump.wrapS = bump.wrapT = THREE.RepeatWrapping; bump.repeat.set(s, s);
  const t = { map, bump }; texCache.set(key, t); return t;
}
/** A texture from a picture the user chose (a data URL), tiled every `tile` metres. onLoad is called when it is ready to draw. */
function pictured(url, tile, onLoad) {
  const size = tile || 1; const key = `image|${size}|${url.length}|${url.slice(-64)}`; if (texCache.has(key)) return texCache.get(key);
  const map = new THREE.TextureLoader().load(url, () => onLoad?.()); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.repeat.set(1 / size, 1 / size); map.anisotropy = 8;
  const t = { map, bump: null }; texCache.set(key, t); return t;
}
/** Texture choices in the material editor. */
export const TEXTURES = ["concrete", "plaster", "asphalt", "brick", "block", "timber", "planks", "stone", "granite", "slate", "cobble", "paving", "tiles", "panels", "gravel", "sand", "soil", "grass", "brushed", "rust", "seams", "corrugated", "rooftile", "fabric"];
export const presetOf = (name) => ALL[name] || null;
/** What a library material looks like: { color, roughness, metalness, opacity, pattern, tile, clearcoat, sheen }, or null. */
export function lookOf(name) {
  const p = ALL[name]; if (!p) return null;
  return { color: p.color, roughness: p.roughness ?? 0.8, metalness: p.metalness ?? 0, opacity: p.opacity ?? 1, pattern: name === "asphalt" ? "asphalt" : p.pattern || null, tile: p.tile || null, clearcoat: p.clearcoat ?? (/water/.test(name) ? 1 : 0), sheen: p.sheen ?? 0 };
}

// ---------------------------------------------------------------- materials that can be edited while they are on screen
// Every material the studio draws with is registered under the name the material editor shows (the Navisworks material's
// name, or a library name), with the appearance it started from. An edit changes the three.js material in place: no
// geometry is rebuilt, so the view answers at once.
const live = new Map(); // name -> [{ mat, base, own? }]: own = one of the model's materials as it was exported (base is worked out from it)
let currentEdits = {}; let onChange = () => {};
/** The edit a material is drawn with: its own, else (a model material that looks like a library material) the edit of that library material, so "concrete" edited in the editor still changes every concrete. */
export const editFor = (edits, name, base) => edits[name] || (base?.look ? edits[base.look] : undefined);
export function setEdits(edits, changed = () => {}) { currentEdits = edits || {}; onChange = changed; for (const [name, list] of live) for (const x of list) applyAppearance(x.mat, x.base, editFor(currentEdits, name, x.base)); changed(); }
/** Apply one material's edit to everything drawn with it (and to the model materials that look like it). */
export function refreshMaterial(name) { for (const [n, list] of live) for (const x of list) if (n === name || x.base.look === name) applyAppearance(x.mat, x.base, editFor(currentEdits, n, x.base)); onChange(); }
/** Forget the materials of models that were closed (the library's stay). */
/** Every material the studio has made for the open models and the library, one call each (the outline drawing leaves the glass ones out). */
export function eachMaterial(fn) { for (const list of live.values()) for (const x of list) fn(x.mat); }
export function forgetFileMaterials() { for (const [name, list] of live) { const keep = list.filter((x) => !x.mat.userData.file); if (keep.length) live.set(name, keep); else live.delete(name); } }
function track(name, mat, base, own) { let l = live.get(name); if (!l) live.set(name, (l = [])); l.push({ mat, base, own }); applyAppearance(mat, base, editFor(currentEdits, name, base)); return mat; }

/**
 * The appearance a material ends up with: where it started (base), then the library material the editor picked (edit.preset),
 * then the editor's own values. Returns { color, roughness, metalness, opacity, texture, tile, image, clearcoat, sheen }.
 */
export function appearanceOf(base, edit) {
  const look = edit?.preset ? lookOf(edit.preset) : null; const p = { ...base, ...(look ? { ...look, tile: look.tile || undefined } : {}), ...(edit || {}) };
  const texture = edit?.texture !== undefined ? edit.texture : p.pattern || "none";
  return { color: p.color || "#bfbfbf", roughness: p.roughness ?? 0.8, metalness: p.metalness ?? 0, opacity: p.opacity ?? 1, texture: texture || "none", tile: p.tile || null, image: p.image || null, clearcoat: p.clearcoat ?? 0, sheen: p.sheen ?? 0 };
}
function applyAppearance(m, base, edit) {
  const a = appearanceOf(base, edit); const glass = a.opacity < 0.95; const hadMap = !!m.map, wasGlass = m.transparent, hadCoat = m.clearcoat > 0, hadSheen = m.sheen > 0;
  m.roughness = a.roughness; m.metalness = a.metalness; m.transparent = glass; m.opacity = glass ? Math.max(0.1, a.opacity) : 1; m.depthWrite = !glass; m.envMapIntensity = glass ? 1.5 : a.clearcoat >= 0.9 ? 1.4 : 1;
  m.clearcoat = glass ? 0 : a.clearcoat; m.clearcoatRoughness = 0.08; m.sheen = glass ? 0 : a.sheen; m.sheenRoughness = 0.8; // a clear coat (wet asphalt, polished stone, gloss paint) and a soft sheen (carpet, fabric)
  const t = glass || a.texture === "none" ? null : a.texture === "image" ? (a.image ? pictured(a.image, a.tile, onChange) : null) : textured(a.texture, a.color, a.tile);
  if (t) { m.map = t.map; m.bumpMap = t.bump; m.bumpScale = 0.6; m.color.set(a.texture === "image" ? a.color : "#ffffff"); } else { m.map = null; m.bumpMap = null; m.color.set(a.color); }
  if (m.sheen > 0) m.sheenColor.set(a.color).lerp(new THREE.Color("#ffffff"), 0.5);
  if (hadMap !== !!m.map || wasGlass !== glass || hadCoat !== m.clearcoat > 0 || hadSheen !== m.sheen > 0) m.needsUpdate = true;
}

// One of the model's own materials starts from how it was exported (own). On top of that: its colour as it is in Navisworks now
// (Sync from Navisworks), and, with automatic materials on, the library's look when its name says what it is ("Asphalt - Wet"
// looks like wet asphalt and keeps its Navisworks name; a paint or a plastic keeps the model's colour and gets the finish).
let synced = {}; let namedLooks = true;
export const sameLook = (a, b) => String(a.color).toLowerCase() === String(b.color).toLowerCase() && Math.abs((a.opacity ?? 1) - (b.opacity ?? 1)) < 0.02;
/** Does a synced material (state.materials.synced[name]) change one exported like `own`? Not when the export is newer than the sync, or Navisworks still has that colour under the name. */
export const syncApplies = (s, own) => !!s && !(own.created && s.at && own.created >= s.at) && !s.now.some((v) => sameLook(v, own));
/** Where a model material named `name` and exported as `own` starts from now. */
export function fileBase(name, own) {
  let b = { ...own }; if (syncApplies(synced[name], own)) Object.assign(b, synced[name].base);
  const l = namedLooks ? lookForName(name) : null; const look = l ? lookOf(l.preset) : null;
  if (look) b = l.keep ? { ...look, color: b.color, opacity: b.opacity, created: own.created, look: l.preset, keptColour: true } : { ...look, created: own.created, look: l.preset };
  return b;
}
function refile() { for (const [name, list] of live) for (const x of list) if (x.own) { for (const k of Object.keys(x.base)) delete x.base[k]; Object.assign(x.base, fileBase(name, x.own)); applyAppearance(x.mat, x.base, editFor(currentEdits, name, x.base)); } onChange(); }
/** Use these synced materials (state.materials.synced): the ones on screen change now, the others when they are made. */
export function setSynced(map) { synced = map || {}; refile(); }
/** Automatic materials on or off: with them on, a model material with a telling name gets the library's look. */
export function setNamedLooks(on) { if (namedLooks === !!on) return; namedLooks = !!on; refile(); }

/** A three.js material for one of the model's own materials: { name, color, opacity, roughness, metalness } from the .bimja file. */
export function fileMaterial(name, src, created) {
  const glass = (src.opacity ?? 1) < 0.95; const own = { color: src.color || "#bfbfbf", opacity: src.opacity ?? 1, roughness: glass ? 0.08 : src.roughness ?? 0.8, metalness: src.metalness ?? 0, created: Date.parse(created) || 0 };
  const m = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide }); m.name = name; m.userData.file = true; return track(name, m, fileBase(name, own), own);
}
/** Where a material started from (for the editor): its base appearance, or null. */
export const baseOf = (name) => live.get(name)?.[0]?.base || lookOf(name);

const matCache = new Map();
/**
 * A three.js material for a library material, optionally with a change from a rule (colour, roughness, opacity) and under
 * another name in the material editor (label: a material Navisworks assigned keeps its Navisworks name).
 */
export function libraryMaterial(name, change = {}, label = null) {
  const key = `${name}|${JSON.stringify(change)}|${label || ""}`; if (matCache.has(key)) return matCache.get(key);
  const base = { ...(lookOf(name) || { color: "#bfbfbf", roughness: 0.8, metalness: 0, opacity: 1, pattern: null, clearcoat: 0, sheen: 0 }), ...change };
  const m = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide }); m.name = label || name; track(label || name, m, base); matCache.set(key, m); return m;
}

// ---------------------------------------------------------------- small pictures of materials (the library picker, the lists)
const swatches = new Map();
/** A picture of an appearance (from appearanceOf or lookOf) as a data URL: its colour or texture, lit so that metal, gloss and glass read as such. */
export function swatchOf(a, size = 96) {
  const tex = a.texture !== undefined ? (a.texture === "none" || a.texture === "image" ? null : a.texture) : a.pattern; const key = `${a.color}|${tex}|${a.roughness}|${a.metalness}|${a.opacity}|${a.clearcoat}|${size}`; if (swatches.has(key)) return swatches.get(key);
  const c = document.createElement("canvas"); c.width = c.height = size; const g = c.getContext("2d"); const glass = (a.opacity ?? 1) < 0.95;
  if (glass) { const q = size / 6; for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) { g.fillStyle = (x + y) % 2 ? "#aeb8be" : "#e9eef0"; g.fillRect(x * q, y * q, q, q); } g.globalAlpha = Math.min(0.9, (a.opacity ?? 1) + 0.2); g.fillStyle = a.color; g.fillRect(0, 0, size, size); g.globalAlpha = 1; }
  else if (tex) g.drawImage(patternCanvas(tex, a.color, true), 0, 0, 128, 128, 0, 0, size, size);
  else { g.fillStyle = a.color; g.fillRect(0, 0, size, size); }
  const lg = g.createLinearGradient(0, 0, size, size);
  if ((a.metalness ?? 0) > 0.5) { lg.addColorStop(0, "rgba(255,255,255,0.05)"); lg.addColorStop(0.38, "rgba(255,255,255,0.6)"); lg.addColorStop(0.55, "rgba(0,0,0,0.12)"); lg.addColorStop(1, "rgba(0,0,0,0.38)"); }
  else if (glass || (a.roughness ?? 0.8) < 0.3 || (a.clearcoat ?? 0) > 0.3) { lg.addColorStop(0, "rgba(255,255,255,0.5)"); lg.addColorStop(0.3, "rgba(255,255,255,0.08)"); lg.addColorStop(1, "rgba(0,0,0,0.25)"); }
  else { lg.addColorStop(0, "rgba(255,255,255,0.12)"); lg.addColorStop(1, "rgba(0,0,0,0.2)"); }
  g.fillStyle = lg; g.fillRect(0, 0, size, size); const url = c.toDataURL("image/png"); if (swatches.size > 600) swatches.clear(); swatches.set(key, url); return url;
}

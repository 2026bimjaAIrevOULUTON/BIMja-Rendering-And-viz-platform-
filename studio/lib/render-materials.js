// Materials in the rendering studio: a library of presentation materials (the same names and colours the Blender renders use,
// studio/lib/material-rules.js) with textures drawn on this PC (no downloads), automatic materials by component (roads as
// asphalt, glazing as glass, slabs as concrete...), and rules that pick elements by material, category, class, layer, name,
// batch or source and give them a material. Rules apply to every batch and are saved with the studio scene.
import * as THREE from "three";
import { MATERIAL_PRESETS, COMPONENT_PRESETS } from "./material-rules.js";
export { LIBRARY, LIBRARY_BASE, libraryId, RULE_FIELDS, ruleMatches, resolveModel } from "./material-resolve.js";
const ALL = { ...MATERIAL_PRESETS, ...COMPONENT_PRESETS };

// ---------------------------------------------------------------- textures drawn on a canvas, tiled in metres (the studio's uvs are metres)
const TILE_M = { concrete: 2, plaster: 1.5, brick: 0.9, timber: 1.2, stone: 1.5, granite: 1, paving: 1.2, grass: 2.5 };
const texCache = new Map();
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function patternCanvas(pattern, base) {
  const n = 512, c = document.createElement("canvas"); c.width = c.height = n; const g = c.getContext("2d"); const r = rng(pattern.length * 7919); const col = new THREE.Color(base);
  const shade = (k) => `rgb(${Math.round(Math.min(255, col.r * 255 * k))},${Math.round(Math.min(255, col.g * 255 * k))},${Math.round(Math.min(255, col.b * 255 * k))})`;
  g.fillStyle = shade(1); g.fillRect(0, 0, n, n);
  const speckle = (count, size, spread) => { for (let i = 0; i < count; i++) { g.fillStyle = shade(1 + (r() - 0.5) * spread); g.fillRect(r() * n, r() * n, size * (0.5 + r()), size * (0.5 + r())); } };
  if (pattern === "brick") { g.fillStyle = shade(1.45); g.fillRect(0, 0, n, n); const bw = n / 4, bh = n / 12; for (let y = 0; y < 12; y++) for (let x = -1; x < 5; x++) { g.fillStyle = shade(0.85 + r() * 0.3); g.fillRect(x * bw + (y % 2 ? bw / 2 : 0) + 3, y * bh + 3, bw - 6, bh - 6); } speckle(4000, 2, 0.2); }
  else if (pattern === "timber") { for (let x = 0; x < n; x += 2) { g.fillStyle = shade(0.82 + 0.25 * Math.abs(Math.sin(x * 0.07 + Math.sin(x * 0.013) * 4))); g.fillRect(x, 0, 2, n); } for (let p = 0; p < 6; p++) { g.fillStyle = shade(0.7); g.fillRect(0, (p * n) / 6, n, 2); } }
  else if (pattern === "paving") { speckle(6000, 3, 0.25); g.strokeStyle = shade(0.6); g.lineWidth = 4; for (let k = 0; k <= 4; k++) { g.beginPath(); g.moveTo(0, (k * n) / 4); g.lineTo(n, (k * n) / 4); g.stroke(); g.beginPath(); g.moveTo((k * n) / 4, 0); g.lineTo((k * n) / 4, n); g.stroke(); } }
  else if (pattern === "grass") speckle(30000, 3, 0.55);
  else if (pattern === "granite") speckle(25000, 2, 0.9);
  else if (pattern === "stone") { for (let i = 0; i < 60; i++) { g.fillStyle = shade(0.85 + r() * 0.3); g.beginPath(); g.arc(r() * n, r() * n, 20 + r() * 60, 0, Math.PI * 2); g.fill(); } speckle(5000, 2, 0.2); }
  else speckle(pattern === "plaster" ? 12000 : 20000, pattern === "plaster" ? 2 : 3, pattern === "plaster" ? 0.12 : 0.3); // concrete, plaster, asphalt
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
export const TEXTURES = ["concrete", "plaster", "brick", "timber", "stone", "granite", "paving", "grass"];
export const presetOf = (name) => ALL[name] || null;

// ---------------------------------------------------------------- materials that can be edited while they are on screen
// Every material the studio draws with is registered under the name the material editor shows (the Navisworks material's
// name, or a library name), with the appearance it started from. An edit changes the three.js material in place: no
// geometry is rebuilt, so the view answers at once.
const live = new Map(); // name -> [{ mat, base }]
let currentEdits = {}; let onChange = () => {};
export function setEdits(edits, changed = () => {}) { currentEdits = edits || {}; onChange = changed; for (const [name, list] of live) for (const x of list) applyAppearance(x.mat, x.base, currentEdits[name]); changed(); }
/** Apply one material's edit to everything drawn with it. */
export function refreshMaterial(name) { for (const x of live.get(name) || []) applyAppearance(x.mat, x.base, currentEdits[name]); onChange(); }
/** Forget the materials of models that were closed (the library's stay). */
export function forgetFileMaterials() { for (const [name, list] of live) { const keep = list.filter((x) => !x.mat.userData.file); if (keep.length) live.set(name, keep); else live.delete(name); } }
function track(name, mat, base) { let l = live.get(name); if (!l) live.set(name, (l = [])); l.push({ mat, base }); applyAppearance(mat, base, currentEdits[name]); return mat; }

/**
 * The appearance a material ends up with: where it started (base), then the library material the editor picked (edit.preset),
 * then the editor's own values. Returns { color, roughness, metalness, opacity, texture, tile, image }.
 */
export function appearanceOf(base, edit) {
  const preset = edit?.preset ? ALL[edit.preset] : null; const p = { ...base, ...(preset ? { color: preset.color, roughness: preset.roughness ?? 0.8, metalness: preset.metalness ?? 0, opacity: preset.opacity ?? 1, pattern: preset.pattern || (edit.preset === "asphalt" ? "concrete" : null) } : {}), ...(edit || {}) };
  const texture = edit?.texture !== undefined ? edit.texture : p.pattern || "none";
  return { color: p.color || "#bfbfbf", roughness: p.roughness ?? 0.8, metalness: p.metalness ?? 0, opacity: p.opacity ?? 1, texture: texture || "none", tile: p.tile || null, image: p.image || null };
}
function applyAppearance(m, base, edit) {
  const a = appearanceOf(base, edit); const glass = a.opacity < 0.95; const hadMap = !!m.map, wasGlass = m.transparent;
  m.roughness = a.roughness; m.metalness = a.metalness; m.transparent = glass; m.opacity = glass ? Math.max(0.1, a.opacity) : 1; m.depthWrite = !glass; m.envMapIntensity = glass ? 1.5 : 1;
  const t = glass || a.texture === "none" ? null : a.texture === "image" ? (a.image ? pictured(a.image, a.tile, onChange) : null) : textured(a.texture, a.color, a.tile);
  if (t) { m.map = t.map; m.bumpMap = t.bump; m.bumpScale = 0.6; m.color.set(a.texture === "image" ? a.color : "#ffffff"); } else { m.map = null; m.bumpMap = null; m.color.set(a.color); }
  if (hadMap !== !!m.map || wasGlass !== glass) m.needsUpdate = true;
}

/** A three.js material for one of the model's own materials: { name, color, opacity, roughness, metalness } from the .bimja file. */
export function fileMaterial(name, src, created) {
  const glass = (src.opacity ?? 1) < 0.95; const base = { color: src.color || "#bfbfbf", opacity: src.opacity ?? 1, roughness: glass ? 0.08 : src.roughness ?? 0.8, metalness: src.metalness ?? 0 };
  base.created = Date.parse(created) || 0; if (syncApplies(synced[name], base)) Object.assign(base, synced[name].base); // changed in Navisworks since the export (Sync from Navisworks)
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }); m.name = name; m.userData.file = true; return track(name, m, base);
}
/** Change where a material starts from (Sync from Navisworks): the editor's own changes stay on top. keep(base) true leaves that one as it is. Returns how many were changed. */
export function rebase(name, base, keep) { const list = live.get(name); if (!list?.length) return 0; let n = 0; for (const x of list) { if (keep && keep(x.base)) continue; Object.assign(x.base, base); applyAppearance(x.mat, x.base, currentEdits[name]); n++; } if (n) onChange(); return n; }
// Sync from Navisworks, kept by name: { base: the material as it is in Navisworks now, now: every colour it has there, at: when it was read }.
// A model exported after the sync is newer than it and keeps its own colours.
// Materials are made when a cell that uses them streams in, so one made after the sync has to start from Navisworks' colour too.
let synced = {};
export const sameLook = (a, b) => String(a.color).toLowerCase() === String(b.color).toLowerCase() && Math.abs((a.opacity ?? 1) - (b.opacity ?? 1)) < 0.02;
/** Use these synced materials (state.materials.synced): the ones on screen change now, the others when they are made. */
export const syncApplies = (s, base) => !!s && !(base.created && s.at && base.created >= s.at) && !s.now.some((v) => sameLook(v, base));
export function setSynced(map) { synced = map || {}; for (const [name, s] of Object.entries(synced)) rebase(name, s.base, (base) => !syncApplies(s, base)); }
/** Where a material started from (for the editor): its base appearance, or null. */
export const baseOf = (name) => live.get(name)?.[0]?.base || (ALL[name] ? { ...ALL[name], pattern: ALL[name].pattern || (name === "asphalt" ? "concrete" : null) } : null);

const matCache = new Map();
/** A three.js material for a library preset (optionally with a colour, roughness or opacity change from a rule). */
export function libraryMaterial(name, change = {}) {
  const key = `${name}|${JSON.stringify(change)}`; if (matCache.has(key)) return matCache.get(key);
  const p = { ...(ALL[name] || { color: "#bfbfbf", roughness: 0.8 }), ...change }; const water = /water/.test(name);
  const base = { color: p.color, roughness: p.roughness ?? 0.8, metalness: p.metalness ?? 0, opacity: p.opacity ?? 1, pattern: p.pattern || (name === "asphalt" ? "concrete" : null) };
  const m = water ? new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, clearcoat: 1, clearcoatRoughness: 0.05 }) : new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
  m.name = name; track(name, m, base); if (water) m.envMapIntensity = 1.6; matCache.set(key, m); return m;
}

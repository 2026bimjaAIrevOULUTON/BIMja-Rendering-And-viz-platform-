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
function textured(pattern, color) {
  const key = `${pattern}|${color}`; if (texCache.has(key)) return texCache.get(key);
  const cv = patternCanvas(pattern, color); const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; const s = 1 / (TILE_M[pattern] || 2); map.repeat.set(s, s); map.anisotropy = 8;
  const bump = new THREE.CanvasTexture(cv); bump.wrapS = bump.wrapT = THREE.RepeatWrapping; bump.repeat.set(s, s);
  const t = { map, bump }; texCache.set(key, t); return t;
}

const matCache = new Map();
/** A three.js material for a library preset (optionally with a colour, roughness or opacity change). */
export function libraryMaterial(name, change = {}) {
  const key = `${name}|${JSON.stringify(change)}`; if (matCache.has(key)) return matCache.get(key);
  const p = { ...(ALL[name] || { color: "#bfbfbf", roughness: 0.8 }), ...change }; const glass = (p.opacity ?? 1) < 0.95; const water = /water/.test(name);
  const m = new THREE.MeshPhysicalMaterial({ color: new THREE.Color(p.color), roughness: p.roughness ?? 0.8, metalness: p.metalness ?? 0, side: THREE.DoubleSide,
    transparent: glass, opacity: glass ? Math.max(0.12, p.opacity) : 1, depthWrite: !glass, envMapIntensity: glass || water ? 1.6 : 1, clearcoat: water ? 1 : 0, clearcoatRoughness: 0.05, ior: glass ? 1.5 : 1.5 });
  const pattern = p.pattern || (name === "asphalt" ? "concrete" : null);
  if (pattern && !glass) { const t = textured(pattern, p.color); m.map = t.map; m.color.set("#ffffff"); m.bumpMap = t.bump; m.bumpScale = 0.6; }
  m.name = name; matCache.set(key, m); return m;
}


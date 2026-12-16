// Plan drawings of a viz project, as SVG: the model cut at eye height on one floor (walls and columns dark, rooms
// shaded, open air white), a metre grid with coordinates, the viewpoints as arrows and the walkthrough paths with their
// stops. It lets a person or an agent pick coordinates for a sketch and check how a sketch was traced without a 3D viewer.
import { walkGrid, floorFor } from "./sketch.js"; import { buildingBox } from "./walkthrough.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const COLORS = ["#d1495b", "#00798c", "#edae49", "#66a182", "#8d5a97", "#30638e"];

/**
 * SVG plan of one floor. opts: level | floor_z, eye_height (1.6), paths (names, default all on this floor), sketch
 * (a traced sketch result's plan to draw as well), scale (px per metre, default fits about 1400 px).
 */
export function planSvg(scene, viz = {}, { level, floor_z, eye_height = 1.6, paths, sketch, scale } = {}) {
  const floor = floorFor(scene, { level, floor_z }); const z = floor + eye_height; const b = buildingBox(scene) || [0, 0, 0, 10, 10, 3];
  const W = walkGrid(scene, z, [b[0], b[1], b[3], b[4]]); const { G } = W; const { nx, ny, cell, x0, y0 } = G;
  const s = scale || Math.max(4, Math.min(40, 1400 / Math.max(nx * cell, ny * cell))); const pad = 40; const w = Math.ceil(nx * cell * s) + pad * 2, h = Math.ceil(ny * cell * s) + pad * 2;
  const X = (x) => pad + (x - x0) * s, Y = (y) => pad + (ny * cell - (y - y0)) * s; // north up
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" data-bimja-plan="x = ${x0} + (px - ${pad}) / ${s}; y = ${y0 + ny * cell} - (py - ${pad}) / ${s}" data-x0="${x0}" data-ytop="${y0 + ny * cell}" data-scale="${s}" data-pad="${pad}" data-cut-z="${Math.round(z * 1000) / 1000}" font-family="Arial, sans-serif" font-size="11">`, `<rect width="100%" height="100%" fill="#ffffff"/>`];
  // cells: runs along each row, so a large floor stays a small file
  const runs = (test, fill) => { const r = []; for (let j = 0; j < ny; j++) { let i = 0; while (i < nx) { if (!test(j * nx + i)) { i++; continue; } let e = i; while (e + 1 < nx && test(j * nx + e + 1)) e++;
    r.push(`<rect x="${X(x0 + i * cell).toFixed(1)}" y="${Y(y0 + (j + 1) * cell).toFixed(1)}" width="${((e - i + 1) * cell * s).toFixed(1)}" height="${(cell * s).toFixed(1)}"/>`); i = e + 1; } } return `<g fill="${fill}" shape-rendering="crispEdges">${r.join("")}</g>`; };
  out.push(runs((k) => G.free[k] === 1, "#e6ecf2")); out.push(runs((k) => !W.walk[k], "#33383f"));
  // metre grid
  const step = [1, 2, 5, 10, 20, 50].find((g) => g * s >= 60) || 100; const g = [];
  for (let x = Math.ceil(x0 / step) * step; x <= x0 + nx * cell; x += step) g.push(`<line x1="${X(x).toFixed(1)}" y1="${pad}" x2="${X(x).toFixed(1)}" y2="${h - pad}"/><text x="${X(x).toFixed(1)}" y="${pad - 6}" text-anchor="middle" fill="#59616b" stroke="none">${x}</text>`);
  for (let y = Math.ceil(y0 / step) * step; y <= y0 + ny * cell; y += step) g.push(`<line x1="${pad}" y1="${Y(y).toFixed(1)}" x2="${w - pad}" y2="${Y(y).toFixed(1)}"/><text x="${pad - 6}" y="${(Y(y) + 4).toFixed(1)}" text-anchor="end" fill="#59616b" stroke="none">${y}</text>`);
  out.push(`<g stroke="#9aa5b1" stroke-width="0.5" stroke-dasharray="2 3">${g.join("")}</g>`);
  // viewpoints near this floor
  for (const [n, v] of Object.entries(viz.viewpoints || {})) { if (Math.abs(v.pos[2] - z) > 4) continue; const dx = v.target[0] - v.pos[0], dy = v.target[1] - v.pos[1], l = Math.hypot(dx, dy) || 1; const L = 18;
    out.push(`<g stroke="#1b4965" fill="#1b4965"><circle cx="${X(v.pos[0]).toFixed(1)}" cy="${Y(v.pos[1]).toFixed(1)}" r="4"/><line x1="${X(v.pos[0]).toFixed(1)}" y1="${Y(v.pos[1]).toFixed(1)}" x2="${(X(v.pos[0]) + (dx / l) * L).toFixed(1)}" y2="${(Y(v.pos[1]) - (dy / l) * L).toFixed(1)}" stroke-width="2"/><text x="${(X(v.pos[0]) + 6).toFixed(1)}" y="${(Y(v.pos[1]) - 6).toFixed(1)}" stroke="none">${esc(n)}</text></g>`); }
  // paths on this floor
  const names = paths || Object.keys(viz.paths || {}).filter((n) => viz.paths[n].keys.some((k) => Math.abs(k.pos[2] - z) < 2.5)); const legend = [];
  names.forEach((n, i) => { const p = viz.paths?.[n]; if (!p) return; const c = COLORS[i % COLORS.length];
    if (p.sketch?.points?.length > 1) out.push(`<polyline points="${p.sketch.points.map((q) => `${X(q[0]).toFixed(1)},${Y(q[1]).toFixed(1)}`).join(" ")}" fill="none" stroke="${c}" stroke-width="1.5" stroke-dasharray="6 4" opacity="0.7"/>`);
    out.push(`<polyline points="${p.keys.map((k) => `${X(k.pos[0]).toFixed(1)},${Y(k.pos[1]).toFixed(1)}`).join(" ")}" fill="none" stroke="${c}" stroke-width="3" stroke-linejoin="round"/>`);
    p.keys.forEach((k, j) => { const dx = k.target[0] - k.pos[0], dy = k.target[1] - k.pos[1], l = Math.hypot(dx, dy) || 1;
      out.push(`<line x1="${X(k.pos[0]).toFixed(1)}" y1="${Y(k.pos[1]).toFixed(1)}" x2="${(X(k.pos[0]) + (dx / l) * 10).toFixed(1)}" y2="${(Y(k.pos[1]) - (dy / l) * 10).toFixed(1)}" stroke="${c}" stroke-width="1"/>`);
      if (k.hold) out.push(`<circle cx="${X(k.pos[0]).toFixed(1)}" cy="${Y(k.pos[1]).toFixed(1)}" r="7" fill="#fff" stroke="${c}" stroke-width="2.5"/><text x="${(X(k.pos[0]) + 10).toFixed(1)}" y="${(Y(k.pos[1]) + 4).toFixed(1)}" fill="${c}">${k.hold} s</text>`);
      else if (j === 0) out.push(`<circle cx="${X(k.pos[0]).toFixed(1)}" cy="${Y(k.pos[1]).toFixed(1)}" r="5" fill="${c}"/>`); });
    legend.push(`<tspan fill="${c}">■ ${esc(n)} (${Math.round(p.duration)} s)</tspan>`); });
  if (sketch?.length > 1) out.push(`<polyline points="${sketch.map((q) => `${X(q[0]).toFixed(1)},${Y(q[1]).toFixed(1)}`).join(" ")}" fill="none" stroke="#000" stroke-width="1" opacity="0.5"/>`);
  out.push(`<text x="${pad}" y="${h - 14}" fill="#33383f">Plan at ${(Math.round(z * 100) / 100)} m (floor ${Math.round(floor * 100) / 100} m + ${eye_height} m eye height), metres, north up. Dashed: the sketch. ${legend.join("  ")}</text>`, "</svg>");
  return { svg: out.join("\n"), floor_z: floor, cut_z: Math.round(z * 1000) / 1000, width: w, height: h, grid_m: step, px_per_m: s, origin: { x0, ytop: y0 + ny * cell, pad }, extent_m: [x0, y0, x0 + nx * cell, y0 + ny * cell] };
}

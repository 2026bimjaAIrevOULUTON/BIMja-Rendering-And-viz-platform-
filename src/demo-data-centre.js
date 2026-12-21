// An invented data centre, made of boxes, to show the data centre setups end to end on any PC (no client data). Named the
// way a Revit model exported through Navisworks usually is: categories such as "Specialty Equipment" or "Pipes", and tree
// branches with the family and type ("Server Rack 42U 600x1200", "CHWS 300mm", "Diesel Generator 2500kVA"), so the setups
// find each part the same way they would in a real model. Metres, z up. MIT licence, see LICENSE.
import { mkdirSync, existsSync } from "node:fs"; import { dirname, join } from "node:path";
import { BimjaWriter } from "./bimja.js";

export const DEMO_FILE = "invented-data-centre.bimja", DEMO_FOLDER = "demo-data-centre";
const BOX_I = Uint32Array.from([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]);
const box = (x0, y0, z0, x1, y1, z1) => { const P = []; for (let k = 0; k < 8; k++) P.push(k & 1 ? x1 : x0, k & 2 ? y1 : y0, k & 4 ? z1 : z0); return Float32Array.from(P); };

/** Write the invented data centre to file. Returns { file, elements, stats }. */
export function writeDemoDataCentre(file) {
  const w = new BimjaWriter({ generator: "BIMja Render demo", document: { title: "Invented data centre" }, batch: { name: "Invented data centre" } });
  const M = (name, color, opacity) => w.material({ name, color, ...(opacity ? { opacity } : {}), roughness: 0.7 });
  const mat = { site: M("Site - Grass", "#6f8f55"), road: M("Asphalt", "#3b3d40"), wall: M("Cladding - Silver", "#b9c0c7"), roof: M("Roof Membrane", "#9aa0a6"), slab: M("Concrete", "#a7a7a2"), floor: M("Access Floor", "#c4c8cc"),
    rack: M("Rack", "#24282e"), glass: M("Glass", "#9fc3dd", 0.35), white: M("Plant - White", "#e6eaee"), steel: M("Steel - Galvanized", "#a9b0b6"), pipe: M("Pipe", "#7d8790"), gen: M("Generator", "#c9a43a"), grey: M("Electrical - Grey", "#8f979f"), fence: M("Fence", "#56705a") };
  let n = 0; const els = { count: 0 }, cats = {}, tree = new Map();
  const add = (type, category, level, file, m, ...b) => { const e = w.element({ id: `dc-${n++}`, name: `${type} ${n}`, category, class: "IfcBuildingElementProxy", path: [type, category, level, file] }); w.addMesh(e, box(...b), BOX_I, m); els.count++; cats[category] = (cats[category] || 0) + 1; const p = [file, level, category, type]; for (let d = 1; d <= 4; d++) { const k = p.slice(0, d).join(" / "); tree.set(k, (tree.get(k) || 0) + 1); } return e; };
  const ARC = "Invented-DC-ARC.nwc", MEP = "Invented-DC-MEP.nwc", ELE = "Invented-DC-ELE.nwc", L0 = "Level 00", HALL = "Level 00 - Data Hall 1", ROOF = "Roof";
  // site, roads, fence
  add("Topography", "Topography", "Site", ARC, mat.site, -20, -20, -0.35, 240, 160, -0.3);
  add("Asphalt Road 7m", "Roads", "Site", ARC, mat.road, -20, 4, -0.3, 240, 12, -0.28); add("Asphalt Road 7m", "Roads", "Site", ARC, mat.road, 148, 12, -0.3, 156, 120, -0.28); add("Car Park", "Roads", "Site", ARC, mat.road, 0, 104, -0.3, 60, 130, -0.28);
  for (const [x0, y0, x1, y1] of [[-10, 0, 230, 0.1], [-10, 140, 230, 140.1], [-10, 0, -9.9, 140], [229.9, 0, 230, 140]]) add("Security Fence 2.4m", "Site", "Site", ARC, mat.fence, x0, y0, 0, x1, y1, 2.4);
  // building: slab, walls, roof (the data hall from x 30 to 110, electrical rooms from 112 to 140)
  add("Slab 300", "Floors", L0, ARC, mat.slab, 20, 20, -0.3, 140, 100, 0);
  for (const [x0, y0, x1, y1] of [[20, 20, 140, 20.4], [20, 99.6, 140, 100], [20, 20, 20.4, 100], [139.6, 20, 140, 100], [111.6, 20, 112, 100]]) add("Insulated Panel Wall", "Walls", L0, ARC, mat.wall, x0, y0, 0, x1, y1, 12);
  add("Roof Membrane", "Roofs", ROOF, ARC, mat.roof, 20, 20, 12, 140, 100, 12.4);
  // data hall: raised floor, 10 rows of 24 racks in pairs around cold aisles, containment, CRAH units, trays and busway
  add("Raised Access Floor 600", "Floors", HALL, ARC, mat.floor, 30, 28, 0.55, 110, 92, 0.6);
  const rowY = (r) => 34 + Math.floor(r / 2) * 11 + (r % 2) * 3.6; // a pair of rows, 1.2 m cold aisle between their fronts, then a hot aisle
  for (let r = 0; r < 10; r++) for (let k = 0; k < 24; k++) { const x = 40 + k * 0.6 * 1.05 + Math.floor(k / 12) * 2; const y = rowY(r); add("Server Rack 42U 600x1200", "Specialty Equipment", HALL, MEP, mat.rack, x, y, 0.6, x + 0.6, y + 1.2, 2.8); }
  for (let p = 0; p < 5; p++) { const y = rowY(2 * p) + 1.2, x1 = 40 + 24 * 0.63 + 2.2;
    add("Cold Aisle Containment Roof", "Generic Models", HALL, MEP, mat.glass, 40, y, 2.8, x1, y + 2.4, 2.85); add("Cold Aisle Containment Door", "Generic Models", HALL, MEP, mat.glass, 39.8, y, 0.6, 40, y + 2.4, 2.8); add("Cold Aisle Containment Door", "Generic Models", HALL, MEP, mat.glass, x1, y, 0.6, x1 + 0.2, y + 2.4, 2.8);
    if (p < 4) { const yh = rowY(2 * p + 1) + 1.2; add("Hot Aisle Chimney Panel", "Generic Models", HALL, MEP, mat.glass, 40, yh, 2.8, x1, rowY(2 * p + 2), 4.2); } }
  for (let k = 0; k < 6; k++) { add("CRAH Unit 150kW", "Mechanical Equipment", HALL, MEP, mat.white, 31, 32 + k * 10, 0, 33, 36 + k * 10, 2.6); add("CRAH Unit 150kW", "Mechanical Equipment", HALL, MEP, mat.white, 107, 32 + k * 10, 0, 109, 36 + k * 10, 2.6); }
  for (let r = 0; r < 10; r++) { const y = rowY(r); add("Cable Tray 600 Ladder", "Cable Trays", HALL, ELE, mat.steel, 40, y + 0.3, 3.4, 58, y + 0.9, 3.5); add(r % 2 ? "Busway B 800A" : "Busway A 800A", "Electrical Equipment", HALL, ELE, mat.grey, 40, y + 0.5, 3.9, 58, y + 0.7, 4.05); }
  // electrical rooms: switchgear, UPS A and B, batteries
  for (let k = 0; k < 4; k++) { add("LV Switchboard", "Electrical Equipment", L0, ELE, mat.grey, 114, 26 + k * 4, 0, 116, 29 + k * 4, 2.2); add("Transformer 2500kVA", "Electrical Equipment", L0, ELE, mat.grey, 134, 26 + k * 4, 0, 137, 29 + k * 4, 2.6); }
  for (let k = 0; k < 4; k++) { add(`UPS A - Module ${k + 1}`, "Electrical Equipment", L0, ELE, mat.grey, 114, 48 + k * 3, 0, 116, 50 + k * 3, 2); add(`UPS B - Module ${k + 1}`, "Electrical Equipment", L0, ELE, mat.grey, 124, 48 + k * 3, 0, 126, 50 + k * 3, 2); }
  for (let k = 0; k < 6; k++) add("Battery Cabinet VRLA", "Electrical Equipment", L0, ELE, mat.grey, 114 + k * 3.5, 74, 0, 116 + k * 3.5, 76, 2);
  // roof: chillers, pumps, chilled water and condenser pipework down to the hall; sprinkler mains in the hall
  for (let k = 0; k < 6; k++) add("Air Cooled Chiller 1MW", "Mechanical Equipment", ROOF, MEP, mat.white, 30 + k * 13, 80, 12.4, 40 + k * 13, 92, 15);
  for (let k = 0; k < 4; k++) add("Chilled Water Pump", "Mechanical Equipment", ROOF, MEP, mat.white, 30 + k * 4, 70, 12.4, 32 + k * 4, 72, 13.6);
  add("CHWS 300mm", "Pipes", ROOF, MEP, mat.pipe, 30, 76, 13, 110, 76.4, 13.4); add("CHWR 300mm", "Pipes", ROOF, MEP, mat.pipe, 30, 77, 13, 110, 77.4, 13.4);
  add("CHWS 300mm", "Pipes", HALL, MEP, mat.pipe, 32, 30, 4.6, 32.4, 90, 5); add("CHWR 300mm", "Pipes", HALL, MEP, mat.pipe, 33, 30, 4.6, 33.4, 90, 5); add("CHWS 300mm", "Pipes", HALL, MEP, mat.pipe, 32, 76, 5, 32.4, 76.4, 13); add("CHWR 300mm", "Pipes", HALL, MEP, mat.pipe, 33, 77, 5, 33.4, 77.4, 13);
  for (let k = 0; k < 4; k++) add("Sprinkler Main 150mm", "Pipes", HALL, MEP, mat.pipe, 36, 40 + k * 14, 5.4, 108, 40.25 + k * 14, 5.65);
  add("Supply Duct 1200x600", "Ducts", HALL, MEP, mat.steel, 36, 94, 6, 108, 95.2, 6.6);
  // generator yard and fuel
  for (let k = 0; k < 8; k++) add("Diesel Generator 2500kVA", "Electrical Equipment", "Generator Yard", ELE, mat.gen, 162 + (k % 4) * 16, 24 + Math.floor(k / 4) * 22, 0, 174 + (k % 4) * 16, 28 + Math.floor(k / 4) * 22, 4.5);
  for (let k = 0; k < 2; k++) add("Bulk Fuel Tank 60000L", "Mechanical Equipment", "Generator Yard", ELE, mat.white, 165 + k * 30, 80, 0, 185 + k * 30, 86, 4);
  w.viewpoint({ name: "Aerial", position: [-60, -70, 90], target: [110, 60, 0], fov_v_deg: 45 });
  w.viewpoint({ name: "Cold aisle", position: [40.6, rowY(0) + 2.4, 1.7], target: [60, rowY(0) + 2.4, 1.5], fov_v_deg: 60 });
  w.viewpoint({ name: "Generator yard", position: [150, -10, 18], target: [195, 50, 2], fov_v_deg: 50 });
  mkdirSync(dirname(file), { recursive: true }); const stats = w.save(file, { cell_triangles: 20000, overview_triangles: 20000 });
  /* what the studio's scene.context { tree_depth: 4 } says about it, for tests and for planning without a studio */
  const context = { models: [{ name: "Invented data centre", elements: els.count, categories: cats, classes: { IfcBuildingElementProxy: els.count }, layers: {}, file_materials: {}, tree: [...tree].sort((a, b) => a[0].localeCompare(b[0])).map(([branch, elements]) => ({ branch, elements })) }] };
  return { file, elements: els.count, stats, context };
}
/** The demo in a projects folder (written once). Returns its path and whether it was written now. */
export function ensureDemo(projectsRoot) { const f = join(projectsRoot, DEMO_FOLDER, DEMO_FILE); if (existsSync(f)) return { file: f, written: false }; writeDemoDataCentre(f); return { file: f, written: true }; }

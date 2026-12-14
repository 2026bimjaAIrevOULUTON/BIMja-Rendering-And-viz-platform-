// A fake Navisworks export of the invented pavilion (examples/pavilion.scene.json), written the way the add-in writes one:
// z-up model frame -> glTF y-up, one node per item, saved viewpoints in a "Walk in" folder. Used by the Node tests.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"; import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url";
import { writeGlb } from "../../src/glb.js"; import { lookRotation } from "../../src/navisworks.js";
export const pav = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "pavilion.scene.json"), "utf8"));
export const CATEGORY = { IfcColumn: "Structural Columns", IfcMember: "Structural Framing", IfcPlate: "Roofs", IfcCovering: "Ceilings" };

export function fakeExport(dir, { offset = [512340, 4123000, 0] } = {}) {
  mkdirSync(dir, { recursive: true }); const meshes = [];
  for (const e of pav.elements) e.parts.forEach((p, k) => { const tri = []; for (const f of p.faces) for (let i = 1; i + 1 < f.length; i++) tri.push(f[0], f[i], f[i + 1]);
    meshes.push({ name: e.name, positions: p.verts.flatMap(([x, y, z]) => [x, z, -y]), indices: tri, color: e.color || "#b0aca4", opacity: e.ifc_class === "IfcPlate" ? 0.4 : 1,
      material: p.material || null, extras: { id: e.id, name: e.name, category: CATEGORY[e.ifc_class] || (e.discipline === "L" ? "Topography" : "Generic Models"), layer: "Level 1", source_file: "pavilion.rvt" } }); });
  writeFileSync(join(dir, "model.glb"), writeGlb(meshes, { generator: "test" }));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ format: "bimja-navisworks-export", version: 2, source: { file: "pavilion.nwd" }, units: { source: "Meters", to_metres: 1 }, origin_offset_m: offset,
    items: meshes.length, selected_items: meshes.length, complete: true, omitted_count: 0, omitted: [], primitives: { triangles: meshes.reduce((n, m) => n + m.indices.length / 3, 0), lines: 0, points: 0 }, warnings: [] }));
  const s = Math.SQRT1_2; const level = [s, 0, 0, s]; // camera turned from looking down (-Z) to looking along +Y, level
  writeFileSync(join(dir, "viewpoints.json"), JSON.stringify({ viewpoints: [
    { name: "Approach 1", path: ["Walk in"], position: [0, -30, 1.7], rotation: level, fov_v_deg: 50 },
    { name: "Approach 2", path: ["Walk in"], position: [0, -15, 1.7], rotation: level, fov_v_deg: 50 },
    { name: "Entrance", path: ["Walk in"], position: [0, -5, 1.7], rotation: level, height_field_rad: Math.PI / 4, focal_m: 6 },
    { name: "Hero view", path: [], position: [20, -20, 4], rotation: lookRotation([20, -20, 4], [0, 0, 3]), fov_v_deg: 38 },
    { name: "Plan", path: [], position: [0, 0, 50], rotation: [0, 0, 0, 1], projection: "orthographic" } ] }));
  return meshes;
}

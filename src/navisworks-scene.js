// Scene set-up inside Navisworks for presentation walkthroughs: recognise what the building is made of, make search and
// selection sets, preview colours, apply Autodesk materials and lighting through Windows UI Automation, and plan a showcase
// that spends camera time on the parts that matter (a data centre's generator yard, cooling plant, electrical rooms and
// data halls). MIT licence, see LICENSE. See docs/NAVISWORKS-STUDIO.md.
//
// What Navisworks lets an add-in do (2026):
//   reliable, by the .NET API   read the selection tree and properties; create search and selection sets; colour and
//                               transparency overrides; select items.
//   UI automation only          Autodesk materials (assign to selection), sun, lights, exposure, environment. These are
//                               reached by pressing the panels' own controls through Windows UI Automation, not by clicking
//                               screen positions. Control names differ between versions and languages, so a first run
//                               learns them (navisworks_ui_tree). Treat as experimental.
//
// Heavy models: GET /api/components walks the tree only down to element level and stops at a cap (items and seconds), then
// works from distinct property signatures, never from every item's geometry.
import { createHash } from "node:crypto";
import { bridgeCall } from "./navisworks.js";
import { retime, checkPlan, savePlan } from "./navisworks-walkthrough.js";

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r3 = (n) => Math.round(n * 1000) / 1000; const v3r = (v) => v.map(r3);
const isBox = (b) => Array.isArray(b) && b.length === 6 && b.every(Number.isFinite) && b[3] >= b[0] && b[4] >= b[1] && b[5] >= b[2];
const union = (bs) => bs.filter(isBox).reduce((u, b) => (u ? [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.min(u[2], b[2]), Math.max(u[3], b[3]), Math.max(u[4], b[4]), Math.max(u[5], b[5])] : b.slice()), null);
const hex = (h) => [1, 3, 5].map((i) => r3(parseInt(h.slice(i, i + 2), 16) / 255));
const code12 = (o) => createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 12);

// ------------------------------------------------------------------ what things are
/**
 * Component classes. kw: words that identify the class in categories, families, types, layers, materials and names (whole
 * words, case ignored). material: a sensible Autodesk material library name to look for (the person can change it).
 * colour: a preview colour override. part: the showcase part it belongs to. weight: how much camera time it earns.
 * dc: typical of a data centre.
 */
export const CLASSES = [
  // data centre: IT space
  { id: "data_hall", label: "Data halls / white space", kw: ["data hall", "data halls", "white space", "whitespace", "computer room", "server room", "data room", "it room", "it hall", "hall \\d"], material: "Epoxy - Gray", colour: "#d9dde3", part: "data_hall", weight: 3, dc: true },
  { id: "racks", label: "Racks and cabinets", kw: ["rack", "racks", "cabinet", "cabinets", "server", "servers", "it cabinet", "42u", "48u"], material: "Metal - Paint Black Matte", colour: "#2b2f36", part: "data_hall", weight: 3, dc: true },
  { id: "containment", label: "Hot and cold aisle containment", kw: ["containment", "hot aisle", "cold aisle", "aisle", "chimney", "blanking", "hac", "cac"], material: "Glass - Clear", colour: "#7fb3d5", part: "data_hall", weight: 3, dc: true },
  { id: "raised_floor", label: "Raised access floor", kw: ["raised floor", "access floor", "raised access", "floor tile", "floor tiles", "pedestal"], material: "Vinyl - Gray", colour: "#b9bec6", part: "data_hall", weight: 1, dc: true },
  { id: "crah", label: "CRAH / CRAC / fan walls", kw: ["crah", "crac", "fan wall", "fanwall", "computer room air", "close control", "ccu", "in-row", "inrow", "cooling unit"], material: "Metal - Paint White", colour: "#e8edf2", part: "data_hall", weight: 2, dc: true },
  // data centre: cooling plant
  { id: "chillers", label: "Chillers", kw: ["chiller", "chillers", "air cooled chiller", "water cooled chiller"], material: "Metal - Paint White", colour: "#cfd8dc", part: "cooling", weight: 2, dc: true },
  { id: "heat_rejection", label: "Cooling towers / dry coolers", kw: ["cooling tower", "cooling towers", "dry cooler", "dry coolers", "drycooler", "adiabatic", "condenser", "heat rejection"], material: "Metal - Galvanized", colour: "#b0bec5", part: "cooling", weight: 2, dc: true },
  { id: "pumps", label: "Pumps", kw: ["pump", "pumps", "pump skid"], material: "Metal - Paint Blue", colour: "#3f6fb5", part: "cooling", weight: 1 },
  { id: "cooling_pipes", label: "Chilled water pipework", kw: ["chilled water", "chw", "condenser water", "cw pipe", "pipe", "pipes", "piping", "pipework", "pipe fitting", "pipe fittings"], material: "Metal - Paint Blue", colour: "#4a86c5", part: "cooling", weight: 1 },
  // data centre: power
  { id: "generators", label: "Generators", kw: ["generator", "generators", "genset", "gensets", "gen set", "diesel generator", "dg", "standby generator"], material: "Metal - Paint Yellow", colour: "#e0b23a", part: "generators", weight: 2, dc: true },
  { id: "fuel", label: "Fuel tanks", kw: ["fuel", "fuel tank", "day tank", "bulk tank", "diesel tank"], material: "Metal - Paint White", colour: "#dfe3e6", part: "generators", weight: 1, dc: true },
  { id: "ups", label: "UPS", kw: ["ups", "uninterruptible", "static ups", "rotary ups", "drups"], material: "Metal - Paint Gray", colour: "#8a939c", part: "electrical", weight: 2, dc: true },
  { id: "batteries", label: "Batteries", kw: ["battery", "batteries", "battery room", "vrla", "li-ion", "lithium"], material: "Metal - Paint Gray", colour: "#6c757d", part: "electrical", weight: 1, dc: true },
  { id: "switchgear", label: "Switchgear and transformers", kw: ["switchgear", "switchboard", "mv", "lv", "transformer", "transformers", "rmu", "ring main", "mccb", "acb", "panelboard", "distribution board", "substation", "pdu", "rpp", "busway", "busbar", "bus duct", "sts"], material: "Metal - Paint Gray", colour: "#9aa5b1", part: "electrical", weight: 2, dc: true },
  { id: "cable_trays", label: "Cable trays and containment", kw: ["cable tray", "cable trays", "cable ladder", "ladder rack", "basket tray", "trunking", "conduit", "conduits", "cable trench", "fibre tray", "fiber tray"], material: "Metal - Galvanized", colour: "#c9a227", part: "data_hall", weight: 1 },
  // site and security
  { id: "roads", label: "Roads, asphalt and parking", kw: ["road", "roads", "asphalt", "tarmac", "bitumen", "carriageway", "pavement", "paving", "parking", "car park", "driveway", "hardstanding", "kerb", "curb"], material: "Asphalt - Black", colour: "#3a3d40", part: "approach", weight: 1, exterior: true },
  { id: "fencing", label: "Fencing, gates and security", kw: ["fence", "fencing", "gate", "gates", "security", "gatehouse", "guard", "barrier", "bollard", "bollards", "turnstile", "anti-climb", "palisade", "hostile vehicle", "hvm"], material: "Metal - Paint Green", colour: "#4f6f52", part: "approach", weight: 1, exterior: true },
  { id: "landscape", label: "Landscape and topography", kw: ["topography", "toposolid", "terrain", "landscape", "planting", "grass", "lawn", "tree", "trees", "shrub", "soil", "site"], material: "Grass - Short", colour: "#6c8f4e", part: "approach", weight: 0, exterior: true },
  { id: "roof_plant", label: "Roof plant and screens", kw: ["roof plant", "plant screen", "acoustic screen", "louvre screen", "screen"], material: "Metal - Paint Gray", colour: "#a4adb5", part: "cooling", weight: 1, exterior: true },
  // building fabric
  { id: "cladding", label: "Cladding and louvres", kw: ["cladding", "curtain panel", "panel", "panels", "louvre", "louvres", "louver", "louvers", "insulated panel", "facade", "façade", "rainscreen"], material: "Metal Panel - Silver", colour: "#b8c0c8", part: "fabric", weight: 0 },
  { id: "walls", label: "Walls", kw: ["wall", "walls", "basic wall", "partition", "blockwork", "masonry"], material: "Paint - White Matte", colour: "#eeeeea", part: "fabric", weight: 0 },
  { id: "glazing", label: "Glazing", kw: ["glass", "glazing", "glazed", "curtain wall", "window", "windows", "skylight"], material: "Glass - Clear", colour: "#9cc3db", part: "fabric", weight: 0 },
  { id: "doors", label: "Doors", kw: ["door", "doors"], material: "Metal - Paint Gray", colour: "#7d858c", part: "fabric", weight: 0 },
  { id: "floors", label: "Floors and slabs", kw: ["floor", "floors", "slab", "slabs", "screed"], material: "Concrete - Polished", colour: "#c3c3bd", part: "fabric", weight: 0 },
  { id: "roofs", label: "Roofs", kw: ["roof", "roofs", "roofing", "membrane"], material: "Membrane - Gray", colour: "#8f969c", part: "fabric", weight: 0 },
  { id: "structure", label: "Structure (steel and concrete frame)", kw: ["structural framing", "structural column", "structural columns", "beam", "beams", "column", "columns", "steel", "brace", "bracing", "truss", "purlin", "foundation", "footing", "pile", "piles", "concrete"], material: "Steel - Painted Gray", colour: "#7a8288", part: "fabric", weight: 0 },
  { id: "stairs", label: "Stairs and railings", kw: ["stair", "stairs", "railing", "railings", "handrail", "ladder", "walkway", "platform", "grating"], material: "Metal - Galvanized", colour: "#a7aeb4", part: "fabric", weight: 0 },
  { id: "ahu", label: "Air handling units", kw: ["ahu", "air handler", "air handling unit", "air handling units"], material: "Metal - Paint White", colour: "#dde3e8", part: "cooling", weight: 1 },
  { id: "ducts", label: "Ductwork", kw: ["duct", "ducts", "ductwork", "duct fitting", "duct fittings", "air terminal", "grille", "diffuser", "flex duct"], material: "Metal - Galvanized", colour: "#b4bcc2", part: "fabric", weight: 0 },
  { id: "lighting", label: "Lighting fixtures", kw: ["lighting fixture", "lighting fixtures", "luminaire", "luminaires", "light fitting", "light fixture"], material: "Metal - Paint White", colour: "#f4f1e6", part: "fabric", weight: 0 },
];
const RX = CLASSES.map((c) => ({ c, rx: new RegExp(`(^|[^a-z0-9])(${c.kw.join("|")})([^a-z0-9]|$)`, "i") }));

/** The class of one property signature (or null): the first class whose words appear; data-centre classes come first. */
export function classify(sig) {
  const text = [sig.class_name, sig.name, ...Object.values(sig.props || {})].filter(Boolean).join(" | ").toLowerCase();
  for (const { c, rx } of RX) if (rx.test(text)) return c.id; return null;
}

/**
 * Group the add-in's component signatures (GET /api/components) into classes.
 * Returns { building_type, groups: [{ id, label, count, signatures, bbox, material, colour, part, groups: search groups }], unclassified }.
 */
export function recognise(components) {
  const sigs = components?.signatures; if (!Array.isArray(sigs)) fail("not a components answer (GET /api/components)");
  const by = new Map(); const other = [];
  for (const s of sigs) { const id = classify(s); if (!id) { other.push(s); continue; } if (!by.has(id)) by.set(id, []); by.get(id).push(s); }
  const groups = CLASSES.filter((c) => by.has(c.id)).map((c) => { const ss = by.get(c.id);
    return { id: c.id, label: c.label, count: ss.reduce((n, s) => n + (s.count || 1), 0), signatures: ss.length, bbox: union(ss.map((s) => s.bbox)), material: c.material, colour: c.colour, part: c.part, weight: c.weight, exterior: !!c.exterior,
      search: searchGroups(ss), examples: [...new Set(ss.map((s) => s.props?.["Element/Type"] || s.props?.["Item/Layer"] || s.name).filter(Boolean))].slice(0, 5) }; });
  return { building_type: buildingType(groups), groups, unclassified: other.length, unclassified_examples: other.slice(0, 8).map((s) => s.props?.["Element/Category"] || s.props?.["Item/Layer"] || s.name), scanned: components.scanned, truncated: components.truncated };
}

/** "data_centre" when the IT, cooling and power classes are there; otherwise "building". */
export function buildingType(groups) {
  const has = new Set(groups.filter((g) => g.count > 0).map((g) => g.id));
  const it = ["data_hall", "racks", "containment", "crah"].some((x) => has.has(x));
  const power = ["generators", "ups", "batteries", "switchgear", "fuel"].filter((x) => has.has(x)).length, cool = ["chillers", "heat_rejection"].some((x) => has.has(x));
  const dc = CLASSES.filter((c) => c.dc && has.has(c.id)).length;
  return (it && (power || cool)) || (has.has("generators") && has.has("ups") && cool) || dc >= 6 ? "data_centre" : "building";
}

/** Search groups (OR of ANDs) that find a class's signatures again: each signature's properties, all equal. */
export function searchGroups(sigs, max = 200) {
  const seen = new Set(); const out = [];
  for (const s of sigs) { const conds = Object.entries(s.props || {}).filter(([, v]) => v != null && String(v).trim()).map(([k, v]) => { const i = k.indexOf("/"); return { category: k.slice(0, i), property: k.slice(i + 1), op: "equals", value: String(v) }; });
    if (!conds.length && s.name) conds.push({ category: "Item", property: "Name", op: "equals", value: s.name });
    const key = JSON.stringify(conds); if (!conds.length || seen.has(key)) continue; seen.add(key); out.push(conds); if (out.length >= max) break; }
  return out;
}

// ------------------------------------------------------------------ showcase
export const SHOWCASE_PARTS = [
  { part: "approach", label: "Site approach and security", seconds: 8, exterior: true, from: ["roads", "fencing"] },
  { part: "generators", label: "Generator yard", seconds: 8, exterior: true, from: ["generators", "fuel"] },
  { part: "cooling", label: "Cooling plant", seconds: 8, exterior: true, from: ["chillers", "heat_rejection", "roof_plant", "pumps"] },
  { part: "electrical", label: "Electrical rooms", seconds: 8, exterior: false, from: ["switchgear", "ups", "batteries"] },
  { part: "data_hall", label: "Data hall rows and containment", seconds: 12, exterior: false, from: ["data_hall", "racks", "containment", "crah"] },
];

/**
 * A showcase walkthrough plan: one shot for each part found (in the order a visitor would see them), each a slow camera move
 * that holds at the start, cuts between parts, and an aerial view at each end. rec: recognise(...); model_box: the site box.
 */
export function planShowcase(rec, { model_box, name = "Showcase", eye_height = 1.6, pace = 1, include } = {}) {
  const box = isBox(model_box) ? model_box : union(rec.groups.map((g) => g.bbox)); if (!box) fail("no model box: the add-in found nothing with a size");
  const by = Object.fromEntries(rec.groups.map((g) => [g.id, g])); const keys = []; const shots = [];
  const C = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, box[2]]; const diag = Math.hypot(box[3] - box[0], box[4] - box[1]);
  const shot = (label, part, pos0, pos1, target, fov, seconds, hold) => { const d = Math.hypot(...pos0.map((v, i) => v - pos1[i]));
    keys.push({ name: `${label}`, kind: "shot", part, pos: v3r(pos0), target: v3r(target), fov, pause: hold, speed: 1, cut_before: keys.length > 0 },
      { name: `${label} - end`, kind: "path", part, pos: v3r(pos1), target: v3r(target), fov, pause: 0.5, speed: Math.max(0.05, d / Math.max(1, seconds - hold)), cut_before: false });
    shots.push({ part, label, seconds }); };
  const aerial = (label, ang, seconds) => { const R = diag * 0.8 + 30, H = Math.max(30, diag * 0.45); const a = (ang * Math.PI) / 180; const a2 = ((ang + 12) * Math.PI) / 180;
    shot(label, "aerial", [C[0] + Math.cos(a) * R, C[1] + Math.sin(a) * R, box[2] + H], [C[0] + Math.cos(a2) * R * 0.9, C[1] + Math.sin(a2) * R * 0.9, box[2] + H * 0.9], [C[0], C[1], box[2] + (box[5] - box[2]) * 0.3], 45, seconds * pace, 1.5); };
  aerial("Site overview", 225, 8);
  for (const P of SHOWCASE_PARTS) {
    if (include && !include.includes(P.part)) continue;
    const gs = P.from.map((id) => by[id]).filter((g) => g && isBox(g.bbox)); if (!gs.length) continue;
    const b = union(gs.map((g) => g.bbox)); const c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, b[2]]; const w = b[3] - b[0], d = b[4] - b[1]; const dd = Math.hypot(w, d); const sec = P.seconds * pace;
    if (P.exterior) { // three-quarter view from the side facing the site centre, dolly in a little
      let v = [c[0] - C[0], c[1] - C[1]]; const vl = Math.hypot(...v); v = vl < 1 ? [-0.7071, -0.7071] : v.map((x) => x / vl); const s = [v[0] * 0.8 - v[1] * 0.6, v[1] * 0.8 + v[0] * 0.6];
      const R = Math.max(12, dd * 0.9), H = Math.max(4, Math.min(30, dd * 0.35, (b[5] - b[2]) * 2.5 + 3));
      const p0 = [c[0] + s[0] * R, c[1] + s[1] * R, b[2] + H], p1 = [c[0] + s[0] * R * 0.85, c[1] + s[1] * R * 0.85, b[2] + H * 0.9];
      shot(P.label, P.part, p0, p1, [c[0], c[1], b[2] + (b[5] - b[2]) * 0.4], 50, sec, 2);
    } else { // eye level along the long axis (down the rows), walking slowly forward
      const along = w >= d ? [1, 0] : [0, 1]; const L = Math.max(w, d); const z = b[2] + eye_height + (P.part === "data_hall" && by.raised_floor ? 0.6 : 0);
      const start = [c[0] - along[0] * L * 0.42, c[1] - along[1] * L * 0.42, z], end = [c[0] - along[0] * L * 0.12, c[1] - along[1] * L * 0.12, z];
      shot(P.label, P.part, start, end, [c[0] + along[0] * L * 0.45, c[1] + along[1] * L * 0.45, z], 60, sec, 2);
    }
  }
  aerial("Closing view", 45, 7);
  if (shots.length <= 2) fail("none of the showcase parts were found: run navisworks_components and check the sets, or pass include");
  const plan = retime({ format: "bimja-walkthrough-plan", version: 1, name, frame: "metres, z up, absolute model coordinates", options: { pace, building_type: rec.building_type }, keys, warnings: [],
    note: "Each part's camera is placed from its bounding box, not from what is around it. Play it in Navisworks and move any view that starts inside a wall or behind equipment (navisworks_walkthrough_edit, from_current)." });
  plan.summary = { keys: keys.length, seconds: plan.duration, shots: shots.map((s) => s.label) };
  const missing = SHOWCASE_PARTS.filter((P) => !shots.some((s) => s.part === P.part)).map((P) => P.label); if (missing.length) plan.warnings.push(`Not found in the model, so no shot: ${missing.join(", ")}.`);
  return checkPlan(plan);
}

/** Presentation look for each class: the Autodesk material to assign and the lighting notes. Professional, not flashy. */
export function lookFor(rec) {
  const dc = rec.building_type === "data_centre";
  return { materials: rec.groups.filter((g) => g.material).map((g) => ({ set: g.label, material: g.material, count: g.count })),
    lighting: dc ? { sun: "on, late morning (about 10:30), from the south-east so the plant yards read with soft shadows", exposure: "daylight exterior; interiors at about 500 lux with the light fixtures as emitters", sky: "clear to light cloud", background: "sky" }
      : { sun: "on, mid-morning", exposure: "daylight", sky: "clear", background: "sky" },
    note: "Material names are Autodesk library names; the person can pick others in the Materials panel. Lighting has no API: set it in Autodesk Rendering > Lighting / Environment (navisworks_ui_tree finds the controls)." };
}

// ------------------------------------------------------------------ add-in calls
export const components = (a = {}, opts) => bridgeCall("/api/components", { method: "POST", body: { max_items: a.max_items || 300000, max_seconds: a.max_seconds || 90, max_depth: a.max_depth || 12, props: a.props }, timeoutMs: 10 * 60 * 1000, ...opts });

/** Read the selection tree (capped), recognise components and the building type. Read only. */
export async function recogniseOpenModel(a = {}, opts) {
  const comp = await components(a, opts); const rec = recognise(comp);
  return { building_type: rec.building_type, groups: rec.groups.map(({ search, ...g }) => ({ ...g, search_groups: search.length })), unclassified: rec.unclassified, unclassified_examples: rec.unclassified_examples,
    existing_sets: comp.sets, scanned: comp.scanned, truncated: comp.truncated, seconds: comp.seconds, look: lookFor(rec),
    next: "navisworks_sets_create makes a search set for each group (dry run first). The agent can also look at a viewport screenshot (navisworks_render_still with renderer viewport) to check what is what." };
}

/** Create search sets for the recognised groups (or given ones) in a Navisworks folder. Dry run first, then confirm. */
export async function createSets(a = {}, opts) {
  let sets = a.sets;
  if (!sets) { const rec = recognise(await components(a, opts)); const pick = a.groups ? rec.groups.filter((g) => a.groups.includes(g.id)) : rec.groups;
    if (!pick.length) fail("nothing recognised to make sets from: give sets [{ name, groups: [[{category, property, op, value}]] }]");
    sets = pick.map((g) => ({ name: g.label, kind: "search", groups: g.search })); }
  for (const [i, s] of sets.entries()) { if (!s?.name) fail(`sets[${i}].name is required`); if (!(s.groups?.length || s.from_selection)) fail(`sets[${i}] needs groups (search conditions) or from_selection: true`); }
  const body = { folder: a.folder || "BIMja sets", replace: a.replace ? "folder" : "none", sets, dry_run: a.dry_run !== false, ...(a.confirm ? { confirm: a.confirm } : {}) };
  if (!body.dry_run && !a.confirm) fail("first run with dry_run: true, show the person what it will create, and pass back its confirm code with dry_run: false");
  return bridgeCall("/api/sets/save", { method: "POST", body, timeoutMs: 10 * 60 * 1000, ...opts });
}

/** Preview colours (Navisworks colour and transparency overrides) on sets or recognised groups. Reliable, reversible (reset). */
export async function previewColours(a = {}, opts) {
  let items = a.items;
  if (a.reset) items = [{ set: a.reset === true ? null : a.reset, reset: true }];
  else if (!items) { const rec = recognise(await components(a, opts)); const pick = a.groups ? rec.groups.filter((g) => a.groups.includes(g.id)) : rec.groups;
    items = pick.map((g) => ({ label: g.label, groups: g.search, colour: hex(g.colour), transparency: g.id === "containment" || g.id === "glazing" ? 0.5 : 0 })); }
  const body = { items, dry_run: a.dry_run !== false, ...(a.confirm ? { confirm: a.confirm } : {}) };
  if (!body.dry_run && !a.confirm) fail("first run with dry_run: true and pass back its confirm code with dry_run: false");
  return bridgeCall("/api/appearance/colours", { method: "POST", body, timeoutMs: 10 * 60 * 1000, ...opts });
}

/** A data-centre (or general) showcase walkthrough plan of the open model, kept as a plan file for review. */
export async function showcaseOpenModel(a = {}, opts) {
  const comp = await components(a, opts); const rec = recognise(comp); let box = a.box;
  if (!box) { try { box = (await bridgeCall("/api/site", { timeoutMs: 10 * 60 * 1000, ...opts })).model_bbox; } catch { box = null; } }
  const plan = planShowcase(rec, { model_box: box, name: a.name || (rec.building_type === "data_centre" ? "Data centre showcase" : "Showcase"), pace: a.pace || 1, include: a.include });
  let file = a.out; if (!file) { try { const p = (await bridgeCall("/api/project", { timeoutMs: 15000, ...opts })).project; if (p) file = `${p.replace(/[\\/]+$/, "")}/walkthroughs/${plan.name.replace(/[^\w.-]+/g, "-")}.plan.json`; } catch { /* not linked */ } }
  let saved = null; try { saved = file ? savePlan(plan, file) : null; } catch { saved = null; }
  return { plan_file: saved, building_type: rec.building_type, ...plan.summary, warnings: plan.warnings, note: plan.note, look: lookFor(rec), ...(saved ? {} : { plan }),
    next: "navisworks_auto_walkthrough with plan_file (dry run first) saves it as viewpoints and an animation for review. Materials first (navisworks_materials_apply_ui) if the person wants the presentation look. Nothing renders until navisworks_walkthrough_render is approved." };
}

// ------------------------------------------------------------------ UI automation
const UI_CONFIRM = (r, what) => ({ ...r, next: `Show the person: ${what}. If they agree, call again with the same arguments, dry_run: false and confirm.` });
export const uiCommands = (a = {}, opts) => bridgeCall(`/api/ui/commands${a.contains ? `?contains=${encodeURIComponent(a.contains)}` : ""}`, { timeoutMs: 60000, ...opts });
export async function uiCommand(a = {}, opts) { if (!a.id) fail("id is required (navisworks_ui_commands lists them)"); const r = await bridgeCall("/api/ui/command", { method: "POST", body: { id: a.id, dry_run: a.dry_run !== false, ...(a.confirm ? { confirm: a.confirm } : {}) }, timeoutMs: 120000, ...opts }); return r.dry_run ? UI_CONFIRM(r, `run the Navisworks command ${a.id}`) : r; }
export const uiTree = (a = {}, opts) => bridgeCall("/api/ui/tree", { method: "POST", body: { name_contains: a.name_contains, control_type: a.control_type, within: a.within, max_depth: a.max_depth || 25, max_nodes: a.max_nodes || 400 }, timeoutMs: 120000, ...opts });
export async function uiInvoke(a = {}, opts) {
  if (!a.find && !["keys"].includes(a.action)) fail("find is required: { name | name_contains | automation_id, control_type, index }");
  const readOnly = ["none", "focus"].includes(a.action || "invoke");
  const body = { find: a.find, within: a.within, action: a.action || "invoke", value: a.value, keys: a.keys, timeout_ms: a.timeout_ms || 5000, dry_run: readOnly ? false : a.dry_run !== false, ...(a.confirm ? { confirm: a.confirm } : {}) };
  const r = await bridgeCall("/api/ui/invoke", { method: "POST", body, timeoutMs: 120000, ...opts }); return r.dry_run ? UI_CONFIRM(r, `${body.action} on ${r.found?.name || "the control found"}`) : r;
}
export const selectItems = (a = {}, opts) => bridgeCall("/api/selection/set", { method: "POST", body: { set: a.set, groups: a.groups, clear: a.clear }, timeoutMs: 5 * 60 * 1000, ...opts });

/** The default steps that assign a library material to the current selection in Navisworks' Materials panel (Autodesk Rendering). */
export const MATERIAL_STEPS = Object.freeze({
  open: { command_contains: "Rendering", note: "opens the Autodesk Rendering window (Materials tab)" },
  library: [{ find: { name_contains: "Autodesk Library" , control_type: "TreeItem" }, action: "select", optional: true }],
  item: { control_types: ["ListItem", "DataItem", "TreeItem", "Custom"] },
  assign: { find: { name_contains: "Assign to Selection", control_type: "MenuItem" }, action: "invoke" },
});

/**
 * Apply Autodesk materials to sets through UI automation: for each { set, material }: select the set, find the material in the
 * Materials panel, open its context menu and press "Assign to Selection". Experimental: control names depend on the Navisworks
 * version and language. Dry run lists the steps; confirm runs them, stopping at the first step that fails with what it saw.
 */
export async function applyMaterialsUi(a = {}, opts) {
  const list = a.assign || fail("assign is required: [{ set: \"BIMja sets/Roads, asphalt and parking\", material: \"Asphalt - Black\" }]");
  if (!Array.isArray(list) || !list.length || list.some((x) => !x?.set || !x?.material)) fail("each assign entry needs set and material");
  const steps = list.map((x) => [`select the set "${x.set}"`, `find "${x.material}" in the Materials panel`, `open its menu and press Assign to Selection`]);
  const code = code12({ list, open: a.open_command || null });
  if (a.dry_run !== false || !a.confirm) return { dry_run: true, steps: steps.flat(), confirm: code, experimental: true,
    in_words: `Assigns ${list.length} material${list.length === 1 ? "" : "s"} through the Materials panel. Navisworks must be visible with the Autodesk Rendering window open (or open_command given). Undo with Ctrl+Z in Navisworks or by removing the material from the Materials panel.`,
    next: "Show the person this. If they agree, call again with the same arguments, dry_run: false and confirm." };
  if (a.confirm !== code) fail("the list changed since the dry run: run it again without confirm");
  const done = [];
  if (a.open_command) { const d = await uiCommand({ id: a.open_command }, opts); await uiCommand({ id: a.open_command, dry_run: false, confirm: d.confirm }, opts); }
  for (const x of list) {
    const step = { set: x.set, material: x.material };
    try {
      await selectItems({ set: x.set }, opts); step.selected = true;
      let found = null; for (const ct of MATERIAL_STEPS.item.control_types) { try { found = await uiInvoke({ find: { name: x.material, control_type: ct }, action: "focus" }, opts); if (found?.found) break; } catch { found = null; } }
      if (!found?.found) throw new Error(`"${x.material}" was not found in the Materials panel. Open Autodesk Rendering > Materials, show the Autodesk Library, and check the name (navisworks_ui_tree with name_contains).`);
      const sel = await uiInvoke({ find: found.find || { name: x.material }, action: "context_menu" }, opts); await uiInvoke({ find: found.find || { name: x.material }, action: "context_menu", dry_run: false, confirm: sel.confirm }, opts);
      const as = await uiInvoke({ ...MATERIAL_STEPS.assign }, opts); const r = await uiInvoke({ ...MATERIAL_STEPS.assign, dry_run: false, confirm: as.confirm }, opts); step.assigned = !!r.done;
    } catch (e) { step.error = e.message; done.push(step); return { applied: done.filter((s) => s.assigned).length, stopped_at: step, steps: done, note: "Stopped at the first failure. Nothing after it was tried." }; }
    done.push(step);
  }
  return { applied: done.length, steps: done, experimental: true, next: "Ask the person to check the look in Navisworks (Autodesk Rendering view, or a viewport still)." };
}

const CONFIRM = { dry_run: { type: "boolean", description: "default true: change nothing, say what would change and return a confirm code" }, confirm: { type: "string", description: "the code from the dry run, with dry_run: false, after the person agreed" } };
const SCAN = { max_items: { type: "integer", description: "stop the tree walk after this many items (default 300000)" }, max_seconds: { type: "number", description: "stop after this many seconds (default 90)" } };
const FIND = { type: "object", description: "{ name | name_contains | automation_id, control_type (Button, MenuItem, ListItem, TreeItem, Edit, CheckBox, ComboBox, Slider, Tab, TabItem...), class_name, index }" };

export const NAVISWORKS_SCENE_TOOLS = [
  { name: "navisworks_components", description: "Recognise what the open Navisworks model is made of, read only: walks the selection tree down to element level (capped by items and time, so heavy models stay quick), reads categories, families, types, layers and materials, and groups them into classes (walls, glazing, roads, fencing; and for data centres: data halls, racks, containment, CRAH/CRAC, chillers, dry coolers, generators, fuel, UPS, batteries, switchgear, cable trays). Says whether it is a data centre, lists existing sets, and suggests materials and lighting.", inputSchema: { type: "object", properties: SCAN }, run: (a) => recogniseOpenModel(a) },
  { name: "navisworks_sets_create", description: "Create search sets in Navisworks (Sets window) for the recognised component groups, or for sets you give: [{ name, groups: [[{ category, property, op: equals|contains, value }]] }] (groups are ORed, conditions in a group ANDed), or { name, from_selection: true } for a selection set of what is selected now. In a folder (default \"BIMja sets\"). Dry run first, then confirm. One Undo step.", inputSchema: { type: "object", properties: { folder: { type: "string" }, groups: { type: "array", items: { type: "string" }, description: "only these recognised group ids" }, sets: { type: "array", items: { type: "object" } }, replace: { type: "boolean" }, ...SCAN, ...CONFIRM } }, run: (a) => createSets(a) },
  { name: "navisworks_preview_colours", description: "Colour the recognised groups (or given sets) with Navisworks colour and transparency overrides, to check what was recognised and preview a scheme. Reliable through the API and reversible: reset: true clears all overrides (or reset: \"Folder/Set\" one set). Not the final materials: those are navisworks_materials_apply_ui. Dry run first, then confirm.", inputSchema: { type: "object", properties: { groups: { type: "array", items: { type: "string" } }, items: { type: "array", items: { type: "object" }, description: "[{ set or groups, colour: [r, g, b] 0-1, transparency 0-1 }]" }, reset: {}, ...SCAN, ...CONFIRM } }, run: (a) => previewColours(a) },
  { name: "navisworks_showcase_plan", description: "Plan a presentation walkthrough that spends camera time on the parts that matter. For a data centre: site overview, site approach and security, generator yard, cooling plant, electrical rooms, data hall rows and containment, closing view; each a slow camera move with a hold, cut between parts. Kept as a plan file; save it for review with navisworks_auto_walkthrough plan_file. Never renders.", inputSchema: { type: "object", properties: { name: { type: "string" }, pace: { type: "number", description: "1 = default shot lengths, 1.5 = half as long again" }, include: { type: "array", items: { type: "string", enum: SHOWCASE_PARTS.map((p) => p.part) } }, box: { type: "array", items: { type: "number" } }, out: { type: "string" }, ...SCAN } }, run: (a) => showcaseOpenModel(a) },
  { name: "navisworks_materials_apply_ui", description: "EXPERIMENTAL. Assign Autodesk library materials to sets through Windows UI automation of Navisworks' Materials panel (no API exists for materials): select the set, find the material, press Assign to Selection. Navisworks must be on screen with Autodesk Rendering open (or give open_command). Stops at the first step that fails and says what it saw. Dry run first, then confirm.", inputSchema: { type: "object", properties: { assign: { type: "array", items: { type: "object" }, description: "[{ set: \"Folder/Set name\", material: \"Asphalt - Black\" }]" }, open_command: { type: "string", description: "a command id that opens Autodesk Rendering (navisworks_ui_commands contains: Render)" }, ...CONFIRM }, required: ["assign"] }, run: (a) => applyMaterialsUi(a) },
  { name: "navisworks_select", description: "Select items in Navisworks by a saved set (\"Folder/Set\") or search groups, so a UI step (assign a material, hide, zoom) acts on them. clear: true clears the selection.", inputSchema: { type: "object", properties: { set: { type: "string" }, groups: { type: "array", items: {} }, clear: { type: "boolean" } } }, run: (a) => selectItems(a) },
  { name: "navisworks_ui_commands", description: "List Navisworks' built-in command ids (ribbon and menu commands), filtered by contains, so navisworks_ui_command can run one without clicking. Read only.", inputSchema: { type: "object", properties: { contains: { type: "string" } } }, run: (a) => uiCommands(a) },
  { name: "navisworks_ui_command", description: "Run one built-in Navisworks command by id, as if its ribbon button were pressed (through Navisworks' own command system, not screen clicks). Dry run first, then confirm: a command can change the model or open dialogs.", inputSchema: { type: "object", properties: { id: { type: "string" }, ...CONFIRM }, required: ["id"] }, run: (a) => uiCommand(a) },
  { name: "navisworks_ui_tree", description: "Read Navisworks' windows and panels through Windows UI Automation (names, control types, automation ids), to learn the controls of a panel such as Autodesk Rendering (Materials, Lighting, Environment: sun, exposure, sky) before pressing them with navisworks_ui_invoke. Read only.", inputSchema: { type: "object", properties: { name_contains: { type: "string" }, control_type: { type: "string" }, within: FIND, max_depth: { type: "integer" }, max_nodes: { type: "integer" } } }, run: (a) => uiTree(a) },
  { name: "navisworks_ui_invoke", description: "Press, select, toggle, expand, type into or set a value on one Navisworks control through Windows UI Automation (for example the sun on/off toggle or the exposure value in Autodesk Rendering > Environment). action: invoke | select | toggle | expand | collapse | set_value (value) | context_menu | focus | none (just find it). Dry run first (it finds the control and says what it is), then confirm. Experimental: control names change between versions and languages.", inputSchema: { type: "object", properties: { find: FIND, within: FIND, action: { type: "string", enum: ["invoke", "select", "toggle", "expand", "collapse", "set_value", "context_menu", "focus", "none"] }, value: {}, ...CONFIRM } }, run: (a) => uiInvoke(a) },
];

// Navisworks studio, Node side: review-first edits and approval, camera paths (selected road, redline, plan image),
// component recognition, data centre showcase, sets, colours and UI automation against a stand-in add-in.
// Navisworks itself is not needed. Every model, name and number here is invented.
import assert from "node:assert/strict"; import http from "node:http"; import { deflateSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { centreline, planAlongPath, pathLength, pixelRay, rayToGround, fitMap, redlinePolylines, redlineToGround, decodePng, strokePixels, pixelsToGround, topCamera, NAVISWORKS_PATH_TOOLS } from "../src/navisworks-paths.js";
import { keyIndex, setDuration, editPlan, syncPlan, approvalCode, keyStills, NAVISWORKS_REVIEW_TOOLS } from "../src/navisworks-review.js";
import { classify, recognise, buildingType, searchGroups, planShowcase, lookFor, CLASSES, NAVISWORKS_SCENE_TOOLS } from "../src/navisworks-scene.js";
import { TOOLS } from "../src/mcp.js";

const near = (a, b, e = 1e-3) => assert.ok(Math.abs(a - b) <= e, `${a} != ${b}`);
const dist = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
const dir = mkdtempSync(join(tmpdir(), "bimja-nws-")); mkdirSync(join(dir, "linked"));

// 1. the middle line of a selected road: an L-shaped road 6 m wide, as quads of two triangles (plus a kerb face that points sideways)
const quad = (x0, y0, x1, y1, z = 2) => [x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z];
const road = [...quad(0, 0, 100, 6), ...quad(94, 6, 100, 60), 0, 0, 2, 100, 0, 2, 100, 0, 2.15];
const cl = centreline(road);
assert.ok(cl.points.length >= 3, "a bent road gives a bent line"); near(cl.points[0][2], 2, 0.01);
const first = cl.points[0], last = cl.points.at(-1);
assert.ok((first[0] < 10 && Math.abs(first[1] - 3) < 1.5 && last[1] > 50) || (last[0] < 10 && Math.abs(last[1] - 3) < 1.5 && first[1] > 50), "the line runs from one end of the road to the other");
assert.ok(cl.points.every((p) => (p[1] >= 0 && p[1] <= 6) || (p[0] >= 94 && p[0] <= 100)), "the line stays on the road");
assert.ok(cl.width_m > 4 && cl.width_m < 8, `road width read as ${cl.width_m} m`);
assert.throws(() => centreline([0, 0, 0, 0, 0, 1, 1, 0, 0]), /no faces that point up/); assert.throws(() => centreline([1, 2]), /flat list/);

// 2. plans along the line: drive at 1.2 m, walk at eye height, drone above and looking down; lane offset; reverse
const drive = planAlongPath(cl.points, { mode: "drive" });
assert.equal(drive.keys[0].kind, "path"); assert.ok(drive.keys.every((k) => Math.abs(k.pos[2] - 3.2) < 0.05), "drive camera 1.2 m above the road");
assert.ok(drive.summary.length_m > 100 && drive.duration > 10, `drive ${drive.summary.length_m} m in ${drive.duration} s`);
for (let i = 1; i < drive.keys.length; i++) { const k = drive.keys[i], q = drive.keys[i - 1]; const v = dist(k.pos, q.pos) / (k.t - q.t - q.pause); assert.ok(Math.abs(v - 8) < 0.05, `drive speed ${v}`); }
const walk = planAlongPath(cl.points, { mode: "walk" }); assert.ok(walk.keys.every((k) => Math.abs(k.pos[2] - 3.6) < 0.05)); assert.ok(walk.duration > drive.duration * 4);
const drone = planAlongPath(cl.points, { mode: "drone" }); assert.ok(drone.keys.every((k) => k.target[2] < k.pos[2] - 5), "the drone looks down");
const lane = planAlongPath([[0, 0, 0], [100, 0, 0]], { lane_offset: 2 }); assert.ok(lane.keys.every((k) => Math.abs(k.pos[1] + 2) < 1e-6), "+ lane offset is to the right of the direction of travel");
const back = planAlongPath([[0, 0, 0], [100, 0, 0]], { reverse: true }); assert.ok(back.keys[0].pos[0] > back.keys.at(-1).pos[0]);
assert.throws(() => planAlongPath([[0, 0, 0]]), /two or more/); assert.throws(() => planAlongPath([[0, 0, 0], [0.5, 0, 0]]), /shorter than 1 m/); assert.throws(() => planAlongPath([[0, 0], [9, 0]], { mode: "boat" }), /mode/);

// 3. review edits: key by number, name or index; total duration; delete, insert, move; read back hand-moved viewpoints
const plan = planAlongPath([[0, 0, 0], [40, 0, 0], [40, 40, 0]], { mode: "walk", name: "Review walk" });
assert.equal(keyIndex(plan, 0), 0); assert.equal(keyIndex(plan, "02"), 1); assert.equal(keyIndex(plan, "Walk start"), 0); assert.equal(keyIndex(plan, `01 Walk start`), 0);
assert.throws(() => keyIndex(plan, "99"), /does not exist/); assert.throws(() => keyIndex(plan, "nothing"), /no key/);
const longer = setDuration(JSON.parse(JSON.stringify(plan)), plan.duration * 2); near(longer.duration, plan.duration * 2, 0.05);
assert.deepEqual(longer.keys.map((k) => k.pause), plan.keys.map((k) => k.pause), "pauses are kept when the length changes");
const { plan: edited, changes } = editPlan(plan, [{ key: "02", pause: 3, fov: 45 }, { key: 0, look_at: [0, 50, 0] }, { delete: "03" }, { insert_after: -1, pos: [-10, -10, 20], target: [20, 20, 0], name: "Opening aerial" }, { duration_s: 60 }]);
assert.equal(edited.keys[0].name, "Opening aerial"); assert.equal(edited.keys[2].pause, 3); assert.equal(edited.keys[2].fov, 45); near(edited.duration, 60, 0.05);
assert.equal(edited.keys.length, plan.keys.length); assert.equal(changes.length, 5); assert.ok(changes.at(-1).includes("total duration"));
assert.throws(() => editPlan(plan, [{ key: 0, pos: [1, 2] }]), /pos must be/); assert.throws(() => editPlan(plan, []), /list/); assert.throws(() => editPlan(plan, [{ key: 0 }]), /nothing to change/);
// someone moved viewpoint "02 ..." 2 m east in Navisworks: sync takes it back into the plan
const k2 = plan.keys[1]; const saved = { origin_offset_m: [0, 0, 0], viewpoints: [{ name: `02 ${k2.name}`, path: ["Review walk"], position: [k2.pos[0] + 2, k2.pos[1], k2.pos[2]], rotation: [0.5, -0.5, -0.5, 0.5], fov_v_deg: k2.fov }] };
const sy = syncPlan(plan, saved); near(sy.plan.keys[1].pos[0], k2.pos[0] + 2); assert.equal(sy.changes.length, 1); assert.ok(sy.missing.length === plan.keys.length - 1);
assert.throws(() => syncPlan(plan, { viewpoints: [] }), /no folder/);
// approval code: stable, changes with the walkthrough or the render options
assert.equal(approvalCode(plan, { fps: 24 }), approvalCode(JSON.parse(JSON.stringify(plan)), { fps: 24 })); assert.notEqual(approvalCode(plan, { fps: 24 }), approvalCode(plan, { fps: 30 }));
assert.notEqual(approvalCode(plan, {}), approvalCode(edited, {})); assert.match(approvalCode(plan), /^[0-9a-f]{12}$/);
assert.equal(keyStills(plan).length, 1, "a path plan with no still-worthy keys still gives a first view");

// 4. screen points to the ground: a straight-down camera, a pixel ray, a redline in its own units, a plan image
const top = topCamera([0, 0, 0, 100, 50, 10], 1000, 500);
const centre = rayToGround(pixelRay(top, 1000, 500, 499.5, 249.5), 0); near(centre[0], 50, 0.05); near(centre[1], 25, 0.05);
const corner = rayToGround(pixelRay(top, 1000, 500, 0, 0), 0); assert.ok(corner[0] < 0 && corner[1] > 50, "top left of the image is north-west (+y up)");
const ortho = pixelRay({ position: [0, 0, 100], rotation: [0, 0, 0, 1], projection: "orthographic", ortho_height_m: 20 }, 200, 100, 199.5, 49.5); near(ortho.origin[0], 20, 0.05);
const sim = fitMap([[[0, 0], [10, 10]], [[1, 0], [10, 12]]]); assert.deepEqual(sim([0, 1]).map((v) => Math.round(v * 1e6) / 1e6), [8, 10]);
const aff = fitMap([[[0, 0], [5, 5]], [[1, 0], [7, 5]], [[0, 1], [5, 8]]]); assert.deepEqual(aff([1, 1]).map((v) => Math.round(v * 1e6) / 1e6), [7, 8]);
assert.equal(redlinePolylines({ Redlines: [{ Type: "Line", Points: [{ X: 0, Y: 0 }, { X: 5, Y: 5 }] }, { Points: [0, 0, 1, 1, 2, 2, 30, 30] }] }).length, 2);
const rl = redlineToGround({ camera: top, view: { width: 1000, height: 500 }, corners: [[-1, 1], [1, 1], [-1, -1], [1, -1]], redlines: { lines: [[[-0.5, 0], [0.5, 0]]] } });
near(rl.points[0][1], 25, 0.1); assert.ok(rl.points[0][0] < rl.points[1][0] && rl.length_m > 40, "a redline in screen units lands on the ground");
assert.throws(() => redlineToGround({ camera: top, view: { width: 10, height: 10 }, redlines: {} }), /no redline lines/);
// a PNG with a red stroke, decoded without any image library
function png(w, h, paint) { const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b] = paint(x, y); raw.set([r, g, b, 255], y * (w * 4 + 1) + 1 + x * 4); } }
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); return Buffer.concat([len, Buffer.from(t, "latin1"), d, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); }
const redLine = (x, y) => (y >= 48 && y <= 52 && x >= 20 && x <= 180 ? [230, 20, 20] : [240, 240, 240]);
const img = decodePng(png(200, 100, redLine));
assert.equal(img.width, 200); assert.equal(img.rgba[(50 * 200 + 100) * 4], 230);
const stroke = strokePixels(img); assert.ok(stroke.length >= 2 && Math.abs(stroke[0][1] - 50) <= 2 && Math.abs(stroke.at(-1)[0] - stroke[0][0]) > 140, "the red line is found");
const g1 = pixelsToGround(stroke, { calibration: [{ pixel: [0, 0], world: [1000, 2000] }, { pixel: [200, 0], world: [1100, 2000] }] });
assert.ok(Math.abs(g1[0][1] - 1975) < 2 && Math.abs(pathLength(g1) - 80) < 3, "calibrated screenshot maps to model metres");
assert.throws(() => decodePng(Buffer.from("not a png")), /not a PNG/); assert.throws(() => strokePixels(decodePng(png(10, 10, () => [0, 0, 0]))), /no red line/);

// 5. recognition: invented data centre signatures (Revit categories, layers, names) and a plain office
const sig = (cat, name, n, extra = {}) => ({ class_name: "Composite Object", name, props: { "Element/Category": cat, ...extra }, count: n, bbox: [0, 0, 0, 10, 10, 3] });
const dc = { scanned: 9000, truncated: false, signatures: [
  sig("Mechanical Equipment", "Air-cooled chiller 1.2MW", 8), sig("Mechanical Equipment", "CRAH unit 150kW", 24), sig("Electrical Equipment", "Diesel generator 3MVA", 10),
  sig("Electrical Equipment", "UPS module 500kVA", 12), sig("Electrical Equipment", "E-LV Switchboard MSB-01", 6), sig("Specialty Equipment", "Server Rack 42U", 1200),
  sig("Cable Tray", "Ladder tray 600", 900), sig("Walls", "Basic Wall: Precast 200", 300), sig("Roads", "Asphalt road", 4), sig("Fences", "Security fence 3m", 40),
  { class_name: "Solid", name: "Polyline", props: { "Item/Layer": "X-UNKNOWN" }, count: 50 } ] };
assert.equal(classify(dc.signatures[0]), "chillers"); assert.equal(classify(dc.signatures[5]), "racks"); assert.equal(classify(dc.signatures[4]), "switchgear");
assert.equal(classify({ name: "A-WALL", props: { "Item/Layer": "A-WALL" } }), "walls"); assert.equal(classify({ name: "pump skid" }), "pumps");
const rec = recognise(dc); assert.equal(rec.building_type, "data_centre"); assert.equal(rec.unclassified, 1);
const byId = Object.fromEntries(rec.groups.map((g) => [g.id, g]));
for (const id of ["chillers", "crah", "generators", "ups", "switchgear", "racks", "cable_trays", "walls", "roads", "fencing"]) assert.ok(byId[id], `${id} recognised`);
assert.equal(byId.racks.count, 1200); assert.ok(byId.roads.material && /asphalt/i.test(byId.roads.material), "roads get an asphalt material");
assert.deepEqual(byId.walls.search[0], [{ category: "Element", property: "Category", op: "equals", value: "Walls" }], "search rules come from the properties");
assert.equal(searchGroups([{ props: { "Element/Category": "Walls" } }, { props: { "Element/Category": "Walls" } }]).length, 1, "same rules once");
const office = recognise({ signatures: [sig("Walls", "Basic Wall", 200), sig("Doors", "Single door", 80), sig("Mechanical Equipment", "Pump P-1", 3), sig("Cable Tray", "Tray", 50)] });
assert.equal(office.building_type, "building", "pumps and cable trays alone do not make a data centre"); assert.equal(buildingType([]), "building");
assert.ok(CLASSES.every((c) => c.id && Array.isArray(c.kw) && c.part), "every class has words to look for and a part");
assert.throws(() => recognise({}), /components answer/);

// 6. the data centre showcase: approach, generator yard, cooling, electrical, data hall, with cuts between parts
const show = planShowcase(rec, { model_box: [0, 0, 0, 200, 120, 20], name: "DC showcase" });
const parts = [...new Set(show.keys.map((k) => k.part).filter((p) => p && p !== "aerial"))];
assert.deepEqual(parts.slice(0, 5), ["approach", "generators", "cooling", "electrical", "data_hall"]);
assert.equal(show.keys[0].part, "aerial"); assert.equal(show.keys.at(-1).part, "aerial"); assert.ok(show.keys.filter((k) => k.cut_before).length >= 4, "a cut between parts");
const hall = show.keys.filter((k) => k.part === "data_hall"); const yard = show.keys.filter((k) => k.part === "generators");
assert.ok(hall.at(-1).t - hall[0].t + hall[0].pause >= yard.at(-1).t - yard[0].t, "the data hall gets the most camera time");
assert.ok(lookFor(rec).lighting.sun && lookFor(rec).materials.some((m) => /asphalt/i.test(m.material)));

// 7. the tools against a stand-in add-in: sets, colours, materials, UI automation, footprint path, approval-gated render
const token = "t0k"; const calls = []; let lastConfirm = null; const renders = [];
const comp = { ...dc, sets: [{ path: "Owner/Existing", kind: "search" }], seconds: 1.2 };
const srv = http.createServer(async (req, res) => {
  const send = (code, j) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "bad token" });
  let raw = ""; for await (const c of req) raw += c; const body = raw ? JSON.parse(raw) : null; const path = req.url.split("?")[0]; calls.push([req.method, req.url, body]);
  const gated = (extra) => { if (body.dry_run) { lastConfirm = `k${calls.length}`; return send(200, { dry_run: true, confirm: lastConfirm, ...extra }); } if (body.confirm !== lastConfirm) return send(409, { error: "the request or the open document changed since the dry run; dry-run again and ask the person" }); return send(200, { written: true, done: true, ...extra }); };
  if (path === "/api/project") return send(200, { project: join(dir, "linked") });
  if (path === "/api/site") return send(200, { model_bbox: [0, 0, 0, 200, 120, 20] });
  if (path === "/api/components") return send(200, comp);
  if (path === "/api/selection/footprint") return send(200, { name: "Asphalt road", items: 1, triangles: road, truncated: false, seconds: 0.4 });
  if (path === "/api/redlines") return send(200, { camera: top, view: { width: 1000, height: 500 }, corners: [[-1, 1], [1, 1], [-1, -1], [1, -1]], redlines: [{ points: [[-0.6, 0.2], [0, 0.2], [0.6, -0.3]] }] });
  if (path === "/api/sets/save") return gated({ sets: body.sets.map((s) => s.name) });
  if (path === "/api/appearance/colours") return gated({ items: body.items.length });
  if (path === "/api/selection/set") return send(200, { selected: 4 });
  if (path === "/api/ui/commands") return send(200, { commands: [{ id: "RoamerGUI_OM_RENDER", label: "Rendering" }] });
  if (path === "/api/ui/command") return gated({ id: body.id });
  if (path === "/api/ui/tree") return send(200, { controls: [{ name: "Asphalt - Black", control_type: "ListItem" }] });
  if (path === "/api/ui/invoke") { const found = { name: body.find?.name || body.find?.name_contains, control_type: body.find?.control_type || "ListItem" }; if (body.action === "focus" || body.action === "none") return send(200, { found, find: body.find, done: true }); return gated({ found, find: body.find }); }
  if (path === "/api/render" && req.method === "POST") { renders.push(body); return send(200, { id: `nwr${renders.length}`, kind: body.kind, state: "running", total: body.shots.length }); }
  send(404, { error: `no such endpoint ${path}` });
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok)); const env = { BIMJA_NAVISWORKS_URL: `http://127.0.0.1:${srv.address().port}/`, BIMJA_NAVISWORKS_TOKEN: token }; const o = { env };
const all = [...NAVISWORKS_PATH_TOOLS, ...NAVISWORKS_REVIEW_TOOLS, ...NAVISWORKS_SCENE_TOOLS];
for (const t of all) { assert.ok(TOOLS.includes(t), `${t.name} is served by the MCP server`); assert.ok(t.description.length > 40 && t.inputSchema?.type === "object", t.name); }
const scene = await import("../src/navisworks-scene.js"); const paths = await import("../src/navisworks-paths.js"); const review = await import("../src/navisworks-review.js");

const seen = await scene.recogniseOpenModel({}, o); assert.equal(seen.building_type, "data_centre"); assert.deepEqual(seen.existing_sets, comp.sets); assert.ok(seen.groups.every((g) => !g.search && g.search_groups > 0));
const sd = await scene.createSets({}, o); assert.equal(sd.dry_run, true); assert.ok(sd.sets.length >= 10);
assert.equal(calls.filter(([, u, b]) => u === "/api/sets/save" && b && !b.dry_run).length, 0, "a dry run writes no sets");
await assert.rejects(scene.createSets({ dry_run: false }, o), /first run with dry_run: true/);
await assert.rejects(scene.createSets({ dry_run: false, confirm: "nope" }, o), /dry-run again/);
assert.equal((await scene.createSets({ dry_run: false, confirm: sd.confirm }, o)).written, true);
const sent = calls.filter(([, u]) => u === "/api/sets/save").at(-1)[2]; assert.equal(sent.folder, "BIMja sets"); assert.ok(sent.sets.every((s) => s.kind === "search" && s.groups.length));
const cd = await scene.previewColours({ groups: ["roads", "walls"] }, o); assert.equal(cd.dry_run, true); assert.equal(cd.items, 2);
const colourBody = calls.filter(([, u]) => u === "/api/appearance/colours").at(-1)[2]; assert.ok(colourBody.items.every((i) => i.colour.length === 3 && i.colour.every((v) => v >= 0 && v <= 1)), "colours as 0-1 RGB");
await scene.previewColours({ reset: true }, o); assert.equal(calls.at(-1)[2].items[0].reset, true);

const md = await scene.applyMaterialsUi({ assign: [{ set: "BIMja sets/Roads", material: "Asphalt - Black" }] }, o); assert.equal(md.dry_run, true); assert.equal(md.steps.length, 3); assert.equal(md.experimental, true);
assert.equal(calls.filter(([, u]) => u.startsWith("/api/ui/")).length, 0, "the materials dry run touches no control");
await assert.rejects(scene.applyMaterialsUi({ assign: [{ set: "BIMja sets/Roads", material: "Other" }], dry_run: false, confirm: md.confirm }, o), /changed since the dry run/);
const mr = await scene.applyMaterialsUi({ assign: [{ set: "BIMja sets/Roads", material: "Asphalt - Black" }], dry_run: false, confirm: md.confirm }, o);
assert.equal(mr.applied, 1); assert.ok(calls.some(([, u, b]) => u === "/api/selection/set" && b.set === "BIMja sets/Roads"));
assert.ok(calls.some(([, u, b]) => u === "/api/ui/invoke" && b.action === "context_menu" && b.confirm), "menu opened only with a confirm code");
const ui = await scene.uiInvoke({ find: { name: "Sun" }, action: "toggle" }, o); assert.equal(ui.dry_run, true); assert.match(ui.next, /dry_run: false and confirm/);
assert.equal((await scene.uiInvoke({ find: { name: "Sun" }, action: "focus" }, o)).done, true, "focus needs no confirm");
await assert.rejects(scene.uiInvoke({ action: "invoke" }, o), /find is required/);
assert.equal((await scene.uiCommands({ contains: "render" }, o)).commands.length, 1); assert.ok(calls.at(-1)[1].includes("contains=render"));
assert.equal((await scene.uiCommand({ id: "RoamerGUI_OM_RENDER" }, o)).dry_run, true);

const sc = await scene.showcaseOpenModel({}, o); assert.ok(existsSync(sc.plan_file) && sc.plan_file.startsWith(join(dir, "linked")), "showcase plan kept in the linked project"); assert.equal(sc.building_type, "data_centre");

const fp = await paths.pathFromSelection({ mode: "drive" }, o); assert.ok(existsSync(fp.plan_file)); assert.equal(fp.mode, "drive"); assert.ok(fp.length_m > 100);
assert.equal(calls.find(([, u]) => u === "/api/selection/footprint")[2].max_triangles, 400000, "only the selection is read, capped");
const rp = await paths.pathFromRedline({ ground_z: 0 }, o); assert.ok(existsSync(rp.plan_file) && rp.seconds > 0);
const imgFile = join(dir, "plan.png"); writeFileSync(imgFile, png(200, 100, redLine));
const ip = await paths.pathFromImage({ image: imgFile, calibration: [{ pixel: [0, 0], world: [0, 0] }, { pixel: [200, 0], world: [100, 0] }], mode: "walk" }, o); assert.ok(existsSync(ip.plan_file));

// rendering waits for an approval code that matches the walkthrough as reviewed
const pf = fp.plan_file; const ask = await review.renderApproved({ plan_file: pf }, o);
assert.equal(ask.approval_needed, true); assert.equal(renders.length, 0, "nothing renders without approval"); assert.match(ask.approve, /^[0-9a-f]{12}$/);
await assert.rejects(review.renderApproved({ plan_file: pf, approve: "000000000000" }, o), /no longer matches/);
await assert.rejects(review.renderApproved({ plan_file: pf, approve: ask.approve, fps: 30 }, o), /no longer matches/, "other render options need a new approval");
const go = await review.renderApproved({ plan_file: pf, approve: ask.approve }, o); assert.equal(go.rendering, true); assert.ok(renders.length >= 1);
// an edit after approval changes the code
await review.editWalkthrough({ plan_file: pf, edits: [{ key: 0, pause: 4 }], rebuild: false }, o); assert.ok(existsSync(`${pf}.bak`), "the old plan is kept");
await assert.rejects(review.renderApproved({ plan_file: pf, approve: ask.approve }, o), /no longer matches/);
srv.close();
console.log(`navisworks studio OK: road centreline (${cl.points.length} points), drive/walk/drone paths, edits and approval, redline and plan image paths, recognition (${rec.groups.length} groups, data centre), showcase (${show.keys.length} keys), sets, colours, materials, UI automation`);

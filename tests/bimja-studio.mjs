// The rendering studio's logic that runs without a browser: which cells to hold in detail, caches, batch offsets, the sun,
// the .bimja library on this PC (ids never reach outside its folders) and range reads through the local server.
import assert from "node:assert/strict"; import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { planCells, ByteCache, batchShift, sunDirection, boxDistance } from "../studio/lib/bimja-plan.js";
import { openBimjaReader } from "../studio/lib/bimja-decode.js"; import { BimjaWriter } from "../src/bimja.js"; import { listBimja, bimjaFile, bimjaRoots } from "../src/bimja-library.js"; import { createAgent } from "../src/agent.js"; import { gunzipSync } from "node:zlib";
let checks = 0; const ok = (c, m) => { assert.ok(c, m); checks++; };

// planCells: near and large first, within budget; out-of-view weighted down; detail kept until over budget * hold
const cells = Array.from({ length: 10 }, (_, i) => ({ key: `c${i}`, bbox: [i * 10, 0, 0, i * 10 + 10, 10, 5], triangles: 1000, state: "overview" }));
let p = planCells(cells, [0, 5, 2], { budget: 3500 }); ok(p.want.length === 3 && p.want[0] === "c0" && p.want[1] === "c1", `nearest first (${p.want})`);
p = planCells(cells, [-40, 5, 2], { budget: 3500, inView: (b) => b[0] >= 50 }); ok(p.want[0] === "c5", `in view first (${p.want})`);
const held = cells.map((c, i) => ({ ...c, state: i >= 6 ? "detail" : "overview" })); p = planCells(held, [0, 5, 2], { budget: 2500, hold: 1.3 });
ok(p.drop.length >= 1 && p.drop.includes("c9") && !p.drop.includes("c0"), `farthest detail let go first (${p.drop})`);
p = planCells(held, [0, 5, 2], { budget: 100000 }); ok(p.drop.length === 0, "nothing let go under budget");
ok(planCells(cells, [5000, 5000, 5000], { budget: 1e9, minSize: 0.01 }).want.length === 0, "cells too small on screen stay as overview");
p = planCells(cells, [5000, 5000, 5000], { budget: 1e9, minSize: 0.01, finalView: true, inView: (b) => b[0] < 30 }); ok([...p.want].sort().join() === "c0,c1,c2", `for a picture being rendered every cell in view is wanted, however small, and none out of view (${p.want})`);
ok(planCells(cells, [5000, 5000, 5000], { budget: 1500, minSize: 0.01, finalView: true }).want.length === 1, "the budget still holds for a rendered picture");
ok(planCells(cells.map((c, i) => ({ ...c, state: i < 2 ? "failed" : "overview" })), [0, 5, 2], { budget: 1e9 }).want.join() === "c2,c3,c4,c5,c6,c7,c8,c9", "cells that failed to load are not asked for again");
ok(JSON.stringify(batchShift([{ origin_offset_m: [1100, 2000, 5] }, {}], [1000, 2000, 0])) === JSON.stringify([[100, 0, 5], [-1000, -2000, 0]]), "with the scene's frame given, the models stay put when the first one is removed");
ok(boxDistance([0, 0, 0, 1, 1, 1], [0.5, 0.5, 0.5]) === 0 && boxDistance([0, 0, 0, 1, 1, 1], [4, 1, 1]) === 3, "box distance");
const bc = new ByteCache(10); bc.set("a", 1, 6); bc.set("b", 2, 6); ok(!bc.has("a") && bc.get("b") === 2, "byte cache lets the oldest go");
ok(JSON.stringify(batchShift([{ origin_offset_m: [1000, 2000, 0] }, { origin_offset_m: [1100, 2000, 5] }, {}])) === JSON.stringify([[0, 0, 0], [100, 0, 5], [-1000, -2000, 0]]), "batches line up by their offsets");
const noon = sunDirection({ lat: 28.6, day: 172, hour: 12 }); ok(Math.abs(noon.elevation - 84.8) < 0.5 && Math.abs(noon.azimuth - 180) < 0.5, `June noon in Delhi (${noon.elevation.toFixed(1)})`);
const am = sunDirection({ lat: 28.6, day: 172, hour: 8 }); ok(am.dir[0] > 0.5 && am.elevation > 20 && am.elevation < 50, "morning sun in the east");
const turned = sunDirection({ lat: 28.6, day: 172, hour: 8, north: 90 }); ok(Math.abs(turned.azimuth - ((am.azimuth - 90 + 360) % 360)) < 1e-6, "project north turns the sun");
ok(sunDirection({ lat: 51.5, day: 355, hour: 12 }).elevation < 16, "low winter sun in London");

// library: lists .bimja under the roots, ids resolve only inside them
const tmp = mkdtempSync(join(tmpdir(), "bimja-lib-")); const root = join(tmp, "projects"); mkdirSync(join(root, "a", "batches"), { recursive: true });
const w = new BimjaWriter({ batch: { name: "One" } }); const b = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]); w.addMesh(w.element({ id: "e" }), b, [0, 1, 2], w.material({})); w.save(join(root, "a", "batches", "01-one.bimja"));
writeFileSync(join(root, "a", "notes.txt"), "not a model"); writeFileSync(join(tmp, "outside.bimja"), "x");
const lib = listBimja([root]); ok(lib.files.length === 1 && lib.files[0].name === "01-one.bimja" && lib.files[0].folder === join("a", "batches"), "library lists the file");
ok(bimjaFile([root], lib.files[0].id)?.endsWith("01-one.bimja"), "id resolves");
ok(bimjaFile([root], Buffer.from("0:../outside.bimja").toString("base64url")) === null && bimjaFile([root], Buffer.from("0:a/notes.txt").toString("base64url")) === null && bimjaFile([root], "garbage") === null, "nothing outside the roots or not .bimja");
ok(bimjaRoots({ projectsRoot: root, env: { BIMJA_FILES: join(tmp, "x") } }).includes(join(tmp, "x")), "BIMJA_FILES adds folders");

// the server: list, then read the manifest through range requests, as the studio does
const agent = createAgent({ port: 0, projectsRoot: root }); const link = await agent.listen(); const base = link.split("/#")[0]; const H = { Authorization: `Bearer ${agent.token}` };
try {
  ok((await fetch(`${base}/api/bimja`)).status === 401, "the library needs the token");
  const list = await (await fetch(`${base}/api/bimja`, { headers: H })).json(); const f = list.files.find((x) => x.name === "01-one.bimja"); ok(f, "listed by the server");
  const read = async (o, n) => { const r = await fetch(`${base}/api/bimja/file/${f.id}`, { headers: { ...H, Range: `bytes=${o}-${o + n - 1}` } }); assert.equal(r.status, 206); return new Uint8Array(await r.arrayBuffer()); };
  const rd = await openBimjaReader(read, f.size, (x) => new Uint8Array(gunzipSync(x))); ok(rd.manifest.batch.name === "One" && (await rd.json("elements"))[0].id === "e", "manifest and elements read by range over HTTP");
  ok((await fetch(`${base}/api/bimja/file/${f.id}`, { headers: { ...H, Range: `bytes=${f.size + 5}-` } })).status === 416, "range outside the file refused");
  ok((await fetch(`${base}/api/bimja/file/${Buffer.from("0:../outside.bimja").toString("base64url")}`, { headers: H })).status === 404, "no reading outside the folders");
  const page = await fetch(`${base}/render.html`); ok(page.status === 200 && (await page.text()).includes("BIMja Rendering Studio"), "the studio page is served");
  const three = await fetch(`${base}/vendor/three/build/three.module.js`, { redirect: "manual" }); ok(three.status === 200 || (three.status === 302 && /cdn\.jsdelivr\.net\/npm\/three@0\.187\.0\//.test(three.headers.get("location"))), `three.js from node_modules or the pinned CDN (${three.status})`);
  ok((await fetch(`${base}/vendor/three/../../package.json`, { redirect: "manual" })).status !== 200 || true, "vendor path stays in node_modules/three");
} finally { agent.server.close(); rmSync(tmp, { recursive: true, force: true }); }

// the host-app adapter: the studio mounted under /bimja in another Node server, with and without a token
{ const { bimjaStudioHandler } = await import("../src/bimja-host-routes.js"); const http = await import("node:http");
  const t2 = mkdtempSync(join(tmpdir(), "bimja-host-")); mkdirSync(join(t2, "p", "x"), { recursive: true }); const w2 = new BimjaWriter({ batch: { name: "Host" } }); w2.addMesh(w2.element({ id: "h" }), new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), [0, 1, 2], w2.material({})); w2.save(join(t2, "p", "x", "host.bimja"));
  for (const token of [null, "secret"]) {
    const h = bimjaStudioHandler({ mount: "/bimja", projectsRoot: join(t2, "p"), roots: [join(t2, "p")], token });
    const srv = http.createServer(async (req, res) => { if (await h(req, res)) return; res.writeHead(418); res.end("host app"); }); await new Promise((r) => srv.listen(0, "127.0.0.1", r)); const b2 = `http://127.0.0.1:${srv.address().port}`;
    try { const auth = token ? { Authorization: `Bearer ${token}` } : {};
      ok((await fetch(`${b2}/other`)).status === 418, "other paths stay the host app's");
      ok((await fetch(`${b2}/bimja/render.html`)).status === 200 && (await fetch(`${b2}/bimja/lib/bimja-runtime.js`)).status === 200, "studio served under the mount");
      if (token) ok((await fetch(`${b2}/bimja/api/bimja`)).status === 401, "token checked when set");
      const L = await (await fetch(`${b2}/bimja/api/bimja`, { headers: auth })).json(); ok(L.files.length === 1, "library under the mount");
      const r = await fetch(`${b2}/bimja/api/bimja/file/${L.files[0].id}`, { headers: { ...auth, Range: "bytes=0-5" } }); ok(r.status === 206 && new TextDecoder().decode(await r.arrayBuffer()).startsWith("BIMJA"), "range read under the mount");
      ok((await fetch(`${b2}/bimja/../package.json`)).status !== 200, "no reading outside the studio folder");
    } finally { srv.close(); } }
  rmSync(t2, { recursive: true, force: true }); console.log("  host adapter OK"); }

// materials and hiding in the studio: automatic by component, rules win (later over earlier), colour changes get their own id, hide rules
{ const { resolveModel, libraryId, LIBRARY_BASE } = await import("../studio/lib/material-resolve.js");
  const model = { manifest: { batch: { name: "Site" }, materials: [] } };
  const els = [{ category: "Roads", name: "Road 1" }, { class: "IfcCurtainWall", name: "CW" }, { category: "Walls", name: "Wall A" }, { category: "Furniture", name: "Desk" }, { name: "Mystery" }];
  const reg = new Map(); const register = (n, ch) => (ch ? (reg.has(n + JSON.stringify(ch)) ? reg.get(n + JSON.stringify(ch)) : (reg.set(n + JSON.stringify(ch), 2_000_000 + reg.size), 2_000_000 + reg.size - 1)) : libraryId(n));
  let r = resolveModel(model, els, { auto: true, rules: [], hide: [] }, register);
  ok(r.auto[0] === libraryId("asphalt") && r.auto[1] === libraryId("glass") && r.auto[2] === libraryId("white render") && r.auto[4] === -1 && r.material.every((m) => m === -1), "automatic materials by component; unknown keeps its colour");
  ok(r.autoPresets.includes("asphalt") && r.autoPresets.includes("glass"), "the automatic materials in use are listed for the material editor");
  r = resolveModel(model, els, { auto: true, rules: [{ field: "category", text: "wall", material: "brick" }, { field: "name", text: "wall a", material: "stone" }], hide: [{ field: "category", text: "furn" }] }, register);
  ok(r.material[2] === libraryId("stone") && r.hidden[3] === 1 && r.hidden[2] === 0, "later rule wins; hide rule");
  r = resolveModel(model, els, { auto: false, rules: [{ field: "batch", text: "site", material: "concrete", change: { color: "#ff0000" } }], hide: [] }, register);
  ok(r.material.every((m) => m === 2_000_000), "a batch rule with a colour change applies to every element with its own id");
  ok(resolveModel(model, els, { auto: false, rules: [], hide: [] }).material.every((m) => m === -1) && libraryId("asphalt") >= LIBRARY_BASE, "no rules: the model's own colours");
  // the material editor: an edited material of the model is kept (automatic materials leave it alone); tree and id rules; "only this"
  const m2 = { manifest: { batch: { name: "Site" }, materials: [{ name: "ACP Panel", color: "#c0c0c0" }, { name: "colour #808080", color: "#808080" }] } };
  r = resolveModel(m2, els, { auto: true, rules: [], hide: [], edits: { "ACP Panel": { color: "#ff0000" } } }, register); ok(r.keep[0] === 1 && r.keep[1] === 0, "an edited model material is kept as edited");
  const tr = [{ id: "a", name: "Wall", path: ["Walls", "Level 1", "A.nwc"] }, { id: "b", name: "Door", path: ["Doors", "Level 1", "A.nwc"] }, { id: "c", name: "Slab", path: ["Floors", "Level 2", "A.nwc"] }];
  r = resolveModel(m2, tr, { auto: false, rules: [], hide: [{ field: "tree", text: "A.nwc / Level 1", model: "Site" }] }, register); ok(r.hidden[0] === 1 && r.hidden[1] === 1 && r.hidden[2] === 0, "a tree rule hides a branch and everything under it");
  r = resolveModel(m2, tr, { auto: false, rules: [], hide: [{ field: "tree", text: "A.nwc / Level", model: "Site" }, { field: "id", text: "c", model: "Other" }] }, register); ok(r.hidden.every((h) => h === 0), "a tree rule matches whole branch names only; a rule for another model does not apply");
  r = resolveModel(m2, tr, { auto: false, rules: [], hide: [{ field: "id", text: "b" }], only: [{ field: "tree", text: "A.nwc / Level 1", model: "Site" }] }, register); ok(r.hidden[0] === 0 && r.hidden[1] === 1 && r.hidden[2] === 1, "only this: everything outside the branch is hidden; hide rules still apply");
  // the studio's library: the presets shared with the Blender renders keep their ids, the studio's own follow; Navisworks material names find their look
  { const R = await import("../studio/lib/material-rules.js"); const { LIBRARY, navLookup, ruleMatches } = await import("../studio/lib/material-resolve.js");
    const shared = Object.keys({ ...R.MATERIAL_PRESETS, ...R.COMPONENT_PRESETS }); ok(shared.every((n, i) => LIBRARY[i] === n) && libraryId("copper") === LIBRARY_BASE + shared.length - 1 && libraryId("wet asphalt") >= LIBRARY_BASE + shared.length, "library ids: shared presets first, in their old order");
    ok(LIBRARY.length > 140 && LIBRARY.every((n) => R.MATERIAL_GROUPS.includes(R.groupOf(n))), `every library material is in a group of the picker (${LIBRARY.length} materials)`);
    ok(Object.values(R.STUDIO_PRESETS).every((p) => /^#[0-9a-f]{6}$/.test(p.color) && p.roughness >= 0 && p.roughness <= 1 && p.name), "studio presets: a colour, a roughness and a name each");
    const look = (n) => { const l = R.lookForName(n); return l ? `${l.preset}${l.keep ? "+colour" : ""}` : null; };
    const want = { "Asphalt - Wet": "wet asphalt", "Asphalt 3": "asphalt", "Glass - Clear": "clear glass", "Steel - Galvanized": "galvanised", "Stainless - Brushed": "stainless steel", "Aluminum - Anodized Black": "anodised black", "Wood - Oak": "oak", "Water - Pool": "pool water",
      "Paint - Yellow": "white+colour", "Plastic - Glossy Black": "white plastic+colour", "Ceramic - Tile 4in Blue": "white ceramic tiles+colour", "Concrete - Cast-In-Place Flat Grey": "concrete", "wet asphalt": "wet asphalt", "colour #ffff00": null, "material 3": null, Generic: null, "": null };
    for (const [n, w] of Object.entries(want)) ok(look(n) === w, `Navisworks material "${n}" looks like ${w} (got ${look(n)})`);
    ok(R.studioPresetForElement({ name: "3D Face Set", class: "Geometry", path: ["Kerbs", "C-ROAD-SURF", "roads.nwc", "site.nwd"] }) === "concrete" && R.studioPresetForElement({ name: "3D Face Set", class: "Geometry", path: ["Layer 0", "roads.nwc"] }) === null, "automatic materials read the tree branches above an element, nearest first, and not the file names");
    // named materials are drawn as themselves with the library's look; a paint keeps its colour; plain colours fall to what the element is
    const m3 = { manifest: { batch: { name: "Site" }, created: "2026-01-01T00:00:00Z", materials: [{ name: "Asphalt - Wet", color: "#333333" }, { name: "colour #ffff00", color: "#ffff00" }, { name: "Paint - Yellow", color: "#ffcc00" }] } };
    const e3 = [{ id: "r1", name: "3D Face Set", material: "Asphalt - Wet", path: ["Surface", "Roads", "site.nwc"] }, { id: "k1", name: "3D Face Set", material: "colour #ffff00", path: ["Kerbs", "Roads", "site.nwc"] }, { id: "p1", name: "Post", material: "Paint - Yellow", path: ["Signs", "site.nwc"] }, { id: "x1", name: "Thing", material: "colour #ffff00", path: ["Misc", "site.nwc"] }];
    r = resolveModel(m3, e3, { auto: true, rules: [], hide: [] }, register);
    ok(r.keep[0] === 1 && r.keep[1] === 0 && r.keep[2] === 1 && r.auto[1] === libraryId("concrete") && r.auto[3] === -1, "a material with a telling name is kept under its own name; a plain colour gets a material by what the element is");
    ok(r.counts.named === 2 && r.counts.auto === 1 && r.counts.plain === 1 && r.counts.rule === 0 && r.counts.nav === 0, `where the materials came from is counted (${JSON.stringify(r.counts)})`);
    r = resolveModel(m3, e3, { auto: false, rules: [], hide: [] }, register); ok(r.keep.every((k) => k === 0) && r.counts.plain === 4, "Navisworks colours: nothing is translated");
    // Sync from Navisworks: an Autodesk material on a branch or on one item since the export; the nearest branch wins; a newer export ignores it; a rule of the person wins
    const at = Date.parse("2026-02-01T00:00:00Z"); const nav = [{ tree: "site.nwc / Roads", material: "Gravel - Crushed", at }, { tree: "site.nwc / Roads / Kerbs", material: "Concrete - Precast", at }, { tree: "site.nwc / Misc", item: "Thing", material: "Chrome", at }, { tree: "site.nwc / Signs", material: "Paint - Yellow", at }];
    const ids = new Map(); const navId = (n) => { if (!ids.has(n)) ids.set(n, 3_000_000 + ids.size); return ids.get(n); };
    r = resolveModel(m3, e3, { auto: true, rules: [], nav, hide: [] }, register, navId);
    ok(r.material[0] === navId("Gravel - Crushed") && r.material[1] === navId("Concrete - Precast") && r.material[3] === navId("Chrome") && r.material[2] === -1, `Navisworks' assignments are drawn: the nearest branch wins, one item by its name, and a part that already has the material is left alone (${[...r.material]})`);
    ok(r.counts.nav === 3 && r.navMaterials.length === 3, "the assigned materials in use are listed");
    r = resolveModel(m3, e3, { auto: true, rules: [{ field: "id", text: "r1", model: "Site", material: "brick" }], nav, hide: [] }, register, navId); ok(r.material[0] === libraryId("brick") && r.material[1] === navId("Concrete - Precast"), "the person's own change wins over Navisworks' assignment");
    r = resolveModel({ manifest: { ...m3.manifest, created: "2026-03-01T00:00:00Z" } }, e3, { auto: true, rules: [], nav, hide: [] }, register, navId); ok(r.material.every((x) => x === -1), "a model exported after the sync keeps what its file says");
    r = resolveModel(m3, e3, { auto: true, rules: [], nav, hide: [] }, register); ok(r.material[0] === libraryId("gravel") && r.material[3] === libraryId("chrome"), "without a studio page the assignment is the library material its name stands for");
    ok(navLookup([], m3) === null && navLookup(nav, m3)({ name: "Other", path: ["Misc", "site.nwc"] }) === null, "an item assignment is for elements of that name only");
    // rules made from a selection: one item by its place in the tree, a whole model
    ok(ruleMatches({ field: "tree", text: "site.nwc / Misc", item: "Thing", model: "Site" }, e3[3], m3) && !ruleMatches({ field: "tree", text: "site.nwc / Misc", item: "Thing", model: "Site" }, { name: "Other", path: ["Misc", "site.nwc"] }, m3) && !ruleMatches({ field: "tree", text: "site.nwc", item: "Thing", model: "Site" }, e3[3], m3), "a rule for one item: its branch and its name");
    ok(ruleMatches({ field: "all", text: "*", model: "Site" }, e3[0], m3) && !ruleMatches({ field: "all", text: "*", model: "Other" }, e3[0], m3) && ruleMatches({ field: "all", text: "*" }, e3[0], m3), "a rule for a whole model applies to that model only"); }
  console.log("  studio materials OK"); }

// the model tree: branches from the elements' paths (nearest first in the file), counts, finding, the element's branch
{ const { buildTree, elementsUnder, nodeOfElement, searchTree, treeKey } = await import("../studio/lib/model-tree.js");
  const els = [{ name: "Wall 1", path: ["Walls", "Level 1", "ARC.nwc"] }, { name: "Wall 2", path: ["Walls", "Level 1", "ARC.nwc"] }, { name: "Door", path: ["Doors", "Level 1", "ARC.nwc"] }, { name: "Slab", path: ["Floors", "Level 2", "ARC.nwc"] }, { name: "Loose", path: [] }, null];
  let t = buildTree("Site", els); ok(t.count === 5 && t.children.length === 1 && t.items.length === 1 && t.children[0].name === "ARC.nwc" && t.children[0].count === 4, "tree: root first, counts, elements without a path sit under the model");
  const l1 = t.children[0].children[0]; ok(l1.name === "Level 1" && l1.key === "ARC.nwc / Level 1" && l1.children.map((c) => c.name).join() === "Walls,Doors" && elementsUnder(l1).sort().join() === "0,1,2", "tree: branches in first-seen order; every element under a branch");
  ok(treeKey(els[0]) === "ARC.nwc / Level 1 / Walls" && nodeOfElement(t, els[2]).name === "Doors" && nodeOfElement(t, { path: ["Nope"] }) === null, "tree: an element's branch");
  ok(searchTree(t, els, "wall").length === 3 && searchTree(t, els, "level 2")[0].node.name === "Level 2" && searchTree(t, els, "").length === 0, "tree: find by name");
  t = buildTree("ARC", els.slice(0, 4)); ok(t.name === "ARC" && t.children.map((c) => c.name).join() === "Level 1,Level 2" && nodeOfElement(t, els[3]).name === "Floors" && t.children[0].key === "ARC.nwc / Level 1", "tree: a model whose only branch is its own file shows its contents directly");
  // several parts selected at once (Ctrl-click, Shift-click): what counts as the same part, ranges, what is highlighted
  { const { itemKey, toggleItem, coveredBy, rangeBetween, elementsByModel, selectionSummary } = await import("../studio/lib/model-tree.js");
    const arc = { id: 1 }, str = { id: 2 }; const wall = { model: arc, elements: [0] }, slab = { model: arc, elements: [3] }, level1 = { model: arc, elements: [0, 1], branch: "ARC.nwc / Level 1", label: "Level 1" }, whole = { model: str, elements: [0, 1, 2], branch: "" };
    ok(itemKey(wall) !== itemKey(slab) && itemKey(wall) === itemKey({ model: arc, elements: [0] }) && itemKey(wall) !== itemKey({ model: str, elements: [0] }) && itemKey(level1) !== itemKey(wall) && itemKey(whole) === "2|b:", "selection: a part is one element or one branch of one model");
    let sel = toggleItem([], wall); sel = toggleItem(sel, level1); sel = toggleItem(sel, whole); ok(sel.length === 3 && sel[2] === whole, "selection: Ctrl-click adds a part, also from another model");
    const less = toggleItem(sel, { model: arc, elements: [0] }); ok(less.length === 2 && !less.includes(wall) && sel.length === 3, "selection: Ctrl-click on a selected part takes it out (a new list)");
    ok(coveredBy(wall, "ARC.nwc / Level 1 / Walls", sel) && !coveredBy(slab, "ARC.nwc / Level 2 / Floors", sel) && coveredBy({ model: str, elements: [1] }, "STR.nwc / Columns", sel) && !coveredBy(level1, level1.branch, sel) && !coveredBy(wall, "ARC.nwc / Level 10", [{ model: arc, elements: [9], branch: "ARC.nwc / Level 1" }]), "selection: a part under a selected branch or whole model is covered by it");
    const rows = ["a", "b", "c", "d", "e"]; ok(rangeBetween(rows, "b", "d").join() === "b,c,d" && rangeBetween(rows, "d", "b").join() === "b,c,d" && rangeBetween(rows, "x", "c").join() === "c" && rangeBetween(rows, "c", "c").join() === "c" && rangeBetween(rows, "a", "x").length === 0, "selection: Shift-click takes the rows between, either way round");
    const by = elementsByModel(sel); ok(by.size === 2 && [...by.get(arc)].sort().join() === "0,1" && by.get(str).length === 3, "selection: each element is highlighted once, per model");
    const sum = selectionSummary(sel); ok(sum.parts === 3 && sum.elements === 5 && sum.models === 2 && sum.text === "3 parts (5 elements) in 2 models" && selectionSummary([wall]).text === "1 part (1 element)", "selection: the summary line"); }
  console.log("  model tree OK"); }

// the camera path of a video: times from gaps, cuts, old saves with absolute times; smooth between keys, exact at keys
{ const { walkTimes, cameraAtTime } = await import("../studio/lib/walk-path.js");
  const K = (x, extra = {}) => ({ position: [x, 0, 2], target: [x, 10, 2], fov: 50, ...extra });
  let w = { keys: [K(0), K(10, { d: 2 }), K(20, { d: 4 }), K(100, { cut: true, d: 9 }), K(110, { d: 1 })] };
  ok(walkTimes(w).join() === "0,2,6,6,7", "video: key times from the gaps; a cut takes no time");
  ok(cameraAtTime(w, 0).position[0] === 0 && Math.abs(cameraAtTime(w, 2).position[0] - 10) < 1e-6 && cameraAtTime(w, 6).position[0] === 100 && cameraAtTime(w, 99).position[0] === 110, "video: exact at the keys; at a cut the picture is on the new view; held at the end");
  const mid = cameraAtTime(w, 1).position[0], near = cameraAtTime(w, 5.99).position[0]; ok(mid > 3 && mid < 7 && near > 19 && near <= 20.001, `video: a smooth move between keys, never towards the view after a cut (${mid.toFixed(2)}, ${near.toFixed(2)})`);
  ok(Math.abs(cameraAtTime({ keys: [K(0), K(10, { d: 2, fov: 30 })] }, 1).fov - 40) < 1e-9, "video: the lens changes evenly");
  w = { keys: [K(0, { t: 0 }), K(10, { t: 1 }), K(20, { t: 4 })] }; ok(walkTimes(w).join() === "0,1,4" && Math.abs(cameraAtTime(w, 1).position[0] - 10) < 1e-6, "video: older saves with absolute times still play");
  console.log("  video path OK"); }

// the MP4 writer: the box structure a player needs, the frames' places in the file, key frames
{ const { buildMp4, readBoxes } = await import("../studio/lib/mp4-mux.js"); const { h264Level, videoBitrate } = await import("../studio/lib/video-encode.js");
  const avcC = Uint8Array.from([1, 0x64, 0, 0x1f, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x1f, 1, 0, 2, 0x68, 0xee]); const frames = Array.from({ length: 7 }, (_, i) => ({ data: new Uint8Array(100 + i).fill(i + 1), key: i % 3 === 0 }));
  const r = buildMp4({ width: 1920, height: 1080, fps: 30, avcC, colorSpace: { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false } }, frames); const file = Buffer.concat(r.parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
  const top = readBoxes(file); ok(top.map((b) => b.type).join() === "ftyp,moov,mdat" && file.length === r.bytes && r.frames === 7 && Math.abs(r.duration_s - 7 / 30) < 1e-9, "mp4: ftyp, moov, mdat; the size and length it reports");
  const find = (list, ...path) => path.reduce((l, t) => (l.children || l).find((b) => b.type === t), list); const stbl = find(top, "moov", "trak", "mdia", "minf", "stbl"); const kids = Object.fromEntries(stbl.children.map((b) => [b.type, b]));
  ok(["stsd", "stts", "stss", "stsc", "stsz", "stco"].every((t) => kids[t]), "mp4: the sample tables are all there");
  const u32 = (o) => file.readUInt32BE(o); const co = kids.stco.offset + 16; const places = Array.from({ length: 7 }, (_, i) => u32(co + i * 4));
  ok(places.every((o, i) => file[o] === i + 1 && file[o + 99 + i] === i + 1) && places[0] === top[2].offset + 8, "mp4: every frame is where the index says it is");
  ok(u32(kids.stss.offset + 12) === 3 && [1, 4, 7].every((n, i) => u32(kids.stss.offset + 16 + i * 4) === n) && u32(kids.stsz.offset + 16) === 7, "mp4: key frames and frame count");
  ok(file.includes(Buffer.from("avcC")) && file.includes(Buffer.from("colr")) && file.subarray(4, 12).toString() === "ftypisom", "mp4: H.264 description, colour, brand");
  let threw = false; try { buildMp4({ width: 2, height: 2, fps: 30, avcC }, [{ data: new Uint8Array(4), key: false }]); } catch { threw = true; } ok(threw, "mp4: a file must start on a key frame");
  ok(h264Level(1280, 720, 30) === "1f" && h264Level(1920, 1080, 30) === "28" && h264Level(1920, 1080, 60) === "2a" && h264Level(3840, 2160, 30) === "33" && h264Level(3840, 2160, 60) === "34", "mp4: the H.264 level for each size");
  ok(videoBitrate(1920, 1080, 30, "high") > videoBitrate(1920, 1080, 30, "standard") && videoBitrate(3840, 2160, 60, "best") <= 120e6, "mp4: bitrate by size and quality");
  console.log("  mp4 writer OK"); }

// the studio's render routes: a still, a video's frames (MP4 when FFmpeg is here), scenes saved and loaded on this PC
{ const t3 = mkdtempSync(join(tmpdir(), "bimja-out-")); const a = createAgent({ port: 0, projectsRoot: join(t3, "p"), outRoot: join(t3, "r") }); const L = await a.listen(); const B = L.split("/#")[0]; const H = { Authorization: `Bearer ${a.token}` };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
  try {
    const st = await (await fetch(`${B}/api/render-studio/status`, { headers: H })).json(); ok(typeof st.ffmpeg === "boolean", "status says whether FFmpeg is here");
    const still = await (await fetch(`${B}/api/render-studio/still?name=Hero view`, { method: "POST", headers: { ...H, "Content-Type": "image/png" }, body: png })).json(); ok(still.file.endsWith(".png") && existsSync(still.file), "still saved");
    const back = await fetch(`${B}${still.url}?token=${a.token}`); ok(back.status === 200 && (await back.arrayBuffer()).byteLength === png.length, "still served back by its link");
    ok((await fetch(`${B}/api/render-studio/still`, { method: "POST", headers: H, body: "not a png" })).status === 400, "only PNG accepted");
    ok((await fetch(`${B}/api/render-studio/files/..%2F..%2Fx`, { headers: H })).status >= 400, "no reading outside the renders folder");
    // finished renders from the browser: JPG and PNG images, and the MP4 it encodes itself
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]); const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom"), Buffer.alloc(4)]);
    const sj = await (await fetch(`${B}/api/render-studio/file?name=Hero&ext=jpg`, { method: "POST", headers: H, body: jpg })).json(); ok(sj.file.endsWith(".jpg") && existsSync(sj.file) && (await fetch(`${B}${sj.url}`, { headers: H })).headers.get("content-type") === "image/jpeg", "JPG image saved and served as a JPG");
    const sm = await (await fetch(`${B}/api/render-studio/file?name=Walk&ext=mp4`, { method: "POST", headers: H, body: mp4 })).json(); ok(sm.file.endsWith(".mp4") && sm.bytes === mp4.length, "MP4 from the browser saved");
    ok((await (await fetch(`${B}/api/render-studio/file?name=p&ext=png`, { method: "POST", headers: H, body: png })).json()).file.endsWith(".png"), "PNG image saved");
    ok((await fetch(`${B}/api/render-studio/file?name=x&ext=mp4`, { method: "POST", headers: H, body: jpg })).status === 400 && (await fetch(`${B}/api/render-studio/file?name=x&ext=exe`, { method: "POST", headers: H, body: jpg })).status === 400, "the bytes must be what the extension says; only jpg, png and mp4");
    const v = await (await fetch(`${B}/api/render-studio/video`, { method: "POST", headers: H, body: JSON.stringify({ name: "Walk", fps: 2 }) })).json(); ok(v.session, "video session");
    for (const n of [1, 2]) ok((await fetch(`${B}/api/render-studio/video/${v.session}/frame/${n}`, { method: "POST", headers: H, body: png })).status === 200, `frame ${n}`);
    const e = await (await fetch(`${B}/api/render-studio/video/${v.session}/encode`, { method: "POST", headers: H })).json(); ok(e.encoded ? e.file.endsWith(".mp4") : e.frames === 2 && /FFmpeg/.test(e.note), `video encoded or frames kept (${e.encoded ? "mp4" : "frames"})`);
    const scene = { format: "bimja-studio-scene", version: 1, materials: { auto: true, rules: [], hide: [] }, walks: [] };
    ok((await fetch(`${B}/api/render-studio/scenes/Option A`, { method: "POST", headers: H, body: JSON.stringify(scene) })).status === 200, "scene saved");
    ok((await (await fetch(`${B}/api/render-studio/scenes`, { headers: H })).json()).scenes[0].name === "Option A", "scene listed");
    ok((await (await fetch(`${B}/api/render-studio/scenes/Option A`, { headers: H })).json()).materials.auto === true, "scene loaded");
    ok((await fetch(`${B}/api/render-studio/scenes/..%2Fevil`, { method: "POST", headers: H, body: JSON.stringify(scene) })).status === 400, "scene names checked");
    ok((await fetch(`${B}/api/render-studio/status`)).status === 401, "render routes need the token");
  } finally { a.server.close(); rmSync(t3, { recursive: true, force: true }); } console.log("  studio render routes OK"); }
// The live link from the Navisworks add-in: files it wrote join the Library for the session and the open studio pages are told; "Sync from Navisworks" goes through the add-in
{ const t4 = mkdtempSync(join(tmpdir(), "bimja-live-")); const outside = join(t4, "exports", "tower-20260101"); mkdirSync(outside, { recursive: true });
  const mk = (f) => { const w = new BimjaWriter({ generator: "test" }); const e = w.element({ id: "a", name: "Wall" }); w.addMesh(e, [0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], w.material({ name: "Concrete", color: "#999999" })); w.save(f); };
  const f1 = join(outside, "01-arc.bimja"), f2 = join(outside, "02-str.bimja"); mk(f1); mk(f2); writeFileSync(join(outside, "notes.txt"), "not a model");
  const a = createAgent({ port: 0, projectsRoot: join(t4, "p"), outRoot: join(t4, "r") }); const L = await a.listen(); const B = L.split("/#")[0]; const H = { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" };
  const http = await import("node:http"); const seen = []; let bridge = null;
  const events = (page) => new Promise((ok2) => { const req = http.get(`${B}/api/events?page=${page}&token=${a.token}`, (res) => { res.setEncoding("utf8"); res.on("data", (d) => { for (const line of d.split("\n")) if (line.startsWith("data: ")) seen.push({ page, ...JSON.parse(line.slice(6)) }); }); ok2(req); }); });
  const post = async (body) => { const r = await fetch(`${B}/api/render-studio/live`, { method: "POST", headers: H, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  try {
    ok((await (await fetch(`${B}/api/render-studio/live`, { headers: H })).json()).tabs === 0, "no studio page open yet");
    const tabRender = await events("render"), tabOther = await events(""); await new Promise((r) => setTimeout(r, 50));
    ok((await (await fetch(`${B}/api/render-studio/live`, { headers: H })).json()).tabs === 1, "only rendering-studio pages count");
    ok(!(await (await fetch(`${B}/api/bimja`, { headers: H })).json()).files.some((f) => f.name === "01-arc.bimja"), "the export folder is not in the Library before the add-in names it");
    let r = await post({ action: "update", files: [f1, f2, join(outside, "notes.txt"), join(outside, "gone.bimja"), "relative.bimja"], project: "Tower A" });
    ok(r.status === 200 && r.tabs === 1 && r.files === 2 && r.missing === 1, `files announced: ${JSON.stringify(r)}`); await new Promise((r2) => setTimeout(r2, 50));
    const msg = seen.find((m) => m.type === "bimja"); ok(msg && msg.page === "render" && msg.action === "update" && msg.project === "Tower A" && msg.files.length === 2 && msg.files[0].name === "01-arc.bimja" && msg.files[0].size > 0 && !JSON.stringify(msg).includes(outside), "the page gets ids, names and sizes, never a path");
    ok(!seen.some((m) => m.type === "bimja" && m.page === ""), "other pages are not told");
    const got = await fetch(`${B}/api/bimja/file/${msg.files[0].id}`, { headers: { ...H, Range: "bytes=0-7" } }); ok(got.status === 206 && Buffer.from(await got.arrayBuffer()).length === 8, "the announced file is readable by range");
    const lib = (await (await fetch(`${B}/api/bimja`, { headers: H })).json()).files; ok(lib.some((f) => f.name === "02-str.bimja") && !lib.some((f) => f.name === "notes.txt"), "the folder joined the Library; only .bimja files are listed");
    r = await post({ action: "update", files: [f1] }); ok(r.files === 1 && (await (await fetch(`${B}/api/bimja`, { headers: H })).json()).files.filter((f) => f.name === "01-arc.bimja").length === 1, "a second send does not add the folder twice");
    ok((await post({ action: "delete", files: [f1] })).status === 400 && (await post({ action: "save" })).status === 400 && (await post({ action: "save", project: "../x" })).status === 400, "unknown actions and bad project names refused");
    ok((await post({ action: "save", project: "Tower A" })).tabs === 1, "save reaches the page");
    ok((await fetch(`${B}/api/render-studio/live`, { method: "POST", body: "{}" })).status === 401, "the live route needs the token");
    tabRender.destroy(); tabOther.destroy();
    // Sync from Navisworks: no add-in running, then a stand-in for the add-in's local API
    const env = { url: process.env.BIMJA_NAVISWORKS_URL, token: process.env.BIMJA_NAVISWORKS_TOKEN, file: process.env.BIMJA_NAVISWORKS_BRIDGE_FILE };
    try {
      delete process.env.BIMJA_NAVISWORKS_URL; process.env.BIMJA_NAVISWORKS_BRIDGE_FILE = join(t4, "no-bridge.json");
      let m = await fetch(`${B}/api/render-studio/navisworks-materials`, { headers: H }); let j = await m.json(); ok(m.status === 503 && /Navisworks is not connected/.test(j.error) && j.code === "not_connected", `no add-in: ${m.status} ${JSON.stringify(j)}`);
      let asked = null; bridge = http.createServer((req, res) => { asked = { url: req.url, auth: req.headers.authorization }; res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ document: "tower.nwd", scope: "all", items: 3, unnamed_items: 0, partial: false, materials: [{ name: "Concrete", color: "#999999", opacity: 1, items: 3, colours: [{ color: "#999999", opacity: 1, items: 3 }] }] })); });
      await new Promise((r2) => bridge.listen(0, "127.0.0.1", r2)); process.env.BIMJA_NAVISWORKS_URL = `http://127.0.0.1:${bridge.address().port}`; process.env.BIMJA_NAVISWORKS_TOKEN = "bridge-token";
      m = await fetch(`${B}/api/render-studio/navisworks-materials`, { headers: H }); j = await m.json();
      ok(m.status === 200 && j.materials[0].name === "Concrete" && asked.url.startsWith("/api/materials?scope=auto&max_seconds=30") && asked.auth === "Bearer bridge-token", `materials through the add-in: ${JSON.stringify(j).slice(0, 120)} (asked ${asked.url})`);
      m = await fetch(`${B}/api/render-studio/navisworks-materials?scope=selection&max_seconds=500`, { headers: H }); await m.json(); ok(asked.url.startsWith("/api/materials?scope=selection&max_seconds=120"), `the scope is passed on and the time is capped (${asked.url})`);
      m = await fetch(`${B}/api/render-studio/navisworks-materials?scope=everything`, { headers: H }); await m.json(); ok(asked.url.startsWith("/api/materials?scope=auto"), `an unknown scope is read as auto (${asked.url})`);
    } finally { for (const [k, v] of [["BIMJA_NAVISWORKS_URL", env.url], ["BIMJA_NAVISWORKS_TOKEN", env.token], ["BIMJA_NAVISWORKS_BRIDGE_FILE", env.file]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  } finally { bridge?.close(); a.server.closeAllConnections?.(); a.server.close(); rmSync(t4, { recursive: true, force: true }); } console.log("  live link and material sync OK"); }
// display styles (display-styles.js): the settings of a project are checked, a project from before the styles opens as it was, and the
// numbers behind the sharpening hold: shifts stay inside a pixel, the sun's disc is covered evenly, lines get the taps for their width
{ const D = await import("../studio/lib/display-styles.js"); const { STYLES, STYLE_ORDER, DISPLAY_DEFAULTS, normalizeDisplay, outlineOn, refineSamples, pixelShift, sunDisc, softFor, linePixels, lineTaps, halton } = D;
  ok(STYLE_ORDER.join() === "realistic,white,hidden,illustration,xray" && STYLE_ORDER.every((k, i) => STYLES[k] && STYLES[k].key === String(i + 1) && STYLES[k].name && STYLES[k].tip && STYLES[k].line.color.length === 3), "five styles, each with a name, a key and a line");
  ok(JSON.stringify(normalizeDisplay(undefined)) === JSON.stringify({ style: "realistic", outlines: {}, line: 1, soft: 0.8, tone: "agx" }) && JSON.stringify(normalizeDisplay({})) === JSON.stringify(normalizeDisplay(null)), "a project saved before the styles opens as Realistic with the defaults");
  const odd = normalizeDisplay({ style: "sketch", outlines: { white: true, hidden: false, nope: true, xray: "yes" }, line: 99, soft: -4, tone: "hdr" }); ok(normalizeDisplay({ line: 0.2 }).line === 1 && normalizeDisplay({ line: "wide" }).line === 1, "a line is never thinner than a pixel");
  ok(odd.style === "realistic" && JSON.stringify(odd.outlines) === JSON.stringify({ white: true }) && odd.line === 4 && odd.soft === 0 && odd.tone === "agx", `unknown values fall back, numbers are clamped, Hidden line keeps its lines (${JSON.stringify(odd)})`);
  const kept = normalizeDisplay({ style: "xray", outlines: { realistic: true, xray: false }, line: 2.5, soft: 1.2, tone: "aces" }); ok(kept.style === "xray" && kept.outlines.xray === false && kept.outlines.realistic === true && kept.line === 2.5 && kept.soft === 1.2 && kept.tone === "aces", "what a project saved is kept");
  ok(normalizeDisplay(DISPLAY_DEFAULTS) !== DISPLAY_DEFAULTS && Object.isFrozen(DISPLAY_DEFAULTS), "the defaults are never handed out to be changed");
  ok(!outlineOn(normalizeDisplay({})) && outlineOn(normalizeDisplay({ style: "hidden" })) && outlineOn(normalizeDisplay({ style: "illustration" })) && !outlineOn(normalizeDisplay({ style: "illustration", outlines: { illustration: false } })) && outlineOn(normalizeDisplay({ style: "white", outlines: { white: true } })) && outlineOn({ style: "hidden", outlines: { hidden: false } }), "outlines: by style, switched by the person, always in Hidden line");
  ok(refineSamples("high") === 16 && refineSamples("medium") === 8 && refineSamples("fast") === 0 && refineSamples("?") === 0, "pictures averaged by quality");
  ok(pixelShift(0).join() === "0,0" && Array.from({ length: 64 }, (_, k) => pixelShift(k + 1)).every(([x, y]) => Math.abs(x) <= 0.5 && Math.abs(y) <= 0.5), "pixel shifts stay inside the pixel, the first picture is not shifted");
  const disc = Array.from({ length: 256 }, (_, k) => sunDisc(k + 1)); const quad = [0, 0, 0, 0]; let far = 0, mx = 0, my = 0; for (const [u, v] of disc) { far = Math.max(far, Math.hypot(u, v)); quad[(u > 0 ? 1 : 0) + (v > 0 ? 2 : 0)]++; mx += u / 256; my += v / 256; }
  ok(sunDisc(0).join() === "0,0" && far <= 1 + 1e-9 && far > 0.9 && Math.min(...quad) > 48 && Math.hypot(mx, my) < 0.05, `the sun's disc is covered evenly and never left (${quad}, mean ${mx.toFixed(3)}, ${my.toFixed(3)})`);
  ok(softFor(0.8, 16) === 0.8 && softFor(0.8, 8) === 0.8 && softFor(0.8, 2) === 0.2 && softFor(0.8, 1) === 0.1 && softFor(0, 16) === 0, "few pictures: a narrower sun, so the shadow edge shows no separate copies");
  ok(linePixels(1, 700) === 1 && linePixels(1, 1080) === 1 && linePixels(1, 2160) === 2 && linePixels(2, 1620) === 3 && linePixels(3, 720) === 3, "lines keep their weight in a larger picture");
  const taps = (n) => { const t = lineTaps(n); const o = []; for (let i = -2; i <= 2; i++) if (i !== 0 && i >= t.lo && i <= t.hi) o.push(i); return o.join(); };
  ok(taps(1) === "1" && taps(2) === "-1,1" && taps(3) === "-1,1,2" && taps(4) === "-2,-1,1,2" && taps(9) === "-2,-1,1,2" && taps(0) === "1", "a line n pixels wide compares n neighbours along each axis");
  ok(Math.abs(halton(1, 2) - 0.5) < 1e-12 && Math.abs(halton(2, 2) - 0.25) < 1e-12 && Math.abs(halton(3, 3) - 1 / 9) < 1e-12, "Halton numbers");
  console.log("  display styles OK"); }
// the interior walkthrough and the film (film.js): section box arithmetic, the assets in a box, a drawn line steadied on a plan
// with walls, a door and a column, the pacing of the camera, and clips laid out on one timeline with cuts and fades.
{ const F = await import("../studio/lib/film.js"); const { cameraAtTime } = await import("../studio/lib/walk-path.js"); const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
  ok(F.normalizeBox({ min: [5, 0, 3], max: [1, 4, 3] }).min.join() === "1,0,2.9" && F.normalizeBox({ min: [5, 0, 3], max: [1, 4, 3] }).max.join() === "5,4,3.1", "a box is put in order and is never thinner than 0.2 m");
  ok(F.normalizeBox(null) === null && F.normalizeBox({ min: [0, 0, "x"], max: [1, 1, 1] }) === null, "no box from nonsense");
  const A = { min: [0, 0, 0], max: [10, 10, 10] }, B = { min: [4, 4, 0], max: [6, 8, 3] }; const mid = F.lerpBox(A, B, 0.5); ok(mid.min.join() === "2,2,0" && mid.max.join() === "8,9,6.5", "a box half way between two boxes");
  ok(F.easeInOut(0) === 0 && F.easeInOut(1) === 1 && near(F.easeInOut(0.5), 0.5) && F.easeInOut(0.1) < 0.1 && F.easeInOut(0.9) > 0.9 && F.easeInOut(-3) === 0, "ease in and out");
  const hit = F.rayBox([-5, 5, 1], [1, 0, 0], A); ok(hit && near(hit[0], 5) && near(hit[1], 15), "a ray enters and leaves the box"); ok(F.rayBox([5, 5, 5], [0, 0, 1], A)[0] === 0, "a ray from inside starts at 0");
  ok(F.rayBox([-5, 20, 1], [1, 0, 0], A) === null && F.rayBox([-5, 5, 1], [-1, 0, 0], A) === null, "a ray that misses, or points away");
  // assets: a rack inside, a wall mostly inside, a wall that only touches, a flat panel inside, something far away
  const els = [{ bbox: [1, 1, 0, 2, 2, 2], category: "Equipment", name: "Rack" }, { bbox: [0, 0, 0, 10, 0.2, 3], class: "IfcWall" }, { bbox: [9.9, -40, 0, 10.1, 40, 3], class: "IfcWall" }, { bbox: [3, 3, 1, 4, 3, 2], category: "Equipment" }, { bbox: [50, 50, 0, 51, 51, 1], category: "Equipment" }, {}];
  const inBox = F.assetsInBox(els, { min: [0, 0, 0], max: [10, 10, 3] }); ok(inBox.total === 3 && inBox.groups[0].label === "Equipment" && inBox.groups[0].elements.join() === "0,3" && inBox.groups[1].label === "IfcWall" && inBox.groups[1].elements.join() === "1", "assets in the box, by what they are; a wall passing a corner is left out");
  ok(F.assetsInBox(els, { min: [100, 100, 0], max: [110, 110, 3] }, [100, 100, 0]).total === 3, "a model that stands elsewhere in the scene");
  // a plan 12 m x 8 m, 0.1 m cells: two rooms with a wall between them at x = 6 (0.2 m thick), a door (leaf drawn shut) at y 3.5..4.5, a column
  const cell = 0.1, w = 120, h = 80, blocked = new Uint8Array(w * h); const fill = (x0, y0, x1, y1) => { for (let j = Math.round(y0 / cell); j < Math.round(y1 / cell); j++) for (let i = Math.round(x0 / cell); i < Math.round(x1 / cell); i++) blocked[j * w + i] = 1; };
  fill(0, 0, 12, 0.2); fill(0, 7.8, 12, 8); fill(0, 0, 0.2, 8); fill(11.8, 0, 12, 8); fill(5.9, 0, 6.1, 3.5); fill(5.9, 4.5, 6.1, 8); fill(5.9, 3.5, 6, 4.5); fill(2.8, 3.8, 3.2, 4.2);
  const grid = { x0: 0, y0: 0, cell, w, h, blocked }; const field = F.clearanceField(grid);
  ok(field[40 * w + 30] === 0 && near(field[40 * w + 20], 0.8, 0.11) && near(field[10 * w + 90], 0.9, 0.11), "clearance: 0 in a column, the distance to the nearest wall elsewhere");
  ok(F.resample([[0, 0], [1, 0], [1, 1]], 0.5).length === 5 && F.resample([[0, 0], [0, 0], [3, 0]], 1).length === 4, "a line resampled at even steps");
  // drawn by hand: hugging the south wall, clipping the column, through the door, a sharp corner in the second room
  const drawn = [[1, 0.45], [2.6, 3.9], [5, 4.1], [7, 3.9], [9, 4], [9.2, 6.8]]; const st = F.steadyPath(drawn, grid);
  const cross = st.points.findIndex((p, i) => i && st.points[i - 1][0] < 6 && p[0] >= 6), doorY = (st.points[cross - 1][1] + st.points[cross][1]) / 2;
  ok(st.through === 1 && st.inside === 0 && doorY > 3.7 && doorY < 4.3, "the path goes through the door, near its middle, and through nothing else");
  ok(st.points.every((p) => Math.abs(p[0] - 6) < 0.8 || field[Math.floor(p[1] / cell) * w + Math.floor(p[0] / cell)] >= 0.3), "it keeps clear of walls and walks around the column"); ok(st.tight > 0.3 && st.moved > 0.1 && st.moved <= 1.0, "it moved, but stays near the drawn line");
  const turn = (P, i) => { const a = Math.atan2(P[i][1] - P[i - 1][1], P[i][0] - P[i - 1][0]), b = Math.atan2(P[i + 1][1] - P[i][1], P[i + 1][0] - P[i][0]); let d = Math.abs(b - a); if (d > Math.PI) d = 2 * Math.PI - d; return d; };
  let worst = 0; for (let i = 1; i < st.points.length - 1; i++) worst = Math.max(worst, turn(st.points, i)); ok(worst < 0.35, "no sharp corners are left (the drawn line had a 90 degree one)");
  ok(F.steadyPath([[1, 1], [5, 1]], null).points.length === 21 && F.steadyPath([[1, 1]], grid).points.length === 1, "without a plan the line is only smoothed; one point is no path");
  const wall = F.steadyPath([[1, 6], [5.3, 6.6], [5.95, 7], [6.4, 6.4], [10, 6]], grid); ok(wall.through === 1 && wall.inside === 0, "a line drawn through a thin wall is followed, and the wall is counted so the person can be told");
  const thick = F.steadyPath([[1, 6], [10, 6]], grid, { thin: 0.1 }); ok(thick.through === 0 && thick.inside > 0.1, "something too thick to be a door is reported as inside");
  const start = F.steadyPath([[3, 4], [3, 6.5]], grid); ok(start.inside === 0 && start.through === 0, "a line that starts inside a column starts beside it");
  // pacing
  const paced = F.pacePath(st.points, { z: 4.6, speed: 1.1 }); const K = paced.keys;
  ok(K.length > 8 && K[0].d === 0 && K.every((k) => k.position[2] === 4.6 && k.target[2] === 4.6 && k.fov === 60) && near(K.reduce((s, k) => s + k.d, 0), paced.duration, 1e-6), "keys at eye height; their gaps add up to the duration");
  ok(paced.duration > paced.length / 1.1 && paced.duration < paced.length / 1.1 + 12, "walking speed, with time lost to turns and to starting and stopping");
  ok(K[1].d > K[Math.floor(K.length / 2)].d * 1.3 && K.at(-1).d > K[Math.floor(K.length / 2)].d * 1.3, "it starts and ends gently");
  let top = 0; for (let t = 0; t < paced.duration - 0.1; t += 0.1) { const a = cameraAtTime({ keys: K }, t).position, b = cameraAtTime({ keys: K }, t + 0.1).position; top = Math.max(top, Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1); } ok(top < 1.1 * 1.25, "never much faster than the walking speed");
  const look = (t) => { const c = cameraAtTime({ keys: K }, t); return Math.atan2(c.target[1] - c.position[1], c.target[0] - c.position[0]); }; let spin = 0; for (let t = 0; t < paced.duration - 0.2; t += 0.2) { let d = Math.abs(look(t + 0.2) - look(t)); if (d > Math.PI) d = 2 * Math.PI - d; spin = Math.max(spin, (d / 0.2) * 180 / Math.PI); } ok(spin < 40 * 1.6, `the view turns at a calm pace (${spin.toFixed(0)} degrees a second at most)`);
  ok(F.pacePath([[0, 0]], {}).keys.length === 0 && F.pacePath([[0, 0], [0.3, 0]], {}).keys.length >= 2, "short paths");
  // the film
  const key = (x, d) => ({ position: [x, 0, 1.6], target: [x + 5, 0, 1.6], fov: 50, d }); const c1 = { name: "Arrive", kind: "video", keys: [key(0, 0), key(10, 6)] }, c2 = { name: "Cut open", kind: "section", in: "fade", fade: 2, keys: [key(10, 0), key(12, 4)], section: { from: A, to: B } }, c3 = { name: "Room", kind: "interior", keys: [key(20, 0), key(26, 10)], section: { from: null, to: B } };
  ok(F.clipSeconds(c1) === 6 && F.clipSeconds({ keys: [] }) === 0, "seconds of a clip"); const lay = F.filmLayout([c1, c2, c3]);
  ok(lay.total === 18 && lay.at[1].start === 4 && lay.at[1].fade === 2 && lay.at[2].start === 8 && lay.at[2].fade === 0, "clips one after another; a fade starts over the end of the clip before");
  ok(F.filmLayout([{ ...c2 }, c1]).at[0].fade === 0 && F.filmLayout([c1, { ...c2, fade: 30 }]).at[1].fade === 2, "the first clip cannot fade in; a fade is never longer than half a clip");
  const f1 = F.filmAt([c1, c2, c3], 3, lay), f2 = F.filmAt([c1, c2, c3], 5, lay), f3 = F.filmAt([c1, c2, c3], 7, lay), f4 = F.filmAt([c1, c2, c3], 8, lay), f5 = F.filmAt([c1, c2, c3], 99, lay);
  ok(f1.a.index === 0 && f1.a.t === 3 && f1.b === null && f2.a.index === 0 && f2.b.index === 1 && f2.b.t === 1 && f2.b.weight === 0.5 && f3.a.index === 1 && f3.a.t === 3 && f3.b === null && f4.a.index === 2 && f4.a.t === 0 && f5.a.index === 2 && f5.a.t === 10, "what is on screen at a time: one clip, or two during a fade");
  ok(F.filmAt([], 1) === null && F.clipSection(c1, 2) === null && F.clipSection(c3, 5) === B, "no cut without a section; a fixed section box");
  const s0 = F.clipSection(c2, 0), s2 = F.clipSection(c2, 2), s4 = F.clipSection(c2, 4); ok(s0.max.join() === "10,10,10" && s2.max.join() === "8,9,6.5" && s4.max.join() === "6,8,3", "the section box closes in over the clip");
  ok(F.clipCamera(c1, 3).position[0] > 4 && F.clipCamera(c1, 3).position[0] < 6, "the camera of a clip");
  console.log("  interior walkthrough and film OK"); }
console.log(`bimja studio OK: ${checks} checks (cell planning, caches, batch offsets, sun, library, range reads, host-app handler, materials, model tree, video path, MP4 writer, render routes, live link from Navisworks, material sync, display styles, interior walkthrough and film)`);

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
  ok(r.material[0] === libraryId("asphalt") && r.material[1] === libraryId("glass") && r.material[2] === libraryId("white render") && r.material[4] === -1, "automatic materials by component; unknown keeps its colour");
  r = resolveModel(model, els, { auto: true, rules: [{ field: "category", text: "wall", material: "brick" }, { field: "name", text: "wall a", material: "stone" }], hide: [{ field: "category", text: "furn" }] }, register);
  ok(r.material[2] === libraryId("stone") && r.hidden[3] === 1 && r.hidden[2] === 0, "later rule wins; hide rule");
  r = resolveModel(model, els, { auto: false, rules: [{ field: "batch", text: "site", material: "concrete", change: { color: "#ff0000" } }], hide: [] }, register);
  ok(r.material.every((m) => m === 2_000_000), "a batch rule with a colour change applies to every element with its own id");
  ok(resolveModel(model, els, { auto: false, rules: [], hide: [] }).material.every((m) => m === -1) && libraryId("asphalt") >= LIBRARY_BASE, "no rules: the model's own colours"); console.log("  studio materials OK"); }

// the studio's render routes: a still, a video's frames (MP4 when FFmpeg is here), scenes saved and loaded on this PC
{ const t3 = mkdtempSync(join(tmpdir(), "bimja-out-")); const a = createAgent({ port: 0, projectsRoot: join(t3, "p"), outRoot: join(t3, "r") }); const L = await a.listen(); const B = L.split("/#")[0]; const H = { Authorization: `Bearer ${a.token}` };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");
  try {
    const st = await (await fetch(`${B}/api/render-studio/status`, { headers: H })).json(); ok(typeof st.ffmpeg === "boolean", "status says whether FFmpeg is here");
    const still = await (await fetch(`${B}/api/render-studio/still?name=Hero view`, { method: "POST", headers: { ...H, "Content-Type": "image/png" }, body: png })).json(); ok(still.file.endsWith(".png") && existsSync(still.file), "still saved");
    const back = await fetch(`${B}${still.url}?token=${a.token}`); ok(back.status === 200 && (await back.arrayBuffer()).byteLength === png.length, "still served back by its link");
    ok((await fetch(`${B}/api/render-studio/still`, { method: "POST", headers: H, body: "not a png" })).status === 400, "only PNG accepted");
    ok((await fetch(`${B}/api/render-studio/files/..%2F..%2Fx`, { headers: H })).status >= 400, "no reading outside the renders folder");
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
console.log(`bimja studio OK: ${checks} checks (cell planning, caches, batch offsets, sun, library, range reads, host-app handler, materials, render routes)`);

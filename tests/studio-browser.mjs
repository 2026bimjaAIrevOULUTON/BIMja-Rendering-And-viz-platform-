// Browser smoke test of the rendering studio (render.html) in headless Chrome, driven over the DevTools protocol with Node's
// own WebSocket (no extra packages). Runs when BIMJA_CHROME names a Chrome or Chromium (CI sets it; GitHub's runners have Chrome).
// It serves an invented .bimja from a temporary projects folder, opens it from the Library, and checks: the overview draws,
// detail cells stream in with no errors, a click on the model picks an element, the picture is not blank, and (when the
// render interface is present) a still renders. Screenshots go to BIMJA_SHOTS when set.
import assert from "node:assert/strict"; const ok = (v, m) => assert.ok(v, m); import { spawn } from "node:child_process"; import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { BimjaWriter } from "../src/bimja.js"; import { createAgent } from "../src/agent.js";

const CHROME = process.env.BIMJA_CHROME; if (!CHROME) { console.log("studio-browser: skipped (set BIMJA_CHROME to a Chrome or Chromium to run it)"); process.exit(0); }
const tmp = mkdtempSync(join(tmpdir(), "bimja-studio-")); const projects = join(tmp, "projects"); mkdirSync(join(projects, "hall"), { recursive: true });

// an invented data hall: slab, walls, 3,000 racks in rows, a canopy, two viewpoints
const box = (x0, y0, z0, x1, y1, z1) => { const P = []; for (let k = 0; k < 8; k++) P.push(k & 1 ? x1 : x0, k & 2 ? y1 : y0, k & 4 ? z1 : z0);
  return { P: Float32Array.from(P), I: Uint32Array.from([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]) }; };
const w = new BimjaWriter({ document: { title: "Invented hall" }, batch: { name: "Hall" } });
const conc = w.material({ name: "Concrete", color: "#9c9c98" }), rackM = w.material({ name: "Rack", color: "#22262c" }), glass = w.material({ name: "Glass", color: "#9fc3dd", opacity: 0.35 });
const s = box(0, 0, -0.3, 160, 90, 0); w.addMesh(w.element({ id: "slab", name: "Slab", class: "IfcSlab", category: "Floors" }), s.P, s.I, conc);
[box(0, 0, 0, 160, 0.3, 9), box(0, 89.7, 0, 160, 90, 9), box(0, 0, 0, 0.3, 90, 9), box(159.7, 0, 0, 160, 90, 9)].forEach((b, k) => w.addMesh(w.element({ id: `wall-${k}`, name: `Wall ${k}`, class: "IfcWall", category: "Walls" }), b.P, b.I, k % 2 ? glass : conc));
const r = box(0, 0, 0, 0.6, 1.2, 2.2); const pr = w.prototype(r.P, r.I);
for (let i = 0; i < 3000; i++) w.instance(w.element({ id: `rack-${i}`, name: `Rack ${i}`, class: "IfcBuildingElementProxy", category: "Mechanical Equipment", properties: { Item: { Row: String(Math.floor(i / 120)) } } }), pr, rackM, [1, 0, 0, 3 + (i % 120) * 1.25, 0, 1, 0, 3 + Math.floor(i / 120) * 3.4, 0, 0, 1, 0]);
w.viewpoint({ name: "Aisle", position: [2, 5, 1.7], target: [60, 5, 1.5], fov_v_deg: 60 }); w.viewpoint({ name: "Aerial", position: [-40, -40, 60], target: [80, 45, 0], fov_v_deg: 45 });
const stats = w.save(join(projects, "hall", "hall.bimja"), { cell_triangles: 6000, overview_triangles: 20000 });
// a second invented model, to add to the scene next to the first: an annex beside the hall
const w2 = new BimjaWriter({ document: { title: "Invented annex" }, batch: { name: "Annex" } }); const brick = w2.material({ name: "Brick - Red", color: "#8a4b36" });
[box(170, 0, 0, 200, 40, 6), box(170, 50, 0, 200, 90, 12)].forEach((b, k) => w2.addMesh(w2.element({ id: `annex-${k}`, name: `Annex ${k}`, class: "IfcWall", category: "Walls", material: "Brick - Red", path: ["Walls", "Level 1", "Annex.nwc"] }), b.P, b.I, brick));
w2.save(join(projects, "hall", "annex.bimja"), { cell_triangles: 6000, overview_triangles: 2000 });

const agent = createAgent({ port: 0, projectsRoot: projects, outRoot: join(tmp, "renders") }); const link = await agent.listen(); const base = link.split("/#")[0];
const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${join(tmp, "chrome")}`, "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--window-size=1280,800", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((ok, no) => { let err = ""; chrome.stderr.on("data", (d) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) ok(m[1]); }); chrome.on("exit", (c) => no(new Error(`chrome exited (${c}): ${err}`))); setTimeout(() => no(new Error("chrome did not start")), 30000); });
const port = new URL(wsUrl).port; let id = 0; const errors = [], logs = [];
async function connect(url) { const ws = new WebSocket(url); const waiting = new Map(); const events = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { const p = waiting.get(m.id); waiting.delete(m.id); m.error ? p.no(new Error(m.error.message)) : p.ok(m.result); } else events.push(m); if (m.method) onEvent(m); };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  return { send: (method, params = {}) => new Promise((ok, no) => { const i = ++id; waiting.set(i, { ok, no }); ws.send(JSON.stringify({ id: i, method, params })); }), close: () => ws.close() }; }
function onEvent(m) {
  if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
  if (m.method === "Runtime.consoleAPICalled") { const t = m.params.args.map((a) => a.value ?? a.description).join(" "); logs.push(`${m.params.type}: ${t}`); if (m.params.type === "error") errors.push(t); }
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push(`${m.params.entry.text} ${m.params.entry.url || ""}`);
}
let page, failed = null;
try {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  page = await connect(target.webSocketDebuggerUrl); await page.send("Runtime.enable"); await page.send("Page.enable"); await page.send("Log.enable");
  await page.send("Page.navigate", { url: `${base}/render.html?open=hall.bimja&sharpen_ms=60000#token=${agent.token}` }); // sharpen_ms: this browser draws in software, where one picture takes long // navigated after enabling, so errors while loading are caught
  const evaluate = async (expr) => { const r = await page.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const waitFor = async (expr, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await evaluate(expr); if (v) return v; } catch {} await new Promise((r) => setTimeout(r, 250)); } throw new Error(`timed out waiting for ${expr}; errors: ${errors.join(" | ")}`); };
  const shot = async (name) => { if (!process.env.BIMJA_SHOTS) return; mkdirSync(process.env.BIMJA_SHOTS, { recursive: true }); const r = await page.send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(process.env.BIMJA_SHOTS, `${name}.png`), Buffer.from(r.data, "base64")); };
  await waitFor("window.bimjaStudio && window.bimjaStudio.runtime.models.length === 1 && window.bimjaStudio.runtime.stats.cells > 0", 60000);
  const st0 = await evaluate("JSON.stringify(bimjaStudio.runtime.stats)"); const s0 = JSON.parse(st0);
  assert.equal(s0.cells, stats.cells, "every cell known"); assert.ok(s0.overview > 0, "overview drawn");
  await evaluate("bimjaStudio.runtime.settle(60000)"); await new Promise((r) => setTimeout(r, 500));
  const s1 = JSON.parse(await evaluate("JSON.stringify(bimjaStudio.runtime.stats)")); assert.ok(s1.detail > 0, `detail streamed in (${JSON.stringify(s1)})`); assert.equal(s1.errors, 0, "no cell failed");
  await shot("studio-whole");
  // the whole-model overview must be drawn from its triangle list with normals (without them far-away parts showed as black shards: issue 32)
  ok(await evaluate("bimjaStudio.runtime.models[0].cells.every(c => !c.overview || (c.overview.geometry.index && c.overview.geometry.attributes.normal && c.overview.geometry.index.count % 3 === 0))"), "overview meshes have their triangles and normals");
  // a small detail budget: cells outside it keep their overview drawn, every cell is covered by one or the other (no empty areas)
  const cover = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio, rt = s.runtime; rt.budget = 9000; rt.plan(true); await rt.settle(30000); await new Promise(r => setTimeout(r, 300)); rt.plan(true); await rt.settle(30000);
    const cells = rt.models[0].cells; const r = { detail: 0, overview: 0, both: 0, none: 0 }; for (const c of cells) { const d = !!c.detail, o = !!(c.overview && c.overview.visible); if (d && o) r.both++; else if (d) r.detail++; else if (o) r.overview++; else if (c.overview) r.none++; }
    rt.budget = 15000000; rt.plan(true); await rt.settle(30000); return JSON.stringify(r); })()`));
  assert.ok(cover.overview > 0 && cover.detail > 0, `with a small budget some cells stay as overview (${JSON.stringify(cover)})`); assert.equal(cover.none, 0, "no cell is left with neither"); assert.equal(cover.both, 0, "no cell draws both");
  // the view from inside: aim at the aisle viewpoint, wait, check the picture has content and the centre picks an element
  await evaluate("(async () => { const s = bimjaStudio; const v = s.runtime.models[0].manifest.viewpoints[0]; s.aim({ position: v.position, target: v.target, fov: v.fov_v_deg }); await s.runtime.settle(60000); s.dirty(); await new Promise(r => setTimeout(r, 400)); return true; })()");
  await shot("studio-aisle");
  const spread = await evaluate(`(() => { const c = document.getElementById('view'); const t = document.createElement('canvas'); t.width = 64; t.height = 40; const g = t.getContext('2d'); g.drawImage(c, 0, 0, 64, 40); const d = g.getImageData(0, 0, 64, 40).data; let lo = 255, hi = 0; for (let i = 0; i < d.length; i += 4) { const y = (d[i] + d[i+1] + d[i+2]) / 3; lo = Math.min(lo, y); hi = Math.max(hi, y); } return hi - lo; })()`);
  assert.ok(spread > 20, `the picture is not blank (brightness spread ${spread})`);
  const picked = await evaluate("(() => { const s = bimjaStudio; const r = new s.THREE.Raycaster(); r.setFromCamera(new s.THREE.Vector2(0, -0.2), s.camera); const h = s.runtime.pick(r); return h ? h.element : null; })()");
  assert.ok(picked !== null, "an element picked in the aisle");
  if (await evaluate("typeof window.bimjaRender === 'object'")) { // the render interface: materials, a still saved on this PC, a short video
    const mats = await evaluate("(async () => { await bimjaRender.applyMaterials(); await bimjaStudio.runtime.settle(60000); const names = new Set(); bimjaStudio.runtime.root.traverse(o => { if (o.isMesh && !o.userData.overview && o.material?.name) names.add(o.material.name); }); return [...names]; })()");
    assert.ok(mats.includes("equipment") && mats.includes("Concrete"), `automatic materials applied: by what a part is, and the model's named materials under their own names (${mats})`);
    const named = JSON.parse(await evaluate(`(() => { let c = null; bimjaStudio.runtime.root.traverse(o => { if (o.isMesh && !o.userData.overview && o.material?.name === "Concrete") c = { map: !!o.material.map, physical: !!o.material.isMeshPhysicalMaterial }; }); return JSON.stringify({ c, note: document.getElementById("matNote").textContent, on: document.getElementById("matAuto").classList.contains("on") }); })()`));
    assert.ok(named.c?.map && named.c.physical && named.on && /Automatic materials: [\d,]+ of [\d,]+ parts have a library material/.test(named.note), `a model material named Concrete gets the library's concrete look, and the panel says what automatic materials did (${JSON.stringify(named)})`);
    // a project saved by the studio before this version (no Navisworks assignments in it, an edit of the library's concrete) opens as it was: the edit still reaches every concrete
    const old = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const cam = s.currentView(); bimjaRender.useScene({ format: "bimja-studio-scene", version: 2, materials: { auto: true, rules: [], hide: [], edits: { concrete: { color: "#aa3311", texture: "none" } } }, views: [], walks: [] });
      await new Promise(r => setTimeout(r, 500)); await s.runtime.settle(60000); let hex = null; s.runtime.root.traverse(o => { if (o.isMesh && !o.userData.overview && o.material?.name === "Concrete") hex = o.material.color.getHexString(); });
      const out = { hex, nav: Array.isArray(bimjaRender.state.materials.nav), only: Array.isArray(bimjaRender.state.materials.only) }; bimjaRender.useScene({ format: "bimja-studio-scene", version: 2, camera: cam, materials: { auto: true, rules: [], hide: [], edits: {} } }); await new Promise(r => setTimeout(r, 500)); await s.runtime.settle(60000); return JSON.stringify(out); })()`));
    assert.ok(old.hex === "aa3311" && old.nav, `a project saved before this version opens as it was (${JSON.stringify(old)})`);
    // display styles: the bar over the model swaps what the parts are drawn with (nothing is rebuilt), outlines come and go, a click still
    // names the part's own material, the picture sharpens once the camera rests, and the style is kept with the project
    const styles = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const out = { bar: [...document.querySelectorAll("#styleBar button")].map(b => b.textContent), light: document.querySelectorAll("#lightQuick option").length };
      const frames = (n = 2) => new Promise(r => { const f = () => (--n > 0 ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); });
      const drawn = () => { const n = new Set(); s.runtime.root.traverse(o => { if (o.isMesh && (o.userData.overview || o.userData.model)) n.add(o.userData.overview ? "(overview) " + (o.material.name || o.material.type) : o.material.name || o.material.type); }); return [...n].sort(); };
      const detail = s.runtime.stats.detail, meshes = (() => { let n = 0; s.runtime.root.traverse(o => { if (o.isMesh) n++; }); return n; })();
      for (const b of document.querySelectorAll("#styleBar button")) { b.click(); await frames(); let n = 0; s.runtime.root.traverse(o => { if (o.isMesh) n++; });
        out[b.dataset.style] = { drawn: drawn(), edge: s.edge.enabled, sky: s.sky.visible, ground: s.ground.visible, pressed: b.getAttribute("aria-pressed"), saved: bimjaRender.sceneState().display.style, tone: s.renderer.toneMapping, same: s.runtime.stats.detail === detail && n === meshes, lines: document.getElementById("outlines").checked, locked: document.getElementById("outlines").disabled }; }
      s.setDisplay({ style: "hidden" }); await frames(); const r = new s.THREE.Raycaster(); r.setFromCamera(new s.THREE.Vector2(0, -0.2), s.camera); const h = s.runtime.pick(r); out.pick = h ? h.material : null;
      return JSON.stringify(out); })()`));
    assert.deepEqual(styles.bar, ["Realistic", "White model", "Hidden line", "Illustration", "X-ray"], "the style bar"); assert.ok(styles.light >= 6, "light choices on the bar");
    const real = (d) => d.includes("Concrete") && d.includes("equipment") && !d.some((n) => /white model|paper|x-ray/.test(n));
    assert.ok(real(styles.realistic.drawn) && !styles.realistic.edge && styles.realistic.sky && !styles.realistic.lines, `Realistic: the model's materials, no outlines (${JSON.stringify(styles.realistic)})`);
    assert.ok(styles.white.drawn.every((n) => /white model/.test(n)) && styles.white.drawn.includes("white model glass") && styles.white.sky && !styles.white.edge, `White model: matte white, glass stays glass (${JSON.stringify(styles.white)})`);
    assert.ok(styles.hidden.drawn.every((n) => /paper/.test(n)) && styles.hidden.edge && !styles.hidden.sky && styles.hidden.tone === 0 && styles.hidden.lines && styles.hidden.locked, `Hidden line: paper and lines, no sky, lines cannot be switched off (${JSON.stringify(styles.hidden)})`);
    assert.ok(real(styles.illustration.drawn) && styles.illustration.edge && styles.illustration.sky && !styles.illustration.locked, `Illustration: the materials with outlines (${JSON.stringify(styles.illustration)})`);
    assert.ok(styles.xray.drawn.every((n) => /x-ray/.test(n)) && styles.xray.edge && !styles.xray.sky && !styles.xray.ground, `X-ray: one see-through material, no sky, no ground (${JSON.stringify(styles.xray)})`);
    for (const k of ["realistic", "white", "hidden", "illustration", "xray"]) assert.ok(styles[k].pressed === "true" && styles[k].saved === k && styles[k].same, `${k}: shown on the bar, saved with the project, and no geometry rebuilt (${JSON.stringify(styles[k])})`);
    assert.ok(styles.pick && !/paper/.test(styles.pick), `a click in Hidden line still names the part's own material (${styles.pick})`);
    await waitFor("bimjaStudio.sharpened() >= 16", 180000); await shot("studio-hidden-line");
    const drawing = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const c = document.getElementById('view'); const t = document.createElement('canvas'); t.width = 320; t.height = 200; const g = t.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(c, 0, 0, 320, 200); const d = g.getImageData(0, 0, 320, 200).data;
      let white = 0, dark = 0, tint = 0; for (let i = 0; i < d.length; i += 4) { const lo = Math.min(d[i], d[i+1], d[i+2]), hi = Math.max(d[i], d[i+1], d[i+2]); if (lo > 235) white++; if (hi < 90) dark++; if (hi - lo > 40) tint++; } const n = d.length / 4;
      const hud = document.getElementById("hud").textContent; s.dirty(); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); const again = s.sharpened();
      document.getElementById("outlines").click(); const locked = s.edge.enabled; s.setDisplay({ style: "white" }); document.getElementById("outlines").click(); await new Promise(r => requestAnimationFrame(r));
      const out = { white: white / n, dark: dark / n, tint: tint / n, hud, again, locked, whiteLines: s.edge.enabled, kept: bimjaRender.sceneState().display.outlines };
      const still = await bimjaRender.renderStill({ width: 480, height: 270, samples: 4, name: "ci-style", format: "png", save: false }); out.still = still.bytes; out.after = s.sharpened(); return JSON.stringify(out); })()`));
    assert.ok(drawing.white > 0.25 && drawing.dark > 0.003 && drawing.tint < 0.25, `Hidden line is a drawing: white paper, dark lines, hardly any colour (${JSON.stringify(drawing)})`);
    assert.ok(/picture sharp/.test(drawing.hud) && drawing.again < 16, `the picture sharpens at rest and starts over after a change (${drawing.hud.replace(/\n/g, " | ")}, ${drawing.again})`);
    assert.ok(drawing.locked && drawing.whiteLines && drawing.kept.white === true && !("hidden" in drawing.kept), `outlines can be switched on in the White model and are remembered; Hidden line keeps them (${JSON.stringify(drawing)})`);
    assert.ok(drawing.still > 1000, `an image renders in the style on screen (${drawing.still} bytes)`);
    const kept = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const cam = s.currentView(); const M = { auto: true, rules: [], hide: [], edits: {} }; const names = () => { const n = new Set(); s.runtime.root.traverse(o => { if (o.isMesh && o.userData.model) n.add(o.material.name || o.material.type); }); return [...n]; };
      bimjaRender.useScene({ format: "bimja-studio-scene", version: 2, camera: cam, materials: M, display: { style: "xray", line: 3, soft: 2, tone: "aces", outlines: { xray: false } } }); await new Promise(r => setTimeout(r, 500)); await s.runtime.settle(60000);
      const a = { display: { ...bimjaRender.state.display }, drawn: names(), edge: s.edge.enabled, line: document.getElementById("lineWidth").value, soft: document.getElementById("shadowSoft").value };
      bimjaRender.useScene({ format: "bimja-studio-scene", version: 2, camera: cam, materials: M }); await new Promise(r => setTimeout(r, 500)); await s.runtime.settle(60000);
      return JSON.stringify({ a, b: { display: { ...bimjaRender.state.display }, drawn: names(), edge: s.edge.enabled, sky: s.sky.visible, tone: s.renderer.toneMapping === s.THREE.AgXToneMapping, light: document.getElementById("lightQuick").value } }); })()`));
    assert.ok(kept.a.display.style === "xray" && kept.a.display.line === 3 && kept.a.display.soft === 2 && kept.a.display.tone === "aces" && kept.a.drawn.join() === "x-ray" && !kept.a.edge && kept.a.line === "3" && kept.a.soft === "2", `a project opens in the style it was saved in, on cells built after it too (${JSON.stringify(kept.a)})`);
    assert.ok(kept.b.display.style === "realistic" && kept.b.display.line === 1 && real(kept.b.drawn) && !kept.b.edge && kept.b.sky && kept.b.tone && kept.b.light === "", `a project saved before the display styles opens as Realistic, as it always looked (${JSON.stringify(kept.b)})`);
    const still = await evaluate("bimjaRender.renderStill({ width: 640, height: 360, samples: 4, name: 'ci-still', format: 'png' }).then(r => JSON.stringify(r))"); const st = JSON.parse(still);
    assert.equal(st.width, 640, "a still renders"); assert.ok(st.saved?.file?.endsWith(".png") && st.saved.bytes > 1000, `still saved on this PC (${still})`);
    const jpg = JSON.parse(await evaluate("bimjaRender.renderStill({ width: 640, height: 360, samples: 2, name: 'ci-still', format: 'jpg' }).then(r => JSON.stringify(r))")); assert.ok(jpg.saved?.file?.endsWith(".jpg") && jpg.saved.bytes > 1000, `JPG image saved on this PC (${JSON.stringify(jpg)})`);
    await shot("studio-still-done");
    const vid = JSON.parse(await evaluate(`(async () => { const v = bimjaStudio.runtime.models[0].manifest.viewpoints[0]; const w = { name: 'ci-walk', keys: [{ position: v.position, target: v.target, fov: 60, t: 0 }, { position: [v.position[0] + 20, v.position[1], v.position[2]], target: [v.target[0] + 20, v.target[1], v.target[2]], fov: 60, t: 1 }] };
      return JSON.stringify(await bimjaRender.renderVideo({ walk: w, fps: 4, width: 320, height: 180, samples: 1 })); })()`));
    assert.equal(vid.frames, 5, "five frames for one second at 4 fps"); assert.ok(vid.encoded ? vid.file.endsWith(".mp4") : /FFmpeg/.test(vid.note), `video encoded, or frames kept without FFmpeg (${JSON.stringify(vid)})`);
    if (vid.encoded) { // the MP4 plays: the browser reads its size and length back from the saved file
      const meta = JSON.parse(await evaluate(`(async () => { const b = await (await bimjaStudio.api(${JSON.stringify(vid.url.replace(/^\/api/, ""))})).blob(); const v = document.createElement("video"); v.muted = true; v.src = URL.createObjectURL(b);
        await new Promise((ok, no) => { v.onloadedmetadata = ok; v.onerror = () => no(new Error("the video did not load: " + (v.error && v.error.message))); }); return JSON.stringify({ w: v.videoWidth, h: v.videoHeight, d: v.duration }); })()`));
      assert.ok(meta.w === 320 && meta.h === 180 && Math.abs(meta.d - 5 / 4) < 0.05, `the MP4 plays back at its size and length (${JSON.stringify(meta)}, written by ${vid.how})`); }
    // the material editor: an edit changes the material in place and is listed
    const edited = JSON.parse(await evaluate(`(async () => { bimjaRender.editMaterial("Concrete"); const c = document.getElementById("meColor"); c.value = "#3366cc"; c.dispatchEvent(new Event("input")); await new Promise(r => setTimeout(r, 400)); await bimjaStudio.runtime.settle(60000);
      let hex = null; bimjaStudio.runtime.root.traverse(o => { if (o.isMesh && o.material?.name === "Concrete") hex = o.material.map ? "textured" : o.material.color.getHexString(); }); return JSON.stringify({ hex, edit: bimjaRender.state.materials.edits.Concrete, rows: document.querySelectorAll("#matList .item").length }); })()`));
    assert.ok(edited.edit?.color === "#3366cc" && edited.hex && edited.rows > 2, `material editor: the edit is kept and drawn (${JSON.stringify(edited)})`);
    // add a second model to the scene: the first stays, with its materials; the tree lists both; removing it leaves the first
    const added = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const lib = (await (await s.api("/bimja")).json()).files.find(f => f.name === "annex.bimja"); await s.openSources([s.librarySource(lib.id, lib.name, lib.size)], { replace: false }); await new Promise(r => setTimeout(r, 600)); await s.runtime.settle(60000);
      const r = { models: s.runtime.models.map(m => m.name), edit: bimjaRender.state.materials.edits.Concrete?.color, roots: document.querySelectorAll("#tree > .tnode").length, title: document.getElementById("title").textContent };
      await s.openSources([s.librarySource(lib.id, lib.name, lib.size)], { replace: false }); r.again = s.runtime.models.length; s.removeModel(s.runtime.models[1]); r.after = s.runtime.models.map(m => m.name); return JSON.stringify(r); })()`));
    assert.deepEqual(added.models, ["hall.bimja", "annex.bimja"], "a model is added next to the open one"); assert.equal(added.edit, "#3366cc", "what was set before adding stays"); assert.equal(added.roots, 2, "the model tree lists both models"); assert.equal(added.again, 2, "a file that is already open is not opened twice"); assert.deepEqual(added.after, ["hall.bimja"], "a model can be removed again");
    // the model tree selects a branch: highlighted elements, and a hide rule from it
    const tree = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; await new Promise(r => setTimeout(r, 500)); const rows = [...document.querySelectorAll("#tree .trow")]; rows[0].click(); await new Promise(r => setTimeout(r, 400)); return JSON.stringify({ rows: rows.length, selected: s.selection.elements?.length || 0, lit: s.runtime.highlight.size }); })()`));
    assert.ok(tree.rows >= 1 && tree.selected === stats.elements && tree.lit === 1, `the model tree selects every element of the model (${JSON.stringify(tree)})`);
    // the selection is drawn red; Change material opens the library picker and gives just that part a library material; Edit material opens what it is drawn with
    const sel = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const v = s.runtime.models[0].manifest.viewpoints[0]; s.aim({ position: v.position, target: v.target, fov: v.fov_v_deg }); await s.runtime.settle(60000);
      const r = new s.THREE.Raycaster(); let h = null; for (let t = 0; t < 100 && !h; t++) { s.dirty(); await new Promise(x => setTimeout(x, 300)); await s.runtime.settle(60000); r.setFromCamera(new s.THREE.Vector2(0, -0.2), s.camera); h = s.runtime.pick(r); } // cells are rebuilt after the model before was removed: wait until the detail is back
      if (!h) return JSON.stringify({ red: "nothing to pick in the view" }); await s.select(h.model, [h.element], { from: "view", material: h.material }); await new Promise(x => setTimeout(x, 200));
      const out = { red: s.runtime.highlightMaterial.color.getHexString(), change: !document.getElementById("selChange").disabled, edit: document.getElementById("selEditMat").textContent, editOn: !document.getElementById("selEditMat").disabled, element: h.element, drawn: h.material };
      document.getElementById("selChange").click(); await new Promise(x => setTimeout(x, 800)); out.open = document.getElementById("matPick").open; out.cards = document.querySelectorAll("#mpGrid .mp-card").length; out.groups = document.querySelectorAll("#mpGroups .chip").length; out.scope = !document.getElementById("mpScopeRow").hidden;
      for (let t = 0; t < 150 && out.cards && [...document.querySelectorAll("#mpGrid .mp-pic")].some(p => !p.style.backgroundImage); t++) await new Promise(x => setTimeout(x, 200));
      out.pictures = [...document.querySelectorAll("#mpGrid .mp-pic")].filter(p => p.style.backgroundImage).length; return JSON.stringify(out); })()`));
    assert.equal(sel.red, "ff1a1a", "the selection is drawn red"); assert.ok(sel.change && sel.editOn && sel.edit === `Edit material: ${sel.drawn}`, `the selection offers Change material and Edit material (${JSON.stringify(sel)})`);
    assert.ok(sel.open && sel.cards > 140 && sel.groups > 10 && sel.scope && sel.pictures === sel.cards, `the library picker lists every material with pictures, groups and the choice of what to change (${JSON.stringify(sel)})`);
    await shot("studio-picker");
    const changed = JSON.parse(await evaluate(`(async () => { const s = bimjaStudio; const f = document.getElementById("mpFind"); f.value = "wet asph"; f.dispatchEvent(new Event("input")); const cards = [...document.querySelectorAll("#mpGrid .mp-card")]; const found = cards.map(c => c.dataset.name); cards[0].click();
      await new Promise(x => setTimeout(x, 600)); await s.runtime.settle(60000); let coat = null; s.runtime.root.traverse(o => { if (o.isMesh && !o.userData.overview && o.material?.name === "wet asphalt") coat = o.material.clearcoat; });
      const out = { found, open: document.getElementById("matPick").open, rules: bimjaRender.state.materials.rules, coat, undo: !document.getElementById("selReset").hidden, edit: document.getElementById("selEditMat").textContent, info: document.getElementById("info").textContent };
      document.getElementById("selEditMat").click(); await new Promise(x => setTimeout(x, 200)); out.editor = document.getElementById("meName").textContent; out.editorShown = !document.getElementById("matEdit").hidden;
      document.getElementById("selReset").click(); await new Promise(x => setTimeout(x, 600)); out.after = bimjaRender.state.materials.rules.length; return JSON.stringify(out); })()`));
    assert.deepEqual(changed.found, ["wet asphalt"], "the picker finds a material by name"); assert.ok(!changed.open && changed.rules.length === 1 && changed.rules[0].material === "wet asphalt" && ["id", "tree"].includes(changed.rules[0].field) && changed.rules[0].model, `a pick gives just the selected part the material (${JSON.stringify(changed.rules)})`);
    assert.ok(changed.coat > 0.5 && changed.undo && changed.edit === "Edit material: wet asphalt" && changed.editor === "wet asphalt" && changed.editorShown && changed.after === 0, `the part is drawn with the picked material (clear coat for the wet look), Edit material opens it, Undo change takes it off (${JSON.stringify(changed)})`);
    // the live link from the Navisworks add-in: Send / Update adds a model, a second send replaces it, Project opens and saves, Sync from Navisworks reads materials
    { const { mkdirSync } = await import("node:fs"); const http = await import("node:http"); const H = { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" };
      const live = async (body) => (await fetch(`${base}/api/render-studio/live`, { method: "POST", headers: H, body: JSON.stringify(body) })).json();
      const sent = (n, extra) => { const dir = join(tmp, "navisworks-exports", `annex-${n}`); mkdirSync(dir, { recursive: true }); const w = new BimjaWriter({ document: { title: "Invented annex" }, batch: { name: "Annex" } }); const m = w.material({ name: "Brick - Red", color: "#8a4b36" });
        [box(170, 0, 0, 200, 40, 6), box(170, 50, 0, 200, 90, 12), ...extra].forEach((b, k) => w.addMesh(w.element({ id: `annex-${k}`, name: `Annex ${k}`, class: "IfcWall", category: "Walls", material: "Brick - Red", path: ["Walls", "Level 1", "Annex.nwc"] }), b.P, b.I, m)); const f = join(dir, "01-Annex.bimja"); w.save(f, { cell_triangles: 6000, overview_triangles: 2000 }); return f; };
      const names = () => evaluate(`JSON.stringify(bimjaStudio.runtime.models.map(m => [m.name, m.elements?.length ?? m.manifest.stats?.elements ?? 0]))`);
      await waitFor(`fetch("${base}/api/render-studio/live", { headers: { Authorization: "Bearer ${agent.token}" } }).then(r => r.json()).then(j => j.tabs === 1)`, 15000);
      let r = await live({ action: "update", files: [sent(1, [])] }); assert.equal(r.tabs, 1, "the open studio page is told"); await waitFor(`bimjaStudio.runtime.models.length === 2`, 30000);
      r = await live({ action: "update", files: [sent(2, [box(170, 100, 0, 200, 130, 9)])] }); await waitFor(`bimjaStudio.runtime.models.length === 2 && /Updated from Navisworks/.test(document.getElementById("info").textContent)`, 30000);
      const after = JSON.parse(await evaluate(`JSON.stringify({ models: bimjaStudio.runtime.models.map(m => m.name), elements: bimjaStudio.runtime.models[1].manifest.stats.elements, edit: bimjaRender.state.materials.edits.Concrete?.color || null })`));
      assert.deepEqual(after.models, ["hall.bimja", "01-Annex.bimja"], "the model sent again replaced the one that was open"); assert.equal(after.elements, 3, "the new export is the one on screen"); assert.equal(after.edit, "#3366cc", "material edits survive an update");
      // Project from Navisworks: a project not saved yet opens its files under that name; save; open again
      await live({ action: "save", project: "Live Test" }); await waitFor(`/Project "Live Test" saved/.test(document.getElementById("info").textContent)`, 15000);
      await evaluate(`bimjaStudio.newScene()`); await live({ action: "open", project: "Live Test", files: [] }); await waitFor(`bimjaStudio.runtime.models.length === 2 && /Project "Live Test" opened/.test(document.getElementById("info").textContent)`, 60000);
      await evaluate(`bimjaStudio.newScene()`); await live({ action: "open", project: "Not Saved Yet", files: [sent(3, [])] }); await waitFor(`bimjaStudio.runtime.models.length === 1 && bimjaRender.state.project === "Not Saved Yet"`, 30000);
      // Sync from Navisworks, through a stand-in for the add-in: a colour changed there since the export is taken over; the same colour is left alone
      let colour = "#8a4b36", assigned = false, removed = false, askedFor = null; const bridge = http.createServer((req, res) => { askedFor = req.url; res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ scope: removed ? "selection" : "export", scope_note: removed ? "the items selected in Navisworks" : "what was exported to the studio from this model", partial: false, ...(removed ? { covered: ["Annex.nwc / Level 1"], covered_complete: true } : {}),
        materials: [{ name: "Brick - Red", color: colour, opacity: 1, items: 2, colours: [{ color: colour, opacity: 1, items: 2 }] }, { name: "Not In This Model", color: "#000000", opacity: 1, items: 1 }, ...(assigned ? [{ name: "Glass - Blue", color: "#7799cc", opacity: 0.4, items: 2, info: { Transparency: "60" } }] : [])],
        assignments: assigned && !removed ? [{ tree: "Annex.nwc / Level 1 / Walls", material: "Glass - Blue", items: 2 }, { tree: "Other.nwc / Level 9", material: "Chrome", items: 5 }] : [] })); });
      await new Promise((ok) => bridge.listen(0, "127.0.0.1", ok)); const keep = { u: process.env.BIMJA_NAVISWORKS_URL, t: process.env.BIMJA_NAVISWORKS_TOKEN }; process.env.BIMJA_NAVISWORKS_URL = `http://127.0.0.1:${bridge.address().port}`; process.env.BIMJA_NAVISWORKS_TOKEN = "t";
      try { await evaluate(`document.getElementById("matSync").click()`); await waitFor(`/^In sync/.test(document.getElementById("info").textContent)`, 15000);
        colour = "#22aa44"; await evaluate(`document.getElementById("matSync").click()`); await waitFor(`/Synced from Navisworks: 1 material changed/.test(document.getElementById("info").textContent)`, 15000);
        // on screen: with the model's own colours shown, the brick is drawn in the colour Navisworks has now, also in cells that stream in later
        await evaluate(`document.getElementById("matPlain").click()`);
        await waitFor(`(() => { let hit = 0, off = 0; bimjaStudio.scene.traverse(o => { for (const m of [].concat(o.material || [])) if (m.name === "Brick - Red") { if (m.color.getHexString() === "22aa44") hit++; else off++; } }); return hit > 0 && off === 0; })()`, 30000);
        // an Autodesk material assigned to a branch in Navisworks since the export: the parts under that branch are drawn with it here, under its Navisworks name, with the library's look
        assigned = true; await evaluate(`document.getElementById("matAuto").click()`); await evaluate(`document.getElementById("matSync").click()`); await waitFor(`/got the material Glass - Blue assigned in Navisworks since the export/.test(document.getElementById("info").textContent)`, 15000);
        assert.ok(/^\/api\/materials\?scope=auto/.test(askedFor), `the add-in is asked for its own choice of what to read (${askedFor})`);
        await waitFor(`(() => { let hit = 0, brick = 0; bimjaStudio.runtime.root.traverse(o => { if (!o.isMesh || o.userData.overview) return; for (const m of [].concat(o.material || [])) { if (m.name === "Glass - Blue" && m.transparent) hit++; if (m.name === "Brick - Red") brick++; } }); return hit > 0 && brick === 0; })()`, 30000);
        const nav = JSON.parse(await evaluate(`JSON.stringify({ nav: bimjaRender.state.materials.nav, list: [...document.querySelectorAll("#matList .folder")].map(x => x.textContent), info: bimjaRender.state.materials.navInfo["Glass - Blue"] })`));
        assert.ok(nav.nav.length === 1 && nav.nav[0].tree === "Annex.nwc / Level 1 / Walls" && nav.list.includes("Assigned in Navisworks since the export") && nav.info?.Transparency === "60", `the assignment is kept with the project and listed; one for a model that is not open is left out (${JSON.stringify(nav)})`);
        await shot("studio-synced");
        // Navisworks colours: the assigned material is drawn in the colour Navisworks has for it, not in the library's look
        await evaluate(`document.getElementById("matPlain").click()`);
        await waitFor(`(() => { let hit = 0, off = 0; bimjaStudio.runtime.root.traverse(o => { if (!o.isMesh || o.userData.overview) return; for (const m of [].concat(o.material || [])) if (m.name === "Glass - Blue") { if (m.color.getHexString() === "7799cc" && Math.abs(m.opacity - 0.4) < 0.01) hit++; else off++; } }); return hit > 0 && off === 0; })()`, 30000);
        // the material was taken off that branch in Navisworks: a sync of the selection that covers the branch forgets it here
        removed = true; await evaluate(`document.getElementById("matSync").click()`); await waitFor(`bimjaRender.state.materials.nav.length === 0 && (() => { let brick = 0, glass = 0; bimjaStudio.runtime.root.traverse(o => { if (!o.isMesh || o.userData.overview) return; for (const m of [].concat(o.material || [])) { if (m.name === "Brick - Red") brick++; if (m.name === "Glass - Blue") glass++; } }); return brick > 0 && glass === 0; })()`, 30000);
      } finally { bridge.close(); for (const [k, v] of [["BIMJA_NAVISWORKS_URL", keep.u], ["BIMJA_NAVISWORKS_TOKEN", keep.t]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } } }
    console.log(`  render interface: materials ${mats.join(", ")}; still ${st.saved.bytes} bytes PNG, ${jpg.saved.bytes} bytes JPG; video ${vid.encoded ? `${vid.bytes} bytes MP4 (${vid.how})` : "frames kept (no encoder, no FFmpeg)"}; add, remove, tree, material editor, library picker, change and edit material on the selection, live update, project and material sync from Navisworks (colours and assigned materials)`);
  }
  assert.deepEqual(errors.filter((e) => !/favicon|DevTools/.test(e)), [], "no errors in the page");
  console.log(`studio-browser OK: ${s1.cells} cells, ${s1.detail} in detail, ${(s1.triangles / 1e3).toFixed(0)}k triangles, picked element ${picked}, picture spread ${spread}`);
} catch (e) { failed = e; console.error("studio-browser FAILED:", e.message); if (errors.length) console.error("page errors:", errors.join("\n")); if (logs.length) console.error("page console:", logs.slice(-30).join("\n"));
  try { const r = await page.send("Runtime.evaluate", { expression: "JSON.stringify({ info: document.getElementById('info')?.textContent, hud: document.getElementById('hud')?.textContent, studio: !!window.bimjaStudio, models: window.bimjaStudio?.runtime.models.length })", returnByValue: true }); console.error("page state:", r.result.value);
    if (process.env.BIMJA_SHOTS) { mkdirSync(process.env.BIMJA_SHOTS, { recursive: true }); const sh = await page.send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(process.env.BIMJA_SHOTS, "failure.png"), Buffer.from(sh.data, "base64")); } } catch {} }
finally { try { page?.close(); } catch {} chrome.kill(); await new Promise((r) => { chrome.once("exit", r); setTimeout(r, 5000); }); agent.server.close(); try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} }
process.exit(failed ? 1 : 0);

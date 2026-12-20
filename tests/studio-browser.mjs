// Browser smoke test of the rendering studio (render.html) in headless Chrome, driven over the DevTools protocol with Node's
// own WebSocket (no extra packages). Runs when BIMJA_CHROME names a Chrome or Chromium (CI sets it; GitHub's runners have Chrome).
// It serves an invented .bimja from a temporary projects folder, opens it from the Library, and checks: the overview draws,
// detail cells stream in with no errors, a click on the model picks an element, the picture is not blank, and (when the
// render interface is present) a still renders. Screenshots go to BIMJA_SHOTS when set.
import assert from "node:assert/strict"; import { spawn } from "node:child_process"; import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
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
  await page.send("Page.navigate", { url: `${base}/render.html?open=hall.bimja#token=${agent.token}` }); // navigated after enabling, so errors while loading are caught
  const evaluate = async (expr) => { const r = await page.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const waitFor = async (expr, ms = 60000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { const v = await evaluate(expr); if (v) return v; } catch {} await new Promise((r) => setTimeout(r, 250)); } throw new Error(`timed out waiting for ${expr}; errors: ${errors.join(" | ")}`); };
  const shot = async (name) => { if (!process.env.BIMJA_SHOTS) return; mkdirSync(process.env.BIMJA_SHOTS, { recursive: true }); const r = await page.send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(process.env.BIMJA_SHOTS, `${name}.png`), Buffer.from(r.data, "base64")); };
  await waitFor("window.bimjaStudio && window.bimjaStudio.runtime.models.length === 1", 60000);
  const st0 = await evaluate("JSON.stringify(bimjaStudio.runtime.stats)"); const s0 = JSON.parse(st0);
  assert.equal(s0.cells, stats.cells, "every cell known"); assert.ok(s0.overview > 0, "overview drawn");
  await evaluate("bimjaStudio.runtime.settle(60000)"); await new Promise((r) => setTimeout(r, 500));
  const s1 = JSON.parse(await evaluate("JSON.stringify(bimjaStudio.runtime.stats)")); assert.ok(s1.detail > 0, `detail streamed in (${JSON.stringify(s1)})`); assert.equal(s1.errors, 0, "no cell failed");
  await shot("studio-whole");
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
    assert.ok(mats.includes("equipment") && mats.includes("concrete"), `automatic materials applied (${mats})`);
    const still = await evaluate("bimjaRender.renderStill({ width: 640, height: 360, samples: 4, name: 'ci-still' }).then(r => JSON.stringify(r))"); const st = JSON.parse(still);
    assert.equal(st.width, 640, "a still renders"); assert.ok(st.saved?.file?.endsWith(".png") && st.saved.bytes > 1000, `still saved on this PC (${still})`);
    await shot("studio-still-done");
    const vid = JSON.parse(await evaluate(`(async () => { const v = bimjaStudio.runtime.models[0].manifest.viewpoints[0]; const w = { name: 'ci-walk', keys: [{ position: v.position, target: v.target, fov: 60, t: 0 }, { position: [v.position[0] + 20, v.position[1], v.position[2]], target: [v.target[0] + 20, v.target[1], v.target[2]], fov: 60, t: 1 }] };
      return JSON.stringify(await bimjaRender.renderVideo({ walk: w, fps: 4, width: 320, height: 180, samples: 1 })); })()`));
    assert.equal(vid.frames, 5, "five frames for one second at 4 fps"); assert.ok(vid.encoded ? vid.file.endsWith(".mp4") : /FFmpeg/.test(vid.note), `video encoded, or frames kept without FFmpeg (${JSON.stringify(vid)})`);
    console.log(`  render interface: materials ${mats.join(", ")}; still ${st.saved.bytes} bytes; video ${vid.encoded ? `${vid.bytes} bytes MP4` : "frames kept (no FFmpeg)"}`);
  }
  assert.deepEqual(errors.filter((e) => !/favicon|DevTools/.test(e)), [], "no errors in the page");
  console.log(`studio-browser OK: ${s1.cells} cells, ${s1.detail} in detail, ${(s1.triangles / 1e3).toFixed(0)}k triangles, picked element ${picked}, picture spread ${spread}`);
} catch (e) { failed = e; console.error("studio-browser FAILED:", e.message); if (errors.length) console.error("page errors:", errors.join("\n")); if (logs.length) console.error("page console:", logs.slice(-30).join("\n"));
  try { const r = await page.send("Runtime.evaluate", { expression: "JSON.stringify({ info: document.getElementById('info')?.textContent, hud: document.getElementById('hud')?.textContent, studio: !!window.bimjaStudio, models: window.bimjaStudio?.runtime.models.length })", returnByValue: true }); console.error("page state:", r.result.value);
    if (process.env.BIMJA_SHOTS) { mkdirSync(process.env.BIMJA_SHOTS, { recursive: true }); const sh = await page.send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(process.env.BIMJA_SHOTS, "failure.png"), Buffer.from(sh.data, "base64")); } } catch {} }
finally { try { page?.close(); } catch {} chrome.kill(); await new Promise((r) => { chrome.once("exit", r); setTimeout(r, 5000); }); agent.server.close(); try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} }
process.exit(failed ? 1 : 0);

// Rendering with Navisworks' own renderer, Node side: render requests from saved viewpoints, viz viewpoints and paths,
// the client for the add-in's /api/render endpoints (against a stand-in server) and joining frames into an MP4.
// Navisworks itself is not needed. The pavilion is an invented model.
import assert from "node:assert/strict"; import http from "node:http"; import { mkdtempSync, mkdirSync, existsSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { spawnSync } from "node:child_process";
import * as viz from "../src/viz.js"; import { viewpointCamera } from "../src/navisworks.js"; import { TOOLS } from "../src/mcp.js";
import { cameraShot, stillsRequest, videoRequest, renderStill, renderVideo, renderWait, renderStatus, renderCancel, encodeFrames, NAVISWORKS_RENDER_TOOLS } from "../src/navisworks-render.js";
import { fakeExport } from "./fixtures/navisworks-fake.mjs";

const near = (a, b, e = 1e-3) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= e), `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
const unit = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const dir = mkdtempSync(join(tmpdir(), "bimja-nwr-")); const project = join(dir, "Pavilion");
fakeExport(join(dir, "send")); await viz.updateProject(project, join(dir, "send"), { fragments: false });
const OFF = [512340, 4123000, 0];

// 1. a BIMja camera -> Navisworks camera, and back through the bridge's own viewpoint reader
for (const [pos, target] of [[[0, -30, 1.7], [0, 0, 1.7]], [[12, 8, 20], [0, 0, 0]], [[3, 4, 1.6], [-2, 9, 2.4]]]) {
  const s = cameraShot({ pos, target, fov: 50 }, OFF); near(s.position, pos.map((p, i) => p + OFF[i]));
  const back = viewpointCamera({ position: pos, rotation: s.rotation, fov_v_deg: s.fov_v_deg }, { lookDistance: 1 });
  near(unit(back.target.map((t, i) => t - pos[i])), unit(target.map((t, i) => t - pos[i]))); assert.ok(back.up[2] > 0, "level camera keeps z up"); assert.equal(back.fov, 50);
}
assert.throws(() => cameraShot({ pos: [0, 0, 0], target: [0, 0, 0] }), /same point/); assert.throws(() => cameraShot({ pos: [0, 0] , target: [1, 1, 1] }), /pos and target/);

// 2. still requests
const st = stillsRequest({ viewpoints: ["Walk in/Entrance", "Hero"], current: true, width: 2560, height: 1440, renderer: "autodesk" });
assert.deepEqual(st.shots, [{ viewpoint: "Walk in/Entrance" }, { viewpoint: "Hero" }, { current: true, name: "current-view" }]); assert.equal(st.kind, "stills"); assert.equal(st.width, 2560);
const pv = stillsRequest({ project }); const names = Object.keys(viz.loadProject(project).viz.viewpoints); assert.equal(pv.shots.length, names.length); assert.ok(names.includes("Entrance"));
const ent = viz.loadProject(project).viz.viewpoints.Entrance; near(pv.shots[names.indexOf("Entrance")].position, ent.pos.map((p, i) => p + OFF[i]));
assert.equal(stillsRequest({ project, project_viewpoints: ["Entrance"], current: true }).shots.length, 2);
assert.equal(stillsRequest({ cameras: [{ name: "c", pos: [0, -5, 1.6], target: [0, 0, 1.6] }] }).shots[0].position[0], 0, "no project: no offset");
assert.throws(() => stillsRequest({}), /nothing to render/); assert.throws(() => stillsRequest({ project, project_viewpoints: ["Nope"] }), /no viewpoint Nope/);
assert.throws(() => stillsRequest({ current: true, renderer: "cycles" }), /renderer must be/); assert.throws(() => stillsRequest({ current: true, out_dir: "renders" }), /absolute/);
assert.equal(stillsRequest({ current: true, out_dir: "C:\\Renders" }).out_dir, "C:\\Renders");

// 3. video requests: a viz path expands to one camera per frame (same smoothing as Blender), or a native Navisworks animation
const pathName = Object.keys(viz.loadProject(project).viz.paths)[0]; const p = viz.loadProject(project).viz.paths[pathName];
const vr = videoRequest({ project, path: pathName, fps: 10 }); assert.equal(vr.kind, "frames"); assert.equal(vr.shots.length, Math.max(2, Math.round(p.duration * 10)));
near(vr.shots[0].position, p.keys[0].pos.map((v, i) => v + OFF[i])); near(vr.shots.at(-1).position, p.keys.at(-1).pos.map((v, i) => v + OFF[i]));
const an = videoRequest({ animation: "Flythrough", format: "avi" }); assert.deepEqual([an.kind, an.animation, an.format], ["animation", "Flythrough", "avi"]); assert.equal(an.shots, undefined);
assert.equal(videoRequest({ keys: [{ pos: [0, 0, 1.6], target: [1, 0, 1.6] }, { pos: [5, 0, 1.6], target: [6, 0, 1.6] }], duration: 2, fps: 12 }).shots.length, 24);
assert.throws(() => videoRequest({}), /give animation/); assert.throws(() => videoRequest({ path: "x" }), /needs project/); assert.throws(() => videoRequest({ project, path: "nope" }), /no path nope/);
assert.throws(() => videoRequest({ keys: [{ pos: [0, 0, 1], target: [1, 0, 1] }, { pos: [9, 0, 1], target: [10, 0, 1] }], duration: 600, fps: 60 }), /too many/);

// 4. the add-in's render API (stand-in server): start, follow, cancel, MP4 from frames
const token = "test-token"; const jobs = new Map(); const seen = []; const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const srv = http.createServer(async (req, res) => {
  const send = (c, b) => { res.writeHead(c, { "Content-Type": "application/json" }); res.end(JSON.stringify(b)); }; seen.push(`${req.method} ${req.url.split("?")[0]}`);
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "bad token" });
  let body = ""; for await (const c of req) body += c; const b = body ? JSON.parse(body) : {};
  if (req.method === "POST" && req.url === "/api/render") {
    if (!["stills", "frames", "animation"].includes(b.kind)) return send(400, { error: "kind must be stills, frames or animation" });
    const id = `nwr${String(jobs.size + 1).padStart(3, "0")}`; const jd = join(dir, "renders", `${b.name}-x`); mkdirSync(jd, { recursive: true });
    const total = b.kind === "animation" ? 0 : b.shots.length;
    if (b.kind === "frames" && ffmpeg) spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=10", "-frames:v", String(total), join(jd, "frame_%05d.png")]);
    const j = { id, kind: b.kind, name: b.name, state: "running", dir: jd, done: 0, total, fps: b.fps || 24, format: b.format || "png", polls: 0, outputs: [], warnings: [] }; jobs.set(id, j);
    return send(200, (({ polls, ...x }) => x)(j));
  }
  if (req.method === "GET" && req.url.startsWith("/api/render/job?")) { const j = jobs.get(new URL(req.url, "http://x").searchParams.get("id")); if (!j) return send(404, { error: "no such job" });
    if (j.state === "running" && ++j.polls >= 2) { j.state = "done"; j.done = j.total; } return send(200, (({ polls, ...x }) => x)(j)); }
  if (req.method === "GET" && req.url === "/api/render/jobs") return send(200, { jobs: [...jobs.values()] });
  if (req.method === "POST" && req.url === "/api/render/cancel") { const j = jobs.get(b.id); if (!j) return send(404, { error: "no such job" }); j.state = "cancelled"; return send(200, j); }
  send(404, { error: "no such endpoint" });
});
await new Promise((ok) => srv.listen(0, "127.0.0.1", ok)); const env = { BIMJA_NAVISWORKS_URL: `http://127.0.0.1:${srv.address().port}/`, BIMJA_NAVISWORKS_TOKEN: token };

const s1 = await renderStill({ project, project_viewpoints: ["Entrance"] }, { env }); assert.equal(s1.kind, "stills"); assert.match(s1.next, /navisworks_render_wait/);
const w1 = await renderWait({ id: s1.id, poll_s: 0.01 }, { env }); assert.equal(w1.state, "done"); assert.equal(w1.video, undefined); assert.match(w1.note, /Not a survey/);
const v1 = await renderVideo({ project, path: pathName, fps: 10 }, { env }); const w2 = await renderWait({ id: v1.id, poll_s: 0.01 }, { env });
if (ffmpeg) { assert.equal(w2.video.encoded, true, JSON.stringify(w2.video)); assert.ok(existsSync(w2.video.video) && w2.video.bytes > 0); assert.equal(w2.video.frames, v1.total); }
const v2 = await renderVideo({ animation: "Flythrough" }, { env }); assert.equal((await renderCancel({ id: v2.id }, { env })).state, "cancelled");
assert.equal((await renderStatus({}, { env })).jobs.length, 3); await assert.rejects(renderStatus({ id: "nope" }, { env }), /no such job/);
await assert.rejects(renderStill({ current: true }, { env: { ...env, BIMJA_NAVISWORKS_TOKEN: "wrong" } }), /bad token/);
assert.match(encodeFrames({ dir: join(dir, "missing"), fps: 24, name: "x", format: "png" }).note, /not visible/);
srv.close();

// 5. MCP tools
for (const t of NAVISWORKS_RENDER_TOOLS) { assert.ok(TOOLS.includes(t), `${t.name} is an MCP tool`); assert.equal(t.inputSchema.type, "object"); }
assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length, "tool names are unique");

console.log(`navisworks render OK: cameras round trip, ${pv.shots.length} project stills, ${vr.shots.length}-frame walkthrough, render API (${seen.length} calls), mp4: ${ffmpeg ? "made" : "skipped (no ffmpeg)"}`);

// MCP server (stdio, JSON-RPC 2.0): lets Claude, Codex, Cursor or any MCP client render with BIMja Render.
// `bimja-render mcp` — register it in your client (see README "Connect an AI agent").
import { createInterface } from "node:readline"; import { readFileSync } from "node:fs"; import { join, resolve, dirname } from "node:path"; import { fileURLToPath } from "node:url";
import { detectEngines } from "./engines.js"; import { startJob, jobs, publicJob, cancelJob, waitJob } from "./blender.js"; import { checkJob, estimate, LOOKS } from "./job.js";
import { autoShots, viewsFor } from "../studio/lib/shots.js"; import { chooseRenderTarget, RULES, ROUTING } from "../studio/lib/device.js"; import { detectHardware } from "./hardware.js"; import { cloudStart, cloudStatus } from "./cloud.js";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."); const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

export function sceneBBox(file) { const s = JSON.parse(readFileSync(file, "utf8")); const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  const els = (s.elements || []).filter((e) => !['L', 'C'].includes(e.discipline)); for (const e of els.length ? els : s.elements || []) for (const p of e.parts || []) for (const [x, y, z] of p.verts) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.min(b[2], z); b[3] = Math.max(b[3], x); b[4] = Math.max(b[4], y); b[5] = Math.max(b[5], z); }
  return { note: 'bbox of the design elements (site/context layers L and C ignored)', bbox: b.map((n) => Math.round(n * 100) / 100), elements: (s.elements || []).length, project: s.project || null }; }

const JOB_SCHEMA = { type: "object", description: "Render job: {name, scene, look, dressing?, output:{kind: stills|video|panorama, width, height, fps, quality: draft|final, samples?}, shots:[...]}. Shots: still {pos,target,fov}, path {duration, keys:[{pos,target,fov}]}, orbit {duration, center, radius, height, from_deg, to_deg}, panorama {pos, look_deg}. Metres, z up.", properties: { name: { type: "string" }, scene: { type: "string" }, look: {}, output: { type: "object" }, shots: { type: "array" }, dressing: { type: "object" } }, required: ["scene", "shots"] };
export const TOOLS = [
  { name: "render_engines", description: "List the engines available on this PC (Blender local and cloud, FFmpeg, ZBrush and FreeCAD connectors, browser studio) and how to install missing ones.", inputSchema: { type: "object", properties: {} }, run: () => ({ engines: detectEngines() }) },
  { name: "render_looks", description: "List the built-in looks (sun, sky, exposure presets). A job's look can also be an object, e.g. {sun_az_deg, sun_el_deg, sky:{polyhaven:'kloofendal_48d_partly_cloudy_puresky', res:'2k', sun_u:0.6}}.", inputSchema: { type: "object", properties: {} }, run: () => ({ looks: LOOKS }) },
  { name: "render_auto_shots", description: "Suggest shots (hero still, orbit, approach path, 360 panorama) from a scene file's bounding box.", inputSchema: { type: "object", properties: { scene: { type: "string", description: "path to a BIMja render scene (scene.json)" } }, required: ["scene"] }, run: (a) => { const b = sceneBBox(a.scene); return { ...b, shots: autoShots(b.bbox) }; } },
  { name: "render_estimate", description: "Frames and CPU time a job would take, without starting it.", inputSchema: { type: "object", properties: { job: JOB_SCHEMA }, required: ["job"] }, run: (a) => estimate(a.job) },
  { name: "render_start", description: "Start a Blender Cycles render on this PC. Returns the job id; outputs are PNG stills, MP4 videos (per moving shot) or 2:1 equirectangular panoramas.", inputSchema: { type: "object", properties: { job: JOB_SCHEMA }, required: ["job"] }, run: (a) => publicJob(startJob(a.job)) },
  { name: "render_status", description: "Status of a render job (or all jobs).", inputSchema: { type: "object", properties: { id: { type: "string" } } }, run: (a) => (a.id ? (jobs.has(a.id) ? publicJob(jobs.get(a.id)) : { error: "no such job" }) : { jobs: [...jobs.values()].map(publicJob) }) },
  { name: "render_wait", description: "Wait up to `seconds` (default 300) for a job to finish and return its outputs.", inputSchema: { type: "object", properties: { id: { type: "string" }, seconds: { type: "number" } }, required: ["id"] }, run: async (a) => { const t = new Promise((ok) => setTimeout(() => ok(jobs.has(a.id) ? publicJob(jobs.get(a.id)) : { error: "no such job" }), (a.seconds ?? 300) * 1000)); return Promise.race([waitJob(a.id), t]); } },
  { name: "render_cancel", description: "Stop a running job (frames already rendered are kept).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, run: (a) => cancelJob(a.id) || { error: "no such job" } },
  { name: "render_cloud_start", description: "Run the job with Blender on a GitHub-hosted runner (needs the gh CLI signed in; scene must be an https URL). Results arrive as a workflow artifact.", inputSchema: { type: "object", properties: { job: JOB_SCHEMA, repo: { type: "string", description: "owner/repo holding the workflow (default: current repo)" } }, required: ["job"] }, run: (a) => cloudStart(a.job, { repo: a.repo }) },
  { name: "render_cloud_status", description: "Status of a cloud render run.", inputSchema: { type: "object", properties: { run_id: { type: "string" }, repo: { type: "string" } }, required: ["run_id"] }, run: (a) => cloudStatus(a.run_id, { repo: a.repo }) },
  { name: "render_hardware", description: "This PC's CPU cores, memory, load, GPUs and running Blender jobs: what the routing rule uses to decide between rendering here and in the cloud.", inputSchema: { type: "object", properties: {} }, run: () => detectHardware({ busy: runningJobs() }) },
  { name: "render_route", description: "Decide where a job should render (browser, local Blender on this PC, or cloud) with the routing rule in studio/lib/device.js, and say why. preference 'auto' applies the rule; 'local', 'cloud' or 'browser' is a manual override.", inputSchema: { type: "object", properties: { job: JOB_SCHEMA, device: { type: "string", enum: ["desktop", "tablet", "phone"], description: "the device the person is on (default desktop: this PC)" }, preference: { type: "string", enum: ["auto", "browser", "local", "cloud"] } }, required: ["job"] }, run: (a) => routeJob(a) },
  { name: "render_frames_preview", description: "Expand a job's shots into the exact camera list (one entry per frame) without rendering, to check a camera path.", inputSchema: { type: "object", properties: { job: JOB_SCHEMA }, required: ["job"] }, run: (a) => { const j = checkJob(structuredClone(a.job)); const v = viewsFor(j.shots, j.output.fps); return { frames: v.length, first: v[0], last: v[v.length - 1] }; } },
];

const runningJobs = () => [...jobs.values()].filter((r) => ["starting", "rendering", "encoding"].includes(r.status)).length;
/** Route a job for an MCP client: the agent is this PC, so Blender counts when it is installed here. */
export function routeJob({ job, device = "desktop", preference = "auto" }) {
  const e = estimate(job); const j = checkJob(structuredClone(job)); const blender = detectEngines().find((x) => x.id === "blender-local")?.available;
  const hardware = detectHardware({ busy: runningJobs() });
  const r = chooseRenderTarget({ device: { class: device }, agent: blender ? { blender: true, busy: hardware.busy, hardware } : null, preference, bimjaScene: true,
    job: { kind: j.output.kind, width: j.output.width, height: j.output.height, frames: e.frames, samples: j.output.samples } });
  const note = r.target === "browser" ? "Browser renders run in the web studio (bimja-render serve). From an MCP client, use render_cloud_start for a path-traced result, or install Blender here." : undefined;
  return { target: r.target, rule: r.rule, why: r.why, note, frames: e.frames, local_minutes: Math.round(r.localMinutes), cores: hardware.cores, rules: RULES.map((x) => x.id), settings: ROUTING };
}

export function serveMcp(input = process.stdin, output = process.stdout) {
  const write = (m) => output.write(JSON.stringify(m) + "\n");
  const rl = createInterface({ input });
  rl.on("line", async (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg; if (id === undefined) return; // notifications
    const reply = (result) => write({ jsonrpc: "2.0", id, result }); const err = (code, message) => write({ jsonrpc: "2.0", id, error: { code, message } });
    if (method === "initialize") return reply({ protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "bimja-render", version: PKG.version }, instructions: "BIMja Render: path-traced stills, videos and 360 panoramas of BIMja render scenes with Blender on this PC or in the cloud. Start with render_engines, then render_auto_shots on a scene, render_estimate, render_start and render_wait." });
    if (method === "ping") return reply({});
    if (method === "tools/list") return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
    if (method === "tools/call") { const t = TOOLS.find((x) => x.name === params?.name); if (!t) return err(-32602, `unknown tool ${params?.name}`);
      try { const r = await t.run(params.arguments || {}); return reply({ content: [{ type: "text", text: JSON.stringify(r, null, 1) }], structuredContent: r }); }
      catch (e) { return reply({ content: [{ type: "text", text: `${e.code === "bad_arg" ? "Invalid argument" : "Error"}: ${e.message}` }], isError: true }); } }
    return err(-32601, `method not found: ${method}`);
  });
  return rl;
}

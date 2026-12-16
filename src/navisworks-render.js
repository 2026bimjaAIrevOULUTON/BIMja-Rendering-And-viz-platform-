// Render with Navisworks' own renderer, through the BIMja add-in (navisworks/src/Navisworks/Renderer.cs). MIT licence, see LICENSE.
// Navisworks draws each picture with Autodesk Rendering (the ray tracer, with the materials, lights and sun set in its
// Autodesk Rendering window) or with the viewport renderer, and saves it as PNG or JPG. This module builds render requests
// from Navisworks saved viewpoints, BIMja viz viewpoints and walkthrough paths, sends them to the add-in, follows the job,
// and joins walkthrough frames into an MP4 with ffmpeg. See docs/NAVISWORKS-RENDER.md.
// Pictures are presentation images, not survey or engineering outputs.
import { existsSync, statSync, readdirSync } from "node:fs"; import { join, isAbsolute, resolve } from "node:path"; import { spawnSync } from "node:child_process";
import { bridgeCall, lookRotation } from "./navisworks.js"; import { viewsFor } from "../studio/lib/shots.js"; import { loadProject } from "./viz.js";
import { checkPlan, loadPlan, sampleWalkthrough } from "./navisworks-walkthrough.js";

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const isV3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const r6 = (n) => Math.round(n * 1e6) / 1e6;
export const MAX_FRAMES = 20000; // the add-in's limit too
export const RENDERERS = ["autodesk", "viewport", "dialog"];

/**
 * A BIMja camera (metres, z up, origin offset removed, as in viz.json and scene.json) -> a Navisworks camera shot:
 * position in metres with the origin offset added back (the add-in turns metres into model units), rotation as Navisworks'
 * quaternion [A, B, C, D], vertical field of view in degrees.
 */
export function cameraShot({ name, pos, target, fov, fov_v_deg }, offset = [0, 0, 0]) {
  const at = name ? `camera ${name}` : "camera";
  if (!isV3(pos) || !isV3(target)) fail(`${at}: pos and target [x, y, z] are required`);
  if (Math.hypot(...pos.map((p, i) => target[i] - p)) < 1e-6) fail(`${at}: pos and target are the same point`);
  const shot = { position: pos.map((p, i) => r6(p + (offset[i] || 0))), rotation: lookRotation(pos, target), fov_v_deg: Math.round((fov_v_deg ?? fov ?? 45) * 1000) / 1000 };
  return name ? { name, ...shot } : shot;
}

const offsetOf = (scene) => { const o = scene?.source?.origin_offset_m; return isV3(o) ? o : [0, 0, 0]; };
const common = (a) => { const o = {}; for (const k of ["name", "out_dir", "width", "height", "format", "renderer", "renderer_id", "anti_alias", "fps"]) if (a[k] != null) o[k] = a[k];
  if (o.renderer != null && !RENDERERS.includes(o.renderer)) fail(`renderer must be ${RENDERERS.join(", ")}`);
  if (o.out_dir != null && !(isAbsolute(o.out_dir) || /^[A-Za-z]:[\\/]/.test(o.out_dir))) fail("out_dir must be an absolute folder on the PC running Navisworks");
  return o; };
// The add-in writes to the linked project's renders\navisworks by default. When a project folder is given on Windows, use it.
const defaultOut = (a) => (a.out_dir || !a.project || process.platform !== "win32" ? {} : { out_dir: join(resolve(a.project), "renders", "navisworks") });

/**
 * Render-stills request. Shots, in this order:
 *   viewpoints: ["Name" or "Folder/Name"]   saved viewpoints in the open Navisworks file (their camera, sectioning and overrides)
 *   current: true                           the view as it is on screen now
 *   project + project_viewpoints            viewpoints from a BIMja viz project (viz.json); with no other shots, all of them
 *   cameras: [{name, pos, target, fov}]     cameras in the project frame (metres, z up; add origin_offset_m, or give project)
 */
export function stillsRequest(a = {}) {
  const shots = [];
  for (const v of a.viewpoints || []) { if (typeof v !== "string" || !v.trim()) fail("viewpoints are saved viewpoint names (\"Name\" or \"Folder/Name\")"); shots.push({ viewpoint: v.trim() }); }
  if (a.current) shots.push({ current: true, name: "current-view" });
  let offset = isV3(a.origin_offset_m) ? a.origin_offset_m : null, P = null;
  if (a.project) { P = loadProject(a.project); offset = offset || offsetOf(P.scene); }
  if (a.project_viewpoints || (P && !shots.length && !(a.cameras || []).length)) {
    if (!P) fail("project_viewpoints needs project (the BIMja viz project folder)");
    const names = a.project_viewpoints || Object.keys(P.viz.viewpoints); if (!names.length) fail(`no viewpoints in ${P.paths.viz}: add one with viz_set_viewpoint`);
    for (const n of names) { const v = P.viz.viewpoints[n] || fail(`no viewpoint ${n} in the project (has: ${Object.keys(P.viz.viewpoints).join(", ") || "none"})`); shots.push(cameraShot({ name: n, ...v }, offset || [0, 0, 0])); }
  }
  for (const c of a.cameras || []) shots.push(cameraShot(c, offset || [0, 0, 0]));
  if (!shots.length) fail("nothing to render: give viewpoints, current: true, project (with viz viewpoints) or cameras");
  return { kind: "stills", name: a.name || (P ? `${P.project.name}-navisworks` : "navisworks-stills"), ...defaultOut(a), ...common(a), shots };
}

/**
 * Render-video request, one of:
 *   animation: "Name"                 a saved viewpoint animation in Navisworks; Navisworks exports it (PNG/JPG frames or AVI)
 *   project + path: "Name"            a BIMja walkthrough path from viz.json, rendered by Navisworks frame by frame
 *   keys: [{pos, target, fov}], duration   a path given here (project frame; add origin_offset_m or project)
 * Paths are expanded at fps (default 24) with the same smoothing as Blender and the web viewer, so all three show the same walk.
 */
export function videoRequest(a = {}) {
  const c = common(a);
  if (a.animation) { if (a.path || a.keys) fail("give animation, or a path, not both"); return { kind: "animation", name: a.name || String(a.animation).replace(/[^\w.-]+/g, "-").slice(0, 60), animation: a.animation, ...defaultOut(a), ...c, format: a.format || "png" }; }
  if (a.plan || a.plan_file) { // an automatic walkthrough plan (navisworks_walkthrough_plan): absolute model metres, so no offset
    if (a.path || a.keys) fail("give plan_file, a path or keys, not more than one");
    const plan = a.plan ? checkPlan(a.plan) : loadPlan(a.plan_file); const fps = a.fps || 24; const views = sampleWalkthrough(plan, fps);
    if (views.length > MAX_FRAMES) fail(`${views.length} frames is too many (at most ${MAX_FRAMES}); plan fewer levels or stops, or lower fps`);
    return { kind: "frames", name: a.name || String(plan.name || "walkthrough").replace(/[^\w.-]+/g, "-"), ...defaultOut(a), ...c, fps, shots: views.map((v) => cameraShot(v, [0, 0, 0])) };
  }
  let shot, offset = isV3(a.origin_offset_m) ? a.origin_offset_m : null, P = null;
  if (a.project) { P = loadProject(a.project); offset = offset || offsetOf(P.scene); }
  if (a.path) {
    if (!P) fail("path needs project (the BIMja viz project folder)");
    const p = P.viz.paths[a.path] || fail(`no path ${a.path} in the project (has: ${Object.keys(P.viz.paths).join(", ") || "none"})`);
    shot = { kind: "path", name: "walk", duration: a.duration || p.duration, ease: p.ease || "smooth", keys: p.keys };
  } else if (a.keys) shot = { kind: "path", name: "walk", duration: a.duration, ease: a.ease || "smooth", keys: a.keys };
  else fail("give animation (a saved viewpoint animation in Navisworks), project + path, or keys + duration");
  const fps = a.fps || 24; const views = viewsFor([shot], fps);
  if (views.length > MAX_FRAMES) fail(`${views.length} frames is too many (at most ${MAX_FRAMES}); shorten the path or lower fps`);
  return { kind: "frames", name: a.name || (P ? `${P.project.name}-${a.path || "walk"}` : "navisworks-walk").replace(/[^\w.-]+/g, "-"), ...defaultOut(a), ...c, fps,
    shots: views.map((v) => cameraShot({ pos: v.pos, target: v.target, fov_v_deg: v.fov_v_deg }, offset || [0, 0, 0])) };
}

const after = (job) => ({ ...job, next: "navisworks_render_wait with this id (it joins walkthrough frames into an MP4), or navisworks_render_status to check." });
export const renderStill = async (a, opts) => after(await bridgeCall("/api/render", { method: "POST", body: stillsRequest(a), timeoutMs: 120000, ...opts }));
export const renderVideo = async (a, opts) => after(await bridgeCall("/api/render", { method: "POST", body: videoRequest(a), timeoutMs: 120000, ...opts }));
export const renderStatus = ({ id } = {}, opts) => (id ? bridgeCall(`/api/render/job?id=${encodeURIComponent(id)}`, { timeoutMs: 20000, ...opts }) : bridgeCall("/api/render/jobs", { timeoutMs: 20000, ...opts }));
export const renderCancel = ({ id } = {}, opts) => bridgeCall("/api/render/cancel", { method: "POST", body: { id: id || fail("id is required") }, timeoutMs: 20000, ...opts });
export const renderOptions = (_, opts) => bridgeCall("/api/render/options", { timeoutMs: 60000, ...opts });
export const renderLearn = (_, opts) => bridgeCall("/api/render/learn", { method: "POST", body: {}, timeoutMs: 60000, ...opts });

/** Join a frames job's frame_00000.png ... into <dir>/<name>.mp4 (H.264, plays everywhere). */
export function encodeFrames(job, { ffmpeg = process.env.FFMPEG || "ffmpeg" } = {}) {
  const ext = job.format === "jpg" ? "jpg" : "png"; const dir = job.dir;
  if (!dir || !existsSync(dir)) return { encoded: false, note: `The frames folder is not visible from here (${dir}). On the Navisworks PC run: ffmpeg -framerate ${job.fps} -i frame_%05d.${ext} -c:v libx264 -crf 17 -pix_fmt yuv420p ${job.name}.mp4` };
  const frames = readdirSync(dir).filter((f) => new RegExp(`^frame_\\d{5}\\.${ext}$`).test(f)).length; if (frames < 2) return { encoded: false, note: `only ${frames} frame(s) in ${dir}` };
  const mp4 = join(dir, `${job.name}.mp4`);
  const r = spawnSync(ffmpeg, ["-y", "-loglevel", "error", "-framerate", String(job.fps), "-i", join(dir, `frame_%05d.${ext}`), "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4], { encoding: "utf8" });
  if (r.error) return { encoded: false, note: `ffmpeg was not found (${r.error.code}); install it to join the ${frames} frames, or open them in any video editor` };
  if (r.status !== 0) return { encoded: false, note: `ffmpeg failed: ${(r.stderr || "").slice(-400)}` };
  return { encoded: true, video: mp4, bytes: statSync(mp4).size, frames };
}

/** Wait for a job to finish (polling the add-in), then, for a walkthrough, make the MP4. */
export async function renderWait({ id, timeout_s = 1800, poll_s = 2, encode = true } = {}, opts) {
  if (!id) fail("id is required"); const end = Date.now() + timeout_s * 1000; let job;
  for (;;) { job = await renderStatus({ id }, opts); if (["done", "failed", "cancelled"].includes(job.state)) break;
    if (Date.now() > end) return { ...job, waiting: "still rendering; call navisworks_render_wait again" };
    await new Promise((ok) => setTimeout(ok, Math.max(0.05, poll_s) * 1000)); }
  if (job.state === "done" && job.kind === "frames" && encode) job.video = encodeFrames(job);
  return { ...job, note: "Presentation images rendered by Navisworks. Not a survey or engineering output." };
}

const OUT = { width: { type: "integer", description: "pixels, 16-8192 (default 1920)" }, height: { type: "integer", description: "pixels, 16-8192 (default 1080)" },
  renderer: { type: "string", enum: RENDERERS, description: "autodesk = Autodesk Rendering ray tracer with the materials, lights and sun set in Navisworks (default; learn its id once, see navisworks_render_learn); viewport = what the screen shows, fast; dialog = whatever Output > Image last used" },
  renderer_id: { type: "string", description: "advanced: a renderer id seen in navisworks_render_options" }, anti_alias: { type: "integer", enum: [1, 2, 4, 8, 16, 32, 64], description: "viewport renderer only (default 4)" },
  out_dir: { type: "string", description: "absolute parent folder on the Navisworks PC (default: the linked project's renders\\navisworks)" }, name: { type: "string", description: "job and folder name" } };
const CAM = { type: "object", properties: { name: { type: "string" }, pos: { type: "array", items: { type: "number" } }, target: { type: "array", items: { type: "number" } }, fov: { type: "number" } }, required: ["pos", "target"] };

/** MCP tools, added to src/mcp.js. */
export const NAVISWORKS_RENDER_TOOLS = [
  { name: "navisworks_render_still", description: "Render still images with Navisworks' own renderer (Autodesk Rendering: the materials, lights, sun and quality set in Navisworks' Autodesk Rendering window) and save them as PNG or JPG on the Navisworks PC. Shots: Navisworks saved viewpoints by name, the current view, viewpoints from a BIMja viz project, or cameras. Starts a job and returns its id; follow it with navisworks_render_wait. Ray-traced pictures take from seconds to minutes each.", inputSchema: { type: "object", properties: { viewpoints: { type: "array", items: { type: "string" }, description: "saved viewpoint names, \"Name\" or \"Folder/Name\"" }, current: { type: "boolean", description: "the view on screen now" }, project: { type: "string", description: "BIMja viz project folder; with no other shots, renders all its viewpoints" }, project_viewpoints: { type: "array", items: { type: "string" } }, cameras: { type: "array", items: CAM, description: "metres, z up, in the project frame" }, origin_offset_m: { type: "array", items: { type: "number" } }, format: { type: "string", enum: ["png", "jpg"] }, ...OUT } }, run: (a) => renderStill(a) },
  { name: "navisworks_render_video", description: "Render a walkthrough video with Navisworks' own renderer. Either an automatic walkthrough plan (plan_file from navisworks_walkthrough_plan), a BIMja walkthrough path (project + path, or keys + duration), which Navisworks renders frame by frame and navisworks_render_wait joins into an MP4, or a saved viewpoint animation made in Navisworks (animation), which Navisworks exports itself as frames or AVI. A minute at 24 fps is 1440 frames, so a ray-traced video can take hours: try renderer viewport or a short path first.", inputSchema: { type: "object", properties: { plan_file: { type: "string", description: "walkthrough plan file from navisworks_walkthrough_plan" }, plan: { type: "object" }, project: { type: "string" }, path: { type: "string", description: "walkthrough path name in viz.json" }, keys: { type: "array", items: CAM }, duration: { type: "number", description: "seconds" }, ease: { type: "string", enum: ["smooth", "linear"] }, animation: { type: "string", description: "saved viewpoint animation name in Navisworks (\"Name\" or \"Folder/Name\")" }, fps: { type: "number", description: "1-60 (default 24)" }, format: { type: "string", enum: ["png", "jpg", "avi"], description: "frames format; avi only with animation" }, origin_offset_m: { type: "array", items: { type: "number" } }, ...OUT } }, run: (a) => renderVideo(a) },
  { name: "navisworks_render_wait", description: "Wait for a Navisworks render job to finish. For a walkthrough it then joins the frames into an MP4 next to them (needs ffmpeg on that PC). Returns the files, time per frame and any warnings.", inputSchema: { type: "object", properties: { id: { type: "string" }, timeout_s: { type: "number", description: "default 1800" }, encode: { type: "boolean", description: "make the MP4 (default true)" } }, required: ["id"] }, run: (a) => renderWait(a) },
  { name: "navisworks_render_status", description: "Progress of a Navisworks render job (frames done, seconds per frame, time left), or all jobs since Navisworks started when no id is given.", inputSchema: { type: "object", properties: { id: { type: "string" } } }, run: (a) => renderStatus(a) },
  { name: "navisworks_render_cancel", description: "Stop a Navisworks render job after the picture it is drawing now. Finished pictures are kept.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, run: (a) => renderCancel(a) },
  { name: "navisworks_render_learn", description: "Learn which renderer id Navisworks uses for Autodesk Rendering, once per PC. First, in Navisworks: Output > Image, set Renderer to Autodesk, save one picture. Then call this. Until then renderer autodesk is refused and viewport or dialog still work.", inputSchema: { type: "object", properties: {} }, run: (a) => renderLearn(a) },
  { name: "navisworks_render_options", description: "Advanced: the image and animation exporters' options as this Navisworks version reports them (formats, sizes, renderer ids). Use it when a render fails or to check a new Navisworks version.", inputSchema: { type: "object", properties: {} }, run: (a) => renderOptions(a) },
];

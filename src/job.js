// Render jobs: what to render (scene), how it looks (look + dressing), which cameras (shots) and what comes out
// (output). One job runs the same on the PC agent, in the cloud workflow and from the MCP server.
//
// job = {
//   version: 1, name,
//   scene: "path/or/url/to/scene.json" (BIMja render scene: `node skills/bimja/scripts/render_scene.mjs` in BIMja),
//   look: "golden" | "daylight" | "showcase" | "overcast" | "night" | {base?, sun_az_deg, sun_el_deg, sun_strength, sun_color, sky:{hdri, sun_u, strength, tint}, exposure, agx_look},
//   dressing: {ground_z, ground_rect, surfaces, context, trees, proc_trees, cypress, lights, rooms}   (presentation only, never model data)
//   hide: {classes, name_regex, ids}   elements left out of the picture, device: "auto" | "cpu" | "gpu" (auto uses a GPU when Blender finds one)
//   output: {kind: "stills"|"video"|"panorama", width, height, fps, samples, quality: "draft"|"final"},
//   shots: [...]  (studio/lib/shots.js)
// }
import { viewsFor, checkShot } from "../studio/lib/shots.js"; import { secondsPerFrameCpu } from "../studio/lib/device.js";

export const OUTPUT_KINDS = ["stills", "video", "panorama"];
export const QUALITY = { draft: { samples: 16, fast: true, adaptive_threshold: 0.05 }, final: { samples: 128, fast: false, adaptive_threshold: 0.02 } };
/** Sun from compass azimuth (0 = north, 90 = east) and elevation, in the model frame (x east, y north, z up). */
export const sunVector = (az, el) => { const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180; return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)].map((n) => Math.round(n * 1e4) / 1e4); };
export const LOOKS = {
  golden: { sun_az_deg: 245, sun_el_deg: 9, sun_strength: 3.2, sun_color: "#ff9f5a", sky: { strength: 0.35 }, exposure: 0.2, agx_look: "AgX - Punchy" },
  daylight: { sun_az_deg: 200, sun_el_deg: 42, sun_strength: 1.8, sun_color: "#fff3e2", sky: { strength: 0.42 }, exposure: 0, agx_look: "AgX - Medium High Contrast" },
  overcast: { sun_az_deg: 180, sun_el_deg: 55, sun_strength: 0.25, sun_color: "#eef2f6", sky: { strength: 0.9 }, exposure: 0.35, agx_look: "AgX - Base Contrast" },
  // Lumion / Twinmotion style presentation daylight: clear physical sky, crisp sun, warm highlights, a little extra contrast
  showcase: { sun_az_deg: 135, sun_el_deg: 34, sun_strength: 4.2, sun_color: "#fff0dc", sun_angle_deg: 0.6, sky: { model: "multiple", strength: 0.32, air: 1.0, aerosol: 0.6, ozone: 1.0, sun_disc: false }, exposure: -0.35, agx_look: "AgX - Punchy", interior_lights: 1 },
  night: { sun_az_deg: 300, sun_el_deg: -8, sun_strength: 0, sky: { strength: 0.02 }, exposure: 1.2, agx_look: "AgX - Medium High Contrast", facade_lights: 1, interior_lights: 1 },
};
const fail = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };

export function resolveLook(look) {
  const L = typeof look === "string" ? LOOKS[look] || fail(`look must be one of ${Object.keys(LOOKS).join(", ")} or an object`) : { ...(LOOKS[look?.base] || LOOKS.daylight), ...(look || {}) }; // {base: "showcase", exposure: 1} tweaks a named look
  const out = { ...L, sky: { ...(L.sky || {}) } };
  if (!out.sun) out.sun = sunVector(L.sun_az_deg ?? 200, L.sun_el_deg ?? 40);
  return out;
}

export function checkJob(job) {
  if (!job || typeof job !== "object") fail("job must be an object");
  if (typeof job.scene !== "string" || !job.scene) fail("scene: path or URL of a BIMja render scene (scene.json)");
  const o = { kind: "stills", quality: "draft", ...(job.output || {}) };
  if (!OUTPUT_KINDS.includes(o.kind)) fail(`output.kind must be one of ${OUTPUT_KINDS.join(", ")}`);
  if (!QUALITY[o.quality]) fail("output.quality must be draft or final");
  const pano = o.kind === "panorama";
  o.width = Math.round(o.width ?? (pano ? 4096 : 1920)); o.height = Math.round(o.height ?? (pano ? 2048 : 1080)); o.fps = o.fps ?? 24;
  if (!(o.width >= 64 && o.width <= 8192 && o.height >= 64 && o.height <= 8192)) fail("output width/height: 64-8192 px");
  if (pano && Math.abs(o.width - 2 * o.height) > 1) fail("panorama output must be 2:1 (e.g. 4096 x 2048)");
  if (!(o.fps >= 1 && o.fps <= 60)) fail("output.fps: 1-60");
  if (!Array.isArray(job.shots) || !job.shots.length) fail("shots: at least one shot");
  job.shots.forEach(checkShot);
  const moving = job.shots.some((s) => s.kind === "path" || s.kind === "orbit");
  if (o.kind === "video" && !moving) fail("video output needs a path or orbit shot");
  if (pano && job.shots.some((s) => s.kind !== "panorama")) fail("panorama output takes panorama shots only");
  if (o.kind === "stills" && job.shots.some((s) => s.kind === "panorama")) fail("put panorama shots in a panorama output");
  const q = QUALITY[o.quality]; o.samples = o.samples ?? q.samples;
  return { ...job, output: o, look: resolveLook(job.look ?? "daylight") };
}

/** Blender worker config for a checked job. Stills output renders each moving shot's first frame. */
export function blenderConfig(job, { sceneFile, outDir, assetsDir }) {
  const o = job.output, q = QUALITY[o.quality];
  let views = viewsFor(job.shots, o.fps);
  if (o.kind === "stills") views = views.filter((v) => v.frame === 0).map((v) => ({ ...v, name: v.shot }));
  const look = { ...job.look }; if (look.sky?.hdri && assetsDir && !/^\/|^[A-Za-z]:/.test(look.sky.hdri)) look.sky = { ...look.sky, hdri: `${assetsDir}/${look.sky.hdri}` };
  return { scene: sceneFile, out_dir: outDir, views, width: o.width, height: o.height, samples: o.samples, fast: q.fast, adaptive_threshold: q.adaptive_threshold, skip_existing: true,
    look, dressing: { ...(job.dressing || {}), assets_dir: assetsDir || "assets" }, materials: job.materials || {}, seed: job.seed ?? 7,
    device: job.device || "auto", ...(job.hide ? { hide: job.hide } : {}) };
}

/** Rough cost so people know what they are starting: frames and CPU minutes at ~1.5 s per megapixel-sample-step. */
export function estimate(job) {
  const j = checkJob(job); const views = blenderConfig(j, { sceneFile: "s", outDir: "o" }).views.length;
  const mp = (j.output.width * j.output.height) / 1e6; const perFrame = secondsPerFrameCpu(mp, j.output.samples);
  return { frames: views, seconds_per_frame_cpu: Math.round(perFrame), cpu_minutes: Math.round((views * perFrame) / 60), note: "CPU estimate for a 2-core machine; a GPU is typically 5-20x faster." };
}

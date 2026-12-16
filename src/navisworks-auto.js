// One call from the open Navisworks model to rendered pictures: analyse the site, plan the walkthrough, write it into
// Navisworks as saved viewpoints and an animation, then render stills of the key views and the walkthrough video with
// Navisworks' own renderer. MIT licence, see LICENSE. See docs/NAVISWORKS-WALKTHROUGH.md.
//
// First call (no confirm): plans and dry-runs everything, changes nothing, and answers what it will write and render, with
// a confirm code. Second call, after the person agreed, with that confirm: writes the viewpoints and starts the renders.
import { planOpenModel, buildInNavisworks, loadPlan } from "./navisworks-walkthrough.js";
import { renderStill, renderVideo, stillsRequest, videoRequest } from "./navisworks-render.js";

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const STILL_KINDS = new Set(["aerial", "overview", "entrance", "level", "inside"]);

/** The key views worth a still: overviews, the entrance, the arrival on each level, the closing view. */
export function keyStills(plan, max = 12) {
  const used = new Set(); const out = [];
  for (const k of plan.keys) { if (!STILL_KINDS.has(k.kind) || k.name === "Fly in") continue; let n = String(k.name).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "view";
    for (let i = 2; used.has(n); i++) n = `${n}-${i}`; used.add(n); out.push({ name: n, pos: k.pos, target: k.target, fov: k.fov }); }
  return out.slice(0, max);
}

export async function autoWalkthrough(a = {}, opts) {
  const renderer = a.renderer || "autodesk"; const fps = a.fps || 24; const width = a.width || 1920, height = a.height || 1080;
  const wantStills = a.stills !== false, wantVideo = a.video !== false, wantBuild = a.build !== false;
  const planned = await planOpenModel({ ...a, confirm: undefined, dry_run: undefined }, opts);
  const plan = planned.plan_file ? loadPlan(planned.plan_file) : planned.plan;
  const src = planned.plan_file ? { plan_file: planned.plan_file } : { plan };
  const cams = wantStills ? keyStills(plan, a.max_stills ?? 12) : [];
  const common = { renderer, width, height, ...(a.out_dir ? { out_dir: a.out_dir } : {}) };
  // Check the render requests here, so a bad option fails before anything is written.
  const sreq = cams.length ? stillsRequest({ cameras: cams, name: `${plan.name}-stills`, ...common }) : null;
  const vreq = wantVideo ? videoRequest({ ...src, fps, name: `${plan.name}-walkthrough`, ...common }) : null;
  const dry = wantBuild ? await buildInNavisworks({ ...src, folder: a.folder, replace: a.replace, anim_step_s: a.anim_step_s }, opts) : null;
  const confirm = dry?.confirm || "render-only";
  const will = { plan: { seconds: plan.duration, keys: plan.keys.length, levels: planned.levels_visited, stairs_used: planned.stairs_used, warnings: planned.warnings },
    write: dry ? dry.in_words : "nothing (build: false)", name_clashes: dry?.name_clashes?.length ? dry.name_clashes : undefined,
    render: { renderer, size: `${width}x${height}`, stills: sreq ? sreq.shots.map((s) => s.name) : [], video: vreq ? { frames: vreq.shots.length, fps, seconds: plan.duration } : null } };
  if (!a.confirm) {
    return { dry_run: true, plan_file: planned.plan_file, ...will, confirm,
      in_words: `${plan.duration} s walkthrough through ${planned.levels_visited.join(", ") || "the site"}. ${dry ? `Writes ${dry.in_words}` : "Writes nothing."} Then renders ${will.render.stills.length} stills and ${vreq ? `a ${vreq.shots.length}-frame video` : "no video"} with ${renderer === "autodesk" ? "Autodesk Rendering (materials, lights and quality as set in Navisworks)" : `the ${renderer} renderer`}.`,
      note: planned.note, next: "Show the person this summary. If they agree, call navisworks_auto_walkthrough again with the same options and confirm. A ray-traced video can take hours: renderer viewport gives a quick preview first." };
  }
  if (a.confirm !== confirm) fail("the plan or the model changed since the dry run (the confirm code no longer matches); run navisworks_auto_walkthrough without confirm again and show the person the new summary");
  const built = dry ? await buildInNavisworks({ ...src, folder: a.folder, replace: a.replace, anim_step_s: a.anim_step_s, dry_run: false, confirm }, opts) : null;
  const jobs = {};
  if (sreq) jobs.stills = await renderStill({ cameras: cams, name: `${plan.name}-stills`, ...common }, opts);
  if (vreq) jobs.video = await renderVideo({ ...src, fps, name: `${plan.name}-walkthrough`, ...common }, opts);
  return { written: built, plan_file: planned.plan_file, jobs: Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, { id: j.id, state: j.state, out_dir: j.out_dir }])),
    next: "navisworks_render_wait with each job id (the video one joins the frames into an MP4). Meanwhile, play the animation in Navisworks to check the route." };
}

export const NAVISWORKS_AUTO_TOOLS = [
  { name: "navisworks_auto_walkthrough", description: "The whole automatic flow in one tool, for the open Navisworks model: analyse the site and building, plan a walkthrough (aerial overview, approach, main entrance, every level by the stairs, closing view), write it into Navisworks as saved viewpoints and a viewpoint animation, and render stills of the key views plus the walkthrough video with Navisworks' own renderer (Autodesk Rendering by default). Call it first without confirm: nothing changes, and it returns what it will write and render, with a confirm code. Show that to the person; after they agree, call again with the same options and confirm. Then navisworks_render_wait on the job ids. Takes every navisworks_walkthrough_plan option too.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, building: {}, levels: { type: "array", items: {} }, entrance: { type: "string" }, exterior: { type: "boolean" }, interior: { type: "boolean" }, walk_speed: { type: "number" }, pause_s: { type: "number" }, max_stops_per_level: { type: "integer" },
      start_viewpoints: { type: "array", items: { type: "string" } }, renderer: { type: "string", enum: ["autodesk", "viewport", "dialog"], description: "default autodesk (run navisworks_render_learn once per PC first); viewport for a quick preview" },
      width: { type: "integer" }, height: { type: "integer" }, fps: { type: "number" }, stills: { type: "boolean", description: "render stills of the key views (default true)" }, max_stills: { type: "integer" }, video: { type: "boolean", description: "render the walkthrough video (default true)" },
      build: { type: "boolean", description: "write the viewpoints and animation into Navisworks (default true)" }, folder: { type: "string" }, replace: { type: "boolean", description: "replace an existing folder of the same name" }, out_dir: { type: "string" },
      confirm: { type: "string", description: "the confirm code from the first call, after the person agreed" } } },
    run: (a) => autoWalkthrough(a) },
];

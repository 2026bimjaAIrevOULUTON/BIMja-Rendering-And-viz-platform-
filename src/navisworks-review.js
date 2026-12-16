// Review first, render after approval: walkthroughs are saved in Navisworks as saved viewpoints and a viewpoint animation,
// the person plays them back and asks for changes, and only an approved plan is rendered. MIT licence, see LICENSE.
// See docs/NAVISWORKS-STUDIO.md.
//
//   editPlan(plan, edits)     change key viewpoints (camera, field of view, pause, speed, name), delete, insert or move keys,
//                             and set the total duration. Pure: returns a new plan and the changes in words.
//   syncPlan(plan, saved)     read back key viewpoints the person moved by hand in Navisworks ("NN Name" in the plan's folder).
//   approvalCode(plan, opts)  the code a render needs: a hash of the plan and the render options, so a render always matches
//                             exactly what the person reviewed and approved.
//
// Timing: Navisworks keeps one total duration per viewpoint animation and no time per viewpoint. The walkthrough is written as
// keys at an even time step (anim_step_s, default 1 s) with smoothing off, so each key's time follows from its place in the
// list. Changing a camera, a pause or the total duration rewrites the animation.
import { createHash } from "node:crypto"; import { existsSync, copyFileSync } from "node:fs";
import { bridgeCall, viewpointCamera } from "./navisworks.js";
import { checkPlan, retime, loadPlan, savePlan, planOpenModel, buildInNavisworks, DEFAULTS } from "./navisworks-walkthrough.js";
import { renderStill, renderVideo, stillsRequest, videoRequest } from "./navisworks-render.js";

const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
const r3 = (n) => Math.round(n * 1000) / 1000; const r6 = (n) => Math.round(n * 1e6) / 1e6; const v3r = (v) => v.map(r3);
const dist = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
const isV3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const clone = (o) => JSON.parse(JSON.stringify(o));
const nwName = (s) => String(s).replace(/[\\/]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "view";

/** Find a key by index (0-based number), its number in Navisworks ("03"), or its name. */
export function keyIndex(plan, ref) {
  const K = plan.keys;
  if (Number.isInteger(ref)) { if (ref < 0 || ref >= K.length) fail(`key ${ref} does not exist (0 to ${K.length - 1})`); return ref; }
  const s = String(ref ?? "").trim();
  if (/^\d{1,4}$/.test(s)) { const i = Number(s) - 1; if (i < 0 || i >= K.length) fail(`key ${s} does not exist (01 to ${String(K.length).padStart(2, "0")})`); return i; }
  const m = /^(\d{1,4})\s+(.*)$/.exec(s); if (m && K[Number(m[1]) - 1] && nwName(K[Number(m[1]) - 1].name) === m[2].trim()) return Number(m[1]) - 1;
  const hits = K.map((k, i) => [k, i]).filter(([k]) => k.name === s || nwName(k.name) === s); if (hits.length === 1) return hits[0][1];
  if (hits.length > 1) fail(`${hits.length} keys are named "${s}": use its number (the "NN" in front of the viewpoint name)`);
  fail(`no key "${s}": give its number as shown in Navisworks ("03"), a 0-based index, or its exact name`);
}

/** Scale the moving parts of a plan so it lasts `seconds` in total. Pauses stay unless keep_pauses is false. */
export function setDuration(plan, seconds, { keep_pauses = true } = {}) {
  if (!(seconds > 0 && seconds <= 36000)) fail("duration must be 1 to 36000 seconds");
  retime(plan); const pauses = plan.keys.reduce((s, k) => s + (k.pause || 0), 0); const moving = plan.duration - pauses;
  if (keep_pauses) { if (seconds <= pauses + 0.5) fail(`the pauses alone take ${r3(pauses)} s: give a longer duration, or keep_pauses: false`);
    if (moving < 1e-6) fail("nothing moves in this plan: only pauses can be scaled (keep_pauses: false)");
    const f = moving / (seconds - pauses); for (const k of plan.keys) k.speed = r6((k.speed || DEFAULTS.walk_speed) * f); }
  else { const f = plan.duration / seconds; for (const k of plan.keys) { k.speed = r6((k.speed || DEFAULTS.walk_speed) * f); k.pause = r3((k.pause || 0) / f); } }
  return retime(plan);
}

/**
 * Apply edits to a plan. edits: a list, applied in order:
 *   { key, pos?, target?, fov?, pause?, speed?, name? }       change a key (key: its number "03", index, or name)
 *   { key, look_at: [x, y, z] }                               keep the position, turn to look at a point
 *   { delete: key }                                           remove a key
 *   { insert_after: key, pos, target, fov?, pause?, name? }   add a key (insert_after: -1 puts it first)
 *   { move: key, to: index }                                  reorder
 *   { duration_s, keep_pauses? }                              total length; moving parts are scaled
 * Returns { plan, changes: [words] }.
 */
export function editPlan(plan0, edits) {
  const plan = clone(checkPlan(plan0)); if (!Array.isArray(edits) || !edits.length) fail("edits must be a list of changes");
  const changes = []; let duration = null;
  for (const [n, e] of edits.entries()) {
    const at = `edits[${n}]`; if (!e || typeof e !== "object") fail(`${at} must be an object`);
    if (e.duration_s != null) { duration = { s: e.duration_s, keep_pauses: e.keep_pauses !== false }; continue; }
    if (e.delete != null) { const i = keyIndex(plan, e.delete); if (plan.keys.length <= 2) fail("a plan needs two or more keys"); const [k] = plan.keys.splice(i, 1);
      if (i < plan.keys.length && k.cut_before) plan.keys[i].cut_before = true; changes.push(`removed "${k.name}"`); continue; }
    if (e.insert_after != null) { const i = e.insert_after === -1 ? -1 : keyIndex(plan, e.insert_after); if (!isV3(e.pos) || !isV3(e.target)) fail(`${at}: a new key needs pos and target [x, y, z]`);
      const near = plan.keys[Math.max(0, i)]; const k = { name: e.name || "Added view", kind: e.kind || "added", pos: v3r(e.pos), target: v3r(e.target), fov: e.fov ?? near.fov, pause: e.pause ?? 0, speed: e.speed ?? near.speed ?? DEFAULTS.walk_speed, cut_before: !!e.cut_before, t: 0 };
      plan.keys.splice(i + 1, 0, k); changes.push(`added "${k.name}" after ${i < 0 ? "the start" : `"${plan.keys[i].name}"`}`); continue; }
    if (e.move != null) { const i = keyIndex(plan, e.move); const to = Number(e.to); if (!Number.isInteger(to) || to < 0 || to >= plan.keys.length) fail(`${at}: to must be an index 0 to ${plan.keys.length - 1}`);
      const [k] = plan.keys.splice(i, 1); plan.keys.splice(to, 0, k); changes.push(`moved "${k.name}" to place ${to + 1}`); continue; }
    if (e.key == null) fail(`${at}: say which key (key), or delete, insert_after, move or duration_s`);
    const i = keyIndex(plan, e.key); const k = plan.keys[i]; const what = [];
    if (e.pos != null) { if (!isV3(e.pos)) fail(`${at}: pos must be [x, y, z]`); const d = e.target == null && !e.look_at ? [0, 1, 2].map((c) => k.target[c] - k.pos[c]) : null; k.pos = v3r(e.pos); if (d) k.target = v3r(k.pos.map((v, c) => v + d[c])); what.push("position"); }
    if (e.target != null) { if (!isV3(e.target)) fail(`${at}: target must be [x, y, z]`); k.target = v3r(e.target); what.push("view direction"); }
    if (e.look_at != null) { if (!isV3(e.look_at)) fail(`${at}: look_at must be [x, y, z]`); k.target = v3r(e.look_at); what.push("view direction"); }
    if (e.fov != null) { if (!(e.fov > 5 && e.fov < 150)) fail(`${at}: fov is the vertical angle in degrees (5-150)`); k.fov = e.fov; what.push(`field of view ${e.fov}°`); }
    if (e.pause != null) { if (!(e.pause >= 0 && e.pause <= 600)) fail(`${at}: pause must be 0 to 600 seconds`); k.pause = e.pause; what.push(`pause ${e.pause} s`); }
    if (e.speed != null) { if (!(e.speed > 0 && e.speed < 200)) fail(`${at}: speed must be a positive number of m/s`); k.speed = e.speed; what.push(`speed ${e.speed} m/s`); }
    if (e.name != null) { k.name = String(e.name).slice(0, 120); what.push(`name "${k.name}"`); }
    if (e.cut_before != null) { k.cut_before = !!e.cut_before; what.push(e.cut_before ? "cut before it" : "no cut before it"); }
    if (!what.length) fail(`${at}: nothing to change on "${k.name}"`);
    if (dist(k.pos, k.target) < 1e-6) fail(`${at}: position and view target are the same point`);
    changes.push(`"${k.name}": ${what.join(", ")}`);
  }
  plan.keys[0].cut_before = false; retime(plan);
  if (duration) { setDuration(plan, duration.s, { keep_pauses: duration.keep_pauses }); changes.push(`total duration ${r3(plan.duration)} s${duration.keep_pauses ? " (pauses kept)" : ""}`); }
  plan.summary = { ...(plan.summary || {}), keys: plan.keys.length, seconds: plan.duration };
  return { plan: checkPlan(plan), changes };
}

/**
 * Read back key viewpoints the person moved in Navisworks. saved: GET /api/viewpoints. Viewpoints in the plan's folder named
 * "NN Name" update key NN's camera (position, direction, field of view). Returns { plan, changes, missing }.
 */
export function syncPlan(plan0, saved, { folder, tolerance_m = 0.01 } = {}) {
  const plan = clone(checkPlan(plan0)); const f = nwName(folder || plan.name || "BIMja walkthrough"); const off = saved.origin_offset_m || [0, 0, 0];
  const mine = (saved.viewpoints || []).filter((v) => (v.path || []).join("/") === f || (v.path || []).at(-1) === f);
  if (!mine.length) fail(`no folder "${f}" in Saved Viewpoints: build the walkthrough first (navisworks_walkthrough_build), or give folder`);
  const changes = []; const seen = new Set();
  for (const v of mine) { const m = /^(\d{1,4})\s/.exec(v.name || ""); if (!m) continue; const i = Number(m[1]) - 1; if (i < 0 || i >= plan.keys.length) continue; seen.add(i);
    if (v.projection === "orthographic") { changes.push(`skipped "${v.name}": orthographic`); continue; }
    const c = viewpointCamera(v); const pos = c.pos.map((p, k) => p + off[k]); const k = plan.keys[i]; const reach = dist(k.pos, k.target) || 6;
    const dir = [0, 1, 2].map((d) => c.target[d] - c.pos[d]); const dl = Math.hypot(...dir) || 1; const target = pos.map((p, d) => p + (dir[d] / dl) * reach);
    const oldDir = [0, 1, 2].map((d) => (k.target[d] - k.pos[d]) / reach); const turned = Math.acos(Math.max(-1, Math.min(1, oldDir.reduce((s, x, d) => s + x * (dir[d] / dl), 0)))) * 180 / Math.PI;
    const moved = dist(pos, k.pos);
    if (moved > tolerance_m || turned > 0.5 || Math.abs((c.fov || k.fov) - k.fov) > 0.5) { changes.push(`"${v.name}": moved ${r3(moved)} m, turned ${Math.round(turned)}°${Math.abs(c.fov - k.fov) > 0.5 ? `, field of view ${c.fov}°` : ""}`);
      k.pos = v3r(pos); k.target = v3r(target); k.fov = c.fov; } }
  retime(plan); const missing = plan.keys.map((k, i) => i).filter((i) => !seen.has(i)).map((i) => plan.keys[i].name);
  return { plan: checkPlan(plan), changes, missing };
}

/** The approval code for rendering a plan with these options: 12 hex digits of SHA-256 over both. */
export function approvalCode(plan, opts = {}) {
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
  const p = checkPlan(plan); const body = { keys: p.keys.map(({ pos, target, fov, t, pause, cut_before }) => ({ pos, target, fov, t, pause, cut_before: !!cut_before })), duration: p.duration, opts: canon(opts) };
  return createHash("sha256").update(JSON.stringify(canon(body))).digest("hex").slice(0, 12);
}

const STILL_KINDS = new Set(["aerial", "overview", "entrance", "level", "inside", "shot"]);
/** The key views worth a still: overviews, the entrance, the arrival on each level, showcase shots, the closing view. */
export function keyStills(plan, max = 12) {
  const used = new Set(); const out = [];
  for (const k of plan.keys) { if (!STILL_KINDS.has(k.kind) || k.name === "Fly in" || k.still === false) continue; let n = String(k.name).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "view";
    for (let i = 2; used.has(n); i++) n = `${n}-${i}`; used.add(n); out.push({ name: n, pos: k.pos, target: k.target, fov: k.fov }); }
  if (!out.length && plan.keys.length) { const k = plan.keys[0]; out.push({ name: "start", pos: k.pos, target: k.target, fov: k.fov }); }
  return out.slice(0, max);
}

// ------------------------------------------------------------------ the tools
const getPlan = (a) => (a.plan ? checkPlan(a.plan) : a.plan_file ? loadPlan(a.plan_file) : fail("give plan_file (or plan)"));
function keep(plan, a) {
  if (!a.plan_file) return { plan };
  if (existsSync(a.plan_file)) copyFileSync(a.plan_file, `${a.plan_file}.bak`); return { plan_file: savePlan(plan, a.plan_file), backup: `${a.plan_file}.bak` };
}

/** Plan a walkthrough of the open model and save it in Navisworks for review (dry run, then confirm). Never renders. */
export async function reviewWalkthrough(a = {}, opts) {
  const planned = a.plan || a.plan_file ? { plan_file: a.plan_file, plan: a.plan } : await planOpenModel({ ...a, confirm: undefined, dry_run: undefined }, opts);
  const plan = planned.plan_file ? loadPlan(planned.plan_file) : checkPlan(planned.plan); const src = planned.plan_file ? { plan_file: planned.plan_file } : { plan };
  const build = { ...src, folder: a.folder, replace: a.replace, anim_step_s: a.anim_step_s };
  if (!a.confirm) { const dry = await buildInNavisworks(build, opts);
    return { dry_run: true, plan_file: planned.plan_file, seconds: plan.duration, keys: plan.keys.length, levels_visited: planned.levels_visited, warnings: planned.warnings ?? plan.warnings, write: dry.in_words, name_clashes: dry.name_clashes?.length ? dry.name_clashes : undefined, confirm: dry.confirm,
      ...(planned.plan_file ? {} : { plan }), in_words: `A ${Math.round(plan.duration)} s walkthrough with ${plan.keys.length} key viewpoints. Writes ${dry.in_words} Nothing is rendered.`,
      next: "Show the person this summary. If they agree, call again with the same options and confirm. Then they play the animation in Navisworks (Viewpoint > Saved Viewpoints, select the animation, press Play) and ask for changes: navisworks_walkthrough_edit. Render only after they approve: navisworks_walkthrough_render." }; }
  const built = await buildInNavisworks({ ...build, dry_run: false, confirm: a.confirm }, opts);
  return { written: built, plan_file: planned.plan_file, ...(planned.plan_file ? {} : { plan }), rendered: false,
    next: "Ask the person to play the animation in Navisworks and say what to change (a view, a pause, the total length). Use navisworks_walkthrough_edit for changes and navisworks_walkthrough_sync if they moved viewpoints by hand. When they approve, navisworks_walkthrough_render." };
}

/** Edit a saved plan (and optionally take one key's camera from the view on screen), keep a .bak, and dry-run the rebuild. */
export async function editWalkthrough(a = {}, opts) {
  const plan = getPlan(a); let edits = a.edits ? [...a.edits] : [];
  if (a.from_current != null) { const r = await bridgeCall("/api/viewpoints", { timeoutMs: 60000, ...opts }); const c = viewpointCamera(r.current); const off = r.origin_offset_m || [0, 0, 0];
    const pos = c.pos.map((p, k) => p + off[k]); const target = c.target.map((p, k) => p + off[k]); edits.unshift({ key: a.from_current, pos, target, fov: c.fov }); }
  if (a.duration_s != null) edits.push({ duration_s: a.duration_s, keep_pauses: a.keep_pauses });
  if (!edits.length) fail("give edits, from_current (the key to replace with the view on screen) or duration_s");
  const { plan: out, changes } = editPlan(plan, edits); const kept = keep(out, a);
  const res = { changes, seconds: out.duration, keys: out.keys.length, ...kept };
  if (a.rebuild !== false) { const dry = await buildInNavisworks({ ...(kept.plan_file ? { plan_file: kept.plan_file } : { plan: out }), folder: a.folder, replace: true, anim_step_s: a.anim_step_s }, opts);
    Object.assign(res, { write: dry.in_words, confirm: dry.confirm, next: "Show the person the changes. If they agree, navisworks_walkthrough_build with the same plan, replace: true, dry_run: false and this confirm, so the viewpoints and animation in Navisworks match. Nothing is rendered." }); }
  return res;
}

/** Take changes the person made by hand to the key viewpoints in Navisworks back into the plan file. */
export async function syncWalkthrough(a = {}, opts) {
  const plan = getPlan(a); const saved = await bridgeCall("/api/viewpoints", { timeoutMs: 60000, ...opts });
  const { plan: out, changes, missing } = syncPlan(plan, saved, { folder: a.folder }); const kept = changes.length ? keep(out, a) : { plan_file: a.plan_file };
  return { changes, missing: missing.length ? missing : undefined, seconds: out.duration, ...kept, next: changes.length ? "Rebuild the animation so it follows the moved viewpoints: navisworks_walkthrough_build with replace: true (dry run first)." : "Nothing changed." };
}

/** Render an approved walkthrough: first call shows what will render and an approval code; the second, with approve, renders. */
export async function renderApproved(a = {}, opts) {
  const plan = getPlan(a); const src = a.plan_file ? { plan_file: a.plan_file } : { plan };
  const renderer = a.renderer || "autodesk"; const fps = a.fps || 24; const width = a.width || 1920, height = a.height || 1080; const wantStills = a.stills !== false, wantVideo = a.video !== false;
  const ropts = { renderer, fps, width, height, stills: wantStills, video: wantVideo, max_stills: a.max_stills ?? 12, out_dir: a.out_dir || null };
  const cams = wantStills ? keyStills(plan, ropts.max_stills) : []; const common = { renderer, width, height, ...(a.out_dir ? { out_dir: a.out_dir } : {}) };
  const sreq = cams.length ? stillsRequest({ cameras: cams, name: `${plan.name}-stills`, ...common }) : null;
  const vreq = wantVideo ? videoRequest({ ...src, fps, name: `${plan.name}-walkthrough`, ...common }) : null;
  if (!sreq && !vreq) fail("nothing to render: stills and video are both off");
  const code = approvalCode(plan, ropts);
  const what = { renderer, size: `${width}x${height}`, stills: sreq ? sreq.shots.map((s) => s.name) : [], video: vreq ? { frames: vreq.shots.length, fps, seconds: plan.duration } : null };
  if (!a.approve) return { approval_needed: true, ...what, approve: code, in_words: `Renders ${what.stills.length} stills and ${vreq ? `a ${Math.round(plan.duration)} s video (${vreq.shots.length} frames at ${fps} fps)` : "no video"} at ${width}x${height} with ${renderer === "autodesk" ? "Autodesk Rendering (materials, lights and quality as set in Navisworks)" : `the ${renderer} renderer`}. A ray-traced video can take hours.`,
    next: "Show the person this and ask whether they approve the walkthrough for rendering. Only after a clear yes, call again with the same options and approve set to this code." };
  if (a.approve !== code) fail("the walkthrough or the render options changed since the person approved (the approval code no longer matches): call without approve again and show them the new summary");
  const jobs = {}; if (sreq) jobs.stills = await renderStill({ cameras: cams, name: `${plan.name}-stills`, ...common }, opts); if (vreq) jobs.video = await renderVideo({ ...src, fps, name: `${plan.name}-walkthrough`, ...common }, opts);
  return { rendering: true, jobs: Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, { id: j.id, state: j.state, out_dir: j.out_dir }])), next: "navisworks_render_wait with each job id (the video one joins the frames into an MP4)." };
}

const PLAN_SRC = { plan_file: { type: "string", description: "the plan file (from a plan or path tool)" }, plan: { type: "object" } };
export const NAVISWORKS_REVIEW_TOOLS = [
  { name: "navisworks_walkthrough_edit", description: "Change a walkthrough after review, before anything is rendered. edits (applied in order): { key, pos, target, look_at, fov, pause, speed, name, cut_before } to change a key viewpoint (key = its number as shown in Navisworks, e.g. \"03\", or its name); { delete: key }; { insert_after: key, pos, target, fov, pause, name }; { move: key, to }; or { duration_s, keep_pauses } for the total length. from_current: \"03\" replaces key 03's camera with the view on screen (the person flies there in Navisworks first). Keeps a .bak of the plan file and dry-runs the rebuild (confirm code included).",
    inputSchema: { type: "object", properties: { ...PLAN_SRC, edits: { type: "array", items: { type: "object" } }, from_current: { description: "key number or name to set from the view on screen" }, duration_s: { type: "number" }, keep_pauses: { type: "boolean" }, folder: { type: "string" }, anim_step_s: { type: "number" }, rebuild: { type: "boolean", description: "dry-run the rebuild (default true)" } } }, run: (a) => editWalkthrough(a) },
  { name: "navisworks_walkthrough_sync", description: "Read back key viewpoints the person moved by hand in Navisworks (the numbered viewpoints in the walkthrough's folder) into the plan file, so the next build and the render follow their changes. Keeps a .bak.",
    inputSchema: { type: "object", properties: { ...PLAN_SRC, folder: { type: "string" } } }, run: (a) => syncWalkthrough(a) },
  { name: "navisworks_walkthrough_render", description: "Render a walkthrough only after the person reviewed and approved it. First call (no approve): renders nothing, returns what will render (key stills and the video) and an approval code. Show it to the person; only after a clear yes, call again with the same options and approve. Any change to the plan or options after that needs a new approval. Then navisworks_render_wait.",
    inputSchema: { type: "object", properties: { ...PLAN_SRC, renderer: { type: "string", enum: ["autodesk", "viewport", "dialog"] }, width: { type: "integer" }, height: { type: "integer" }, fps: { type: "number" }, stills: { type: "boolean" }, max_stills: { type: "integer" }, video: { type: "boolean" }, out_dir: { type: "string" }, approve: { type: "string", description: "the approval code, after the person approved" } } }, run: (a) => renderApproved(a) },
];

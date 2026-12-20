// Jobs, looks and shots: validation and camera paths (no Blender needed).
import assert from "node:assert/strict";
import { checkJob, blenderConfig, estimate, sunVector, resolveLook } from "../src/job.js";
import { viewsFor, cameraAt, autoShots, checkShot } from "../studio/lib/shots.js";
const base = { scene: "examples/pavilion.scene.json", shots: [{ kind: "still", name: "hero", pos: [10, -10, 3], target: [0, 0, 3] }] };
const bad = (j, re) => assert.throws(() => checkJob(j), re);
assert.equal(checkJob(base).output.kind, "stills"); assert.deepEqual([checkJob(base).output.width, checkJob(base).output.height], [1920, 1080]);
bad({ ...base, scene: "" }, /scene/); bad({ ...base, shots: [] }, /shots/); bad({ ...base, output: { kind: "gif" } }, /output.kind/);
bad({ ...base, output: { kind: "video" } }, /path or orbit/); bad({ ...base, output: { kind: "panorama", width: 4000, height: 1000 }, shots: [{ kind: "panorama", pos: [0, 0, 2] }] }, /2:1/);
bad({ ...base, output: { kind: "panorama" } }, /panorama shots only/); bad({ ...base, shots: [{ kind: "still", pos: [0, 0] , target: [1, 1, 1] }] }, /pos and target/);
bad({ ...base, shots: [{ kind: "still", name: "../x", pos: [0, 0, 0], target: [1, 1, 1] }] }, /name/);
// sun: compass bearing 90 = east, 180 = south, elevation lifts z
assert.deepEqual(sunVector(90, 0).map(Math.round), [1, 0, 0]); assert.deepEqual(sunVector(180, 0).map(Math.round), [0, -1, 0]); assert.ok(sunVector(0, 30)[2] > 0.49);
assert.ok(resolveLook("golden").sun[2] > 0 && resolveLook({ sun_az_deg: 90, sun_el_deg: 10 }).sun[0] > 0.9); assert.throws(() => resolveLook("noon"), /look/);
// orbit: ends where it says, frames named per shot, eased start
const orbit = { kind: "orbit", name: "o", duration: 2, center: [0, 0, 0], radius: 10, height: 2, from_deg: 0, to_deg: 90 };
assert.deepEqual(cameraAt(orbit, 0).pos.map((n) => Math.round(n * 1000) / 1000), [10, 0, 2]); assert.deepEqual(cameraAt(orbit, 2).pos.map((n) => Math.round(n * 1000) / 1000), [0, 10, 2]);
const v = viewsFor([orbit], 12); assert.equal(v.length, 24); assert.equal(v[0].name, "o_0000"); assert.equal(v[23].name, "o_0023");
assert.ok(Math.hypot(v[1].pos[0] - v[0].pos[0], v[1].pos[1] - v[0].pos[1]) < Math.hypot(v[12].pos[0] - v[11].pos[0], v[12].pos[1] - v[11].pos[1]), "eases in");
// path passes through its keys
const path = { kind: "path", name: "p", duration: 4, ease: "linear", keys: [{ pos: [0, 0, 1], target: [0, 10, 1] }, { pos: [5, 0, 1], target: [5, 10, 1] }, { pos: [5, 5, 3], target: [0, 10, 1] }] };
assert.deepEqual(cameraAt(path, 2).pos.map((n) => Math.round(n * 1000) / 1000), [5, 0, 1]); assert.deepEqual(cameraAt(path, 4).pos.map((n) => Math.round(n * 1000) / 1000), [5, 5, 3]);
// panorama camera
assert.equal(viewsFor([{ kind: "panorama", name: "pa", pos: [1, 2, 3] }])[0].panorama, true);
// Blender config: stills keep first frames named by shot; video keeps all frames
const vid = checkJob({ ...base, output: { kind: "video", fps: 12 }, shots: [orbit] }); const cv = blenderConfig(vid, { sceneFile: "s.json", outDir: "o" });
assert.equal(cv.views.length, 24); assert.equal(cv.skip_existing, true); assert.equal(cv.fast, true);
const st = blenderConfig(checkJob({ ...base, shots: [...base.shots, orbit] }), { sceneFile: "s.json", outDir: "o" }); assert.deepEqual(st.views.map((x) => x.name), ["hero", "o"]);
assert.ok(estimate({ ...base, output: { kind: "video", fps: 12 }, shots: [orbit] }).frames === 24);
// auto shots are valid and frame the box
const a = autoShots([-5, -5, 0, 5, 5, 10]); a.forEach((s, i) => checkShot(s, i)); assert.equal(a.length, 4); assert.ok(Math.hypot(a[0].pos[0], a[0].pos[1]) > 10);
{ // a wide, low campus gets a hero that looks down on it; a building keeps its low hero
  const f = autoShots([0, 0, 0, 830, 500, 9.5]); f.forEach((s, i) => checkShot(s, i)); const h = f[0], d = Math.hypot(h.pos[0] - h.target[0], h.pos[1] - h.target[1]);
  assert.ok(Math.atan2(h.pos[2] - h.target[2], d) > (12 * Math.PI) / 180, `campus hero looks down: ${JSON.stringify(h)}`); assert.ok(f[1].height > 100, "campus orbit is raised");
  assert.equal(a[0].pos[2], Math.max(2, 10 * 0.35) * 1.2, "a building's hero height is unchanged"); }
console.log("core OK: job checks, looks, sun vectors, orbit/path/panorama cameras, Blender configs, estimates, auto shots");

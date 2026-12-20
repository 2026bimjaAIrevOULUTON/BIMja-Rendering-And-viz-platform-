// Shots: the camera language of BIMja Render. Shared by the web studio (realtime preview, browser outputs) and the
// agent (Blender frames), so a shot looks the same in the preview and in the path-traced output.
// Units: metres, z up (BIMja render-scene frame).
//
// shot kinds
//   still     {kind:"still", name, pos:[x,y,z], target:[x,y,z], fov?:40}
//   path      {kind:"path", name, duration:s, keys:[{pos, target, fov?, t?, hold?}, ...], ease?:"smooth"|"linear"}  (Catmull-Rom through keys)
//             keys spread evenly over the duration; or timed: every key has t (seconds it is reached) and hold (seconds it
//             stays), so a walk keeps a steady pace, slows into a stop, pauses at a viewpoint and moves on
//   orbit     {kind:"orbit", name, duration:s, center:[x,y,z], radius, height, from_deg, to_deg, fov?, radius_to?, height_to?}
//   panorama  {kind:"panorama", name, pos:[x,y,z], look_deg?:90}  (360 x 180 equirectangular at pos)

export const KINDS = ["still", "path", "orbit", "panorama"];
const isV3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
const smooth = (u) => u * u * (3 - 2 * u);
const lerp = (a, b, t) => a + (b - a) * t;
const v3lerp = (a, b, t) => [0, 1, 2].map((i) => lerp(a[i], b[i], t));
const cr = (p0, p1, p2, p3, t) => { const t2 = t * t, t3 = t2 * t; return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3); };
function spline(pts, u) { // Catmull-Rom through all points, u in [0, 1]
  if (pts.length === 1) return pts[0].slice(); const n = pts.length - 1, f = Math.min(n - 1e-9, Math.max(0, u * n)), i = Math.floor(f), t = f - i;
  const P = (k) => pts[Math.max(0, Math.min(n, k))]; return [0, 1, 2].map((c) => cr(P(i - 1)[c], P(i)[c], P(i + 1)[c], P(i + 2)[c], t));
}

/** Throws a readable error if the shot is not usable. */
export function checkShot(s, i = 0) {
  const at = `shots[${i}]${s?.name ? ` (${s.name})` : ""}`; const bad = (m) => { throw Object.assign(new Error(`${at}: ${m}`), { code: "bad_arg" }); };
  if (!s || !KINDS.includes(s.kind)) bad(`kind must be one of ${KINDS.join(", ")}`);
  if (s.name != null && !/^[\w.-]{1,60}$/.test(s.name)) bad("name: letters, digits, '.', '-', '_' (max 60)");
  if (s.fov != null && !(s.fov > 5 && s.fov < 150)) bad("fov is the vertical field of view in degrees (5-150)");
  if (s.kind === "still") { if (!isV3(s.pos) || !isV3(s.target)) bad("still needs pos and target [x, y, z]"); }
  if (s.kind === "panorama") { if (!isV3(s.pos)) bad("panorama needs pos [x, y, z]"); }
  if (s.kind === "path" || s.kind === "orbit") { if (!(s.duration > 0 && s.duration <= 600)) bad("duration in seconds (0-600]"); }
  if (s.kind === "path") { if (!Array.isArray(s.keys) || s.keys.length < 2) bad("path needs at least 2 keys"); s.keys.forEach((k, j) => { if (!isV3(k.pos) || !isV3(k.target)) bad(`keys[${j}] needs pos and target`); if (k.hold != null && !(k.hold >= 0)) bad(`keys[${j}].hold is seconds (0 or more)`); });
    if (s.keys.some((k) => k.t != null)) { if (!timed(s)) bad("timed path: every key needs t (seconds), starting at 0 and rising"); const k = s.keys[s.keys.length - 1]; if (k.t + (k.hold || 0) > s.duration + 0.01) bad("timed path: the last key's t + hold is past the duration"); } }
  if (s.kind === "orbit") { if (!isV3(s.center) || !(s.radius > 0) || !Number.isFinite(s.height) || !Number.isFinite(s.from_deg) || !Number.isFinite(s.to_deg)) bad("orbit needs center, radius, height, from_deg, to_deg"); }
  return s;
}

/** True when a path's keys carry their own times (t, hold). */
export function timed(s) { const K = s.keys || []; return K.length > 1 && K.every((k) => Number.isFinite(k.t)) && K[0].t >= 0 && K.every((k, i) => i === 0 || k.t > K[i - 1].t + (K[i - 1].hold || 0) - 1e-9); }
// From rest: u^2 (2 - u) leaves a stop slowly and joins the steady pace (slope 1); into rest is its mirror.
const easeFrom = (u) => u * u * (2 - u), easeInto = (u) => 1 - easeFrom(1 - u);
function timedAt(s, t) {
  const K = s.keys, n = K.length, fov = (k) => k.fov ?? s.fov ?? 40; const hold = (i) => K[i].hold || 0; const lin = s.ease === "linear";
  if (t <= K[0].t + hold(0)) return { pos: K[0].pos.slice(), target: K[0].target.slice(), fov: fov(K[0]) };
  let i = 0; while (i < n - 1 && t >= K[i + 1].t) i++;
  if (i === n - 1 || t <= K[i].t + hold(i)) return { pos: K[i].pos.slice(), target: K[i].target.slice(), fov: fov(K[i]) };
  const a = K[i].t + hold(i), b = K[i + 1].t; let u = (t - a) / Math.max(1e-9, b - a);
  const stopA = hold(i) > 0 || (i === 0 && !lin), stopB = hold(i + 1) > 0 || (i + 1 === n - 1 && !lin);
  u = stopA && stopB ? smooth(u) : stopA ? easeFrom(u) : stopB ? easeInto(u) : u;
  const seg = (pts) => { const P = (k) => pts[Math.max(0, Math.min(n - 1, k))]; return [0, 1, 2].map((c) => cr(P(i - 1)[c], P(i)[c], P(i + 1)[c], P(i + 2)[c], u)); };
  return { pos: seg(K.map((k) => k.pos)), target: seg(K.map((k) => k.target)), fov: lerp(fov(K[i]), fov(K[i + 1]), u) };
}

/** Camera at time t (seconds) in a moving shot, or the shot's single camera. */
export function cameraAt(s, t = 0) {
  if (s.kind === "still") return { pos: s.pos, target: s.target, fov: s.fov ?? 40 };
  if (s.kind === "panorama") { const a = ((s.look_deg ?? 90) * Math.PI) / 180; return { pos: s.pos, target: [s.pos[0] + Math.cos(a), s.pos[1] + Math.sin(a), s.pos[2]], fov: 90, panorama: true }; }
  if (s.kind === "path" && timed(s)) return timedAt(s, Math.min(s.duration, Math.max(0, t)));
  const raw = Math.min(1, Math.max(0, t / s.duration)); const u = s.ease === "linear" ? raw : smooth(raw);
  if (s.kind === "orbit") {
    const a = (lerp(s.from_deg, s.to_deg, u) * Math.PI) / 180, r = lerp(s.radius, s.radius_to ?? s.radius, u), h = lerp(s.height, s.height_to ?? s.height, u);
    return { pos: [s.center[0] + r * Math.cos(a), s.center[1] + r * Math.sin(a), s.center[2] + h], target: s.center, fov: lerp(s.fov ?? 40, s.fov_to ?? s.fov ?? 40, u) };
  }
  const K = s.keys; const fovs = K.map((k) => k.fov ?? s.fov ?? 40); const f = u * (K.length - 1), i = Math.min(K.length - 2, Math.floor(f));
  return { pos: spline(K.map((k) => k.pos), u), target: spline(K.map((k) => k.target), u), fov: lerp(fovs[i], fovs[i + 1], f - i) };
}

export const frameCount = (s, fps) => (s.kind === "path" || s.kind === "orbit" ? Math.max(2, Math.round(s.duration * fps)) : 1);

/** Expand shots to render views: [{name, pos, target, fov_v_deg, panorama?}] with frame names <shot>_<0000>. */
export function viewsFor(shots, fps = 24) {
  const views = [];
  shots.forEach((s, i) => {
    checkShot(s, i); const base = s.name || `${s.kind}${i + 1}`; const n = frameCount(s, fps);
    for (let f = 0; f < n; f++) { const c = cameraAt(s, n > 1 ? (f / (n - 1)) * s.duration : 0);
      views.push({ name: n > 1 ? `${base}_${String(f).padStart(4, "0")}` : base, shot: base, frame: f, pos: c.pos.map(r4), target: c.target.map(r4), fov_v_deg: r4(c.fov), ...(c.panorama ? { panorama: true } : {}) }); }
  });
  return views;
}
const r4 = (n) => Math.round(n * 1e4) / 1e4;

/** A sensible first set of shots for a scene's bounding box: hero still, orbit, approach path, panorama. */
export function autoShots(bbox) {
  const [x0, y0, z0, x1, y1, z1] = bbox; const c = [(x0 + x1) / 2, (y0 + y1) / 2, z0 + (z1 - z0) * 0.35];
  const R = Math.max(x1 - x0, y1 - y0, (z1 - z0) * 1.2) * 1.45 + 4; const H = Math.max(2, (z1 - z0) * 0.35);
  // A wide, low model (a campus or a site: footprint over 8 times its height) seen from a few metres up shows as a thin
  // line on the horizon, so its hero and orbit look down on it from about 17 degrees instead.
  const flat = Math.max(x1 - x0, y1 - y0) > 8 * Math.max(z1 - z0, 0.1); const up = flat ? Math.max(H * 1.2, R * 0.37) : H * 1.2;
  return [
    { kind: "still", name: "hero", pos: [c[0] + R * 0.75, c[1] - R * 0.95, z0 + up], target: c, fov: 38 },
    { kind: "orbit", name: "orbit", duration: 12, center: c, radius: R, height: flat ? Math.max(H, R * 0.3) : H, from_deg: -120, to_deg: -30, fov: 38 },
    { kind: "path", name: "approach", duration: 10, keys: [{ pos: [c[0], c[1] - R * 1.6, z0 + 1.7], target: [c[0], c[1], c[2] + H * 0.4] }, { pos: [c[0] + R * 0.1, c[1] - R * 0.8, z0 + H * 0.6], target: c }, { pos: [c[0] + R * 0.35, c[1] - R * 0.45, z0 + H], target: c }], fov: 42 },
    { kind: "panorama", name: "pano", pos: [c[0], y0 - Math.min(20, R * 0.3), z0 + 1.7], look_deg: 90 },
  ];
}

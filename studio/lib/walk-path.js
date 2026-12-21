// The camera path of a studio video: pure functions (no three.js, no DOM), so `npm test` checks them (tests/bimja-studio.mjs).
// A video is a list of keys: { position: [x, y, z], target: [x, y, z], fov, d: seconds from the key before, cut: boolean }.
// The camera moves smoothly through the keys (a centripetal Catmull-Rom curve, which does not overshoot between uneven keys);
// a key marked `cut` starts a new shot: the picture jumps to it and its `d` is not used. Older saves give each key an
// absolute time `t` instead of `d`: those work too.

/** The time of every key, in seconds from the start. */
export function walkTimes(walk) {
  if (walk._times) return walk._times; const k = walk.keys || []; let T;
  if (k.length && k.every((x) => typeof x.t === "number") && !k.some((x) => typeof x.d === "number")) T = k.map((x) => x.t);
  else { T = []; let t = 0; k.forEach((x, i) => { if (i && !x.cut) t += Math.max(0.05, Number(x.d) || 4); T.push(t); }); }
  Object.defineProperty(walk, "_times", { value: T, configurable: true, writable: true, enumerable: false }); return T;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** A point between p1 and p2 at u (0..1) on the centripetal Catmull-Rom curve through p0, p1, p2, p3. */
export function catmullRom(p0, p1, p2, p3, u) {
  const knot = (a, b) => Math.max(1e-4, Math.sqrt(dist(a, b))); const t0 = 0, t1 = t0 + knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3); const t = t1 + (t2 - t1) * u;
  const lerp = (a, b, ta, tb) => { const w = (t - ta) / (tb - ta || 1); return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w]; };
  const a1 = lerp(p0, p1, t0, t1), a2 = lerp(p1, p2, t1, t2), a3 = lerp(p2, p3, t2, t3), b1 = lerp(a1, a2, t0, t2), b2 = lerp(a2, a3, t1, t3); return lerp(b1, b2, t1, t2);
}

/** The camera at time t (seconds): { position, target, fov }. Before the start it is the first key; after the end, the last. */
export function cameraAtTime(walk, t) {
  const k = walk.keys; const n = k.length; if (!n) throw new Error("the video has no views"); if (n === 1) return { position: k[0].position, target: k[0].target, fov: k[0].fov || 50 };
  const T = walkTimes(walk); t = Math.max(T[0], Math.min(T[n - 1], t)); let i = 0; while (i < n - 1 && t >= T[i + 1]) i++; // the last key at or before t (after a cut: the key the picture jumped to)
  if (i >= n - 1 || T[i + 1] <= T[i]) return { position: k[i].position, target: k[i].target, fov: k[i].fov || 50 };
  const u = (t - T[i]) / (T[i + 1] - T[i]);
  // the shot this move belongs to: from the last cut at or before i, to the key before the next cut
  let a = i; while (a > 0 && !k[a].cut && T[a] > T[a - 1]) a--; let b = i + 1; while (b < n - 1 && !k[b + 1].cut && T[b + 1] > T[b]) b++;
  const at = (j) => k[Math.max(a, Math.min(b, j))]; const end = (p, q) => sub(p.map((v) => v * 2), q); // mirror the neighbour at the ends of a shot, so the path starts and stops straight
  const curve = (f) => { const p1 = f(at(i)), p2 = f(at(i + 1)); const p0 = i - 1 >= a ? f(at(i - 1)) : end(p1, p2), p3 = i + 2 <= b ? f(at(i + 2)) : end(p2, p1); return dist(p1, p2) < 1e-6 ? p1 : catmullRom(p0, p1, p2, p3, u); };
  const f0 = k[i].fov || 50, f1 = k[i + 1].fov || 50;
  return { position: curve((x) => x.position), target: curve((x) => x.target), fov: f0 + (f1 - f0) * u };
}

// ---------------------------------------------------------------- measuring and re-timing a video
/** Metres the camera travels in a video (a cut travels nothing). Along the curve for short videos, stop to stop for long ones. */
export function pathLength(walk) {
  const k = walk.keys || [], n = k.length; if (n < 2) return 0; const T = walkTimes(walk); let L = 0;
  for (let i = 1; i < n; i++) { if (k[i].cut || T[i] <= T[i - 1]) continue;
    if (n > 300) { L += dist(k[i].position, k[i - 1].position); continue; }
    let p = k[i - 1].position; for (let s = 1; s <= 8; s++) { const q = cameraAtTime(walk, T[i - 1] + ((T[i] - T[i - 1]) * s) / 8 - (s === 8 ? 1e-9 : 0)).position; L += dist(p, q); p = q; } }
  return L;
}
/**
 * The same camera path in `seconds`: every move takes the same share of the time as before. Stops that would come closer
 * together than `minGap` seconds are left out (the curve through the others is the same road), cuts and the two ends stay.
 */
export function retimeKeys(keys, seconds, minGap = 0.08) {
  const n = keys.length, T = walkTimes({ keys }), total = T[n - 1] || 0; const copy = (k, d) => { const { t: _t, ...rest } = k; return { ...rest, position: [...k.position], target: [...k.target], d }; };
  if (n < 2 || !(total > 0) || !(seconds > 0)) return keys.map((k, i) => copy(k, i ? T[i] - T[i - 1] : 0));
  const f = seconds / total, out = []; let last = 0;
  for (let i = 0; i < n; i++) { const t = T[i] * f, k = keys[i]; if (i && !k.cut && i < n - 1 && !keys[i + 1].cut && (t - last < minGap || seconds - t < minGap)) continue; out.push(copy(k, i && !k.cut ? Math.max(0.05, t - last) : 0)); last = t; }
  return out;
}
/** The same camera path run backwards: last stop first, the same seconds between the same two stops, cuts where they were. */
export function reverseKeys(keys) {
  const n = keys.length, T = walkTimes({ keys });
  return keys.map((_, j) => { const m = n - 1 - j, k = keys[m]; const { t: _t, cut: _c, ...rest } = k; const cut = j > 0 && !!keys[m + 1].cut; return { ...rest, position: [...k.position], target: [...k.target], d: j && !cut ? T[m + 1] - T[m] : 0, ...(cut ? { cut: true } : {}) }; });
}
/** A short fingerprint of a camera path (positions, targets, lens, timing): two videos with the same one move the same. */
export function walkSig(keys) {
  let h = 2166136261; const add = (v) => { h ^= Math.round(v * 1000) | 0; h = Math.imul(h, 16777619); };
  for (const k of keys || []) { for (const v of k.position) add(v); for (const v of k.target) add(v); add(k.fov || 50); add(typeof k.d === "number" ? k.d : typeof k.t === "number" ? k.t : 4); add(k.cut ? 1 : 0); }
  return `${(keys || []).length}-${(h >>> 0).toString(36)}`;
}
/** What a video is, in numbers: stops, metres, seconds, average speed, and for a walk drawn on a plan what was drawn and what steadying made of it. */
export function pathReport(walk) {
  const r3 = (v) => Number(v.toFixed(3)); const T = walkTimes(walk), seconds = T.at(-1) || 0, length = pathLength(walk), w = walk.interior;
  const drawn = w?.drawn?.length > 1 ? w.drawn.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - w.drawn[i][0], p[1] - w.drawn[i][1]), 0) : null;
  return { name: walk.name, revision: walkSig(walk.keys), kind: w ? "walk drawn on a plan" : "stops", stops: walk.keys.length, length_m: r3(length), seconds: r3(seconds), average_speed_m_per_s: seconds > 0 ? r3(length / seconds) : 0, units: "metres", up: "z",
    ...(w ? { drawn: { points: w.drawn?.length || 0, length_m: drawn == null ? null : r3(drawn) }, added_by_steadying_m: drawn == null ? null : r3(length - drawn), floor_m: w.floor ?? null, eye_height_m: w.eye ?? null, timing: w.timing || "walking speed", ...(w.timing === "film length" ? { asked_seconds: w.seconds } : { walking_speed_m_per_s: w.speed ?? null }), went_around_obstacles: "the steadied line stays within 0.9 m of the drawn one" } : {}) };
}

// ---------------------------------------------------------------- editing the stops of a video
/**
 * One edit of a video's stops, as a new list (the given one is not changed). `stop`, `to` count from 1. op is one of
 *   { stop, set: { position?, target?, fov?, seconds?, cut? } }   change a stop (seconds: from the stop before)
 *   { stop, insert: key | null }   a new stop after `stop`: the key given ({ position, target, fov?, seconds? }), or halfway along the move to the next stop
 *   { stop, duplicate: true }      the same stop again right after it (a hold of `seconds`, default 2)
 *   { stop, remove: true }         take it out; the move around it takes the time of both moves
 *   { stop, to }                   move it to another place in the order; the seconds between places stay where they are
 * Throws with a plain message when the edit cannot be made.
 */
export function editKeys(keys, op) {
  const n = keys.length, T = walkTimes({ keys }); const out = keys.map((k, i) => { const { t: _t, ...rest } = k; return { ...rest, position: [...k.position], target: [...k.target], d: i ? (k.cut ? 0 : T[i] - T[i - 1]) : 0 }; });
  const i = Math.round(Number(op.stop)) - 1; if (!(i >= 0 && i < n)) throw new Error(`stop ${op.stop}: the video has stops 1 to ${n}`);
  const p3 = (v, what) => { if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`${what}: three numbers [x, y, z]`); return v.map(Number); };
  if (op.set) { const s = op.set, k = out[i]; if (s.position) k.position = p3(s.position, "position"); if (s.target) k.target = p3(s.target, "target"); if (k.position.every((v, a) => v === k.target[a])) throw new Error("position and target are the same point");
    if (s.fov != null) { if (!(s.fov >= 5 && s.fov <= 120)) throw new Error("fov: 5 to 120 degrees"); k.fov = Number(s.fov); } if (s.cut != null && i) { if (s.cut) k.cut = true; else { delete k.cut; if (!(k.d > 0)) k.d = 4; } }
    if (s.seconds != null) { if (!i) throw new Error("the first stop has no seconds before it"); if (!(s.seconds >= 0.05 && s.seconds <= 3600)) throw new Error("seconds: 0.05 to 3600"); if (!k.cut) k.d = Number(s.seconds); } delete k.thumb; return out; }
  if ("insert" in op) { let k = op.insert;
    if (k) { k = { position: p3(k.position, "position"), target: p3(k.target, "target"), fov: Number(k.fov) || out[i].fov || 50, d: k.cut ? 0 : Number(k.seconds) > 0 ? Number(k.seconds) : 4, ...(k.cut ? { cut: true } : {}) }; if (k.position.every((v, a) => v === k.target[a])) throw new Error("position and target are the same point"); }
    else { if (i >= n - 1 || out[i + 1].cut) throw new Error(`stop ${i + 1} has no move after it to put a stop on: give the new stop's position and target`); const c = cameraAtTime({ keys }, (T[i] + T[i + 1]) / 2); k = { position: [...c.position], target: [...c.target], fov: c.fov, d: out[i + 1].d / 2 }; out[i + 1].d /= 2; }
    out.splice(i + 1, 0, k); return out; }
  if (op.duplicate) { const k = out[i]; out.splice(i + 1, 0, { position: [...k.position], target: [...k.target], fov: k.fov || 50, d: 2 }); return out; }
  if (op.remove) { if (n <= 2) throw new Error("a video keeps two stops or more"); const [gone] = out.splice(i, 1); if (i === 0) { out[0].d = 0; delete out[0].cut; } else if (out[i] && !out[i].cut && !gone.cut) out[i].d += gone.d; else if (out[i] && gone.cut && !out[i].cut) { /* the stop a cut jumped to is gone: the cut now jumps to the next one */ out[i].cut = true; out[i].d = 0; } return out; }
  if (op.to != null) { const j = Math.round(Number(op.to)) - 1; if (!(j >= 0 && j < n)) throw new Error(`to ${op.to}: the video has places 1 to ${n}`); const gaps = out.map((k) => ({ d: k.d, cut: k.cut })); const [k] = out.splice(i, 1); out.splice(j, 0, k);
    out.forEach((x, a) => { x.d = a ? gaps[a].d : 0; if (a && gaps[a].cut) x.cut = true; else delete x.cut; }); return out; }
  throw new Error("give set, insert, duplicate, remove or to");
}

// ---------------------------------------------------------------- ready-made camera moves and parts of a path
export const MOVES = ["orbit", "dolly", "truck", "crane", "pan", "tilt", "static"];
/**
 * A ready-made camera move as the stops of a video, starting at `start` ({ position, target, fov }), lasting `seconds`.
 *   orbit   around the target, `amount` degrees (default 360; negative: the other way), at the start's height and distance
 *   dolly   towards the target (`amount` metres; negative: away), looking the same way
 *   truck   sideways (`amount` metres to the right; negative: left), looking the same way
 *   crane   straight up (`amount` metres; negative: down), still looking at the target
 *   pan     the camera stays and turns `amount` degrees to the right (negative: left)
 *   tilt    the camera stays and looks `amount` degrees up (negative: down)
 *   static  the camera holds the view
 * z is up, metres. Throws with a plain message when the move cannot be made.
 */
export function moveKeys(kind, start, { amount, seconds = 8 } = {}) {
  if (!MOVES.includes(kind)) throw new Error(`a move is one of ${MOVES.join(", ")}`); if (!(seconds >= 0.5 && seconds <= 3600)) throw new Error("seconds: 0.5 to 3600");
  const P = start.position.map(Number), Tg = start.target.map(Number), fov = Number(start.fov) || 50, v = [Tg[0] - P[0], Tg[1] - P[1], Tg[2] - P[2]], dist = Math.hypot(...v); if (!(dist > 1e-6)) throw new Error("position and target are the same point");
  const flat = Math.hypot(v[0], v[1]), key = (position, target, d) => ({ position, target, fov, d }), deg = Math.PI / 180;
  const def = { orbit: 360, dolly: dist * 0.5, truck: dist * 0.5, crane: dist * 0.5, pan: 45, tilt: 15, static: 0 }[kind], a = amount == null ? def : Number(amount); if (!Number.isFinite(a)) throw new Error("amount: a number");
  /* a turn is made of stops 30 degrees apart; stops are never closer than 0.1 s, so a fast turn gets fewer, and one too fast to draw (over 90 degrees a stop) is refused: the video is as long as asked */
  const steps = (ang, least) => { const n = Math.max(least, Math.min(Math.ceil(Math.abs(ang) / 30), Math.floor(seconds / 0.1))); if (Math.abs(ang) / n > 90) throw new Error(`${Math.abs(ang)} degrees in ${seconds} s is too fast: give ${(Math.ceil(Math.abs(ang) / 90) * 0.1).toFixed(1)} s or more`); return n; };
  if (kind === "static") return [key(P, Tg, 0), key([...P], [...Tg], seconds)];
  if (kind === "orbit") { if (!(flat > 1e-6)) throw new Error("an orbit needs the camera beside its target, not straight above it"); if (Math.abs(a) < 1 || Math.abs(a) > 3600) throw new Error("orbit: 1 to 3600 degrees"); const n = steps(a, 2), a0 = Math.atan2(P[1] - Tg[1], P[0] - Tg[0]);
    return Array.from({ length: n + 1 }, (_, i) => { if (!i) return key(P, Tg, 0); const an = a0 + ((a * deg) * i) / n; return key([Tg[0] + Math.cos(an) * flat, Tg[1] + Math.sin(an) * flat, P[2]], [...Tg], i ? seconds / n : 0); }); }
  if (kind === "dolly") { if (a >= dist - 0.05) throw new Error(`dolly: the target is ${dist.toFixed(1)} m away; give less than that`); const u = v.map((x) => x / dist); return [key(P, Tg, 0), key(P.map((x, i) => x + u[i] * a), [...Tg], seconds)]; }
  if (kind === "truck") { if (!(flat > 1e-6)) throw new Error("a truck move needs the camera beside its target, not straight above it"); const r = [v[1] / flat, -v[0] / flat, 0]; return [key(P, Tg, 0), key(P.map((x, i) => x + r[i] * a), Tg.map((x, i) => x + r[i] * a), seconds)]; }
  if (kind === "crane") return [key(P, Tg, 0), key([P[0], P[1], P[2] + a], [...Tg], seconds)];
  if (kind === "pan") { if (!(flat > 1e-6)) throw new Error("a pan needs a camera that does not look straight up or down"); if (Math.abs(a) > 3600) throw new Error("pan: up to 3600 degrees"); const n = steps(a, 1), a0 = Math.atan2(v[1], v[0]); return Array.from({ length: n + 1 }, (_, i) => { if (!i) return key(P, Tg, 0); const an = a0 - ((a * deg) * i) / n; return key([...P], [P[0] + Math.cos(an) * flat, P[1] + Math.sin(an) * flat, Tg[2]], i ? seconds / n : 0); }); }
  const e0 = Math.atan2(v[2], flat), e1 = Math.max(-89 * deg, Math.min(89 * deg, e0 + a * deg)), h = flat > 1e-6 ? [v[0] / flat, v[1] / flat] : [1, 0]; // tilt
  return [key(P, Tg, 0), key([...P], [P[0] + h[0] * Math.cos(e1) * dist, P[1] + h[1] * Math.cos(e1) * dist, P[2] + Math.sin(e1) * dist], seconds)];
}
/** The part of a path from `from` to `to` seconds, as stops of its own: it starts and ends exactly where the camera is at those times.
 * The curve through the stops depends on the stops around them, so the part gets extra stops (four a second) taken from the path itself: it follows the same road as the whole path does. */
export function sliceKeys(keys, from, to) {
  const T = walkTimes({ keys }), total = T.at(-1) || 0; from = Math.max(0, Number(from) || 0); to = Math.min(total, to == null ? total : Number(to)); if (!(to - from >= 0.05)) throw new Error(`the part from ${from} s to ${to} s is empty (the path runs ${total.toFixed(2)} s)`);
  const at = (t) => { const c = cameraAtTime({ keys }, t); return { position: [...c.position], target: [...c.target], fov: c.fov }; }; const out = [{ ...at(from), d: 0 }]; let last = from;
  const fill = (until) => { const n = Math.floor((until - last) / 0.25 - 1e-9); const t0 = last; for (let j = 1; j <= n; j++) { const t = t0 + ((until - t0) * j) / (n + 1); out.push({ ...at(t), d: t - last }); last = t; } }; /* stops between two kept ones, evenly spaced, none closer than 0.125 s */
  keys.forEach((k, i) => { if (T[i] <= from + 1e-6 || T[i] >= to - 1e-6) return; if (k.cut) { if (T[i] - last > 1e-6) { fill(T[i] - 1e-9); out.push({ ...at(T[i] - 1e-9), d: T[i] - last }); } out.push({ position: [...k.position], target: [...k.target], fov: k.fov || 50, d: 0, cut: true }); last = T[i]; return; } fill(T[i]); out.push({ position: [...k.position], target: [...k.target], fov: k.fov || 50, d: T[i] - last }); last = T[i]; }); fill(to);
  /* a cut lands at the same time as the stop before it: the time just before `to` keeps the picture on the right side of a cut at the very end */
  out.push({ ...at(to - 1e-9), d: to - last }); return out;
}

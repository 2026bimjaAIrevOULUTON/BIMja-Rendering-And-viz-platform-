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

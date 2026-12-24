// Annotations and undo as plain code: what an annotation may be, where its point lands in a picture, when it shows, how
// labels keep clear of each other, the annotation commands and the chat's phrases for them. No browser: the drawing goes
// to a stand-in canvas that only measures. tests/annotations-browser.mjs has the real studio.
import assert from "node:assert/strict";
import { normalizeAnnotation as N, cameraFrom, project, projectLine, drawAnnotations, layoutProblems, strength, wordsOf, measured, planArea, metres } from "../studio/lib/annotations.js";
import { History } from "../studio/lib/history.js"; import { checkWorkflow, COMMANDS, CAPABILITIES } from "../studio/lib/commands.js"; import { phraseTurn } from "../src/studio-chat.js"; import { studioCatalogues } from "../src/studio-catalogue.js";
let n = 0; const t = (name, f) => { try { f(); n++; } catch (e) { console.error(`annotations: ${name}`); throw e; } }; const near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);

// a 2D context that draws nothing, measures 10 px a letter at 20 px, and counts the words drawn
const context = () => { const texts = []; const g = new Proxy({ font: "", measureText: (s) => ({ width: s.length * 0.5 * Number(/([\d.]+)px/.exec(g.font)?.[1] || 20) }), fillText: (s) => texts.push(s) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } }); g.texts = texts; return g; };
const label = (name, at, more = {}) => N({ name, at, text: name, ...more });
const cam = cameraFrom({ position: [0, -20, 0], target: [0, 0, 0], fov: 50 }, 16 / 9), W = 1920, H = 1080;

t("fields are checked", () => {
  assert.throws(() => N({ name: "a", at: [0, 0, 0] }), /needs text/); assert.throws(() => N({ name: "a", text: "x" }), /needs a point/); assert.throws(() => N({ name: "a", kind: "dimension", points: [[0, 0, 0]] }), /2 points \(1 given\)/);
  assert.throws(() => N({ name: "a", kind: "title", text: "x", at: [0, 0, 0] }), /no point in the model/); assert.throws(() => N({ name: "a", text: "x", at: [0, 0, NaN] }), /metres/); assert.throws(() => N({ name: "a", text: "x", at: [0, 0, 0], color: "red" }), /#rrggbb/);
  assert.throws(() => N({ name: "a", text: "x", at: [0, 0, 0], when: { from: 2 } }), /which one/); assert.throws(() => N({ name: "a", text: "x", at: [0, 0, 0], when: { video: "v", from: 3, to: 2 } }), /later/); const a = label("a", [1, 2, 3]); assert.deepEqual(N(a), a, "what is saved reads back the same");
});
t("measures", () => {
  const d = N({ name: "d", kind: "dimension", points: [[0, 0, 0], [3, 4, 12]] }); near(measured(d), 13); near(measured({ ...d, measure: "horizontal" }), 5); near(measured({ ...d, measure: "vertical" }), 12); assert.equal(wordsOf(d).text, "13.00 m"); assert.equal(metres(0.45), "450 mm");
  near(planArea([[0, 0, 0], [10, 0, 0], [10, 5, 0], [0, 5, 0]]), 50); assert.equal(wordsOf(N({ name: "a", kind: "area", points: [[0, 0, 0], [100, 0, 0], [100, 50, 0]], text: "Yard", detail: "{area}" })).detail, "2,500 m²");
});
t("a point lands where the camera sees it", () => {
  const c = project(cam, [0, 0, 0], W, H); near(c[0], 960); near(c[1], 540); const r = project(cam, [1, 0, 1], W, H); assert.ok(r[0] > 960 && r[1] < 540, "right and up"); assert.equal(project(cam, [0, -30, 0], W, H), null, "behind the camera");
  const [piece] = projectLine(cam, [[0, 0, 0], [0, -40, 1]], W, H); assert.ok(piece.length === 2 && piece.flat().every(Number.isFinite), "a line that passes behind the camera is cut"); const down = cameraFrom({ position: [0, 0, 50], target: [0, 0, 0] }, 1); assert.ok(project(down, [1, 1, 0], 100, 100).every(Number.isFinite), "straight down");
});
t("when it shows", () => {
  const a = label("a", [0, 0, 0]); assert.equal(strength(a, {}), 1); assert.equal(strength(a, { intro: true }), 0); assert.equal(strength({ ...a, visible: false }, {}), 0); const v = label("v", [0, 0, 0], { when: { video: "Walk", from: 2, to: 6 } });
  assert.equal(strength(v, { video: "walk", video_t: 4 }), 1); assert.equal(strength(v, { video: "Walk", video_t: 1 }), 0); near(strength(v, { video: "Walk", video_t: 2.2 }), 0.5, 1e-6); assert.equal(strength(v, {}), 0); assert.equal(strength(v, { editing: true }), 0.4); assert.equal(strength(label("w", [0, 0, 0], { when: { view: "Hero" } }), { view: "hero" }), 1);
});
t("labels keep clear of each other and inside the picture", () => {
  const list = Array.from({ length: 9 }, (_, i) => label(`Label number ${i}`, [(i % 3) * 0.9 - 0.9, 0, Math.floor(i / 3) * 0.8 - 0.8])); const g = context(), out = drawAnnotations(g, W, H, cam, list); assert.equal(out.length, 9); assert.deepEqual(layoutProblems(out, W, H), []); assert.ok(list.every((a) => g.texts.includes(a.text)));
  const edge = drawAnnotations(context(), W, H, cam, [label("At the far right edge", [15.9, 0, 0])]); assert.equal(edge.length, 1); assert.deepEqual(layoutProblems(edge, W, H), [], "a label at the edge goes inwards");
  const put = drawAnnotations(context(), W, H, cam, [label("x", [0, 0, 0], { offset: [0.2, -0.1] })])[0]; near(put.box.x + put.box.w / 2, 960 + 216, 1e-6); near(put.box.y + put.box.h / 2, 540 - 108, 1e-6);
});
t("hidden, cut and the same share at every size", () => {
  assert.equal(drawAnnotations(context(), W, H, cam, [label("a", [0, 0, 0], { behind: "hide" })], { hidden: () => true }).length, 0); near(drawAnnotations(context(), W, H, cam, [label("a", [0, 0, 0], { behind: "fade" })], { hidden: () => true })[0].strength, 0.25); assert.equal(drawAnnotations(context(), W, H, cam, [label("a", [0, 0, 0])], { hidden: () => true }).length, 1);
  assert.equal(drawAnnotations(context(), W, H, cam, [label("a", [9, 0, 0])], { section: { min: [-2, -2, -2], max: [2, 2, 2] } }).length, 0, "cut away with the part it points at");
  const [a] = drawAnnotations(context(), W, H, cam, [label("Same", [0, 0, 0])]), [b] = drawAnnotations(context(), W * 2, H * 2, cam, [label("Same", [0, 0, 0])]); near(b.box.w / a.box.w, 2, 1e-6); near(b.box.x / a.box.x, 2, 1e-6);
});
t("a label moves smoothly in a video", () => {
  const list = [label("One", [0, 0, 0]), label("Two", [0.4, 0, 0.1])], memory = new Map(); let last = null, worst = 0; for (let f = 0; f <= 90; f++) { const x = -6 + f * 0.13, c = cameraFrom({ position: [x, -20, 2], target: [0, 0, 0], fov: 50 }, 16 / 9), out = drawAnnotations(context(), W, H, c, list, { memory, dt: f ? 1 / 30 : 0 }); const now = out.map((d) => [d.box.x - d.anchor[0], d.box.y - d.anchor[1]]); if (last) now.forEach((p, i) => { worst = Math.max(worst, Math.hypot(p[0] - last[i][0], p[1] - last[i][1])); }); last = now; } assert.ok(worst < 60, `largest step in one frame ${worst.toFixed(1)} px`);
});
t("the commands", () => {
  const bad = (a, re) => { const c = checkWorkflow(a); assert.ok(!c.ok && c.errors.some((e) => re.test(`${e.path} ${e.message}`)), JSON.stringify(c.errors)); }, good = (a) => { const c = checkWorkflow(a); assert.ok(c.ok, JSON.stringify(c.errors)); return c; };
  good({ do: "annotation.add", at: [1, 2, 3], text: "Pump" }); good({ do: "annotation.add", select: { name: "pump" } }); good({ do: "annotation.create", kind: "title", text: "Phase 1", place: "top-left" }); good({ do: "annotation.add", kind: "dimension", points: [[0, 0, 0], [5, 0, 0]], measure: "horizontal" }); good({ do: "render.photo", annotations: false });
  bad({ do: "annotation.add", at: [1, 2, 3], select: { name: "x" }, text: "a" }, /one of at/); bad({ do: "annotation.add", kind: "area", select: { name: "x" } }, /needs points/); bad({ do: "annotation.add", kind: "dimension", points: [[1, 2, 3]] }, /2 points/); bad({ do: "annotation.remove" }, /name/); bad({ do: "annotation.set", name: "x" }, /what to change/); bad({ do: "annotation.add", kind: "title", at: [0, 0, 0], text: "x" }, /place/);
  const c = good([{ do: "annotation.add", at: [0, 0, 0], text: "x", when: { view: "Hero" } }]); assert.equal(c.dependencies.self_contained, false); assert.equal(c.dependencies.needs.views[0].name, "Hero"); assert.ok(good([{ do: "view.save", name: "Hero" }, { do: "annotation.add", at: [0, 0, 0], text: "x", when: { view: "hero" } }]).dependencies.self_contained);
  assert.ok(!CAPABILITIES.not_yet.some((s) => /annotation/.test(s)) && CAPABILITIES.supported.some((s) => /annotation/.test(s))); const cat = studioCatalogues().commands.commands; for (const k of COMMANDS.filter((x) => /^(annotation|history)\./.test(x.name))) { const e = cat.find((x) => x.name === k.name); if (e.class === "write") assert.ok(e.read_back && (e.undo || k.name === "annotation.style"), k.name); }
});
t("the chat without a model", () => {
  const c = { models: [{ name: "Plant", categories: { Pipes: 5, Walls: 3 } }] }, of = (s) => phraseTurn(s, c)?.actions[0]; assert.deepEqual(of("label the services"), { do: "annotation.auto", by: "service" }); assert.deepEqual(of("label pipes"), { do: "annotation.add", kind: "label", text: "Pipes", select: { category: "Pipes" } });
  assert.deepEqual(of("undo"), { do: "history.undo" }); assert.equal(of("title Phase 1").text, "Phase 1"); assert.deepEqual(of("remove annotations"), { do: "annotation.remove", all: true }); assert.deepEqual(of("render picture without annotations"), { do: "render.photo", annotations: false }); assert.equal(of("reset materials").do, "material.reset"); for (const s of ["label the services", "label pipes", "undo", "title Phase 1"]) assert.ok(checkWorkflow(phraseTurn(s, c).actions).ok, s);
});
t("undo and redo", () => {
  const h = new History({ steps: 3 }); h.clear({ a: "1", b: "x" }); assert.deepEqual(h.push({ a: "1", b: "x" }, "none"), []); h.push({ a: "2", b: "x" }, "a two"); h.push({ a: "2", b: "y" }, "b y"); let s = h.undo(); assert.equal(s.label, "b y"); assert.deepEqual(s.parts, ["b"]); assert.deepEqual(h.list(), { undo: ["a two"], redo: ["b y"] }); s = h.redo(); assert.equal(s.state.b, "y"); h.undo(); h.push({ a: "3", b: "x" }, "a three"); assert.equal(h.redo(), null, "a new change ends what could be brought back");
  for (let i = 4; i < 12; i++) h.push({ a: String(i), b: "x" }, `a ${i}`); assert.equal(h.list().undo.length, 3); const big = new History({ chars: 1000 }); big.clear({ a: "x".repeat(400), b: "" }); for (let i = 0; i < 9; i++) big.push({ a: String(i).repeat(400), b: "" }, "a"); assert.ok(big.size() <= 1000);
});
console.log(`annotations: OK (${n} groups)`);

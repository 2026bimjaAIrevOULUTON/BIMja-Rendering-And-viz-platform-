// The rendering studio's commands: every one a plain JSON object, so a chat assistant (or a person) can write a file of
// them and the studio imports it, checks it, shows what it would do and runs it. The same commands go through MCP
// (src/studio-commands.js). Plain data and checks only, no three.js and no page: also used by Node and by the tests.
// A command file:
//   { "format": "bimja-studio-commands", "version": 1, "name": "Entrance film",
//     "actions": [ { "do": "light.set", "preset": "Golden hour" }, { "do": "video.add", "name": "Approach", "keys": [...] } ] }
// Positions are metres in the model's own frame, z up (the frame of the Navisworks export). MIT licence, see LICENSE.

export const COMMAND_FORMAT = "bimja-studio-commands", RECEIPT_FORMAT = "bimja-studio-receipt", CONTEXT_FORMAT = "bimja-studio-context", COMMAND_VERSION = 1;
export const SELECT_FIELDS = ["id", "tree", "name", "category", "class", "layer", "material", "source", "batch"]; // what a select can go by (material-resolve.js, RULE_FIELDS)

const num = (description, min, max) => ({ type: "number", description, ...(min != null ? { minimum: min } : {}), ...(max != null ? { maximum: max } : {}) });
const str = (description, max = 200) => ({ type: "string", description, minLength: 1, maxLength: max });
const bool = (description) => ({ type: "boolean", description });
const point = (description) => ({ type: "array", description: `${description} [x, y, z] in metres, z up`, items: { type: "number" }, minItems: 3, maxItems: 3 });
const box = { type: "object", description: "a box in metres, z up", properties: { min: point("lowest corner"), max: point("highest corner") }, required: ["min", "max"] };
const one = { type: "object", description: "Which elements: one of id, tree (a branch of the model tree, \"A / B / C\"), name, category, class, layer, material, source, batch (text the value contains, case ignored; id and tree match exactly), or all: true. model limits it to one open model.",
  properties: { ...Object.fromEntries(SELECT_FIELDS.map((f) => [f, str(f === "tree" ? "tree branch and everything under it" : f === "id" ? "element id, exact" : `${f} contains this text`, 600)])), all: bool("every element"), model: str("the model's name as scene.context lists it", 300) } };
const select = { description: "one select object, or a list of them (their elements together)", anyOf: [one, { type: "array", items: one, minItems: 1, maxItems: 500 }] };
const key = { type: "object", description: "a stop of the camera", properties: { position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees (default 50)", 5, 120), seconds: num("seconds from the stop before (default: the video's seconds)", 0.1, 600), cut: bool("jump here instead of moving") }, required: ["position", "target"] };
const size = { width: num("pixels (default 1920)", 16, 16384), height: num("pixels (default 1080)", 16, 16384) };
const cmd = (name, description, properties = {}, required = [], extra = {}) => ({ name, description, schema: { type: "object", properties, required }, ...extra });

/** Every command: { name, description, schema (JSON Schema of its fields besides "do"), changes (false: only reads), slow (true: renders) }. */
export const COMMANDS = [
  cmd("scene.context", "What is open: models, views, videos, timeline clips, materials in use, light, display style, section box. tree_depth adds the model tree's branches down to that depth with element counts.", { tree_depth: num("0 to 6 (default 0: no tree)", 0, 6) }, [], { changes: false }),
  cmd("message", "Show a short note on the studio's status line.", { text: str("the note", 500) }, ["text"], { changes: false }),
  cmd("models.open", "Open .bimja files from the Library on this PC (the projects folder and the Navisworks export folder), by file name.", { files: { type: "array", items: str("file name, for example site.bimja", 300), minItems: 1, maxItems: 100 }, replace: bool("true: close what is open first (default false: add)") }, ["files"]),
  cmd("models.remove", "Take one open model out of the scene. Materials, light, views and videos stay.", { model: str("the model's name", 300) }, ["model"]),
  cmd("project.open", "Open a project saved on this PC (models, materials, light, views, videos, timeline).", { name: str("project name", 80) }, ["name"]),
  cmd("project.save", "Save everything set in the studio as a project on this PC.", { name: str("project name: letters, digits, spaces, . ( ) - _", 80) }, ["name"]),
  cmd("camera.set", "Put the camera somewhere.", { position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees", 5, 120) }, ["position", "target"]),
  cmd("camera.frame", "Look at the whole model, or at the elements of a select.", { select }),
  cmd("camera.mode", "How the person navigates.", { mode: { type: "string", enum: ["orbit", "fly", "walk"] } }, ["mode"]),
  cmd("view.save", "Save a view under a name: the camera given, or the one on screen. A view of the same name is replaced.", { name: str("view name", 80), position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees", 5, 120) }, ["name"]),
  cmd("view.go", "Go to a saved view or a Navisworks viewpoint, by name.", { name: str("view name", 200) }, ["name"]),
  cmd("view.remove", "Remove a view saved in the studio.", { name: str("view name", 80) }, ["name"]),
  cmd("select", "Select elements (they turn red in the view and the tree). Without select: clear the selection.", { select }),
  cmd("visibility.set", "Hide elements, show hidden ones again, show only some, or show everything.", { select, show: { type: "string", enum: ["hide", "show", "only", "all"], description: "hide / show: the select; only: nothing but the select; all: everything again (no select needed)" } }, ["show"]),
  cmd("material.set", "Give elements a material from the library (names: scene.context, materials.library). Only how the studio draws them changes: the model file and its engineering data stay as they are. color overrides the material's colour.", { select, material: str("library material name", 120), color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: "#rrggbb" } }, ["select", "material"]),
  cmd("material.reset", "Undo material.set for a select (the same select as was used), or for everything when all is true.", { select, all: bool("remove every material change made in the studio") }),
  cmd("material.mode", "Automatic materials (the library's look for telling names) or the colours Navisworks gave.", { automatic: bool("true: automatic materials; false: Navisworks colours") }, ["automatic"]),
  cmd("light.set", "Sun, sky and ground.", { preset: { type: "string", enum: ["Clear day", "Soft morning", "Golden hour", "Overcast", "Dusk", "Studio soft"] }, hour: num("time of day", 4, 21), day: num("day of the year", 1, 365), latitude: num("site latitude in degrees", -66, 66), north: num("angle of north in degrees", -360, 360), exposure: num("brightness", 0.2, 3), sun: num("sun strength, 1 is normal", 0, 3), fill: num("fill light, 1 is normal", 0, 3), haze: num("sky haze", 1, 20), glow: bool("glow on bright areas"), distance_haze: bool("haze in the distance"), ground: { type: "string", enum: ["none", "grass", "paving", "asphalt", "concrete"] } }),
  cmd("display.set", "The display style of the view and of what is rendered.", { style: { type: "string", enum: ["realistic", "white", "hidden", "illustration", "xray"] }, outlines: bool("drawn outlines on or off (where the style allows)") }),
  cmd("section.set", "Switch a section box on: a box given, or one around the elements of a select (margin in metres around them).", { box, select, margin: num("metres around the select (default 0.3)", 0, 50) }),
  cmd("section.clear", "Switch the section box off."),
  cmd("video.add", "Make a video (a camera path): a list of stops the camera travels through, or the names of saved views. A video of the same name is replaced. This is also the format of a saved camera path.", { name: str("video name", 80), keys: { type: "array", items: key, minItems: 2, maxItems: 2000 }, views: { type: "array", items: str("view name"), minItems: 2, maxItems: 500 }, seconds: num("seconds between stops where a stop gives none (default 4)", 0.1, 600) }, ["name"]),
  cmd("video.check", "Check a video before rendering: length, frames at a frame rate, fastest move, stops outside the model or below its ground, stops inside the section box.", { name: str("video name", 80), fps: num("frames a second (default 30)", 1, 120) }, ["name"], { changes: false }),
  cmd("video.remove", "Remove a video.", { name: str("video name", 80) }, ["name"]),
  cmd("timeline.add", "Put a video on the timeline as a clip, with the section box and display style that are on.", { video: str("video name", 80), name: str("clip name (default: the video's)", 80), in: { type: "string", enum: ["cut", "fade"], description: "how the clip starts (default cut)" }, fade: num("seconds of the fade", 0.1, 10) }, ["video"]),
  cmd("timeline.clear", "Take every clip off the timeline."),
  cmd("render.photo", "Render an image and save it on this PC (renders folder).", { view: str("a saved view to render (default: the view on screen)"), ...size, format: { type: "string", enum: ["jpg", "png"] }, samples: num("passes per image, more is cleaner (default 8)", 1, 64), name: str("file name without extension", 60) }, [], { slow: true }),
  cmd("render.video", "Render a video to an MP4 (H.264) and save it on this PC.", { video: str("video name", 80), ...size, fps: num("frames a second (default 30)", 1, 120), quality: { type: "string", enum: ["standard", "high", "best"] }, name: str("file name without extension", 60) }, ["video"], { slow: true }),
  cmd("render.film", "Render the whole timeline to one MP4 and save it on this PC.", { ...size, fps: num("frames a second (default 30)", 1, 120), quality: { type: "string", enum: ["standard", "high", "best"] }, name: str("file name without extension", 60) }, [], { slow: true }),
];
const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));
export const commandNamed = (name) => BY_NAME.get(name) || null;

/** What the studio can and cannot do through commands, for an assistant that plans a production. */
export const CAPABILITIES = {
  supported: ["several models in one scene", "model tree and selects by id, tree branch, name, category, class, layer, material, source file", "visibility", "library materials and colours as studio overrides (the model file is never changed)", "saved views and Navisworks viewpoints", "camera paths (videos) with timed stops and cuts", "section box", "timeline of clips with cuts and fades", "display styles", "sun, sky and ground", "JPG and PNG images", "MP4 (H.264) videos and films", "projects saved on this PC", "receipts for every run"],
  not_yet: ["globe and geographic placement", "annotations anchored to the model", "imported video footage, footage tracking, motion graphics", "audio, music and narration", "more than one video track"],
  units: "metres, z up, the model's own frame (as exported from Navisworks)",
};

// ---- checking a value against a schema (the small part of JSON Schema the commands use)
const typeOf = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
function check(v, s, path, out) {
  if (s.anyOf) { const tries = s.anyOf.map((x) => { const e = []; check(v, x, path, e); return e; }); if (tries.some((e) => !e.length)) return; out.push(...tries.sort((a, b) => a.length - b.length)[0]); return; }
  if (s.type && typeOf(v) !== s.type) { out.push({ path, message: `must be ${s.type === "array" ? "a list" : s.type === "object" ? "an object" : `a ${s.type}`}${s.description ? ` (${s.description})` : ""}` }); return; }
  if (s.type === "number") { if (!Number.isFinite(v)) out.push({ path, message: "must be a number" }); else if (s.minimum != null && v < s.minimum) out.push({ path, message: `must be ${s.minimum} or more` }); else if (s.maximum != null && v > s.maximum) out.push({ path, message: `must be ${s.maximum} or less` }); }
  if (s.type === "string") { if (s.minLength && v.length < s.minLength) out.push({ path, message: "must not be empty" }); if (s.maxLength && v.length > s.maxLength) out.push({ path, message: `must be ${s.maxLength} characters or fewer` }); if (s.enum && !s.enum.includes(v)) out.push({ path, message: `must be one of: ${s.enum.join(", ")}` }); if (s.pattern && !new RegExp(s.pattern).test(v)) out.push({ path, message: `must look like ${s.description || s.pattern}` }); }
  if (s.type === "array") { if (s.minItems != null && v.length < s.minItems) out.push({ path, message: `needs ${s.minItems} or more` }); if (s.maxItems != null && v.length > s.maxItems) out.push({ path, message: `takes ${s.maxItems} at most` }); if (s.items) v.slice(0, 5000).forEach((x, i) => check(x, s.items, `${path}[${i}]`, out)); }
  if (s.type === "object" && s.properties) { for (const r of s.required || []) if (v[r] === undefined) out.push({ path: path ? `${path}.${r}` : r, message: "is missing" });
    for (const [k, x] of Object.entries(v)) { if (x === undefined) continue; const p = path ? `${path}.${k}` : k; if (!s.properties[k]) out.push({ path: p, message: `is not a field here (fields: ${Object.keys(s.properties).join(", ") || "none"})` }); else check(x, s.properties[k], p, out); } }
}

/** A select as the studio's rule matches: [{ field, text, model? }]; throws with a plain message when it says nothing. */
export function selectMatches(sel) {
  return (Array.isArray(sel) ? sel : [sel]).map((s) => { const fields = SELECT_FIELDS.filter((f) => s?.[f] != null); const model = s?.model ? { model: String(s.model) } : {};
    if (s?.all === true && !fields.length) return { field: "all", text: "*", ...model }; if (fields.length !== 1) throw new Error(`a select names one of ${SELECT_FIELDS.join(", ")}, or all: true${fields.length > 1 ? ` (this one names ${fields.join(" and ")})` : ""}`);
    return { field: fields[0], text: String(s[fields[0]]), ...model }; });
}

/** Rules a command's fields must keep beyond their types. Returns messages. */
function extra(a) {
  const out = []; const sel = (need) => { if (a.select == null) { if (need) out.push({ path: "select", message: "is missing" }); return; } try { selectMatches(a.select); } catch (e) { out.push({ path: "select", message: e.message }); } };
  if (a.do === "material.set" || a.do === "select" || a.do === "camera.frame") sel(a.do === "material.set");
  if (a.do === "visibility.set") sel(a.show !== "all");
  if (a.do === "material.reset") { sel(false); if (a.select == null && a.all !== true) out.push({ path: "select", message: "give a select, or all: true" }); }
  if (a.do === "section.set") { sel(false); if ((a.box == null) === (a.select == null)) out.push({ path: "box", message: "give a box or a select (one of them)" }); else if (a.box && a.box.min?.some?.((v, i) => !(v < a.box.max?.[i]))) out.push({ path: "box", message: "min must be below max on every axis" }); }
  if (a.do === "video.add" && (a.keys == null) === (a.views == null)) out.push({ path: "keys", message: "give keys or views (one of them)" });
  if (a.do === "camera.set" || a.do === "view.save") { if ((a.position == null) !== (a.target == null)) out.push({ path: "position", message: "position and target go together" }); }
  for (const [i, k] of (a.do === "video.add" && Array.isArray(a.keys) ? a.keys : []).entries()) if (Array.isArray(k?.position) && Array.isArray(k?.target) && k.position.every((v, n) => v === k.target[n])) out.push({ path: `keys[${i}]`, message: "position and target are the same point" });
  return out;
}

/**
 * Check a command file (or one action, or a list of actions) without a studio. Returns
 * { ok, name, actions: [{ index, do, changes, slow }], errors: [{ action, do, path, message }] }.
 */
export function checkWorkflow(input) {
  const errors = []; let w = input; if (typeof w === "string") { try { w = JSON.parse(w); } catch (e) { return { ok: false, name: null, actions: [], workflow: null, errors: [{ action: null, path: "", message: `not JSON: ${e.message}` }] }; } }
  if (Array.isArray(w)) w = { format: COMMAND_FORMAT, version: COMMAND_VERSION, actions: w }; else if (w && typeof w === "object" && typeof w.do === "string") w = { format: COMMAND_FORMAT, version: COMMAND_VERSION, actions: [w] };
  if (!w || typeof w !== "object") return { ok: false, name: null, actions: [], workflow: null, errors: [{ action: null, path: "", message: "a command file is a JSON object" }] };
  if (w.format !== COMMAND_FORMAT) errors.push({ action: null, path: "format", message: `must be "${COMMAND_FORMAT}"` });
  if (w.version != null && !(Number.isInteger(w.version) && w.version >= 1 && w.version <= COMMAND_VERSION)) errors.push({ action: null, path: "version", message: `this studio reads version ${COMMAND_VERSION}` });
  if (w.name != null && (typeof w.name !== "string" || w.name.length > 120)) errors.push({ action: null, path: "name", message: "must be text of 120 characters or fewer" });
  if (!Array.isArray(w.actions) || !w.actions.length) errors.push({ action: null, path: "actions", message: "must be a list with one action or more" }); else if (w.actions.length > 2000) errors.push({ action: null, path: "actions", message: "takes 2,000 actions at most" });
  const actions = [];
  for (const [i, a] of (Array.isArray(w.actions) ? w.actions.slice(0, 2000) : []).entries()) {
    const c = a && typeof a === "object" && !Array.isArray(a) ? commandNamed(a.do) : null; actions.push({ index: i, do: a?.do ?? null, changes: c ? c.changes !== false : false, slow: !!c?.slow });
    if (!c) { errors.push({ action: i, do: a?.do ?? null, path: "do", message: typeof a?.do === "string" ? `unknown command "${a.do}" (commands: ${COMMANDS.map((x) => x.name).join(", ")})` : "every action needs \"do\": the command's name" }); continue; }
    const { do: _do, note: _note, ...fields } = a; const found = []; if (a.note != null && typeof a.note !== "string") found.push({ path: "note", message: "must be text" }); check(fields, c.schema, "", found); if (!found.length) found.push(...extra(a));
    for (const f of found) errors.push({ action: i, do: a.do, ...f });
  }
  return { ok: !errors.length, name: typeof w.name === "string" ? w.name : null, continue_on_error: w.continue_on_error === true, actions, errors, workflow: errors.length ? null : { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: typeof w.name === "string" ? w.name : null, continue_on_error: w.continue_on_error === true, actions: w.actions } };
}

/** The catalogue an assistant reads first: format, commands with schemas, an example, what is not there yet. */
export function catalogue() {
  return { format: COMMAND_FORMAT, version: COMMAND_VERSION, file: { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: "optional title", continue_on_error: "optional, default false: stop at the first action that fails", actions: "[{ do: <command>, ...fields, note: optional text }]" },
    commands: COMMANDS.map(({ name, description, schema, changes, slow }) => ({ name, description, changes: changes !== false, slow: !!slow, schema })), capabilities: CAPABILITIES, example: EXAMPLE };
}

/** A video as a command file with one video.add: the saved camera path (Save path in the Video workspace). */
export function pathFile(walk, times) {
  const keys = walk.keys.map((k, i) => ({ position: k.position.map(Number), target: k.target.map(Number), fov: Number(k.fov) || 50, ...(i ? { seconds: Math.max(0.1, Number((times[i] - times[i - 1]).toFixed(3))) } : {}), ...(k.cut && i ? { cut: true } : {}) }));
  return { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: `Camera path: ${walk.name}`, actions: [{ do: "video.add", name: walk.name, keys }] };
}
/** The stops of a video.add as the studio keeps them ({ position, target, fov, d }). */
export const keysFromCommand = (a) => a.keys.map((k, i) => ({ position: [...k.position], target: [...k.target], fov: k.fov || 50, d: i ? k.seconds ?? a.seconds ?? 4 : 0, ...(k.cut && i ? { cut: true } : {}) }));

/** What video.check reports for a list of stops ({ position, target, d }) and the model's box. */
export function checkPath(keys, { fps = 30, bounds = null, section = null } = {}) {
  let t = 0, fastest = 0; const warnings = [], grow = bounds ? Math.max(...bounds.max.map((v, i) => v - bounds.min[i])) : 0;
  keys.forEach((k, i) => { if (i) { const d = Number(k.d) || 0; t += d; if (!k.cut && d > 0) fastest = Math.max(fastest, Math.hypot(...k.position.map((v, n) => v - keys[i - 1].position[n])) / d); }
    if (bounds) { if (k.position.some((v, n) => v < bounds.min[n] - 2 * grow || v > bounds.max[n] + 2 * grow)) warnings.push(`stop ${i + 1} is far outside the model`); if (k.position[2] < bounds.min[2] - 0.5) warnings.push(`stop ${i + 1} is below the model's lowest point`); }
    if (section && k.position.some((v, n) => v < section.min[n] || v > section.max[n])) warnings.push(`stop ${i + 1} is outside the section box`); });
  return { stops: keys.length, seconds: Number(t.toFixed(3)), fps, frames: Math.max(2, Math.round(t * fps) + 1), fastest_m_per_s: Number(fastest.toFixed(2)), warnings };
}

export const EXAMPLE = { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: "Example: materials, light and a short video",
  actions: [
    { do: "material.set", select: { category: "Walls" }, material: "concrete", note: "every element whose category contains Walls" },
    { do: "light.set", preset: "Golden hour" },
    { do: "video.add", name: "Approach", keys: [{ position: [-60, -80, 25], target: [0, 0, 5] }, { position: [-20, -30, 8], target: [0, 0, 4], seconds: 10 }, { position: [-6, -10, 1.7], target: [0, 0, 1.7], seconds: 10 }] },
    { do: "video.check", name: "Approach", fps: 30 },
    { do: "render.video", video: "Approach", width: 1920, height: 1080, fps: 30, quality: "high" },
  ] };

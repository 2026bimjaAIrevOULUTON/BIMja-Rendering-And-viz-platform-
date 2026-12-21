// The rendering studio's commands: every one a plain JSON object, so a chat assistant (or a person) can write a file of
// them and the studio imports it, checks it, shows what it would do and runs it. The same commands go through MCP
// (src/studio-commands.js). Plain data and checks only, no three.js and no page: also used by Node and by the tests.
// A command file:
//   { "format": "bimja-studio-commands", "version": 1, "name": "Entrance film",
//     "actions": [ { "do": "light.set", "preset": "Golden hour" }, { "do": "video.add", "name": "Approach", "keys": [...] } ] }
// Positions are metres in the model's own frame, z up (the frame of the Navisworks export). MIT licence, see LICENSE.

export const COMMAND_FORMAT = "bimja-studio-commands", RECEIPT_FORMAT = "bimja-studio-receipt", CONTEXT_FORMAT = "bimja-studio-context", COMMAND_VERSION = 1;
export const SELECT_FIELDS = ["id", "tree", "name", "category", "class", "layer", "material", "source", "batch", "service", "discipline", "system"]; // what a select can go by (material-resolve.js, RULE_FIELDS)

const num = (description, min, max) => ({ type: "number", description, ...(min != null ? { minimum: min } : {}), ...(max != null ? { maximum: max } : {}) });
const str = (description, max = 200) => ({ type: "string", description, minLength: 1, maxLength: max });
const bool = (description) => ({ type: "boolean", description });
const point = (description) => ({ type: "array", description: `${description} [x, y, z] in metres, z up`, items: { type: "number" }, minItems: 3, maxItems: 3 });
const box = { type: "object", description: "a box in metres, z up", properties: { min: point("lowest corner"), max: point("highest corner") }, required: ["min", "max"] };
const one = { type: "object", description: "Which elements: one of id, tree (a branch of the model tree, \"A / B / C\"), name, category, class, layer, material, source, batch, service (chilled water, fire water, ...; \"unclassified\": the elements with none), discipline, system (text the value contains, case ignored; id and tree match exactly), or all: true. model limits it to one open model.",
  properties: { ...Object.fromEntries(SELECT_FIELDS.map((f) => [f, str(f === "tree" ? "tree branch and everything under it" : f === "id" ? "element id, exact" : `${f} contains this text`, 600)])), all: bool("every element"), model: str("the model's name as scene.context lists it", 300) } };
const select = { description: "one select object, or a list of them (their elements together)", anyOf: [one, { type: "array", items: one, minItems: 1, maxItems: 500 }] };
const key = { type: "object", description: "a stop of the camera", properties: { position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees (default 50)", 5, 120), seconds: num("seconds from the stop before (default: the video's seconds)", 0.1, 600), cut: bool("jump here instead of moving") }, required: ["position", "target"] };
const size = { width: num("pixels (default 1920)", 16, 16384), height: num("pixels (default 1080)", 16, 16384) };
const clipRef = { description: "the clip: its name, or its place on the timeline counted from 1", anyOf: [str("clip name", 80), num("place on the timeline, from 1", 1, 2000)] };
const view = { type: "object", description: "a view", properties: { position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees (default 50)", 5, 120) }, required: ["position", "target"] };
const cmd = (name, description, properties = {}, required = [], extra = {}) => ({ name, description, schema: { type: "object", properties, required }, ...extra });

/** Every command: { name, description, schema (JSON Schema of its fields besides "do"), changes (false: only reads), slow (true: renders) }. */
export const COMMANDS = [
  cmd("scene.context", "What is open: models, views, videos, timeline clips, materials in use, light, display style, section box. tree_depth adds the model tree's branches down to that depth with element counts.", { tree_depth: num("0 to 6 (default 0: no tree)", 0, 6) }, [], { changes: false }),
  cmd("scene.diagnostics", "Measured figures of the studio as it runs: geometry held in detail against the budget, parts loading or failed, draw calls, frame time, memory where the browser tells it, every video with its length in metres and seconds (and for a drawn walk what was drawn against what steadying made), timeline clips against their videos.", {}, [], { changes: false }),
  cmd("scene.inventory", "Count the open models' elements by engineering service, discipline, system, category, class, layer, source file, material or model, with how many have a material rule, the rules that overlap, and what could not be classified. Services are read from names, layers, tree branches and source files (and say from where), not guessed.", { by: { type: "string", enum: ["service", "discipline", "system", "category", "class", "layer", "source", "material", "model"], description: "what to count by (default service)" }, model: str("only this open model", 300), top: num("how many groups to list (default 60)", 1, 500) }, [], { changes: false }),
  cmd("scene.find", "Search the elements' property sets (the ones Navisworks shows, when the export carried them): elements whose property name and value contain the texts, the values found with counts, and a sample.", { property: str("the property's or the set's name contains this", 200), value: str("the value contains this", 300), model: str("only this open model", 300), limit: num("how many found elements to list (default 40)", 1, 500), select: bool("true: select what was found in the view") }, [], { changes: false }),
  cmd("message", "Show a short note on the studio's status line.", { text: str("the note", 500) }, ["text"], { changes: false }),
  cmd("models.open", "Open .bimja files from the Library on this PC (the projects folder and the Navisworks export folder), by file name.", { files: { type: "array", items: str("file name, for example site.bimja", 300), minItems: 1, maxItems: 100 }, replace: bool("true: close what is open first (default false: add)") }, ["files"]),
  cmd("models.remove", "Take one open model out of the scene. Materials, light, views and videos stay.", { model: str("the model's name", 300) }, ["model"]),
  cmd("project.open", "Open a project: by name (saved in the projects folder on this PC) or by path (one .bimjaapp file, with its models inside). Models, materials, light, views, videos, timeline.", { name: str("project name", 80), path: str("full path of a .bimjaapp file", 1000) }),
  cmd("project.save", "Save the project. path: the whole project as one .bimjaapp file anywhere on this PC, every open model inside (the receipt gives the file written, its revision and size). name: in the projects folder on this PC (it points at the exported model files). Neither: where it was saved or opened last.", { name: str("project name: letters, digits, spaces, . ( ) - _", 80), path: str("full path of the .bimjaapp file to write, for example C:\\Projects\\Campus.bimjaapp", 1000), overwrite: bool("true: replace a file at that path that is another project (default false: refused)"), embedded_only: bool("true: refuse when a model cannot be put inside the file (default false: saved, and reported)"), media: { type: "array", description: "rendered pictures and films to put inside the file: their file paths as render receipts give them, or paths under the renders folder. What the file holds already stays in it.", items: str("a rendered file", 1000), maxItems: 200 }, keep_media: bool("false: leave out the pictures and films the file holds now (default true: they stay)") }),
  cmd("project.inspect", "What a .bimjaapp file holds, without opening it: name, revision, models with sizes and checksums, counts of views, videos and material rules.", { path: str("full path (default: the project file that is open)", 1000) }, [], { changes: false }),
  cmd("project.validate", "Check a .bimjaapp file: its directory, the manifest and (deep) every checksum.", { path: str("full path (default: the project file that is open)", 1000), deep: bool("false: skip reading every byte (default true)") }, [], { changes: false }),
  cmd("project.recover", "Save what is whole in a damaged or cut-off .bimjaapp file as a new file beside it; says which models were lost.", { path: str("full path of the damaged file", 1000) }, ["path"]),
  cmd("project.list", "Projects in the projects folder on this PC, and the project files used lately (path, revision, size, still there or not).", {}, [], { changes: false }),
  cmd("project.dependencies", "Where each open model comes from, and whether it can go into a project file.", {}, [], { changes: false }),
  cmd("project.location", "Where this project is saved (path, revision, size). With path: the file the next project.save writes to; nothing is written or moved.", { path: str("full path of a .bimjaapp file", 1000) }),
  cmd("camera.set", "Put the camera somewhere.", { position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees", 5, 120) }, ["position", "target"]),
  cmd("camera.frame", "Look at the whole model, or at the elements of a select.", { select }),
  cmd("camera.mode", "How the person navigates.", { mode: { type: "string", enum: ["orbit", "fly", "walk"] } }, ["mode"]),
  cmd("view.save", "Save a view under a name: the camera given, or the one on screen. A view of the same name is replaced.", { name: str("view name", 80), position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees", 5, 120) }, ["name"]),
  cmd("view.go", "Go to a saved view or a Navisworks viewpoint, by name.", { name: str("view name", 200) }, ["name"]),
  cmd("view.remove", "Remove a view saved in the studio.", { name: str("view name", 80) }, ["name"]),
  cmd("select", "Select elements (they turn red in the view and the tree). Without select: clear the selection.", { select }),
  cmd("visibility.set", "Hide elements, show hidden ones again, show only some, or show everything.", { select, show: { type: "string", enum: ["hide", "show", "only", "all"], description: "hide / show: the select; only: nothing but the select; all: everything again (no select needed)" } }, ["show"]),
  cmd("material.set", "Give elements a material from the library (names: scene.context, materials.library). Only how the studio draws them changes: the model file and its engineering data stay as they are. color overrides the material's colour.", { select, material: str("library material name", 120), color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: "#rrggbb" } }, ["select", "material"]),
  cmd("material.services", "Give every engineering service found in the open models its material (chilled water blue pipe, fire water red pipe, ducts and cable trays galvanised, and so on), as material rules by service placed before the person's own rules. scene.inventory shows what was read first.", { services: { type: "array", description: "only these services, by id (default: all found)", items: { type: "string", enum: ["chilled_water", "condenser_water", "elv", "fire_water", "drainage", "domestic_water", "refrigerant", "fuel", "gas", "hvac_duct", "cable_tray", "electrical", "hvac_equipment", "it_racks"] }, minItems: 1, maxItems: 14 }, materials: { type: "object", description: "another library material for a service: { \"chilled_water\": \"insulation foil\" }", additionalProperties: { type: "string" } } }),
  cmd("material.reset", "Undo material.set for a select (the same select as was used), or for everything when all is true.", { select, all: bool("remove every material change made in the studio") }),
  cmd("material.mode", "Automatic materials (the library's look for telling names) or the colours Navisworks gave.", { automatic: bool("true: automatic materials; false: Navisworks colours") }, ["automatic"]),
  cmd("light.set", "Sun, sky and ground.", { preset: { type: "string", enum: ["Clear day", "Soft morning", "Golden hour", "Overcast", "Dusk", "Studio soft"] }, hour: num("time of day", 4, 21), day: num("day of the year", 1, 365), latitude: num("site latitude in degrees", -66, 66), north: num("angle of north in degrees", -360, 360), exposure: num("brightness", 0.2, 3), sun: num("sun strength, 1 is normal", 0, 3), fill: num("fill light, 1 is normal", 0, 3), haze: num("sky haze", 1, 20), glow: bool("glow on bright areas"), distance_haze: bool("haze in the distance"), ground: { type: "string", enum: ["none", "grass", "paving", "asphalt", "concrete"] } }),
  cmd("display.set", "The display style of the view and of what is rendered.", { style: { type: "string", enum: ["realistic", "white", "hidden", "illustration", "xray"] }, outlines: bool("drawn outlines on or off (where the style allows)") }),
  cmd("section.set", "Switch a section box on: a box given, or one around the elements of a select (margin in metres around them).", { box, select, margin: num("metres around the select (default 0.3)", 0, 50) }),
  cmd("section.clear", "Switch the section box off."),
  cmd("video.add", "Make a video (a camera path): a list of stops the camera travels through, or the names of saved views. A video of the same name is replaced. This is also the format of a saved camera path.", { name: str("video name", 80), keys: { type: "array", items: key, minItems: 2, maxItems: 2000 }, views: { type: "array", items: str("view name"), minItems: 2, maxItems: 500 }, seconds: num("seconds between stops where a stop gives none (default 4)", 0.1, 600), duration: num("film length: the whole video in this many seconds, whatever the stops' own times add up to (each move keeps its share)", 1, 7200) }, ["name"]),
  cmd("video.set", "Change a video as a whole: duration fits the same camera path into that many seconds (a film length instead of a walking speed), reverse runs it backwards, rename gives it a new name.", { name: str("video name", 80), duration: num("seconds for the whole video", 1, 7200), reverse: bool("run the path backwards"), rename: str("new name", 80) }, ["name"]),
  cmd("video.edit", "Edit one stop of a video (stops count from 1). One of: set (change the stop's position, target, fov, seconds from the stop before, cut), insert (a new stop after it: a key, or true for halfway along the move to the next stop), hold (seconds: the camera stays here that long), remove (true), to (its new place in the order).", { name: str("video name", 80), stop: num("which stop, from 1", 1, 5000), set: { type: "object", description: "fields to change", properties: { position: point("camera position"), target: point("the point it looks at"), fov: num("lens angle in degrees", 5, 120), seconds: num("seconds from the stop before", 0.05, 3600), cut: bool("jump here instead of moving") } }, insert: { description: "true: halfway to the next stop; or the new stop", anyOf: [{ type: "boolean" }, key] }, hold: num("seconds the camera stays at this stop", 0.1, 600), remove: bool("take the stop out"), to: num("new place in the order, from 1", 1, 5000) }, ["name", "stop"]),
  cmd("video.move", "Make a ready-made camera move as a video. kind: orbit (around the target, amount in degrees, default 360), dolly (towards the target, metres), truck (sideways to the right, metres), crane (up, metres), pan (turn right, degrees), tilt (look up, degrees), static (hold). A negative amount goes the other way. It starts at start, at a saved view, or at the view on screen; with select the camera first looks at those elements.", { name: str("video name", 80), kind: { type: "string", enum: ["orbit", "dolly", "truck", "crane", "pan", "tilt", "static"] }, amount: num("degrees or metres (default: a usual amount for the move)", -3600, 3600), seconds: num("how long the move takes (default 8)", 0.5, 3600), start: view, view: str("a saved view to start from", 200), select }, ["name", "kind"]),
  cmd("video.copy", "Copy a video under a new name.", { name: str("video name", 80), as: str("name of the copy (default: the name with a number)", 80) }, ["name"]),
  cmd("video.check", "Check a video before rendering: length, frames at a frame rate, fastest move, stops outside the model or below its ground, stops inside the section box.", { name: str("video name", 80), fps: num("frames a second (default 30)", 1, 120), keys: bool("also return the video as a camera path file, under path_file (the format of Save path)") }, ["name"], { changes: false }),
  cmd("video.remove", "Remove a video.", { name: str("video name", 80) }, ["name"]),
  cmd("timeline.add", "Put a video on the timeline as a clip, with the section box and display style that are on.", { video: str("video name", 80), name: str("clip name (default: the video's)", 80), in: { type: "string", enum: ["cut", "fade"], description: "how the clip starts (default cut)" }, fade: num("seconds of the fade", 0.1, 10), linked: bool("true: the clip follows its video when the video changes; false (default): it keeps the path it was added with and is marked when the video changes") }, ["video"]),
  cmd("timeline.update", "Bring clips up to date with the videos they were made from. Without clip: every clip whose video changed since.", { clip: str("clip name (default: all that fell behind)", 80) }),
  cmd("timeline.trim", "Keep only the part of a clip between from and to (seconds of the clip as it is now).", { clip: clipRef, from: num("seconds from the clip's start (default 0)", 0, 36000), to: num("seconds from the clip's start (default: its end)", 0, 36000) }, ["clip"]),
  cmd("timeline.split", "Cut a clip in two at a time; the second part starts with a cut.", { clip: clipRef, at: num("seconds from the clip's start", 0.05, 36000) }, ["clip", "at"]),
  cmd("timeline.copy", "The same clip again, right after it.", { clip: clipRef }, ["clip"]),
  cmd("timeline.move", "Put a clip at another place in the order.", { clip: clipRef, to: num("its new place, from 1", 1, 2000) }, ["clip", "to"]),
  cmd("timeline.remove", "Take one clip off the timeline.", { clip: clipRef }, ["clip"]),
  cmd("timeline.clear", "Take every clip off the timeline."),
  cmd("render.photo", "Render an image and save it on this PC (renders folder).", { view: str("a saved view to render (default: the view on screen)"), ...size, format: { type: "string", enum: ["jpg", "png"] }, samples: num("passes per image, more is cleaner (default 8)", 1, 64), name: str("file name without extension", 60) }, [], { slow: true }),
  cmd("render.video", "Render a video to an MP4 (H.264) and save it on this PC.", { video: str("video name", 80), ...size, fps: num("frames a second (default 30)", 1, 120), quality: { type: "string", enum: ["standard", "high", "best"] }, name: str("file name without extension", 60) }, ["video"], { slow: true }),
  cmd("site.set", "Where the site is on the Earth, for the site intro. Kept with the project on this PC; nothing is looked up or sent.", { latitude: num("degrees, north is positive", -90, 90), longitude: num("degrees, east is positive", -180, 180), north: num("angle of north in degrees, as for light.set (default 0)", -360, 360), at: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "[x, y] of the model point that sits there (default: the middle of the model)" } }, ["latitude", "longitude"]),
  cmd("site.align", "Work out where the model sits on the Earth from coordinates, and set the site from it. Either survey points known in the model and on the map (two or more also give north; what is left over at each point is reported, so a wrong point or wrong units show), or model_crs when the model itself is drawn in map coordinates (shared coordinates in UTM). Built in: UTM on WGS 84 (EPSG:326xx, 327xx, or \"UTM 43N\"), EPSG:4326, EPSG:3857; for any other system give the points' latitude and longitude. Nothing is looked up or sent. The model is never moved or scaled.",
    { points: { type: "array", minItems: 1, maxItems: 500, description: "survey points", items: { type: "object", properties: { name: str("the point's name", 80), model: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 3, description: "[x, y] in the model, metres" }, easting: { type: "number" }, northing: { type: "number" }, latitude: num("degrees", -90, 90), longitude: num("degrees", -180, 180) }, required: ["model"] } },
      crs: str("the system of easting and northing, for example EPSG:32643 or UTM 43N", 120), model_crs: str("instead of points: the system the model's own x and y are in", 120), offset: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "with model_crs: [dx, dy] added to model x, y to get eastings and northings, when the export moved the model" }, north: num("with one point: the angle of north (default 0)", -360, 360) }),
  cmd("site.context", "The site's surroundings, the map on the ground and the live globe. surroundings: buildings, roads, water and green from OpenStreetMap as plain massing around the model (kept on this PC after the first request). map: a streets map (OpenStreetMap) or satellite pictures (the tile address the person typed in the studio; it is never given in a command file). globe: the real Earth under the model, streamed while the person looks (fly up to see the site in its district and on the planet): streets or imagery put those map pictures on it, also in rendered pictures and films; nasa needs no key: NASA's daily satellite picture of the Earth (the latest full day, clouds included, about 250 m a pixel) from afar and the streets map near the site; google is Google's Photorealistic 3D Tiles with the key the person typed in the studio, for looking only (rendered pictures and films leave them out, by Google's terms). Needs the site (site.set or site.align). Running it asks the map service for the area around the site, which tells that service where the site is: say so to the person before running it. Credits are shown in the view and in rendered pictures and films.",
    { surroundings: bool("true: get and show the surroundings; false: take them out"), radius_m: num("how far around the model, in metres (default 500)", 50, 3000), map: { type: "string", enum: ["none", "streets", "imagery"], description: "the map on the ground" }, globe: { type: "string", enum: ["off", "streets", "nasa", "imagery", "google"], description: "the live globe under the model" }, lift_m: num("with globe: the model this many metres above the globe's ground (default 0)", -9000, 9000), refresh: bool("ask OpenStreetMap again instead of using this PC's copy") }),
  cmd("timeline.intro", "Put the site intro at the start of the timeline: the camera comes from the whole Earth down to a view of the model, with the Earth drawn behind it. It ends at a saved view, or at the view on screen. Needs site.set first. A second intro replaces the first.", { view: str("the saved view it arrives at (default: the view on screen)", 200), seconds: num("how long it takes (default 12)", 2, 600), from_km: num("how far away it starts (default 20000: the whole Earth)", 100, 400000), name: str("clip name (default Site intro)", 80) }),
  cmd("playback.start", "Play a video, or the whole timeline, in the view (nothing is rendered). Without video and timeline: the video chosen in the Video workspace.", { video: str("video name", 80), timeline: bool("true: play the timeline instead of a video"), from: num("start at this many seconds (default 0)", 0, 36000), speed: num("times the normal pace (default 1)", 0.1, 16), paused: bool("true: show that moment and hold") }),
  cmd("playback.pause", "Hold what is playing where it is. The person can look around; resume goes on from the same moment."),
  cmd("playback.resume", "Go on playing after a pause."),
  cmd("playback.seek", "Move what is playing (or paused) to a time.", { seconds: num("seconds from the start", 0, 36000) }, ["seconds"]),
  cmd("playback.speed", "Play faster or slower.", { speed: num("times the normal pace", 0.1, 16) }, ["speed"]),
  cmd("playback.stop", "Stop playing. A timeline that played puts the section box and the display style back."),
  cmd("playback.status", "What is playing: video or timeline, the moment it is at, its length, paused or not, the speed."),
  cmd("render.film", "Render the whole timeline to one MP4 and save it on this PC.", { ...size, fps: num("frames a second (default 30)", 1, 120), quality: { type: "string", enum: ["standard", "high", "best"] }, name: str("file name without extension", 60) }, [], { slow: true }),
];
const BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));
export const commandNamed = (name) => BY_NAME.get(name) || null;

/** What the studio can and cannot do through commands, for an assistant that plans a production. */
export const CAPABILITIES = {
  supported: ["several models in one scene", "model tree and selects by id, tree branch, name, category, class, layer, material, source file", "visibility", "library materials and colours as studio overrides (the model file is never changed)", "saved views and Navisworks viewpoints", "camera paths (videos) with timed stops and cuts", "section box", "timeline of clips with cuts and fades", "display styles", "sun, sky and ground", "JPG and PNG images", "MP4 (H.264) videos and films", "projects saved on this PC", "receipts for every run"],
  not_yet: ["terrain (the surroundings and the map lie flat at the model's ground level)", "satellite pictures on the globe from far away (the globe is drawn from a coarse outline of the land; the map shows near the site)", "Google Earth or Google Maps pictures in renders (their terms do not allow it)", "coordinate systems other than UTM on WGS 84, EPSG:4326 and EPSG:3857 by name (survey points with latitude and longitude work for any system)", "element properties", "weather", "collision avoidance beyond the walk drawn on a floor plan", "dragging stops in the 3D view itself (the path editor draws the path from above, the front and the side)", "a camera that follows a moving target", "annotations anchored to the model", "imported video footage, footage tracking, motion graphics", "audio, music and narration", "more than one video track"],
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
  if (a.do === "video.edit" && ["set", "insert", "hold", "remove", "to"].filter((k) => a[k] != null && a[k] !== false).length !== 1) out.push({ path: "set", message: "give one of set, insert, hold, remove: true or to" });
  if (a.do === "playback.start" && a.video != null && a.timeline) out.push({ path: "video", message: "give video or timeline: true, not both" });
  if (a.do === "video.move") { sel(false); if ([a.start, a.view].filter((x) => x != null).length > 1) out.push({ path: "start", message: "give start or view, not both" }); }
  if (a.do === "timeline.trim" && a.from == null && a.to == null) out.push({ path: "from", message: "give from, to or both" });
  if (a.do === "video.set" && a.duration == null && a.reverse !== true && a.rename == null) out.push({ path: "duration", message: "give duration, reverse: true or rename" });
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
  if (w && typeof w === "object" && typeof w.command === "string" && w.actions == null) w = { format: COMMAND_FORMAT, version: COMMAND_VERSION, actions: [w] }; /* one command in the handover's envelope */
  if (!w || typeof w !== "object") return { ok: false, name: null, actions: [], workflow: null, errors: [{ action: null, path: "", message: "a command file is a JSON object" }] };
  if (Array.isArray(w.actions)) w = { ...w, actions: w.actions.map(plainAction) };
  if (w.format !== COMMAND_FORMAT) errors.push({ action: null, path: "format", message: `must be "${COMMAND_FORMAT}"` });
  if (w.version != null && !(Number.isInteger(w.version) && w.version >= 1 && w.version <= COMMAND_VERSION)) errors.push({ action: null, path: "version", message: `this studio reads version ${COMMAND_VERSION}` });
  if (w.name != null && (typeof w.name !== "string" || w.name.length > 120)) errors.push({ action: null, path: "name", message: "must be text of 120 characters or fewer" });
  if (!Array.isArray(w.actions) || !w.actions.length) errors.push({ action: null, path: "actions", message: "must be a list with one action or more" }); else if (w.actions.length > 2000) errors.push({ action: null, path: "actions", message: "takes 2,000 actions at most" });
  const actions = [];
  for (const [i, a] of (Array.isArray(w.actions) ? w.actions.slice(0, 2000) : []).entries()) {
    const c = a && typeof a === "object" && !Array.isArray(a) ? commandNamed(a.do) : null; const other = !c && typeof a?.do === "string" ? OTHER_NAMES.get(a.do) : null;
    if (other && !other.do) { actions.push({ index: i, do: a.do, changes: false, slow: false }); errors.push({ action: i, do: a.do, path: "do", message: `"${a.do}" is not available in this studio: ${other.note}` }); continue; }
    actions.push({ index: i, do: a?.do ?? null, changes: c ? c.changes !== false : false, slow: !!c?.slow });
    if (!c) { errors.push({ action: i, do: a?.do ?? null, path: "do", message: typeof a?.do === "string" ? `unknown command "${a.do}" (commands: ${COMMANDS.map((x) => x.name).join(", ")})` : "every action needs \"do\": the command's name" }); continue; }
    const { do: _do, note: _note, ...fields } = a; const found = []; if (a.note != null && typeof a.note !== "string") found.push({ path: "note", message: "must be text" }); check(fields, c.schema, "", found); if (!found.length) found.push(...extra(a));
    for (const f of found) errors.push({ action: i, do: a.do, ...f });
  }
  return { ok: !errors.length, name: typeof w.name === "string" ? w.name : null, continue_on_error: w.continue_on_error === true, actions, errors, workflow: errors.length ? null : { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: typeof w.name === "string" ? w.name : null, continue_on_error: w.continue_on_error === true, actions: w.actions } };
}

/**
 * Other names for the commands: the catalogue of the Creative Studio handover (app.*, model.*, camera.path.*, ...). A name
 * with `do` runs as that command (`with`: fields it sets); a name without is not there yet, and says so when a file uses it.
 */
const also = (name, to, note = "", w = null) => [name, { name, do: to, note, with: w }];
const READ = "read it from scene.context", DIAG = "read it from scene.diagnostics";
export const OTHER_NAMES = new Map([
  also("app.health", "scene.diagnostics"), also("app.state", "scene.context"), also("app.version", "scene.diagnostics"), also("app.capabilities", null, "the catalogue is GET /api/v1/capabilities, or the tool render_studio_commands"),
  also("project.open", "project.open"), also("project.save", "project.save"), also("project.save_as", "project.save"), also("project.export", "project.save", "", { embedded_only: true }), also("project.import", "project.open"), also("project.location.get", "project.location"), also("project.location.set", "project.location"), also("project.create", null, "project.save under a new name makes a project"), 
  also("model.list", "scene.context"), also("model.load", "models.open"), also("model.unload", "models.remove"), also("model.visibility", "visibility.set"), also("model.isolate", "visibility.set", "", { show: "only" }), also("model.properties", null, "element properties are not read through commands yet"),
  also("geometry.stats", "scene.diagnostics"), also("geometry.performance", "scene.diagnostics"), also("geometry.inspect", "scene.diagnostics"), also("geometry.bounds", "scene.context"),
  also("selection.find", "select"), also("selection.set", "select"), also("selection.clear", "select"), also("selection.isolate", "visibility.set", "", { show: "only" }), also("selection.properties", null, "element properties are not read through commands yet"),
  also("material.list", "scene.context"), also("material.assign", "material.set"), also("material.replace", "material.set"), also("material.rule.create", "material.set"), also("material.rule.update", "material.set"), also("material.rule.remove", "material.reset"),
  also("material.get", null, READ), also("material.edit", null, "editing a library material's look is not a command yet; material.set takes a colour"), also("material.preview", null, "run the file with dry_run: it says what each action would change"), also("material.rule.preview", null, "run the file with dry_run: it says how many elements each select picks"),
  also("environment.get", "scene.context"), also("environment.set", "light.set"), also("sun.set", "light.set"), also("sky.set", "light.set"), also("lighting.set", "light.set"), also("exposure.set", "light.set"), also("weather.set", null, "weather is not there yet"),
  also("camera.get", "scene.context"), also("camera.target.set", "camera.set"), also("camera.view.save", "view.save"), also("camera.view.load", "view.go"), also("camera.orbit", "video.move", "", { kind: "orbit" }),
  also("camera.path.list", "scene.context"), also("camera.path.create", "video.add"), also("camera.path.import", "video.add"), also("camera.path.get", "video.check", "", { keys: true }), also("camera.path.export", "video.check", "", { keys: true }), also("camera.path.validate", "video.check"), also("camera.path.edit", "video.edit"), also("camera.path.reverse", "video.set", "", { reverse: true }), also("camera.path.duplicate", "video.copy"), also("camera.path.delete", "video.remove"), also("camera.path.preview", "playback.start"),
  also("playback.speed.set", "playback.speed"),
  also("section.create", "section.set"), also("section.fit", "section.set"), also("section.update", "section.set"), also("section.disable", "section.clear"),
  also("timeline.get", "scene.context"), also("timeline.create", "timeline.clear"), also("timeline.export", "render.film"), also("timeline.reorder", "timeline.move"), also("timeline.preview", "playback.start", "", { timeline: true }),
  also("render.image", "render.photo"), also("render.status", null, "ask for the receipt of the run: GET /api/v1/jobs/<id>, or render_studio_receipt"), also("render.cancel", null, "POST /api/v1/jobs/<id>/cancel, or render_studio_cancel"), also("render.outputs", null, "the receipt of a run lists its outputs"),
  also("geolocation.set", "site.set"), also("geolocation.get", "scene.context"), also("geolocation.preview", "timeline.intro"), also("geolocation.transform", "site.align"),
  ...["performance", "camera", "geometry", "errors", "scene"].map((n) => also(`diagnostics.${n}`, "scene.diagnostics")),
  ...["get", "export", "list"].map((n) => also(`evidence.${n}`, null, "receipts: GET /api/v1/receipts/<id>, or render_studio_receipt")),
]);
/** One action in the studio's own words: the handover's envelope ({ command, parameters, requestId }) and its other names and field names are translated. */
function plainAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return a; let x = a;
  if (typeof x.command === "string" && x.do == null) { const { command, parameters, requestId, schemaVersion: _s, ...rest } = x; x = { do: command, ...rest, ...(parameters && typeof parameters === "object" ? parameters : {}), ...(requestId != null && rest.note == null ? { note: `request ${String(requestId).slice(0, 80)}` } : {}) }; }
  const other = typeof x.do === "string" && !commandNamed(x.do) ? OTHER_NAMES.get(x.do) : null; if (!other?.do) return x; const from = x.do; x = { ...x, ...(other.with || {}), do: other.do };
  if (other.do === "video.add" || other.do === "video.set") { // a camera path in the handover's fields
    const { waypoints, durationSeconds, mode: _m, coordinateSystem: _c, units: _u, upAxis: _a, eyeHeightMetres: _e, interpolation: _i, collisionAvoidance: _v, preview: _p, ...rest } = x; x = rest; if (durationSeconds != null && x.duration == null) x.duration = durationSeconds;
    if (Array.isArray(waypoints) && x.keys == null) { const timed = waypoints.every((p) => typeof p?.timeSeconds === "number"); x.keys = waypoints.map((p, i) => { const { lookAt, timeSeconds, fieldOfView, ...k } = p || {}; return { ...k, ...(lookAt && k.target == null ? { target: lookAt } : {}), ...(fieldOfView != null && k.fov == null ? { fov: fieldOfView } : {}), ...(timed && i && k.seconds == null ? { seconds: Math.max(0.1, timeSeconds - waypoints[i - 1].timeSeconds) } : {}) }; }); if (timed && durationSeconds === waypoints.at(-1)?.timeSeconds) delete x.duration; } }
  if (from === "selection.clear") delete x.select;
  return x;
}

/** The catalogue an assistant reads first: format, commands with schemas, an example, what is not there yet. */
export function catalogue() {
  return { format: COMMAND_FORMAT, version: COMMAND_VERSION, file: { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: "optional title", continue_on_error: "optional, default false: stop at the first action that fails", actions: "[{ do: <command>, ...fields, note: optional text }]" },
    commands: COMMANDS.map(({ name, description, schema, changes, slow }) => ({ name, description, changes: changes !== false, slow: !!slow, schema })), capabilities: CAPABILITIES, example: EXAMPLE,
    other_names: { about: "Names from the Creative Studio handover. implemented: runs as the command under \"use\" (same fields; a camera path may give waypoints with position, lookAt, timeSeconds and durationSeconds). unavailable: a file that uses it is refused with this note.", envelope: "{ schemaVersion, requestId, command, parameters } is read as one action", names: [...OTHER_NAMES.values()].map((o) => (o.do ? { name: o.name, status: "implemented", use: o.do, ...(o.with ? { sets: o.with } : {}) } : { name: o.name, status: "unavailable", note: o.note })) } };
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

# Studio commands (JSON)

Every feature of the rendering studio (`render.html`) that an assistant needs has a command, and every command is a
plain JSON object. A chat assistant (the BIMja Creative Studio plugin, or any chat) writes a **command file**; the studio
imports it, checks it, shows what each action will do, runs it and gives back a **receipt**. The same commands go through
MCP, so an assistant connected to this PC needs no browser automation. Everything runs on this PC.

```
 assistant (chat)                         studio server on this PC                 studio page (render.html)
 writes a command file  ── file ────────► Import JSON file / paste  ─────────────► check, preview, Run, receipt
 or calls MCP tools     ── MCP ─────────► render_studio_run  ── event stream ────► runs it, answers with the receipt
```

## The command file

```json
{
 "format": "bimja-studio-commands",
 "version": 1,
 "name": "Example: materials, light and a short video",
 "actions": [
  {
   "do": "material.set",
   "select": {
    "category": "Walls"
   },
   "material": "concrete",
   "note": "every element whose category contains Walls"
  },
  {
   "do": "light.set",
   "preset": "Golden hour"
  },
  {
   "do": "video.add",
   "name": "Approach",
   "keys": [
    {
     "position": [
      -60,
      -80,
      25
     ],
     "target": [
      0,
      0,
      5
     ]
    },
    {
     "position": [
      -20,
      -30,
      8
     ],
     "target": [
      0,
      0,
      4
     ],
     "seconds": 10
    },
    {
     "position": [
      -6,
      -10,
      1.7
     ],
     "target": [
      0,
      0,
      1.7
     ],
     "seconds": 10
    }
   ]
  },
  {
   "do": "video.check",
   "name": "Approach",
   "fps": 30
  },
  {
   "do": "render.video",
   "video": "Approach",
   "width": 1920,
   "height": 1080,
   "fps": 30,
   "quality": "high"
  }
 ]
}
```

- `format` is `bimja-studio-commands`, `version` is 1. A bare list of actions, or one action, is accepted too.
- Each action has `do` (the command) and that command's fields; `note` is free text that is shown with the action.
- Actions run in order. The run stops at the first action that fails, unless the file says `"continue_on_error": true`.
- Positions are metres, z up, as the studio shows the models (`scene.context` gives the bounds, the views and the camera).
- Material changes are how the studio draws the model. The model file and its engineering data are never changed, and
  `material.reset` takes a change back.

### Selects

Commands that act on elements take a `select`: one of `id` and `tree` (exact), or `name`, `category`, `class`,
`layer`, `material`, `source`, `batch` (text the value contains, case ignored), or `"all": true`. `model` limits it
to one open model. A list of selects means their elements together.

```json
{ "do": "material.set", "select": [{ "category": "Walls", "model": "Office" }, { "tree": "Site.nwc / Level 1 / Columns" }], "material": "concrete" }
```

A select that picks nothing is an error. A select without `model` that picks elements in several open models still runs,
and the receipt carries a warning that names the models, so that an ambiguous target is seen.

## The commands

| Command | What it does | Fields |
|---|---|---|
| `scene.context` | What is open: models, views, videos, timeline clips, materials in use, light, display style, section box. tree_depth adds the model tree's branches down to that depth with element counts. | `tree_depth` |
| `scene.diagnostics` | Measured figures of the studio as it runs: geometry held in detail against the budget, parts loading or failed, draw calls, frame time, memory where the browser tells it, every video with its length in metres and seconds (and for a drawn walk what was drawn against what steadying made), timeline clips against their videos. | none |
| `message` | Show a short note on the studio's status line. | `text` (needed) |
| `models.open` | Open .bimja files from the Library on this PC (the projects folder and the Navisworks export folder), by file name. | `files` (needed), `replace` |
| `models.remove` | Take one open model out of the scene. Materials, light, views and videos stay. | `model` (needed) |
| `project.open` | Open a project saved on this PC (models, materials, light, views, videos, timeline). | `name` (needed) |
| `project.save` | Save everything set in the studio as a project on this PC. | `name` (needed) |
| `camera.set` | Put the camera somewhere. | `position` (needed), `target` (needed), `fov` |
| `camera.frame` | Look at the whole model, or at the elements of a select. | `select` |
| `camera.mode` | How the person navigates. | `mode` (needed) |
| `view.save` | Save a view under a name: the camera given, or the one on screen. A view of the same name is replaced. | `name` (needed), `position`, `target`, `fov` |
| `view.go` | Go to a saved view or a Navisworks viewpoint, by name. | `name` (needed) |
| `view.remove` | Remove a view saved in the studio. | `name` (needed) |
| `select` | Select elements (they turn red in the view and the tree). Without select: clear the selection. | `select` |
| `visibility.set` | Hide elements, show hidden ones again, show only some, or show everything. | `select`, `show` (needed) |
| `material.set` | Give elements a material from the library (names: scene.context, materials.library). Only how the studio draws them changes: the model file and its engineering data stay as they are. color overrides the material's colour. | `select` (needed), `material` (needed), `color` |
| `material.reset` | Undo material.set for a select (the same select as was used), or for everything when all is true. | `select`, `all` |
| `material.mode` | Automatic materials (the library's look for telling names) or the colours Navisworks gave. | `automatic` (needed) |
| `light.set` | Sun, sky and ground. | `preset`, `hour`, `day`, `latitude`, `north`, `exposure`, `sun`, `fill`, `haze`, `glow`, `distance_haze`, `ground` |
| `display.set` | The display style of the view and of what is rendered. | `style`, `outlines` |
| `section.set` | Switch a section box on: a box given, or one around the elements of a select (margin in metres around them). | `box`, `select`, `margin` |
| `section.clear` | Switch the section box off. | none |
| `video.add` | Make a video (a camera path): a list of stops the camera travels through, or the names of saved views. A video of the same name is replaced. This is also the format of a saved camera path. | `name` (needed), `keys`, `views`, `seconds`, `duration` |
| `video.set` | Change a video as a whole: duration fits the same camera path into that many seconds (a film length instead of a walking speed), reverse runs it backwards, rename gives it a new name. | `name` (needed), `duration`, `reverse`, `rename` |
| `video.edit` | Edit one stop of a video (stops count from 1). One of: set (change the stop's position, target, fov, seconds from the stop before, cut), insert (a new stop after it: a key, or true for halfway along the move to the next stop), hold (seconds: the camera stays here that long), remove (true), to (its new place in the order). | `name` (needed), `stop` (needed), `set`, `insert`, `hold`, `remove`, `to` |
| `video.move` | Make a ready-made camera move as a video. kind: orbit (around the target, amount in degrees, default 360), dolly (towards the target, metres), truck (sideways to the right, metres), crane (up, metres), pan (turn right, degrees), tilt (look up, degrees), static (hold). A negative amount goes the other way. It starts at start, at a saved view, or at the view on screen; with select the camera first looks at those elements. | `name` (needed), `kind` (needed), `amount`, `seconds`, `start`, `view`, `select` |
| `video.copy` | Copy a video under a new name. | `name` (needed), `as` |
| `video.check` | Check a video before rendering: length, frames at a frame rate, fastest move, stops outside the model or below its ground, stops inside the section box. | `name` (needed), `fps`, `keys` |
| `video.remove` | Remove a video. | `name` (needed) |
| `timeline.add` | Put a video on the timeline as a clip, with the section box and display style that are on. | `video` (needed), `name`, `in`, `fade`, `linked` |
| `timeline.update` | Bring clips up to date with the videos they were made from. Without clip: every clip whose video changed since. | `clip` |
| `timeline.trim` | Keep only the part of a clip between from and to (seconds of the clip as it is now). | `clip` (needed), `from`, `to` |
| `timeline.split` | Cut a clip in two at a time; the second part starts with a cut. | `clip` (needed), `at` (needed) |
| `timeline.copy` | The same clip again, right after it. | `clip` (needed) |
| `timeline.move` | Put a clip at another place in the order. | `clip` (needed), `to` (needed) |
| `timeline.remove` | Take one clip off the timeline. | `clip` (needed) |
| `timeline.clear` | Take every clip off the timeline. | none |
| `render.photo` | Render an image and save it on this PC (renders folder). | `view`, `width`, `height`, `format`, `samples`, `name` |
| `render.video` | Render a video to an MP4 (H.264) and save it on this PC. | `video` (needed), `width`, `height`, `fps`, `quality`, `name` |
| `site.set` | Where the site is on the Earth, for the site intro. Kept with the project on this PC; nothing is looked up or sent. | `latitude` (needed), `longitude` (needed), `north` |
| `timeline.intro` | Put the site intro at the start of the timeline: the camera comes from the whole Earth down to a view of the model, with the Earth drawn behind it. It ends at a saved view, or at the view on screen. Needs site.set first. A second intro replaces the first. | `view`, `seconds`, `from_km`, `name` |
| `playback.start` | Play a video, or the whole timeline, in the view (nothing is rendered). Without video and timeline: the video chosen in the Video workspace. | `video`, `timeline`, `from`, `speed`, `paused` |
| `playback.pause` | Hold what is playing where it is. The person can look around; resume goes on from the same moment. | none |
| `playback.resume` | Go on playing after a pause. | none |
| `playback.seek` | Move what is playing (or paused) to a time. | `seconds` (needed) |
| `playback.speed` | Play faster or slower. | `speed` (needed) |
| `playback.stop` | Stop playing. A timeline that played puts the section box and the display style back. | none |
| `playback.status` | What is playing: video or timeline, the moment it is at, its length, paused or not, the speed. | none |
| `render.film` | Render the whole timeline to one MP4 and save it on this PC. | `width`, `height`, `fps`, `quality`, `name` |

The full schemas (types, ranges, choices) are in the catalogue: the MCP tool `render_studio_commands`,
`GET /api/render-studio/commands` on the running app, or **Save command list** in the studio's Commands dialog.
The source is `studio/lib/commands.js`.

## In the studio

The **{ }** button on the toolbar opens **Commands (JSON)**:

1. **Import JSON file**, or paste the text. The list shows every action with what it will do (for example
   "concrete on 124 elements"), notes to read, and errors. Nothing has changed at this point.
2. **Run** is offered when every action can run. The studio runs the file and shows the result of each action.
3. **Save receipt** stores what ran as JSON. **Save scene context** stores what is open (models, tree branches, views,
   videos, materials) as a file to give to the assistant that writes the next command file. **Save command list** stores
   the catalogue.

### Camera paths as files

In the Video workspace, **Save path** (beside the strip) stores the chosen video's camera path as a file
(`<name>.bimja-path.json`): a command file with one `video.add`. **Load path** reads it back, in this project or in
another one. Paths are also kept with the project as before.

## Through MCP

| Tool | What it does |
|---|---|
| `render_studio_commands` | The catalogue: format, commands with schemas, what is not there yet, the app version. Needs no running studio. |
| `render_studio_check` | Checks a command file against the schemas. Needs no running studio. |
| `render_studio_context` | What the person has open, as JSON to plan from (`tree_depth` adds tree branches). |
| `render_studio_diagnostics` | Measured figures: geometry against the budget, frame time, every camera path in metres and seconds, timeline clips against their videos. |
| `render_studio_run` | Runs a command file in the open studio page and returns the receipt. `dry_run: true` changes nothing and resolves every name and select against the open models: use it first and show the person. |
| `render_studio_receipt` | The receipt of a run by id; while a render runs it says `running` with the actions done so far. |
| `render_studio_cancel` | Stops the running command file (the render under way is cancelled). |

The tools take `workflow` (the JSON) or `file` (the absolute path of a `.json` on this PC). They reach the studio that
is running on this PC (`START-RENDERING-STUDIO.cmd`, `npm start` or `studio_launch`) through its local API on
`127.0.0.1` with its token. The file goes to the studio page that was opened last; with no page open the tool says so.
Over HTTP the same is `POST /api/render-studio/commands/run` (`{ workflow, dry_run, wait_s }`), `/check`, `/cancel`
and `GET /api/render-studio/commands/receipt/<id>`.

## Camera paths in numbers

A video is a camera path. `video.check` and `scene.diagnostics` measure it instead of leaving that to the assistant:

```json
{ "name": "Walk 1", "revision": "279-1k2j3h", "kind": "walk drawn on a plan", "stops": 279, "length_m": 1562.7, "seconds": 30,
  "average_speed_m_per_s": 52.09, "units": "metres", "up": "z",
  "drawn": { "points": 14, "length_m": 1540.2 }, "added_by_steadying_m": 22.5, "floor_m": 0, "eye_height_m": 1.65,
  "timing": "film length", "asked_seconds": 30 }
```

- A walk drawn on a floor plan (Interior workspace) keeps the line the person clicked (`drawn`). The steadied line stays
  within 0.9 m of it, so steadying cannot add a detour; `added_by_steadying_m` is the difference. The plan shows both
  lines (drawn: dashed, steadied: solid) and the note under it gives both lengths.
- Timing is one of two. **Walking speed**: the walk takes as long as a person would (1.1 m/s by default, slower in
  turns), which is right for a room and far too long for a site: 1,500 m is about half an hour. **Film length**: the
  same path in the seconds asked. In the studio: Interior, Timing, Film length; or Video, Whole length, Set length.
  By command: `video.set { name, duration }`, or `duration` on `video.add`.
- Every stop has its own time (`seconds` from the stop before), its own target and lens, so a path with timed stops is
  a keyframed path. `video.set { reverse: true }` runs a path backwards, `video.copy` duplicates it. `video.edit`
  changes one stop: `{ name, stop: 2, set: { position, target, fov, seconds } }`, `insert: true` (halfway to the next
  stop) or a key, `hold: 3` (the camera stays 3 s), `remove: true`, `to: 1` (its place in the order).
- `video.move` makes a ready-made camera move as a video: `{ name, kind, amount, seconds }` with kind `orbit` (around
  the target, degrees, 360 by default), `dolly` (towards the target, metres), `truck` (to the right, metres), `crane`
  (up, metres), `pan` (turn right, degrees), `tilt` (look up, degrees) or `static`. A negative amount goes the other
  way. It starts at `start: { position, target, fov }`, at a saved `view`, or at the view on screen; with `select` the
  camera looks at those elements first, so an orbit goes around them. The result is an ordinary video: check it, edit
  its stops, put it on the timeline.
- `revision` changes when the path's road or timing changes. A timeline clip remembers the video and revision it was
  made from: `scene.context` and `scene.diagnostics` list each clip with `against_video`: `same`, `changed` or `gone`.
  A clip added with `linked: true` follows its video; otherwise it keeps the path it was added with until
  `timeline.update` (in the studio: the ⟳ on the clip).
- Clips are cut on the timeline, the video stays whole: `timeline.trim { clip, from, to }` keeps a part (seconds of the
  clip as it is now), `timeline.split { clip, at }` makes two clips (the second starts with a cut, so the film plays
  through as before), `timeline.copy`, `timeline.move { clip, to }` and `timeline.remove`. `clip` is the clip's name or
  its place counted from 1. A trimmed clip remembers its part of the video in seconds; when it is updated from a
  changed video it takes the same seconds of the new path, or the whole video where that part no longer exists. In a
  dry run, a clip edit that follows another timeline change in the same file is not checked against the timeline as it
  will be then, and its row says so.

## The site intro

The film can open in space and come down to the model, with the Earth drawn behind it.

- `site.set { latitude, longitude, north }` says where the site is (degrees; north and east positive; `north` is the
  same angle `light.set` uses). It is kept with the project on this PC. Nothing is looked up or sent: the globe is drawn
  from an outline of the land kept in the studio (Natural Earth 1:110m, public domain). `scene.context` returns `site`.
- `timeline.intro { view, seconds, from_km }` puts the intro at the start of the timeline: from `from_km` away (20,000 km:
  the whole Earth) down to a saved `view`, or the view on screen. It is an ordinary clip (`kind: "intro"`): it plays,
  is trimmed and split, fades into the next clip and renders with `render.film`. A second intro replaces the first.
- What it is not: there are no map tiles, satellite pictures or terrain, so below a few hundred kilometres the ground
  is one plain colour to the horizon. Label the film as a presentation, not a survey.

## Playing in the view

Nothing is rendered: the video or the timeline plays in the 3D view, as the Play buttons do.

- `playback.start { video }` plays a video, `{ timeline: true }` the whole timeline; without either, the video chosen in
  the Video workspace. `from` starts at a time, `speed` is times the normal pace (0.1 to 16), `paused: true` shows that
  moment and holds.
- `playback.pause`, `playback.resume`, `playback.seek { seconds }`, `playback.speed { speed }`, `playback.stop`.
  While paused the person can look around; resume goes on from the same moment. A seek past the end is an error.
- `playback.status` and every playback row return `playback`: `{ playing: "video" | "timeline", name or clip,
  at_seconds, seconds, paused, speed }`, or `null` when nothing plays. A video that reaches its end stops by itself.
- A render stops what is playing first.

## Diagnostics

`scene.diagnostics` (tool `render_studio_diagnostics`, `GET /api/v1/diagnostics`) returns measured figures only; what
the browser does not report is `null`:

- `geometry`: triangles in the models, in detail and in the overview, parts in detail, loading and failed, the budget.
  **The budget is where loading stops, not a hard ceiling**: new detail loads only while the total stays under the
  budget (the nearest part always loads), and detail already loaded is kept until the total passes 1.3 times the budget,
  so moving back and forth reloads nothing. With a 15 million budget a figure up to 19.5 million is expected.
- `view`: parts in view and how complete the picture is, milliseconds a frame, whether the camera moves, draw calls.
  While the camera moves the view skips ambient occlusion and refinement and is drawn smaller when a frame takes over
  45 ms; a photo or video render always uses the chosen quality and waits for the parts in view.
- `memory`: the page's JavaScript heap where the browser gives it. Browsers do not report GPU memory.
- `videos`: every camera path as above. `timeline`: every clip with its start, length and its video.

## The handover's routes and names

The Creative Studio handover proposes routes under `/api/v1` and its own command names. Both are served by the same
gateway as everything above (same token, same checks, same receipts):

| Route | What it does |
|---|---|
| `GET /api/v1/health` | App, version, command format, whether a studio page is open. |
| `GET /api/v1/capabilities` | The catalogue: commands with schemas, `capabilities`, and `other_names` (each handover name as `implemented` with the command it runs as, or `unavailable` with the reason). |
| `GET /api/v1/state` | The scene context of the open studio page (`?tree_depth=`). |
| `GET /api/v1/diagnostics` | The diagnostics above. |
| `POST /api/v1/commands/validate` | A dry run: nothing changes, names and selects are resolved against the open models. |
| `POST /api/v1/commands/execute` | Runs it and returns the receipt (`dry_run`, `wait_s` as fields beside the file). |
| `GET /api/v1/jobs/<id>`, `GET /api/v1/receipts/<id>` | The receipt of a run, `running` while it renders. |
| `POST /api/v1/jobs/<id>/cancel` | Stops it. |

The body of validate and execute is a command file, a list of actions, one action, or the handover's envelope
`{ "schemaVersion": "1.0", "requestId": "...", "command": "camera.path.create", "parameters": { ... } }`. A camera path
there may give `waypoints` with `position`, `lookAt` and `timeSeconds`, and `durationSeconds`.

Names that run (65): `app.health` → `scene.diagnostics`, `app.state` → `scene.context`, `app.version` → `scene.diagnostics`, `project.open` → `project.open`, `project.save` → `project.save`, `model.list` → `scene.context`, `model.load` → `models.open`, `model.unload` → `models.remove`, `model.visibility` → `visibility.set`, `model.isolate` → `visibility.set`, `geometry.stats` → `scene.diagnostics`, `geometry.performance` → `scene.diagnostics`, `geometry.inspect` → `scene.diagnostics`, `geometry.bounds` → `scene.context`, `selection.find` → `select`, `selection.set` → `select`, `selection.clear` → `select`, `selection.isolate` → `visibility.set`, `material.list` → `scene.context`, `material.assign` → `material.set`, `material.replace` → `material.set`, `material.rule.create` → `material.set`, `material.rule.update` → `material.set`, `material.rule.remove` → `material.reset`, `environment.get` → `scene.context`, `environment.set` → `light.set`, `sun.set` → `light.set`, `sky.set` → `light.set`, `lighting.set` → `light.set`, `exposure.set` → `light.set`, `camera.get` → `scene.context`, `camera.target.set` → `camera.set`, `camera.view.save` → `view.save`, `camera.view.load` → `view.go`, `camera.orbit` → `video.move`, `camera.path.list` → `scene.context`, `camera.path.create` → `video.add`, `camera.path.import` → `video.add`, `camera.path.get` → `video.check`, `camera.path.export` → `video.check`, `camera.path.validate` → `video.check`, `camera.path.edit` → `video.edit`, `camera.path.reverse` → `video.set`, `camera.path.duplicate` → `video.copy`, `camera.path.delete` → `video.remove`, `camera.path.preview` → `playback.start`, `playback.speed.set` → `playback.speed`, `section.create` → `section.set`, `section.fit` → `section.set`, `section.update` → `section.set`, `section.disable` → `section.clear`, `timeline.get` → `scene.context`, `timeline.create` → `timeline.clear`, `timeline.export` → `render.film`, `timeline.reorder` → `timeline.move`, `timeline.preview` → `playback.start`, `render.image` → `render.photo`, `geolocation.set` → `site.set`, `geolocation.get` → `scene.context`, `geolocation.preview` → `timeline.intro`, `diagnostics.performance` → `scene.diagnostics`, `diagnostics.camera` → `scene.diagnostics`, `diagnostics.geometry` → `scene.diagnostics`, `diagnostics.errors` → `scene.diagnostics`, `diagnostics.scene` → `scene.diagnostics`.

Names that are refused with their reason, because the studio does not have the feature as a command yet (19):
`app.capabilities`, `project.list`, `project.create`, `project.export`, `project.recover`, `model.properties`, `selection.properties`, `material.get`, `material.edit`, `material.preview`, `material.rule.preview`, `weather.set`, `render.status`, `render.cancel`, `render.outputs`, `geolocation.transform`, `evidence.get`, `evidence.export`, `evidence.list`.

## The receipt

```json
{ "format": "bimja-studio-receipt", "version": 1, "id": "c...", "name": "Entrance film", "dry_run": false,
  "ok": true, "status": "done", "started": "...", "finished": "...", "seconds": 19.1, "app_version": "0.1.0",
  "actions": [
    { "index": 0, "do": "material.set", "ok": true, "text": "concrete on 124 elements.", "elements": 124, "material": "concrete",
      "warnings": ["category \"Walls\" matches in 2 models (A, B): add \"model\" to pick one"], "seconds": 0.2 },
    { "index": 1, "do": "render.video", "ok": true, "frames": 901, "fps": 30, "width": 1920, "height": 1080,
      "codec": "avc1.64001f", "container": "mp4", "bytes": 48211034, "duration_s": 30.03, "file": "<renders folder>/Approach.mp4" }
  ],
  "outputs": [{ "action": 1, "file": "...", "url": "/api/render-studio/files/...", "bytes": 48211034 }], "errors": [] }
```

`status` is `done`, `failed`, `cancelled`, `invalid` (the file did not pass the checks; nothing ran) or `running`.
In a row, `seconds` is the time the action took; where an action reports the length of a video, that is `video_seconds`.
A video's row carries what was written: frames, frame rate, size, codec, bytes and length. A 30 second video at 30
frames a second has 901 frames: the first frame and 900 after it.

## What is not there yet

- map tiles, satellite pictures or terrain on the globe (it is drawn from a coarse outline of the land kept in the studio)
- a survey transform between model and map coordinates (the site is placed by latitude, longitude and north)
- element properties
- weather
- collision avoidance beyond the walk drawn on a floor plan
- dragging stops in the 3D view itself (the path editor draws the path from above, the front and the side)
- a camera that follows a moving target
- annotations anchored to the model
- imported video footage, footage tracking, motion graphics
- audio, music and narration
- more than one video track

These have no command because the studio does not have the feature yet. The catalogue lists them under
`capabilities.not_yet`, so an assistant can tell the person instead of guessing.

Tests: `node tests/studio-commands.mjs` (catalogue, checks, camera paths as files, MCP tools through the agent to a page
and back) and the command file step of `tests/studio-browser.mjs` (a real page: dry run, run with an image and an MP4,
undo, the dialog).

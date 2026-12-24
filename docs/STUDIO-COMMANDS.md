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
- `requires` (optional) lists what must be there before the file runs: `{ "models": [], "views": [], "videos": [], "pictures": [] }`. When one is missing the file is refused before anything changes. Every check also reports what a file depends on (docs/SITE-OVERLAY.md, Command files that say what they need).
- Actions run in order. The run stops at the first action that fails, unless the file says `"continue_on_error": true`.
- Positions are metres, z up, as the studio shows the models (`scene.context` gives the bounds, the views and the camera).
- Material changes are how the studio draws the model. The model file and its engineering data are never changed, and
  `material.reset` takes a change back.

Annotations (`annotation.*`: labels, pins, dimensions, areas, routes, titles, also in what is rendered) have their own
page: [ANNOTATIONS.md](ANNOTATIONS.md). `history.undo` and `history.redo` take back and bring back changes.

The city around the site (`city.build`), ArcGIS satellite pictures and command files from a GitHub link:
[CITY-BUILDER.md](CITY-BUILDER.md).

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
| `scene.inventory` | Count the open models' elements by engineering service, discipline, system, category, class, layer, source file, material or model, with how many have a material rule, the rules that overlap, and what could not be classified. Services are read from names, layers, tree branches and source files (and say from where), not guessed. | `by`, `model`, `top` |
| `scene.find` | Search the elements' property sets (the ones Navisworks shows, when the export carried them): elements whose property name and value contain the texts, the values found with counts, and a sample. | `property`, `value`, `model`, `limit`, `select` |
| `message` | Show a short note on the studio's status line. | `text` (needed) |
| `models.open` | Open .bimja files from the Library on this PC (the projects folder and the Navisworks export folder), by file name. | `files` (needed), `replace` |
| `models.remove` | Take one open model out of the scene. Materials, light, views and videos stay. | `model` (needed) |
| `project.open` | Open a project: by name (saved in the projects folder on this PC) or by path (one .bimjaapp file, with its models inside). Models, materials, light, views, videos, timeline. | `name`, `path` |
| `project.save` | Save the project. path: the whole project as one .bimjaapp file anywhere on this PC, every open model inside (the receipt gives the file written, its revision and size). name: in the projects folder on this PC (it points at the exported model files). Neither: where it was saved or opened last. | `name`, `path`, `overwrite`, `embedded_only`, `media`, `keep_media` |
| `project.inspect` | What a .bimjaapp file holds, without opening it: name, revision, models with sizes and checksums, counts of views, videos and material rules. | `path` |
| `project.validate` | Check a .bimjaapp file: its directory, the manifest and (deep) every checksum. | `path`, `deep` |
| `project.recover` | Save what is whole in a damaged or cut-off .bimjaapp file as a new file beside it; says which models were lost. | `path` (needed) |
| `project.list` | Projects in the projects folder on this PC, and the project files used lately (path, revision, size, still there or not). | none |
| `project.dependencies` | Where each open model comes from, and whether it can go into a project file. | none |
| `project.location` | Where this project is saved (path, revision, size). With path: the file the next project.save writes to; nothing is written or moved. | `path` |
| `camera.set` | Put the camera somewhere. | `position` (needed), `target` (needed), `fov` |
| `camera.frame` | Look at the whole model, or at the elements of a select. | `select` |
| `camera.mode` | How the person navigates. | `mode` (needed) |
| `view.save` | Save a view under a name: the camera given, or the one on screen. A view of the same name is replaced. | `name` (needed), `position`, `target`, `fov` |
| `view.go` | Go to a saved view or a Navisworks viewpoint, by name. | `name` (needed) |
| `view.remove` | Remove a view saved in the studio. | `name` (needed) |
| `select` | Select elements (they turn red in the view and the tree). Without select: clear the selection. | `select` |
| `visibility.set` | Hide elements, show hidden ones again, show only some, or show everything. | `select`, `show` (needed) |
| `material.set` | Give elements a material from the library (names: scene.context, materials.library). Only how the studio draws them changes: the model file and its engineering data stay as they are. color overrides the material's colour. | `select` (needed), `material` (needed), `color` |
| `material.services` | Give every engineering service found in the open models its material (chilled water blue pipe, fire water red pipe, ducts and cable trays galvanised, and so on), as material rules by service placed before the person's own rules. scene.inventory shows what was read first. | `services`, `materials` |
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
| `site.set` | Where the site is on the Earth, for the site intro. Kept with the project on this PC; nothing is looked up or sent. | `latitude` (needed), `longitude` (needed), `north`, `at` |
| `site.align` | Work out where the model sits on the Earth from coordinates, and set the site from it. Either survey points known in the model and on the map (two or more also give north; what is left over at each point is reported, so a wrong point or wrong units show), or model_crs when the model itself is drawn in map coordinates (shared coordinates in UTM). Built in: UTM on WGS 84 (EPSG:326xx, 327xx, or "UTM 43N"), EPSG:4326, EPSG:3857; for any other system give the points' latitude and longitude. Nothing is looked up or sent. The model is never moved or scaled. | `points`, `crs`, `model_crs`, `offset`, `north` |
| `site.context` | The site's surroundings, the map on the ground and the live globe. surroundings: buildings, roads, water and green from OpenStreetMap as plain massing around the model (kept on this PC after the first request). map: a streets map (OpenStreetMap) or satellite pictures (the tile address the person typed in the studio; it is never given in a command file). globe: the real Earth under the model, streamed while the person looks (fly up to see the site in its district and on the planet): streets or imagery put those map pictures on it, also in rendered pictures and films; nasa needs no key: NASA's daily satellite picture of the Earth (the latest full day, clouds included, about 250 m a pixel) from afar and the streets map near the site; google is Google's Photorealistic 3D Tiles with the key the person typed in the studio, for looking only (rendered pictures and films leave them out, by Google's terms). Needs the site (site.set or site.align). Running it asks the map service for the area around the site, which tells that service where the site is: say so to the person before running it. Credits are shown in the view and in rendered pictures and films. | `surroundings`, `radius_m`, `map`, `globe`, `lift_m`, `refresh` |
| `overlay.add` | Lay a reference picture flat over the site: a site plan, an aerial photo, or a page of a PDF saved as a picture (PNG, JPG or WebP on this PC; a PDF itself is refused with how to save a page). It is kept by the app on this PC and goes into the project file; nothing is sent anywhere. With points it is placed at once (as overlay.align); without, it lies over the model's footprint until overlay.align places it. Only the picture is placed: the model, its geometry and its shared coordinates are never moved or scaled. A picture of the same name is replaced. | `path` (needed), `name`, `points`, `opacity`, `elevation` |
| `overlay.align` | Place a reference picture from control points: places known in the picture (pixels from its top left corner) and in the model (x, y in metres). Three or more give its shift, turn and one scale (it is never sheared or stretched). The receipt gives what is left over at each point, the average and the largest, a quality word, and warnings (points on one line, a mirrored picture, points that do not agree). Points marked check are measured only, as an independent check. A visual reference, not a survey: never read coordinates for engineering from it, and never work out a latitude and longitude from a picture. | `name`, `points` (needed) |
| `overlay.set` | Change how a reference picture is shown, or correct its place by hand: opacity, height, show or hide; rotate (degrees, about its middle), scale_by (a factor, about its middle), move ([dx, dy] metres). A correction by hand after overlay.align is said in the read-back (adjusted_after_points) and takes an approval back. approve: true keeps the placement as the approved one with the project (with its fit and the time). | `name`, `opacity`, `elevation`, `on_ground`, `visible`, `rotate`, `scale_by`, `move`, `approve`, `note` |
| `overlay.list` | Read back the reference pictures of the project: placement (metres a pixel, turn, corners in the model), height, opacity, the control points with what was left over at each, the fit, whether it was adjusted by hand, the approval, and how many undo steps there are. With compare: true the view goes straight above the picture, north up, to compare it with the model. | `name`, `compare` |
| `overlay.undo` | Take back the last change to a reference picture (a placement, a correction, a reset, an approval). | `name` |
| `overlay.reset` | Put a reference picture back as it was when it was added: not placed, over the model's footprint, on the ground. overlay.undo takes a reset back. | `name` |
| `overlay.remove` | Take a reference picture out of the project. The picture file on this PC stays. | `name` |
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
  same angle `light.set` uses; `at: [x, y]` is the model point that sits there, by default the middle of the model).
  It is kept with the project on this PC. Nothing is looked up or sent: the globe is drawn from an outline of the land
  kept in the studio (Natural Earth 1:110m, public domain). `scene.context` returns `site`.
- `timeline.intro { view, seconds, from_km }` puts the intro at the start of the timeline: from `from_km` away (20,000 km:
  the whole Earth) down to a saved `view`, or the view on screen. It is an ordinary clip (`kind: "intro"`): it plays,
  is trimmed and split, fades into the next clip and renders with `render.film`. A second intro replaces the first.
- What it is not: the globe itself has no satellite pictures or terrain. Near the site the map and the surroundings
  of `site.context` show (next section); without them the ground is one plain colour to the horizon. Label the film
  as a presentation, not a survey.

## Placing the site from coordinates

`site.align` works out the site's latitude, longitude and north angle from coordinates, so nobody has to read them
off a map. It only does arithmetic: nothing is looked up or sent, and the model is never moved or scaled.

- **Survey points.** `{ "do": "site.align", "crs": "EPSG:32643", "points": [{ "name": "Gate", "model": [12.4, 3.1],
  "easting": 712012.4, "northing": 3165003.1 }, ...] }`: the same points in the model (metres) and on the map. One
  point places the site (give `north`, or it is taken as 0). Two or more also give north: the turn and shift that fit
  the model onto the points best (least squares). A point can carry `latitude` and `longitude` instead of an easting
  and northing, which works for any coordinate system.
- **Shared coordinates.** `{ "do": "site.align", "model_crs": "UTM 43N" }` when the model's own x and y are eastings
  and northings; `offset: [dx, dy]` when the export moved the model. North comes out as the grid's angle to true
  north at the site. `scene.context` carries a `site_hint` when a model's coordinates look like UTM.
- **Coordinate systems** built in: UTM on WGS 84 (`EPSG:32601` to `32660`, `32701` to `32760`, or written as
  `UTM 43N`, `WGS 84 / UTM zone 43N`), `EPSG:4326` and `EPSG:3857`. Any other system is refused by name with the way
  out: give the points' latitude and longitude. Do not guess a zone: it is in the survey's or the file's header.
- **The receipt** has `fit`: every point's `residual_m` (how far it lies from where the others put it), `rms_m`,
  `max_m` and `scale` (what the points say one model metre is on the ground). Warnings name the point that is
  furthest off, a scale that looks like feet or millimetres, and points too close together to give north. Pass them
  on to the person; a dry run reports the same without setting the site.
- An assistant reading a survey file (CSV, LandXML, a drawing's control points) picks out points that can be found in
  the model too (grid intersections, building corners, a benchmark), reads their model coordinates from
  `scene.context` or from the person, and sends them here. The result is a placement for presentation pictures, not
  a survey: say so.

## Surroundings and the map on the ground

`site.context` brings the site's surroundings into the scene, once the site is placed.

- `{ "do": "site.context", "surroundings": true, "radius_m": 500 }` asks OpenStreetMap (its Overpass service) for
  the buildings, roads, water and green within the radius of the model and draws them as plain massing: buildings at
  their mapped height or number of levels (8 m when neither is mapped), roads at the width of their class or lanes.
  A building on the model's own footprint is left out. The answer is kept on this PC, so the same area is asked for
  once and a saved project opens without the internet (`refresh: true` asks again).
- `map: "streets"` lays OpenStreetMap's streets map on the ground; `map: "imagery"` lays satellite pictures from
  the tile address the person typed in the studio (Timeline, Site), with their own key from an imagery provider. The
  address is kept in that browser only: it is never in a command file, a receipt or the project file. `map: "none"`
  takes the map off; `surroundings: false` takes the massing out.
- **What leaves the PC:** the area's limits (four numbers) go to OpenStreetMap's service, and the map tiles are
  fetched from the map service by the browser. That tells those services where the site is. So this command is the
  one place where the location is sent, and only when it runs: show the person the dry run first (its warning says
  what is sent). Nothing else of the model or the project goes anywhere.
- **Credits and terms:** OpenStreetMap data is open data (ODbL): the credit "© OpenStreetMap contributors" is
  shown in the view and drawn into every rendered picture and film while the surroundings or the streets map are
  on. For satellite pictures the credit line is the one the person typed for their provider, whose terms decide what
  may be rendered and published. Google Earth and Google Maps pictures are not supported: Google's terms do not allow
  saving them, tracing them or films beyond short promotional clips.
- **The live globe.** `{ "do": "site.context", "globe": "streets" }` puts the model on the real Earth, streamed while
  the person looks: the map pictures lie on a true globe, so flying up shows the district, the country and the planet
  with the model in its place, and a site intro (`timeline.intro`) comes down onto real map pictures. `globe:
  "imagery"` uses the person's own tile address. `globe: "nasa"` needs no key: NASA's daily satellite picture of
  the Earth (GIBS, VIIRS true colour, the latest full day, clouds included, about 250 m a pixel) from afar, and the
  streets map near the site, where that picture is too coarse. These are also in rendered pictures and films (a render waits for the
  pictures of its view). `globe: "google"` streams Google's Photorealistic 3D Tiles with the Google Map Tiles API key
  the person typed in the studio (Timeline, Site, Live globe; kept in that browser only, never in a command file or
  the project): **for looking only**. Rendered pictures and films leave Google's tiles out and show the studio's own
  ground, the surroundings and the map, because Google's terms allow no saving and no tracing. `lift_m` sets the
  model above (or, negative, below) the globe's ground; with Google's tiles the ground height under the model is
  found by itself. `globe: "off"` puts the studio's own sky back. While it is on, the globe fetches pictures for
  whatever is looked at, so the map service sees where the site is: show the dry run first. The globe is drawn behind
  the model (it never hides a part of it) by 3d-tiles-renderer (NASA-AMMOS, Apache-2.0), kept in
  `vendor/3d-tiles-renderer`. `scene.context` returns `site_context.live_globe`.
- Everything lies flat at the model's ground level (no terrain). Mapped heights are rough; it is a backdrop for
  presentation pictures, not a survey. Moving the site takes the surroundings out (they belong to the old place).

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

## Engineering services

A Navisworks export gives every element its name, layer, category, type, branch of the selection tree and source file.
Service codes and names live there (a layer `M-CHWS-L02`, a branch `Fire Water`). The studio reads them
(`studio/lib/services.js`) and says for every element where the service was read from. Nothing is guessed: an
element with no sign of a service stays unclassified, and a two-letter code alone (`SA`, `FW`) is marked to be
checked. This is a presentation aid, not engineering data.

| Service | id | Material from `material.services` |
|---|---|---|
| Chilled water | `chilled_water` | blue pipe |
| Condenser water | `condenser_water` | green pipe |
| ELV and controls | `elv` | grey plastic |
| Fire water | `fire_water` | red pipe |
| Drainage | `drainage` | pvc |
| Domestic water | `domestic_water` | copper |
| Refrigerant | `refrigerant` | copper |
| Fuel | `fuel` | yellow pipe |
| Gas and compressed air | `gas` | yellow pipe |
| HVAC ducts | `hvac_duct` | galvanised |
| Cable trays | `cable_tray` | galvanised |
| Electrical | `electrical` | dark equipment |
| HVAC equipment | `hvac_equipment` | equipment |
| Racks and IT | `it_racks` | server rack |

- `{ "do": "scene.inventory", "by": "service" }` counts the elements by service (or `discipline`, `system`,
  `category`, `class`, `layer`, `source`, `material`, `model`): each group with how many elements have a
  material rule and how many are hidden, where the services were read from (`read_from`), the kinds of elements that
  could not be classified (`unclassified_kinds`), and under `materials` the elements that two rules with different
  materials both pick, with the rule that wins.
- A select takes `service`, `discipline` and `system` like any other field:
  `{ "do": "material.set", "select": { "service": "chilled water" }, "material": "blue pipe" }`,
  `{ "do": "visibility.set", "select": { "discipline": "electrical" }, "show": "only" }`.
  `"service": "unclassified"` picks the elements with none. The same three fields are in the Materials panel's rule list.
- `{ "do": "material.services" }` gives every service found its material as rules by service. They are placed before
  the person's own rules, so a rule the person made still wins. `services` limits it; `materials` names another
  library material for a service. Show the dry run first: it lists the services, counts and materials.
- `{ "do": "scene.find", "property": "System Name", "value": "CHW" }` searches the property sets Navisworks shows,
  where the export carried them, and returns the count, the values found with their counts and a sample;
  `select: true` selects them. The Export BIMja button writes basic properties (name, category, type, layer, material,
  source, tree), so a model exported that way answers "carries no property sets"; an export with `properties: "all"`
  (`navisworks_send_scene` or the add-in's local API) carries them. An element that states its own `service`,
  `system_name` or `system_type` is taken at its word before anything is read from names.

## The whole project as one file

`{ "do": "project.save", "path": "C:\\Projects\\Campus.bimjaapp" }` writes one file that holds every open model
and everything set in the studio: materials and rules, element changes, what is hidden, views, camera paths with their
stops and timing, the timeline, section box, light, sun, site and display. The file can be kept in any folder, copied
to another PC and opened there with `{ "do": "project.open", "path": "..." }`: the models are read from inside it,
so the exported .bimja files and their folder are not needed. Nothing leaves the PC.

- The receipt names what was written: `file` (the real path), `revision`, `bytes`, `models`, `not_embedded`.
  Never report a save without reading `file` from the receipt.
- Saving to the same file again makes the next revision. A file at that path that is another project, or not a project,
  is refused unless `overwrite: true`. A save that would lose a model (its file has gone, or it is in the file now and
  cannot be put in again) is refused as well.
- A model the person opened by picking the file in the browser cannot go into the file (the browser gives the app no
  path). The save says so in `not_embedded`; `embedded_only: true` refuses instead. `project.dependencies` tells
  before saving; `models.open` opens the model from the Library, and then it goes in.
- The save writes a new file beside the old one and swaps them at the end, so a save that is interrupted leaves the
  earlier file whole. Models are copied from file to file, never held in memory.
- `project.inspect` reads a file's name, revision, models with sizes and SHA-256 checksums and what it holds, without
  opening it. `project.validate` checks the directory, the manifest and every checksum. `project.recover` saves
  what is whole in a damaged or cut-off file as `<name>.recovered.bimjaapp` and names the models that were lost.
- `project.list` gives the projects in the projects folder and the project files used lately; `project.location`
  says where the open project is saved, or with `path` sets where the next `project.save` writes.
- The handover's names run as these: `project.save_as`, `project.export` (the same save with `embedded_only`),
  `project.import`, `project.location.get`, `project.location.set`.
- `media`: rendered pictures and films go into the file too, by the `file` path their render receipt gives. They stay
  in it across later saves (`keep_media: false` leaves them out); a file that is not found is named in
  `media_not_found`.

The file is a ZIP without compression (any zip tool lists it): `manifest.json` (format `bimja-app-project`,
version, id, revision, sizes and checksums), `scene.json` (the studio's settings), `models/NN-<name>.bimja` and
`media/`. The Navisworks add-in's Project button writes a small file with the same ending that only holds paths; the
studio tells the two apart and says which one it was given. Not tried here: the Windows folder window behind Browse,
and files of many gigabytes (the format uses 64-bit sizes; the test files are small invented models).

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

Names that run (71): `app.health` → `scene.diagnostics`, `app.state` → `scene.context`, `app.version` → `scene.diagnostics`, `project.open` → `project.open`, `project.save` → `project.save`, `project.save_as` → `project.save`, `project.export` → `project.save`, `project.import` → `project.open`, `project.location.get` → `project.location`, `project.location.set` → `project.location`, `model.list` → `scene.context`, `model.load` → `models.open`, `model.unload` → `models.remove`, `model.visibility` → `visibility.set`, `model.isolate` → `visibility.set`, `geometry.stats` → `scene.diagnostics`, `geometry.performance` → `scene.diagnostics`, `geometry.inspect` → `scene.diagnostics`, `geometry.bounds` → `scene.context`, `selection.find` → `select`, `selection.set` → `select`, `selection.clear` → `select`, `selection.isolate` → `visibility.set`, `material.list` → `scene.context`, `material.assign` → `material.set`, `material.replace` → `material.set`, `material.rule.create` → `material.set`, `material.rule.update` → `material.set`, `material.rule.remove` → `material.reset`, `environment.get` → `scene.context`, `environment.set` → `light.set`, `sun.set` → `light.set`, `sky.set` → `light.set`, `lighting.set` → `light.set`, `exposure.set` → `light.set`, `camera.get` → `scene.context`, `camera.target.set` → `camera.set`, `camera.view.save` → `view.save`, `camera.view.load` → `view.go`, `camera.orbit` → `video.move`, `camera.path.list` → `scene.context`, `camera.path.create` → `video.add`, `camera.path.import` → `video.add`, `camera.path.get` → `video.check`, `camera.path.export` → `video.check`, `camera.path.validate` → `video.check`, `camera.path.edit` → `video.edit`, `camera.path.reverse` → `video.set`, `camera.path.duplicate` → `video.copy`, `camera.path.delete` → `video.remove`, `camera.path.preview` → `playback.start`, `playback.speed.set` → `playback.speed`, `section.create` → `section.set`, `section.fit` → `section.set`, `section.update` → `section.set`, `section.disable` → `section.clear`, `timeline.get` → `scene.context`, `timeline.create` → `timeline.clear`, `timeline.export` → `render.film`, `timeline.reorder` → `timeline.move`, `timeline.preview` → `playback.start`, `render.image` → `render.photo`, `geolocation.set` → `site.set`, `geolocation.get` → `scene.context`, `geolocation.preview` → `timeline.intro`, `geolocation.transform` → `site.align`, `diagnostics.performance` → `scene.diagnostics`, `diagnostics.camera` → `scene.diagnostics`, `diagnostics.geometry` → `scene.diagnostics`, `diagnostics.errors` → `scene.diagnostics`, `diagnostics.scene` → `scene.diagnostics`.

Names that are refused with their reason, because the studio does not have the feature as a command yet (15):
`app.capabilities`, `project.create`, `model.properties`, `selection.properties`, `material.get`, `material.edit`, `material.preview`, `material.rule.preview`, `weather.set`, `render.status`, `render.cancel`, `render.outputs`, `evidence.get`, `evidence.export`, `evidence.list`.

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

- terrain (the surroundings and the map lie flat at the model's ground level)
- satellite pictures on the globe from far away (the globe is drawn from a coarse outline of the land; the map shows near the site)
- Google Earth or Google Maps pictures in renders (their terms do not allow it)
- coordinate systems other than UTM on WGS 84, EPSG:4326 and EPSG:3857 by name (survey points with latitude and longitude work for any system)
- element properties
- weather
- collision avoidance beyond the walk drawn on a floor plan
- dragging stops in the 3D view itself (the path editor draws the path from above, the front and the side)
- a camera that follows a moving target
- imported video footage, footage tracking, motion graphics
- audio, music and narration
- more than one video track

These have no command because the studio does not have the feature yet. The catalogue lists them under
`capabilities.not_yet`, so an assistant can tell the person instead of guessing.

Tests: `node tests/studio-commands.mjs` (catalogue, checks, camera paths as files, MCP tools through the agent to a page
and back) and the command file step of `tests/studio-browser.mjs` (a real page: dry run, run with an image and an MP4,
undo, the dialog).

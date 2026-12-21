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
| `video.add` | Make a video (a camera path): a list of stops the camera travels through, or the names of saved views. A video of the same name is replaced. This is also the format of a saved camera path. | `name` (needed), `keys`, `views`, `seconds` |
| `video.check` | Check a video before rendering: length, frames at a frame rate, fastest move, stops outside the model or below its ground, stops inside the section box. | `name` (needed), `fps` |
| `video.remove` | Remove a video. | `name` (needed) |
| `timeline.add` | Put a video on the timeline as a clip, with the section box and display style that are on. | `video` (needed), `name`, `in`, `fade` |
| `timeline.clear` | Take every clip off the timeline. | none |
| `render.photo` | Render an image and save it on this PC (renders folder). | `view`, `width`, `height`, `format`, `samples`, `name` |
| `render.video` | Render a video to an MP4 (H.264) and save it on this PC. | `video` (needed), `width`, `height`, `fps`, `quality`, `name` |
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
| `render_studio_run` | Runs a command file in the open studio page and returns the receipt. `dry_run: true` changes nothing and resolves every name and select against the open models: use it first and show the person. |
| `render_studio_receipt` | The receipt of a run by id; while a render runs it says `running` with the actions done so far. |
| `render_studio_cancel` | Stops the running command file (the render under way is cancelled). |

The tools take `workflow` (the JSON) or `file` (the absolute path of a `.json` on this PC). They reach the studio that
is running on this PC (`START-RENDERING-STUDIO.cmd`, `npm start` or `studio_launch`) through its local API on
`127.0.0.1` with its token. The file goes to the studio page that was opened last; with no page open the tool says so.
Over HTTP the same is `POST /api/render-studio/commands/run` (`{ workflow, dry_run, wait_s }`), `/check`, `/cancel`
and `GET /api/render-studio/commands/receipt/<id>`.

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
A video's row carries what was written: frames, frame rate, size, codec, bytes and length. A 30 second video at 30
frames a second has 901 frames: the first frame and 900 after it.

## What is not there yet

- globe and geographic placement
- annotations anchored to the model
- imported video footage, footage tracking, motion graphics
- audio, music and narration
- more than one video track

These have no command because the studio does not have the feature yet. The catalogue lists them under
`capabilities.not_yet`, so an assistant can tell the person instead of guessing.

Tests: `node tests/studio-commands.mjs` (catalogue, checks, camera paths as files, MCP tools through the agent to a page
and back) and the command file step of `tests/studio-browser.mjs` (a real page: dry run, run with an image and an MP4,
undo, the dialog).

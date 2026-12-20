# Automatic walkthroughs from Navisworks

The BIMja add-in can read the open Navisworks model, work out the site and the building, plan a walkthrough a visitor would take, and write it back into Navisworks as saved viewpoints and a viewpoint animation. Navisworks' own renderer (or Blender) can then render it as a video. Any agent that has added this repo (Codex, Claude, Cursor and others, over MCP) drives it with one tool for the whole flow, or four tools step by step.

Everything here reads the model, except the write step, which always runs as a dry run first and changes the file only with a confirm code the person agreed to.

## One tool for the whole flow

**`navisworks_auto_walkthrough`** analyses, plans and saves the walkthrough in Navisworks for review: a folder of numbered key viewpoints and a viewpoint animation. **It never renders.** Rendering is a separate step that waits for the person's approval (review first, render second; details in [NAVISWORKS-STUDIO.md](NAVISWORKS-STUDIO.md)).

- First call, without `confirm`: nothing changes. It answers the plan (length, levels, warnings), what it will write into Navisworks and a confirm code.
- Second call, with the same options and `confirm`, after the person agreed: it writes the viewpoints and the animation as one Undo step.
- Review in Navisworks (*Saved Viewpoints*, play the animation). Change keys or the total length with `navisworks_walkthrough_edit`, or move viewpoints by hand and read them back with `navisworks_walkthrough_sync`.
- Render with `navisworks_walkthrough_render`: the first call renders nothing and returns an approval code for exactly this walkthrough and these render options; only a second call with `approve` renders. Any edit after that needs a new approval.

Options: every planning option below, plus `folder`, `replace`, `anim_step_s`, `plan_file` (save an existing plan instead of planning a new one).

### What you still set by hand in Navisworks

Navisworks' API has no way to set these, so they are set once in Navisworks and every render uses them:

- **Materials, lights, sun, sky, exposure and the ray-trace quality preset**, in the *Autodesk Rendering* window. Autodesk confirms there is no public API for them.
- **The Autodesk Rendering id, once per PC**: *Output > Image*, Renderer *Autodesk*, save one picture, then `navisworks_render_learn` ([details](NAVISWORKS-RENDER.md)). Until then, use `renderer: "viewport"`.
- Animator scenes and TimeLiner simulations can't be used as the camera path; the walkthrough is a saved viewpoint animation and a camera per frame.

## The flow, step by step

1. **`navisworks_site_analysis`** (read only). Levels, the ground level, the buildings (largest first), each building's main entrance and outside doors, and which stairs join which levels.
2. **`navisworks_walkthrough_plan`** (read only). A route through one building, or all of them:
   - a site overview from the air, a fly-in, the approach and the main entrance (2 s pause);
   - inside, every level from the ground up: a stop at each door (at most 10 per level, spread out, in a short order), then the stairs to the next level;
   - a closing aerial view.

   It walks at 1.2 m/s at eye height 1.6 m, climbs stairs at 0.6 m/s, walks up to the entrance at 2.5 m/s and flies at 8 m/s, with 2 s pauses at the main views. Every number is an option. The plan is kept as a JSON file in the linked BIMja project's `walkthroughs` folder.
3. **`navisworks_walkthrough_build`**. Writes the plan into Navisworks: a folder of numbered key viewpoints (`01 Site overview`, `02 Fly in`, ...) and a viewpoint animation in that folder, sampled every second, with a pause at every stop. First with `dry_run: true` (the default): nothing changes, and the answer says what would be written, any name clashes, and a confirm code. After the person agrees, the same call with `dry_run: false` and `confirm` writes it, as one Undo step.
4. **Render.** `navisworks_render_video` with `plan_file` renders the plan frame by frame with Autodesk Rendering or the viewport renderer, and `navisworks_render_wait` joins the frames into an MP4 (see [NAVISWORKS-RENDER.md](NAVISWORKS-RENDER.md)). Or play the animation in Navisworks (*Viewpoint* tab > *Play*), or export it with `navisworks_render_video {animation: "<folder>/<name>"}`.

One more tool, **`navisworks_viewpoint_save`**, creates or updates a single saved viewpoint from a camera (`pos`, `target`, `fov`) or from the view on screen, with the same dry run and confirm. And **`navisworks_viewpoints`** now gives every saved viewpoint a `camera` with `pos`, `target`, `up` and `fov`, in the same frame the save tools take, so an agent can read a view, move it and save it back.

### Things to ask an agent

- "Analyse the site in the open Navisworks model and tell me the levels and the main entrance."
- "Plan a walkthrough of the main building, interior only, ground and first floor."
- "Build that walkthrough in Navisworks." (it shows the dry run and asks before writing)
- "Make the walkthrough 90 seconds and hold 4 s at the entrance."
- "I've reviewed it. Render it with Navisworks' viewport renderer at 1280x720, 24 fps." (it shows what will render and asks first)

## How it reads the building

The add-in's `GET /api/site` finds, with Navisworks' Search API:

| Role | Revit (*Element > Category*) | IFC (*Item > Type* contains) |
|---|---|---|
| floors | Floors | IfcSlab |
| doors | Doors | IfcDoor |
| stairs | Stairs | IfcStair |
| ramps | Ramps | IfcRamp |
| terrain | Topography, Toposolid | IfcGeographicElement |
| roofs | Roofs | IfcRoof |

It also reads the grid levels, the model's box and each model's box. BIMja Render then works out, in `src/navisworks-walkthrough.js`:

- **Levels** from the tops of the floors, grouped within 0.6 m, named after the nearest grid level. With no floors, from the grid levels.
- **Buildings**: floors that touch in plan (within 3 m) form one building. Pads under 30 m² are left out.
- **Ground level**: the level with the most outside doors (doors within 1.5 m of the building's outline). If no door is found, the level nearest the top of the terrain, else the lowest large level.
- **Main entrance**: the outside door on the ground level with the best score (wide, open space in front, not facing another building). The `entrance` option picks a door by name.
- **Stairs and ramps** join the levels their height spans. Where none joins two levels, the walkthrough cuts from one to the next.
- A top level with no doors and no stairs up to it is taken to be the roof and left out. Levels below the ground level are left out unless `below_ground: true`.

Every guess is reported in `warnings`, in plain words.

### Limits

- **Straight lines join the stops.** The plan does not know where walls are, so a leg can pass through a wall. Preview the animation in Navisworks, move any key viewpoint that passes through a wall (or edit the plan file, then `navisworks_walkthrough_build` with `replace: true`), and rebuild.
- Rooms are not read, only floors, doors and stairs. Stops are at doors, or at the middle of the floor when a level has no doors.
- A model with no Revit or IFC categories (for example a DWG or a mesh) gives no floors or doors; the plan then uses the model box and grid levels only.
- The search caps each role at 4000 items and reports `truncated`.

## Formats

All positions are **metres, z up, absolute model coordinates** (no origin offset removed). That is the frame of `GET /api/site`, of `camera` in `navisworks_viewpoints`, of plan files, and of `POST /api/viewpoints/save`.

### `GET /api/site`

```json
{
  "units": "Meters",
  "model_bbox": [40, 140, -2, 190, 280, 12],
  "models": [{ "name": "Architecture.nwc", "bbox": [ ... ] }],
  "grid_levels": [{ "name": "Ground Floor", "elevation_m": 0 }, { "name": "First Floor", "elevation_m": 4 }],
  "elements": {
    "floors": [{ "name": "Floor", "bbox": [100, 200, -0.3, 130, 220, 0] }],
    "doors": [ ... ], "stairs": [ ... ], "ramps": [ ... ], "topography": [ ... ], "roofs": [ ... ]
  },
  "found_by": { "floors": ["Revit Floors: 12"] },
  "truncated": {}
}
```

`bbox` is `[minx, miny, minz, maxx, maxy, maxz]`.

### `POST /api/viewpoints/save`

```json
{
  "folder": "Auto walkthrough",
  "replace": "none",
  "viewpoints": [
    { "name": "01 Main entrance", "position": [115, 197.5, 1.6], "rotation": [0.707107, 0, 0, 0.707107], "fov_v_deg": 60 }
  ],
  "animation": {
    "name": "Auto walkthrough (animation)",
    "keys": [ { "position": [ ... ], "rotation": [ ... ], "fov_v_deg": 60 } ],
    "cuts": [ { "after": 4, "delay_s": 2 } ],
    "duration_s": 146
  },
  "dry_run": true
}
```

- `folder`: a folder at the top of *Saved Viewpoints*, made if missing; `null` for the top level. Names may not hold `/` or `\`.
- `replace`: `"none"` (default; a name clash is refused), `"viewpoints"` (or `true`: same-named viewpoints in the folder are replaced) or `"folder"` (the whole folder is replaced).
- `rotation`: Navisworks' quaternion `[A, B, C, D]`, D the scalar part, turning a camera that looks down −Z with +Y up. `lookRotation(pos, target)` in `src/navisworks.js` makes one from a position and a point to look at; the MCP tools take `pos` and `target` and do this for you.
- `fov_v_deg`: vertical field of view, 5 to 150 degrees.
- `animation` (optional): keys in order and cuts (a pause of `delay_s` after key `after`). Navisworks plays the keys evenly over the animation's duration.

The dry run answers:

```json
{ "dry_run": true, "confirm": "3f9a0c11b2d4", "in_words": "17 saved viewpoints in the folder \"Auto walkthrough\" ...; One Undo step in Navisworks takes it back.",
  "folder_exists": false, "name_clashes": [], "next": "Show the person what this writes. ..." }
```

Send the same body with `"dry_run": false, "confirm": "3f9a0c11b2d4"` to write. The code is a hash of the open document and the request, so if either changed, the write is refused with 409 and you dry-run again. The answer to the write lists `notes` for anything this Navisworks version could not do (see below).

### Plan files

`<project>\walkthroughs\<name>.plan.json`, format `bimja-walkthrough-plan`: `keys` (each with `name`, `kind`, `pos`, `target`, `fov`, `t` seconds, `pause`, `speed`, `cut_before`), `duration`, `summary`, `warnings`, and the `options` used. You may move keys by hand; `retime(plan)` in `src/navisworks-walkthrough.js` recomputes the times.

## First run on Windows (Codex)

The tools Codex used before (a separate Navisworks MCP host, not in this repo) list viewpoints without their cameras and have no documented way to create one, which is why creating viewpoints failed. Use this repo's add-in and MCP server for this.

1. **Update and install the add-in.** Close Navisworks. In this repo, on the branch with this change (or `main` once it is merged):
   ```powershell
   git pull
   powershell -ExecutionPolicy Bypass -File navisworks\install.ps1 -Version 2026 -Product Manage
   ```
2. **Start Navisworks** and open the model. The bridge starts with Navisworks.
3. **Point Codex at BIMja Render's MCP server**, if it isn't already. *BIMja tab → Project → Link agent folder* copies the command (as JSON, for other agents). For Codex, put it in `%USERPROFILE%\.codex\config.toml`, with your path to this repo:
   ```toml
   [mcp_servers.bimja-render]
   command = "node"
   args = ["C:\\path\\to\\BIMja-Rendering-And-viz-platform-\\bin\\bimja-render.mjs", "mcp"]
   ```
   Restart Codex so it sees the new tools (`navisworks_site_analysis` and the others).
4. **Ask Codex**, in this order, and check each answer:
   1. `navisworks_status`: connected, your Navisworks version, the open document.
   2. `navisworks_site_analysis`: do the levels, ground level and main entrance look right? If not, see the warnings; the `entrance` and `levels` options fix most cases.
   3. `navisworks_walkthrough_plan`, then `navisworks_walkthrough_build` (dry run). Read the summary, then let Codex write it.
   4. In Navisworks, open *Saved Viewpoints*: the folder holds the key viewpoints and the animation. Play the animation. Move any key that goes through a wall.
   5. Change what you don't like: "make the walkthrough 90 seconds", "pause 4 s at 05", or move a viewpoint by hand and ask Codex to sync it.
   6. `navisworks_walkthrough_render {plan_file, renderer: "viewport", width: 1280, height: 720}`: Codex shows what will render and the approval code; say yes and it renders. Then `renderer: "autodesk"` for the final one.
5. If something fails, `navisworks_status` and the error text are what to send back.

## What has and has not been tested

Tested on Linux, in CI:

- Site analysis, route planning, frames, the save request, the MCP tools and the one-tool flow, on an invented three-storey building (`tests/navisworks-walkthrough.mjs`), against a stand-in add-in, including the dry run and confirm rule.
- The add-in's request checks and confirm code (`navisworks/tests/ViewpointWriteTests.cs`), and that the add-in compiles against stand-in Autodesk types.

Not tested yet, because Navisworks does not run on Linux:

- Anything inside Navisworks: the Search API queries on real Revit and IFC models, grid levels, and writing saved viewpoints, folders and the animation.
- Three parts use Navisworks API members found by reflection, because Autodesk's documentation does not confirm them for 2025 and 2026: grouping the write into one Undo step (`Document.BeginTransaction`), creating a viewpoint animation and its pauses (`SavedViewpointAnimation`, `SavedViewpointAnimationCut`), and setting the animation's duration. Where a version lacks one, the write still saves the key viewpoints and its `notes` say what to do by hand (for example, set the animation's duration with right-click > *Edit*).
- Real buildings. The analysis rules were made for typical Revit and IFC exports and will need tuning on real models; send the warnings and what looked wrong.

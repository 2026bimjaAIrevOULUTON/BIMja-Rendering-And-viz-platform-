# Navisworks studio: review first, then render

Everything here runs inside Navisworks on the model that is open, however heavy it is. Nothing is exported to a lighter format. An agent (Codex, Claude, Cursor and others, over this repo's MCP server) drives it with the tools below.

The order is always the same:

1. **Recognise** what the model is made of, and create search sets for it.
2. **Plan** a walkthrough: automatic, a showcase of the parts that matter, or along a road, a redline or a route drawn on a picture.
3. **Save it in Navisworks for review** as numbered key viewpoints and a viewpoint animation. Nothing is rendered.
4. **Review and edit**: each viewpoint and the total length.
5. **Render only after the person approves** exactly what will be rendered.

Every tool that changes the Navisworks file, its sets or its look first runs as a dry run that changes nothing and returns a summary and a confirm code. It writes only when called again with that code, after the person has seen the summary.

## What Navisworks 2026 allows, and how each part is done

| Part | How | Reliability |
|---|---|---|
| Saved viewpoints, folders, viewpoint animations | .NET API (`SavedViewpoint`, `SavedViewpointAnimation`, `DocumentSavedViewpoints`) | Good |
| Animation length, smoothing, loop | Properties set by reflection on the animation (no documented setter) | Good; a note is returned if a property is missing |
| Time per viewpoint | Not in the API. The animation is sampled every `anim_step_s` (1 s) and pauses repeat a key, so timing follows the plan | Good |
| Camera paths from a selected element | Triangles of the selected items only (COM `GenerateSimplePrimitives`), capped | Good |
| Redlines | `View.GetRedlines` exists but is undocumented; read by reflection | Experimental. Fallback: a plan image or a screenshot |
| Search sets and selection sets | .NET API (`Search`, `SelectionSet`, `DocumentSelectionSets`) | Good |
| Colour and transparency overrides | .NET API (`OverridePermanentColor`, `OverridePermanentTransparency`) | Good |
| Ribbon and menu commands | Navisworks' own command system, called by reflection with the command ids listed in `RoamerCommands.xml` | Experimental |
| Autodesk materials, sun, lighting, exposure, sky | No API. Windows UI Automation of Navisworks' own panels (not screen clicks, not computer use) | Experimental: control names depend on the version and language |
| Animator scenes, TimeLiner | No API for creating them | Not used |
| Rendering | Existing flow in [NAVISWORKS-RENDER.md](NAVISWORKS-RENDER.md) | As there |

## Heavy federated models

- Recognition walks the selection tree down to element level and stops at the first node that carries element properties, so it does not open every sub-solid. It stops at `max_items` (300 000) or `max_seconds` (90) and says when it stopped early (`truncated`).
- Camera paths from a selection read only the selected items, at most `max_triangles` (400 000) upward faces, within `max_seconds`. Select the road, not the whole site.
- Search sets are rules, not item lists, so they stay small and update when the model changes. Counting matches in the dry run is capped in the same way.
- Colour overrides and material assignment act on sets; Navisworks keeps them in the file, not in a copy.
- Plan images are rendered with the viewport renderer, which is quick on large models.

## Walkthroughs: review, edit, approve, render

- `navisworks_auto_walkthrough`: plan the visitor route and save it for review. Never renders.
- `navisworks_walkthrough_edit`: change keys in order: `{ key, pos, target, look_at, fov, pause, speed, name, cut_before }`, `{ delete }`, `{ insert_after }`, `{ move, to }`, or `{ duration_s }` for the total length (pauses kept unless `keep_pauses: false`). `from_current` takes the view on screen for a key. The old plan is kept as `.bak`, and the viewpoints in Navisworks are rebuilt with the usual dry run and confirm.
- `navisworks_walkthrough_sync`: read back viewpoints the person moved by hand (the numbered ones in the walkthrough's folder).
- `navisworks_walkthrough_render`: the first call renders nothing and returns the key stills, the frame count and an approval code. The code covers this exact walkthrough and these render options. Only a second call with `approve` renders. If the walkthrough or the options change, the old code no longer matches and the person approves again.

## Camera paths

All three give a plan file that the review tools above take.

- **`navisworks_path_from_selection`**: select an asphalt road, a footpath or a corridor floor. The tool finds its middle line from the faces that point up and plans a camera along it: `mode` `drive` (1.2 m above the surface, 8 m/s), `walk` (eye height, 1.4 m/s) or `drone` (above, looking down ahead). `lane_offset` moves the camera to the right (+) or left (-) of the middle, `reverse` runs it the other way.
- **`navisworks_path_from_redline`**: draw a line or freehand redline on a saved viewpoint (best a top view looking straight down), then call the tool. The redline is projected onto the ground (`ground_z`). If Navisworks does not give the redlines, the tool says so; use a plan image instead.
- **`navisworks_path_from_image`**: `navisworks_plan_image` renders a top-down view with a `.map.json` next to it. Draw the route on it in bright red and give the image back. For any other screenshot, give `calibration`: two or three points you can match on it, `{ pixel: [px, py], world: [x, y] }` (for example two building corners).

## Recognising the model, and sets

- **`navisworks_components`** (read only) groups what it finds into classes: roads and parking, fencing, walls, roofs, curtain walls, doors, stairs, columns, slabs, plus data centre classes (data hall, racks, containment, raised floor, CRAH and CRAC units, chillers, heat rejection, roof plant, pumps, generators, fuel tanks, UPS, batteries, switchgear, transformers, cable trays). It reads Revit categories, families and types, IFC classes, layers and names, and says whether the model looks like a data centre.
- **`navisworks_sets_create`** saves one search set per class in a folder (`BIMja sets` by default). Each set is the rules that found its items, so it is easy to read and edit in the Sets window. Delete the folder to take it all back.
- **`navisworks_preview_colours`** colours the classes with overrides so the person can check what was recognised. `reset: true` takes the colours off.
- **`navisworks_select`** selects a set, so a UI step acts on it.

## Materials, sun and lighting (experimental)

There is no API for Autodesk materials or lighting, so these go through Windows UI Automation of Navisworks' own windows, on the same PC, with no clicks at screen positions.

- **`navisworks_materials_apply_ui`**: `assign: [{ set, material }]`, for example the roads set with `Asphalt - Black` and the walls set with a paint colour. For each one it selects the set, finds the material in the Materials panel of Autodesk Rendering and presses *Assign to Selection*. The dry run lists the steps and touches nothing; the confirmed run stops at the first step that fails and says what it saw.
- **Sun, exposure, sky**: `navisworks_ui_tree` lists the controls of the Autodesk Rendering window (names, types, ids), then `navisworks_ui_invoke` toggles, selects or sets one, with the usual dry run.
- **Learn step on a new PC or language**: open Autodesk Rendering once, run `navisworks_ui_tree {within: "Autodesk Rendering"}` and check the control names match what the tools look for. If they do not, pass the names you see in `find`.
- `navisworks_ui_commands` and `navisworks_ui_command` run a ribbon command by its id (for example the one that opens Autodesk Rendering) through Navisworks' command system.

## Data centre showcase

`navisworks_showcase_plan` spends camera time on what a data centre client wants to see, in the order a visitor would see it:

1. Site overview from the air.
2. Site approach and security: roads, gates, fencing.
3. Generator yard: generators and fuel.
4. Cooling plant: chillers, heat rejection, roof plant, pumps.
5. Electrical rooms: switchgear, UPS, batteries (eye level).
6. Data hall: down the rows of racks and containment, with the longest shot (eye level; higher if there is a raised floor).
7. Closing aerial view.

Each part is a slow camera move that holds at the start, with a cut between parts. Parts that are not in the model are left out and named in the warnings. Cameras are placed from each part's bounding box, not from what is around it, so play it and move any view that starts inside a wall.

The presentation look it suggests: asphalt for roads, galvanised metal for trays and plant, a light matte paint for walls, the sun on in late morning from the south-east so the yards read with soft shadows, and interiors lit by their fixtures. These are suggestions for the person to accept or change.

## Things to ask an agent

- "Recognise the open model and tell me if it reads as a data centre. Then create the sets."
- "Colour the recognised groups so I can check them." Then: "Take the colours off."
- "I've selected the access road. Plan a drive along it, 40 seconds, and save it for review."
- "I drew a redline on the top view. Make a walk along it."
- "Plan the data centre showcase and save it in Navisworks."
- "Make it 90 seconds and hold 4 s on the data hall." Then: "Render it at 1920x1080 once I say yes."
- "Assign Asphalt - Black to the roads set." (experimental; it shows the steps first)

## Add-in endpoints

All on `127.0.0.1:7790` with the bearer token, like the rest of the bridge. Writes take `dry_run` and `confirm`.

| Endpoint | What |
|---|---|
| `POST /api/components` | Component signatures, counts, boxes, existing sets (read only) |
| `POST /api/selection/footprint` | Upward faces of the selection (read only, capped) |
| `GET /api/redlines` | Redlines on the current view, with the camera (read only) |
| `POST /api/sets/save` | Create search or selection sets |
| `POST /api/appearance/colours` | Colour and transparency overrides, or reset |
| `POST /api/selection/set` | Select a set or search groups |
| `GET /api/ui/commands` | Built-in command ids (read only) |
| `POST /api/ui/command` | Run one command by id |
| `POST /api/ui/tree` | UI Automation tree of Navisworks' windows (read only) |
| `POST /api/ui/invoke` | Act on one control |

## What has and has not been tested

Tested on Linux, in CI:

- Path finding on an invented L-shaped road, drive, walk and drone plans, edits, total length, sync, approval codes, redline and image projection with a generated PNG, recognition and the data centre showcase on invented data, and every tool against a stand-in add-in, including the dry run, confirm and approval rules (`tests/navisworks-studio.mjs`).
- The add-in's request checks for sets, colours, UI finds and the command list (`navisworks/tests/StudioTests.cs`), and that the add-in compiles against stand-in Autodesk types.

Not tested yet, because Navisworks does not run on Linux:

- Every call into Navisworks itself: the footprint, redlines, components, sets, colours, commands and UI Automation.
- The material, sun and lighting steps are the least certain: they depend on the control names in your Navisworks version and language. Run the learn step first and send back what `navisworks_ui_tree` shows if a step fails.

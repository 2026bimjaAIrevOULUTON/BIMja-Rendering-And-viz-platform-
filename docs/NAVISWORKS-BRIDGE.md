# Navisworks bridge and viz tools

This note covers how a model goes from Navisworks into BIMja Render, how AI agents then drive the visualisation (materials, viewpoints, walkthrough paths, section boxes, view states), and how the result is rendered by Blender.

Status: version 0.1, built and tested without Navisworks (see [What has and has not been tested](#what-has-and-has-not-been-tested)).

## The flow

```
Navisworks Manage / Simulate                     BIMja Render (Node, this repo)                    Outputs
┌────────────────────────────┐   127.0.0.1    ┌──────────────────────────────────────────┐
│ BIMja tab (four buttons)   │   + token      │ viz project folder                       │
│ navisworks_send_scene      ├──────────────► │  source/ model.glb + manifest + views    │ ──► studio/fragments.html (web, Fragments)
│ local API for agents       │                │  scene.json  model.ifc  model.frag       │ ──► Blender (Cycles): stills, walkthrough
└────────────────────────────┘                │  viz.json  ◄── MCP tools from any agent  │     MP4s, 360° panoramas
                                              │  renders/<state>/scene.json + jobs       │
                                              └──────────────────────────────────────────┘
```

1. **Connect.** In Navisworks, *BIMja tab → Project → Link agent folder* links the open model to a project folder and copies the MCP setup for agents to the clipboard. (An agent can also pass `project` itself.)
2. **Send / Update.** Select items, then have the agent call `navisworks_send_scene`. The add-in writes the selection to `<project>/source/`. BIMja Render converts it to `scene.json`, `model.ifc` and `model.frag`. Sending again replaces the geometry and keeps every viz edit.
3. **Viz.** An agent (Claude, Codex, Cursor, Gemini, Grok or any MCP client) edits `viz.json` with the `viz_*` tools: materials, visibility, viewpoints and camera angles, walkthrough paths, a section box, and named view states.
4. **Look.** `studio/fragments.html` opens `model.frag` and `viz.json` in the browser: viewpoints, path playback and the section box.
5. **Render.** `viz_render_jobs` applies the edits to the scene and writes Blender jobs (stills, one walkthrough video per path, a panorama). Blender renders them on this PC, or in the cloud when the user asks.

## Which export format, and why

Navisworks can save NWD, NWC, DWF/DWFx, FBX and a few others. It has no native IFC exporter. The add-in reads geometry through the Navisworks API instead and writes its own small set of files.

| Format | Verdict | Why |
|---|---|---|
| **glTF binary (GLB)** written by the add-in | **Used** | One mesh per selected item, with the item's id, name, category, colour and transparency. Small, fast, open, and read in Node without extra packages. |
| **IFC4** made in Node from the GLB | **Used, as a step** | Lets the That Open Company tools import the model. The IFC holds tessellated geometry (`IfcTriangulatedFaceSet`) and the element class guessed from category and name, not the original authoring data. |
| **Fragments (.frag)** made from the IFC | **Used for the web viewer** | That Open Company's format loads heavy models fast in the browser. Made with `@thatopen/fragments` `IfcImporter` in Node (optional install). |
| **Fragments in parts** (`fragments/part-001.frag` ...) | **Used for heavy models** | Past 3 million triangles the converter streams the export and writes the Fragments model in parts of about 1.5 million triangles each, every part from its own small IFC. See [Heavy models](#heavy-models). |
| **DWFx** | Not used | A published-sheet and markup format. It is a zipped XPS package with a proprietary 3D stream, and no open reader returns element geometry with ids. |
| **Datasmith** | Not used | The Navisworks Datasmith exporter is an Unreal plug-in. Its `.udatasmith` files are read only by Unreal and Twinmotion, not by the web or Blender without Epic's SDK. |
| **FBX** | Not used | Needs Autodesk's FBX SDK to read reliably, and loses per-item ids in many cases. |
| **NWD / NWC** | Not used | Proprietary, readable only through Autodesk software. |

### Lines, points and what was left out

Navisworks hands an item's geometry over as triangles, lines, points and snap points. The add-in keeps all of them except snap points (issue #10): grid lines, setting-out, 2D linework from DWG and survey points used to vanish, and a selection of only lines had nothing to export.

- **Lines** become square rods and **points** small octahedra (1.25 times as wide), `line_width_m` wide (default 0.02 m; `navisworks_send_scene`, `navisworks_export_selection` and `POST /api/export` take `line_width_m`). They go through the export like any other triangles, so the studio, the GLB, IFC, Fragments and Blender all show them, each with its item's id, transform and units. Simplify's `detail_m` does not thin them; repeated parts with lines are read for every copy.
- Each such node carries `extras.geometry` (`lines`, `points` or `mixed`) and `extras.linework` (`lines`, `points`, `width_m`).
- **Nothing is left out silently.** `manifest.json` (and the export's result) has `complete` (true when no selected item was omitted and none failed to read), `omitted_count`, `failed_count`, `omitted` (the first 200, each with `name` and `reason`, such as `only snap points`) and `primitives` (lines, points, snap points ignored, zero-length lines dropped, items with lines, points or both, the triangles the rods added). Items left out on purpose by simplify are counted in its own block. The Node converter adds a warning when an export is not complete.

### Coordinate frames

- **Navisworks model frame:** z-up, in model units. The add-in converts to metres.
- **GLB:** y-up metres, as glTF requires. The add-in rotates z-up to y-up, and moves the model near the origin to keep 32-bit precision. The offset it removed is in `manifest.json` (`offset_m`).
- **scene.json, IFC, Fragments, viz.json:** z-up metres, near the origin. Viewpoints from Navisworks are stored in this frame.
- **Browser viewer:** three.js is y-up, so the viewer maps `(x, y, z)` to `(x, z, -y)`.

## The viz project folder

```
<project>/
  bimja-project.json     name, created, last update
  source/                the last send from Navisworks: model.glb, manifest.json, viewpoints.json
  scene.json             BIMja scene (elements with ids, IFC class, category, material, mesh parts); for a heavy model, the index of scene-parts/
  scene-parts/           heavy models: part-001.json, part-002.json ... each a complete small scene, the same elements as the Fragments part of that number
  model.ifc              IFC4, tessellated
  model.frag             Fragments for the web viewer (when @thatopen/fragments is installed)
  fragments/             heavy models instead: index.json and part-001.frag, part-002.frag ... (model.frag and model.ifc are not written)
  scene-index.ndjson     heavy models: one line per element with its bounding box, read instead of the full scene.json
  viz.json               every agent edit; survives model updates
  renders/<state>/       scene.json with the edits applied, and jobs/*.json for Blender
  renders/out/           finished renders
```

### viz.json

```json
{
  "format": "bimja-viz", "version": 1,
  "materials":  [{ "select": { "ifc_class": "IfcColumn" }, "material": "black metal" }],
  "visibility": [{ "select": { "category": "Furniture" }, "visible": false }],
  "viewpoints": { "Entrance": { "pos": [12, -18, 1.6], "target": [0, 0, 2], "fov": 50, "source": "agent" } },
  "paths":      { "Arrival walk": { "keys": [{ "pos": [...], "target": [...] }], "duration": 22.9, "ease": "smooth", "source": "agent" } },
  "section_box": { "min": [-20, -20, -1], "max": [20, 2, 30] },
  "view_states": { "Cut view": { "materials": [...], "visibility": [...], "section_box": {...}, "viewpoint": "Entrance", "look": "clear-noon" } },
  "look": "clear-noon"
}
```

- In `materials` and `visibility`, later rules win.
- Viewpoints and paths that came from Navisworks carry `"source": "navisworks"` and are refreshed on every send. Ones an agent made carry `"source": "agent"` and are kept.
- Saved Navisworks viewpoints become viewpoints with the same names. A viewpoint folder with two or more viewpoints becomes a walkthrough path.

### Selecting elements

Every tool that changes elements takes a `select` object. All keys must match; a list matches any of its values.

| Key | Matches |
|---|---|
| `ids` | element ids (from `viz_find_elements`) |
| `ifc_class` | `IfcWall`, `wall`, `["IfcColumn","IfcBeam"]` (the `Ifc` prefix and case are optional) |
| `category`, `discipline`, `layer`, `material` | the values shown by `viz_project` |
| `name` | substring, or `"/regex/flags"` |
| `all` | `true` for every element |

## Heavy models

A large federated Navisworks model used to show nothing in the viewer. The converter built the whole scene in memory and wrote `scene.json`, `model.ifc` and `model.frag` each as one piece of text. Node cannot hold text over about 512 MB, so at around 15 million triangles it stopped while writing `scene.json`, before the Fragments step, and no `model.frag` was made.

Exports over 3 million triangles now take a streaming path (`src/heavy.js`, `streamExport` in `src/navisworks.js`):

1. `model.glb` is read range by range, never as a whole file, so files over 2 GB work. Its JSON part is read item by item, so a million items or more work.
2. Items are gathered into parts of about 1.5 million triangles, never splitting an item. Each part becomes a small IFC and then `fragments/part-NNN.frag`. `fragments/index.json` lists the parts.
3. The render scene is written in the same parts (`scene-parts/part-NNN.json`, each a complete small BIMja scene), with `scene.json` as their index (format `bimja-render-scene-parts`). `scene-index.ndjson` holds one line per element with its bounding box.
4. The viewer (`studio/fragments.html`, project list) opens every part into one scene. Hiding, doors on walkthroughs, material previews and picking work across all parts.

Measured on the Linux test machine (4 CPU cores, no GPU), using the public Schependomlaan sample repeated on a grid to stand in for a federated model:

| Test model | Meshes | Elements | Triangles | model.glb | Converter time | Peak memory | Fragments |
|---|---|---|---|---|---|---|---|
| 4 × 4 copies (old path) | 95 552 | 56 064 | 4.2 M | 202 MB | 56 s | 3.6 GB | 1 file, 11 MB |
| 8 × 8 copies, before this change | 382 208 | 224 256 | 16.8 M | 809 MB | stopped after 42 s | 5.5 GB | **none** (`Invalid string length`) |
| 8 × 8 copies, streaming | 382 208 | 224 256 | 16.8 M | 809 MB | 3 min 24 s | 2.8 GB | 12 parts, 55 MB; all 224 256 elements have geometry |
| 13 × 13 copies, streaming | 1 009 268 | 592 176 | 44.4 M | 2.1 GB | 9 min 16 s | 4.2 GB | 30 parts, 142 MB; all 592 176 elements have geometry |

Opening every part in Node (`SingleThreadedFragmentsModel`) took 8 s and 383 MB for the 8 × 8 model, and 20 s and 386 MB for the 13 × 13 model. A second 13 × 13 run took 10 min 18 s at 4.3 GB. A browser has not opened the parts yet.

What a heavy project can and cannot do:

- **Viewer:** yes, as above.
- **Viewpoints, walkthrough paths, sketched paths, section box, materials:** yes. Camera tools work from element bounding boxes instead of triangles, which is enough for framing and floors but coarser for sketch tracing through doors.
- **Blender renders:** yes, see [Rendering a heavy model](#rendering-a-heavy-model).
- **Limits that remain:** a GLB cannot pass 4 GB (the add-in says so and asks to export in parts); the add-in stops when the GLB would store more than 150 million triangles (`max_triangles`; instances store none of their own, see [Simplifying very heavy models](#simplifying-very-heavy-models)); Send waits up to 120 minutes for the converter. `BIMJA_HEAVY_TRIANGLES` and `BIMJA_FRAGMENT_PART_TRIANGLES` change the two thresholds.

## Rendering a heavy model

A heavy project renders in Blender the same way as any other project: `viz_render_jobs`, then `render_start` with a job file (or `bimja-render render <job.json>`). What is different:

1. **The scene is prepared part by part.** `viz_render_jobs` reads each scene part in turn, applies the edits and writes `renders/<state>/scene-parts/`, with `renders/<state>/scene.json` as their index. Parts wholly outside the section box are skipped without being read. One part is in memory at a time.
2. **Materials by component.** Each element gets a presentation material from what it is (`src/component-materials.js`). Its material name comes first (glass, concrete, steel, marble, brick, timber and so on). Then its category, IFC class, name and layer: roads and car parks become asphalt, kerbs concrete, footpaths paving, curtain walls and windows glass, mullions aluminium, railings black metal, roofs metal roofing, cladding metal panels, ducts and cable trays galvanised steel, pipes painted metal, plant and racks a light equipment finish, structural framing steel, slabs, columns, stairs and foundations concrete, walls white render, terrain and planting grass, water as water. Items nothing matches keep their Navisworks colour. Materials set with `viz_set_material` win over these. `auto_materials: false` turns it off (it is on by default for heavy projects only).
3. **Sun, sky, ground and cameras.** Heavy projects use the `showcase` look (clear physical sky, sun at 34°) unless another look is set. They get the automatic viewpoints (Hero, Aerial, Entrance) and walkthroughs (Drone, Approach) on every send, beside the Navisworks viewpoints, with a ground plane at the model's lowest point sized to the site and trees around it. Interior walks are not made automatically for heavy models, because element boxes are too coarse to route through rooms. Sketched paths and `viz_set_path` work as usual.
4. **Blender loads the parts one after another** (`blender/cycles_render.py`), turning each into meshes before reading the next. It skips the mesh clean-up it does on small models (merging vertices, smoothing, bevels), which would take minutes and gigabytes on millions of triangles.

The job folder keeps an index pointing at the parts in `renders/<state>/scene-parts/`, so they are not copied. A scene given by URL has its parts downloaded next to the index.

Measured on the same Linux test machine (4 CPU cores, no GPU, Blender's Python module) with the 8 × 8 Schependomlaan grid (224 256 elements, 16.8 M triangles):

| Step | Time | Peak memory | Result |
|---|---|---|---|
| Send (convert, Fragments and scene parts, automatic cameras) | 3 min 35 s | 2.8 GB | 12 Fragments parts (55 MB), 12 scene parts (921 MB) |
| `viz_render_jobs` (materials by component, edits, parts written) | 37 s | 4.4 GB | 1 stills job (3 viewpoints), 2 walkthrough jobs |
| Blender, 3 stills at 1280 × 720, 16 samples | 2 min 46 s (about 2 min loading and preparing, then 20 to 25 s a still) | 6.6 GB | Hero, Aerial, Entrance |
| Blender, 14 s drone walkthrough at 960 × 540, 12 fps, 8 samples | 17 min 14 s (about 5.3 s a frame) | 6.2 GB | 168 frames, MP4 |

On a PC with a supported GPU Blender uses it automatically and renders several times faster. A model of 44 million triangles has not been rendered yet. Going by these figures it would need about 17 GB of memory in Blender (an estimate), so on a 16 GB PC a section box or hidden services (`viz_set_visibility`) is the practical way to render it.

## Tools for agents

These are MCP tools in `src/mcp.js`. Agents without MCP can call the same tools from a shell: `node bin/bimja-render.mjs tool <name> '<json>'`.

| Tool | What it does |
|---|---|
| `navisworks_status` | Heartbeat: is Navisworks running with the add-in, is it `busy`, which model is open (`document_id`), is an export running (`export_running`) |
| `navisworks_export_status` | What happened to an export, by `request_id`: running, done (with the result), failed or cancelled |
| `navisworks_cancel_export` | Stop a running export by `request_id`; the previous send stays |
| `navisworks_selection` | What is selected in Navisworks now |
| `navisworks_viewpoints` | Saved viewpoints and folders |
| `navisworks_send_scene` | Send or update the selection into the linked project (same as the Send button) |
| `navisworks_export_selection`, `navisworks_import` | Lower level: export to a folder, convert a folder |
| `viz_project_update` | Create or update a project from an export folder or a scene.json (no Navisworks needed) |
| `viz_project` | What is in a project: element counts by class and category, materials, viewpoints, paths, states |
| `viz_find_elements` | Elements matching a `select`, with ids and names |
| `viz_set_material` | Apply a material preset (`glass`, `concrete`, `timber`, `black metal`, `clay model`…) or clear overrides |
| `viz_set_visibility` | Hide or show elements |
| `viz_set_viewpoint` | Add or change a viewpoint: exact `pos`/`target`/`fov`, start `from` another viewpoint, `look_at` a selection (`frame: true` backs off until it fits), `orbit` (yaw, pitch, distance) around the target, or set the eye `height` |
| `viz_set_path` | Walkthrough path through `keys` (viewpoint names or `{pos, target, fov}` points), at a walking `speed` or a set `duration` |
| `viz_set_section_box` | Box by `min`/`max`, or `around` a selection with padding; `clear` to remove |
| `viz_view_state` | `save`, `apply` or `remove` a named state (materials + visibility + section box + viewpoint + path + look), or set the `look` |
| `viz_render_jobs` | Write Blender jobs for a state or the current edits: stills per viewpoint, a video per path, a panorama; `start: true` renders on this PC |

A typical session:

```
navisworks_send_scene {}                                   → project updated: 214 elements, 6 viewpoints
viz_set_material { project, select:{ifc_class:"IfcColumn"}, material:"black metal" }
viz_set_viewpoint { project, name:"Corner", look_at:{ all:true }, frame:true, orbit:{ yaw_deg:35, pitch_deg:12 } }
viz_set_path { project, name:"Arrival", keys:["Gate","Corner","Entrance"], speed:1.4 }
viz_set_section_box { project, around:{ category:"Roofs" }, padding:0.5 }
viz_view_state { project, action:"save", name:"Cut view" }
viz_render_jobs { project, state:"Cut view", quality:"draft" }   → render_estimate, then render_start
```

## The add-in

Source: `navisworks/src/` (C#, .NET Framework 4.8, x64). It is MIT, like the rest of the repo outside `blender/`.

The add-in has its own **BIMja** ribbon tab (`navisworks/src/Navisworks/Ribbon.cs`, layout and icons in `navisworks/src/Ribbon/`) with four buttons, since version 0.3.0. They work with the local rendering studio (`render.html`, [RENDER-STUDIO.md](RENDER-STUDIO.md)); what they do is in `navisworks/src/Navisworks/Commands.cs`:

- **Connect** starts the local API and opens the rendering studio on this PC: the open studio page is used, else a page is opened in the browser, else the studio is started with `START-RENDERING-STUDIO.cmd` from the folder the add-in was installed from (`%LOCALAPPDATA%\BIMja\install.json`, or `BIMJA_RENDER_HOME`). The studio's address and token are read from its own state file (`~/.bimja-render/studio.json`), only when it is a `127.0.0.1` address and its process is alive. It then shows the **connection window** (issue #11): one resizable window (not a message box) with a live heartbeat every 2 s ("Alive: answered in N ms" or "No answer for N s", asked off Navisworks' main thread at `/api/ping`, the same call an agent makes), the address and the bridge file (never the token), the open model, units, selection, the linked project folder, the studio, the last export and whether it was complete, and the add-in and Navisworks versions. Its buttons: *Open studio*, *Copy diagnostics* (tokens removed; the model's name and folder, the project folder and the user folder replaced by `<model>`, `<project>`, `%USERPROFILE%`, so it can be pasted into an issue), *Restart connection* (refused while an export runs) and *Close* (Esc). The window is modeless, so Navisworks stays usable, and keyboard and screen-reader friendly (read-only text fields in tab order).
- **Export BIMja** writes the selection, or the whole model when nothing is selected, as `.bimja` files (one per model file, or one file), with every item's full selection-tree path and material name, then offers to show them in the studio. A model file is a loaded file, or a file inside it: a federated NWD gives one `.bimja` per NWC. The material name is the Autodesk material of the item or of the nearest branch above it that carries one (Autodesk Rendering assigns materials to branches; `navisworks/src/Navisworks/MaterialFinder.cs` finds those nodes with one search), else the item's own Material properties.
- **Send / Update** sends only what changed (since 0.3.1). It looks again at what was exported from this model before (in this Navisworks session: the same items; in a new session: the model files sent before, found by name, after a question) plus what is selected now. Each model file gets a signature (`navisworks/src/Core/ExportSignature.cs`: its items in order with their colour, transparency, material and bounding box, the export settings, and the date and size of the source file); a file with the signature it had last time keeps the `.bimja` written then and is not exported again. The open studio page is then told (`POST /api/render-studio/live` on the studio): models with the same batch name are replaced; materials, light, views and videos set in the studio are kept. With nothing selected and nothing sent before it asks before sending the whole model. The signature also holds every item's bounding box, so an item that moved or changed size is a change. Not detected: a change of an item's shape that keeps its box, inside a file of an NWD (the NWD's date changes, the nested file has none); use Export BIMja then, which always exports everything.
- **Project** opens a dialog: open a saved `.BIMjaApp` project (recent ones are listed), save the current setup as one, open the studio, and **Link agent folder**, which asks for a viz project folder (default `Documents\BIMja\projects\<model name>`), remembers it for this model in `%LOCALAPPDATA%\BIMja\navisworks-projects.json`, and copies the project path and an `mcpServers` snippet to the clipboard (what the Connect button did up to 0.2). A `.BIMjaApp` file is JSON (`navisworks/src/Core/AppProject.cs`): `format: "bimja-app"`, `name`, `navisworks_file`, `studio_project`, `project_folder`, `batches`, `exports` (the .bimja files). Opening one opens the Navisworks file (after asking, because the open model is closed) and the studio on the project of the same name.

How the tab is built, and what happens on a Navisworks that cannot show it: the ribbon tab is a `CommandHandlerPlugin` with a `RibbonLayout` XAML file, which Navisworks reads from the add-in's folder (and `en-US\`, icons also from `Images\`). The same four commands are also registered as plain add-in buttons, which hide themselves when the BIMja tab is on the ribbon. Because the add-in is compiled on the user's PC against that PC's Navisworks, both installers try three builds in turn and keep the first that compiles: tab plus hidden plain buttons, tab with the plain buttons left visible on *Tool add-ins*, and plain buttons only. The installer says which one it used when it is not the first. The buttons are therefore never lost; at worst they show in both places.

For agents nothing changed: `navisworks_send_scene` exports the selection to `<project>\source\` through `POST /api/export`.
- Rendering with Navisworks' own renderer is covered in [NAVISWORKS-RENDER.md](NAVISWORKS-RENDER.md), with its `/api/render` endpoints. The *Render view* button of versions up to 0.2 is gone (*Project* took its place).
- **The local API** starts with Navisworks and stops when it closes.

| Endpoint | Does |
|---|---|
| `GET /api/ping` | Is the add-in there. No token needed, and nothing private is returned. Never waits for Navisworks' main thread. |
| `GET /api/health` | Version, Navisworks product, open document, `document_id`, selection count, `busy` and `export_running`. While an export runs it answers at once with the last values, marked busy. |
| `GET /api/selection` | Selected items: count, names, categories, bounding box |
| `GET /api/viewpoints` | Saved viewpoints and folders, in the model frame |
| `GET /api/project` | The project folder linked to the open model |
| `GET /api/materials?scope=auto\|selection\|export\|all&max_seconds=` | The materials as they are now. `scope`: `selection` (the selected items), `export` (what was exported to the studio in this session), `all`, or `auto` (the default: the selection when there is one, else the export, else all); the answer says which (`scope`, `scope_note`). `materials`: `name`, `color`, `opacity`, `items`, the colour variants under one name, and `info` (the rows of the Autodesk Material tab) when it is an Autodesk material. `assignments`: `[{ tree, item?, material, items }]`, which branch of the selection tree (`"File / Layer / Node"`), or which single item in it, carries which Autodesk material. `covered`: the tree paths of what was read (`null` for the whole model), with `covered_complete`: an assignment the studio knew under one of them that is no longer reported was removed in Navisworks. The studio's *Sync from Navisworks* reads it. Stops after `max_seconds` and says so (`partial`, `note`). |
| `GET /api/site` | Grid levels and boxes of floors, doors, stairs, ramps, terrain and roofs, for walkthrough planning ([NAVISWORKS-WALKTHROUGH.md](NAVISWORKS-WALKTHROUGH.md)) |
| `POST /api/viewpoints/save` | Write saved viewpoints and a viewpoint animation. Dry run first; writes only with the confirm code ([format](NAVISWORKS-WALKTHROUGH.md#post-apiviewpointssave)) |
| `POST /api/export` | Export the selection. Body: `name`, `out_dir` or `dir` (an exact project `source` folder), `include_hidden`, `properties`, `max_triangles`, `request_id`, `expect_document` |
| `GET /api/export/status?request_id=` | `running`, `done` (with `result`), `failed` (with `error`) or `cancelled`. Without an id: the running or last export. 404 for an id it has no record of. |
| `POST /api/export/cancel` | Body `{request_id}`: the running export stops at its next item |

### Export speed

Reading a model out of Navisworks is the slow part of an export: everything goes through Navisworks' API on its main thread, one call at a time. Since 0.3.2 the export makes far fewer calls and does the rest of the work elsewhere:

- **One walk down the selection tree** (`navisworks/src/Navisworks/TreeWalk.cs`). Before, every item asked Navisworks for its ancestors about four times (is something above it hidden, which model file, which branch carries its Autodesk material, its tree path). Now the tree is walked once from the top and those answers are carried down, so every branch is asked once. A hidden branch is not walked at all. What Navisworks says about one item (id, colour, transparency, box) is read once and used for both the "what changed" check of Send / Update and the export. *Sync from Navisworks* uses the same walk.
- **A part that repeats is read once** (`navisworks/src/Core/SharedGeometry.cs`). For an item whose geometry is shared (the same bolt, rack or fitting placed many times), Navisworks lists the fragments of every copy. The first copy is read; its triangles are kept with the matrices of the other copies, and those are placed from memory when they come up. Each item placed this way is checked against Navisworks' own bounding box for it, and read itself when the two differ by more than 2 %. At most 12 million triangles are kept at a time.
- **Corners are read in one step** (`navisworks/src/Core/ComNumbers.cs`): a triangle corner comes as a COM array, which was read number by number.
- **A writer thread** (`navisworks/src/Core/ExportPipeline.cs`). Welding, instancing, simplifying, compressing and writing the file need no Navisworks, so they run on a second thread while the main thread keeps reading. Items are written in the order they were read, so the file is the same. `BIMJA_EXPORT_SINGLE=1` (an environment variable, set before Navisworks starts) puts everything back on one thread.
- **The .bimja writer** packs and compresses its pages on several threads and reads meshes back from its temporary file without refilling a large buffer for each one.

Measured without Navisworks (`navisworks/tests`, .NET 8, a 4-core Linux machine; the add-in itself runs on .NET Framework 4.8, so take these as proportions):

| What | Before | Now |
|---|---|---|
| Reading the corners of 5 million triangles out of COM-style arrays | 1.97 s | 0.15 s |
| Saving a .bimja of 10,000 meshes, 5 million triangles | 3.7 s | 1.0 s |
| Calls into the tree for 2,316 items of an invented federated model (items, model file, material, tree path) | 83,419 | 7,452 |
| 200 copies of one part: geometry reads, fragments looked at | 420 and 80,020 | 24 and 820 |

None of this was timed in Navisworks itself. So the export says where its own time went: the message at the end has a line like `Time: 48 s (geometry from Navisworks 31 s, properties 9 s, ...)`, the result of `POST /api/export` has `timing` (seconds per stage: selection tree, finding materials, what changed, properties, geometry from Navisworks, waiting for the writer, welding, instances and simplifying, writing the file, total) and `repeated_parts` (parts read once, copies not read again). The stages on the writer thread overlap the reading, so they add up to more than the total.

### Connection, timeouts and retries

A large export holds Navisworks' main thread for minutes, so a client can time out, or lose the connection, while the export carries on. The rules below make sure a caller can always find out what happened, and that one request never exports twice.

- **One export at a time, by request id.** `POST /api/export` takes a `request_id` (the Node client makes one with `crypto.randomUUID()`). The same id again returns that export's job (`repeated: true`, still running or with its result) instead of exporting again. Another id while one runs gets `409` naming the running one. The ribbon's Send and Export .bimja buttons register too, so an agent gets the `409` instead of waiting behind them. The last 20 exports are kept.
- **Status and cancel never wait for Navisworks.** `GET /api/export/status`, `POST /api/export/cancel`, `GET /api/ping`, and `GET /api/health` during an export answer from the bridge's worker thread. Cancel stops the export at the next item, before `model.glb` is saved, so the previous send in the folder stays as it was. Cancelling with the progress bar in Navisworks is recorded as `cancelled` too.
- **The right document.** `GET /api/health` returns `document_id`, a short hash of the open file's path. The client sends it back as `expect_document`. If another file is open by the time the export starts, the add-in answers `409` and exports nothing.
- **Reconcile, never repeat.** On a timeout or a dropped connection, `bridgeExport` in `src/navisworks.js` asks `/api/export/status` for its request id every 2 s until the export ends, and returns that result (`reconciled: true`). It does not send the export again. If Navisworks has no record of the id (it restarted, or the add-in is older than the client) the error is `export_unknown`. If Navisworks goes away during the checks, the error is `not_connected`.
- **Stale bridge file.** The bridge file holds Navisworks' process id. On Windows the client checks that process is still alive and reports `stale_bridge` when Navisworks crashed without removing the file, instead of waiting on a connection that will never come.
- **Error codes.** Every client error has a `code` and `retryable`: `not_connected` (retryable once Navisworks is open), `stale_bridge`, `unauthorized` (the file is from another Navisworks session), `timeout` (it may still be working: check, don't repeat a write), `connection_lost` (the same), `conflict` (409), `bad_arg` (400), `bridge_error` (5xx, retryable only for 503), `cancelled` and `export_unknown`. MCP tool errors end with `[code …; retryable|not retryable; request_id …]`.
- **Heartbeat.** `navisworks_status` answers within a few seconds whatever Navisworks is doing: if `/api/health` is slow but `/api/ping` answers, it reports `connected: true, busy: true` rather than "not connected".

CLI: `bimja-render navisworks status`, `bimja-render navisworks export-status [request-id]`, `bimja-render navisworks cancel <request-id>`.

### Security

- Listens on `127.0.0.1` only, port 7790 or one of the next ten.
- Every call except `/api/ping` needs the token. The token is new each time Navisworks starts and is written, with the URL, to `%LOCALAPPDATA%\BIMja\navisworks-bridge.json`, which only this Windows user can read. The file is removed when Navisworks closes.
- Requests with an `Origin` header (a web page) get 403, and so do requests whose `Host` is not localhost (blocks DNS rebinding).
- Bodies over 1 MB are refused.
- `dir` must be an absolute path. The add-in refuses to write into a folder that already holds other files, unless it is a previous BIMja export or the `source` folder of a BIMja project.
- Nothing leaves the PC. Cloud renders happen only when the user starts one, and they need the scene at a URL the GitHub runner can reach.

## Build, install and test on Windows

You need Navisworks Manage or Simulate 2025 (other recent versions should work; set the folder), the .NET SDK 8 or later (it builds .NET Framework 4.8 projects), Node 20+, and Blender 4.2+ for renders.

1. **Build and install the add-in.** Close Navisworks, then in this repo:
   ```powershell
   powershell -ExecutionPolicy Bypass -File navisworks\install.ps1 -Version 2026 -Product Manage
   ```
   The script checks that Navisworks and the .NET SDK are there, builds the add-in against your Navisworks folder, and installs it as an Autodesk application bundle in your own user folder, so it needs no admin:
   `%APPDATA%\Autodesk\ApplicationPlugins\BIMja.RenderStudio.bundle\` (`PackageContents.xml` and `Contents\v23\BIMja.RenderStudio.dll`; `v23` is Navisworks 2026, the year minus 2003).
   Until version 0.2.0 the DLL was `BIMja.NavisworksBridge.dll` in `%APPDATA%\Autodesk Navisworks <Product> <Version>\Plugins\BIMja.NavisworksBridge\`; the script removes that folder. On the first live test (Navisworks Manage 2026) the add-in in that folder did not show its buttons, while add-ins installed as bundles did.
   Next to the DLL the bundle holds the ribbon tab's layout (`BIMjaRibbon.xaml`, also in `en-US\`) and the button icons (also in `Images\`).
   The zip installer (`INSTALL-NAVISWORKS-ADDIN.cmd`, `windows\install-addin.ps1`) does the same without the .NET SDK, writes `%LOCALAPPDATA%\BIMja\install.json` (where the BIMja folder is, so the buttons can start the studio), and moves an earlier rendering add-in out of Navisworks' add-in folders: one whose files carry the button captions *Export to Rendering Studio* or *Open Rendering Studio*. It is moved to `%LOCALAPPDATA%\BIMja\removed-addins\<date>\`, not deleted, and listed; a copy that needs administrator rights is only listed; `-KeepOtherAddins` leaves it alone. No other add-in is touched.
   Use `-Product Simulate` for Simulate, `-NavisworksDir` if Navisworks is installed elsewhere, and `-Uninstall` to remove it. The Autodesk DLLs are referenced from your Navisworks folder and are not copied into the output.

   To do it by hand instead: `cd navisworks\src`, `dotnet build -c Release -p:NavisworksDir="C:\Program Files\Autodesk\Navisworks Manage 2025"`, then copy `bin\Release\net48\BIMja.RenderStudio.dll` into the bundle's `Contents\v23\` folder and write a `PackageContents.xml` like the one `install.ps1` writes.
2. **Find the buttons.** Start Navisworks. The buttons are on the **BIMja** tab of the ribbon: *Connect*, *Export BIMja*, *Send / Update* and *Project* (on a Navisworks that cannot show the tab: the same four on *Tool add-ins*). If they don't appear, keep Navisworks open and run `CHECK-NAVISWORKS-ADDIN.cmd`: it says whether Navisworks loaded the add-in and from which folder.
3. **Set up BIMja Render.** In this repo: `npm install` (optional; adds Fragments, three and web-ifc for `model.frag`) and `npm link` so the add-in finds `bimja-render`. Or set `BIMJA_RENDER_CLI` to `<repo>\bin\bimja-render.mjs`.
4. **Test.**
   1. Open a model in Navisworks. *BIMja → Project → Link agent folder*, pick a folder.
   2. Select a few items, then ask the agent for `navisworks_send_scene` (or `node bin/bimja-render.mjs tool navisworks_send_scene '{}'`). You should get a summary with element and triangle counts.
   3. `node bin/bimja-render.mjs viz show <project>` lists the elements and viewpoints.
   4. Open `studio/fragments.html` from `node bin/bimja-render.mjs serve` and load `<project>\model.frag` and `viz.json`.
   5. `node bin/bimja-render.mjs viz render <project> --quality draft`, then render one job with `node bin/bimja-render.mjs render <job>`.
5. **Agents.** Paste the clipboard snippet from *Link agent folder* into your agent's MCP config, or point the agent at this repo (see [AGENTS.md](../AGENTS.md)).

## Simplifying very heavy models

A model of a few hundred million triangles does not fit through the export as it is. The add-in writes about 19 bytes per triangle, so 300 million triangles would be a GLB of about 5.7 GB, past the 4 GB a GLB can hold, and the export stops in Navisworks before the converter sees anything. So the add-in simplifies while it exports (`navisworks/src/Core/Simplifier.cs`), and the converter and Blender keep what it saved:

1. **Repeated parts become instances (lossless, always on).** Racks, cooling units, generators, light fittings, cable tray runs of the same length: every item's mesh is compared with the ones already written (shape at 1 mm, also turned by quarter turns about the vertical, and its colour). A match is written as a placement of the stored mesh (a node with a matrix) instead of a copy. The converter keeps them as prototypes in the scene parts, the IFC uses one representation map per prototype and a mapped item per placement (so Fragments shares the geometry too), and Blender draws them with geometry nodes, so a rack used 16,000 times costs its triangles once in memory.
2. **Small parts are left out by size.** Items whose largest side is under `min_size_m` are skipped from their Navisworks bounding box, before their triangles are read: bolts, cage nuts, clips, labels. The export reports how many were left out (`left_out_small`, and the `simplify` block in `manifest.json`).
3. **Fine detail is merged.** `detail_m` merges corners closer than that distance on each stored mesh (vertex clustering), which removes chamfers, threads and vent fins smaller than it.
4. **Lighter copies far from the cameras (at render time).** `viz_render_jobs` looks at where the cameras of the jobs stand (the viewpoints and points every 5 m along the walkthroughs) and gives each part far from all of them a lighter copy whose detail is about 3 pixels at that distance (`src/instances.js`, in steps of doubling size, so instances at similar distances share one copy). Parts near a camera keep every triangle. It is on for heavy projects; `lod: false` keeps every triangle.

Settings, on `POST /api/export`, `navisworks_export_selection`, `navisworks_send_scene` and the CLI (`--simplify`, `--min-size`, `--detail`, `--no-instances`):

| `simplify` | Instances | Leaves out items under | Merges detail under |
|---|---|---|---|
| `none` | yes | nothing | nothing |
| `light` | yes | 5 cm | 5 mm |
| `strong` | yes | 15 cm | 2 cm |
| `auto` | `light` when the selection has more than 50,000 items, otherwise `none` | | |

`min_size_m` and `detail_m` override the preset; `instances: false` writes every copy in full. The add-in's **Send scene** button uses `auto`. The API and `navisworks_export_selection` default to `none`, and `navisworks_send_scene` to `auto`.

### Scale test

`navisworks/tests/ScaleTest.cs` builds an invented data centre item by item and feeds it through the same `Simplifier` and `GlbWriter` the export uses: 16,800 racks of three types (perforated doors, servers with vent fins, about 15,000 to 20,000 triangles each, half of them turned to face the aisle), 28 cage nuts per rack as separate items, 56 cooling units of two types, 24 generators and 336 cable ladder runs. Run it with `dotnet run -c Release --project navisworks/tests -- --scale <folder>`; the folder is an export Node can import.

Measured on the Linux test machine (4 CPU cores, no GPU):

| Step | Time | Peak memory | Result |
|---|---|---|---|
| Add-in simplify and GLB (`auto`, which is `light` here) | 17.5 s | 138 MB | 302.6 M triangles in (487,616 items); 470,400 small items left out; 17,216 items placed with 296.7 M triangles, of which 208,722 stored in 40 meshes; `model.glb` 8.3 MB instead of about 5.7 GB |
| The same with `none` (instances only, lossless) | 41 s | 1.8 GB | 302.6 M triangles placed, 218,520 stored; `model.glb` 125 MB (mostly the 487,616 nodes) |
| Converter (scene parts, IFC with mapped items, Fragments) | 1 min 29 s | 680 MB | 1 scene part, 1 Fragments part of 4.5 MB; all 17,216 items have geometry |
| `viz_render_jobs` with level of detail, two cameras | 0.4 s | | 296.7 M placed triangles become 8.1 M to render (17,101 parts lightened, 74 under a pixel left out) |
| Blender, 2 stills at 1280 × 720, draft | 30 s | | aisle and hall views |

What this does and does not show:

- The invented model repeats perfectly, which is the best case for instances. A real model repeats less: families placed from Revit match, but items modelled one by one, cut by a section, or exported with different tessellation each time do not. In a real data centre most of the triangles are usually in repeated equipment, but the stored share could be many times higher than here. What is stored still goes through the streaming path in [Heavy models](#heavy-models), which was measured up to 44 million triangles.
- Navisworks still has to hand every item it exports to the add-in, and the add-in reads the triangles of each item it keeps to compare them. Small items are skipped before that. How long that takes inside Navisworks on a 300-million-triangle model has not been measured; it is the slowest step on large models already.
- Leaving out small items and merging detail change the model. The export says how much, and both are off with `simplify: none`. Use the renders as presentation images of the model.

## What has and has not been tested

Tested in CI and on Linux:

- The add-in's non-Autodesk code (JSON, matrix handling, mesh welding, GLB writer, file rules, the local API and its security checks, export request ids, cancel and status while an export holds the server) runs in `navisworks/tests` with .NET 8.
- The Node client's transport (error codes, stale bridge file, busy heartbeat, reconcile after a timeout or dropped connection, one export per request id) runs against a stand-in bridge in `tests/navisworks-transport.mjs`.
- The whole add-in compiles against stand-in Autodesk types (`navisworks/check/`, compile check only).
- The add-in's tree walk, material finder and geometry read run on an invented model built from those stand-in types (`navisworks/tests/WalkTests.cs`): the same items in the same order, the same model file, material and tree path as the way they were found before, and a repeated part read once with the same meshes as when every copy is read.
- A GLB written by the C# code is read correctly by Node, including lines and points turned into rods and markers (`navisworks/tests/LineworkTests.cs`: Navisworks' `Line`, `Point` and `SnapPoint` callbacks on stand-in fragments, a line-only item 5 km from the origin, a mixed item, omitted items with reasons).
- Navisworks-style exports convert to scene, IFC and Fragments; viz edits apply; render jobs pass the job checks.
- Blender rendered a viz state with a section box and material overrides, and a walkthrough MP4 from converted viewpoints.
- Over MCP (stdio), every `viz_*` tool was called once on a sample project, then `viz_render_jobs` and `render_wait` produced a walkthrough MP4 with Blender.

Not tested yet:

- Add-in 0.3.0 on a PC. (Add-in 0.2.0 was confirmed by the owner on Navisworks Manage 2026: it loads from the application bundle and exported a federated model of 112,230 elements to .bimja. Version 0.3.0 adds the ribbon tab, the Project dialog, material names and the live link to the studio, none of which has run in a real Navisworks yet.)
- Navisworks itself: the API calls, cancel and status during a real export, the stale-file check after a real crash, the transform convention of real models, the BIMja ribbon tab and its icons (whether the tab shows, and whether the plain buttons hide when it does), opening a model from a `.BIMjaApp` project, the material names real models carry, the clipboard and dialogs, the user plug-in folder, and `install.ps1` on a real Navisworks machine (CI runs it as a dry run).
- `studio/fragments.html` in a browser. Its imports were checked against the published packages, but no browser has opened it yet.
- The online Studio on GitHub Pages: its deploy fails until Pages is turned on for the repo (Settings → Pages → Source: GitHub Actions).
- Very large models from a real Navisworks file. The streaming path was measured with the public Schependomlaan sample repeated up to 44 million triangles (see [Heavy models](#heavy-models)), not with a real federated NWD, and the parts have not been opened in a browser yet.
- The export speed-ups of 0.3.2 in Navisworks itself (see [Export speed](#export-speed)): they were checked against the old way of working on an invented model made of stand-in types, which says the results are the same and the calls are fewer, not how many seconds a real model saves. In particular, that Navisworks lists the fragments of every copy of a shared part in the same order for each copy is assumed; an item for which that does not hold fails its bounding-box check and is read itself.
- The connection window in Navisworks (layout at 100 to 200% scaling, the heartbeat after a Navisworks restart, Restart connection). Its heartbeat and diagnostics are tested against a real local API (`navisworks/tests/ConnectionTests.cs`); the window itself only compiles here.
- Lines and points from a real Navisworks model (grid lines, DWG linework): whether Navisworks calls `Line` and `Point` for them as the COM documentation says, and whether 2 cm rods read well at the model's scale.
- Simplify on a real Navisworks file. It was measured on an invented data centre of 302 million triangles (see [Scale test](#scale-test)), not on a real NWD.

## Licences and third-party terms

- This repository is MIT, except `blender/`, which is GPL-3.0-or-later. Blender is a separate GPL program run as its own process. Credit: renders are made with [Blender](https://www.blender.org/) and its Cycles engine.
- The add-in compiles against Autodesk's Navisworks API DLLs from your own Navisworks install. They are not included in this repository or in the build output, and their use is subject to Autodesk's licence terms for Navisworks and its API.
- Optional packages: `@thatopen/fragments` (MIT), `three` (MIT), `web-ifc` (MPL-2.0). The web viewer loads them from the jsDelivr CDN.
- Renders show a model with presentation dressing. They are not survey or engineering outputs.

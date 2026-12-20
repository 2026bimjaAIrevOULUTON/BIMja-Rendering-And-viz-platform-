# The local rendering studio

`render.html`, served on this PC by `bimja-render studio` (or `serve`), is the rendering studio for `.bimja` files: the
final step of the route **Navisworks → Export BIMja → studio**. It runs in Chrome or Edge, needs no AI and no
internet (three.js is served from this PC's `node_modules`), and streams very large models (format: [BIMJA-FORMAT.md](BIMJA-FORMAT.md)).

```
node bin/bimja-render.mjs studio     # prints and opens http://127.0.0.1:7788/render.html#token=...
```

## The screen

- **Top bar**: icon buttons (hover for the full name): New scene, Open, **Add model**, Library, Save project, Projects, Whole
  model, and Orbit / Fly / Walk. On the right the three workspaces: **Materials**, **Photo**, **Video**.
- **Left**: Models, the Model tree, Views, Display.
- **Right**: the controls of the workspace you are in.

## Opening and adding models

- **Open**: pick one or more .bimja files on this PC. They replace what is open. Files are read in place (nothing is copied
  or uploaded), by byte range.
- **Add model**: pick .bimja files to add to the scene. What is open stays, with its materials, views and videos. A file that
  is already open is not opened twice. Each model has a tick (show or hide) and a ✕ (remove it) in **Models**.
- **Library**: .bimja files in the projects folder, the add-in's export folder (`Documents\BIMja\navisworks-exports`) and
  folders listed in `BIMJA_FILES`. Tick files, then **Add to scene** or **Open**.
- **New scene** closes every model.
- `render.html?open=<file name or library id>,...` opens files at start; `?project=<name>` opens a saved project;
  `?mode=photo` (or `video`, `materials`) chooses the workspace.

Models exported with different origin offsets are moved by the difference of their offsets, so they line up in place.

### From the Navisworks buttons

The add-in's buttons on the **BIMja** tab talk to the studio page that is open (this PC only, same token as the page):

- **Connect** opens the studio, starting it from the installed BIMja folder when it is not running.
- **Export BIMja** ends with *Show them in the rendering studio now?*; **Send / Update** exports again with the same
  choices and shows the result without asking. In both cases the new files are added, and an open model with the same
  batch name (the same loaded Navisworks file) from an earlier export is removed, so a model is updated in place.
  Materials, rules, light, views and videos stay.
- **Project** saves and opens `.BIMjaApp` files (see [Projects](#projects)).

Behind this: `POST /api/render-studio/live` (`open`, `add`, `update`, `save`; the export folders named in the call are
readable for this session only) and `studio/lib/render-live.js`, which listens on the studio's event stream.

## What happens while it loads

1. The overview of every file loads first (about 2 million triangles for the whole model at most) and is always drawn.
2. The model is divided into cells. Cells near the camera and large on screen load their full detail in a background worker,
   within the **Triangles in full detail** budget (Display; 15 million by default: lower it on a laptop, raise it on a strong
   graphics card).
3. A cell's overview is replaced by its detail in one frame, and comes back before the detail is removed. So there are no
   empty areas and no flicker. Detail is kept a little past the budget, so moving back and forth reloads nothing.

The counter at the bottom right shows cells in detail, triangles in detail and in the overview.

### Keeping heavy models smooth

- While the camera moves the studio draws a lighter frame: no ambient occlusion, and a smaller picture when frames take
  longer than about 45 ms. A quarter of a second after it stops, the full picture is drawn once and kept.
- The shadow map is drawn again only when the sun, the model or the area in view changes, not on every frame.
- The depth buffer is a plain one with the near and far planes fitted to the model each frame, so the graphics card skips
  hidden surfaces before shading them.
- A click tests the cells along the ray nearest first, not every triangle in detail.
- Automatic materials are worked out once per kind of element, not once per element.

## Moving, looking, selecting

- Orbit (drag, right-drag to pan, scroll), Fly and Walk (eye height): W A S D, Q E down and up, Shift faster, drag to look.
- **Views**: the viewpoints saved in Navisworks (grouped by folder), and views you save here (**Save this view**). Tick views
  to render them all from Photo, or to make a video from them.
- **Display**: Look (High: shadows and ambient occlusion; Medium; Fast) and the detail budget.
- Click an element that is in detail: it is highlighted, its properties show under **Selected** (Materials workspace), and
  the Model tree opens at it.

## Model tree

Every open model with its branches, as in Navisworks' selection tree (file, level, category, ... down to each element).

- Click a branch or an element to select it: it is highlighted in the view (in the cells that are in detail).
- **Hide** hides the selected branch or element; **Only this** shows only that branch; **Show all** brings everything back;
  **Zoom to** looks at the selection. Hidden branches are listed under Materials → Rules, where each can be removed.
- **Find in the tree** searches branch and element names.
- Branches with very many rows show 250 at a time (**Show more**).

The tree comes from each element's `path` in the .bimja file. Files exported with the add-in up to version 0.2 carry only the
four nearest levels; export again with the current add-in (0.3 and later) for the whole tree and the Navisworks material
names.

## Materials (workspace)

The **material editor** lists the library materials in use and every material of the open models (the Navisworks material
names when the export has them, else one entry per colour).

- **Auto apply materials**: gives every part a fitting library material, by its Navisworks material name first and then by
  what it is (`studio/lib/material-rules.js`, the same rules the Blender renders use): roads asphalt, glazing and curtain
  walls glass, mullions aluminium, roofs and cladding metal, ducts galvanised, pipes painted, plant and racks equipment,
  steel framing, columns and slabs concrete, walls white render, planting grass, furniture timber. On by default.
- **Navisworks colours**: back to the colours the model came with. Your own edits and rules stay.
- **Click a material** to edit it: a library material to use instead, colour, opacity, a texture (concrete, plaster, brick,
  timber, stone, granite, paving, grass, or a **Picture** from this PC), the texture's size in metres, roughness and metal.
  The view changes as you drag. **Reset** takes the edit away. **Select its elements** selects what is drawn with it.
- A material of the model that you edited is drawn as edited: automatic materials leave it alone.
- Click an element, then **Edit its material**, to open the material it is drawn with.
- **Sync from Navisworks**: reads the materials as they are now in the open Navisworks model (through the add-in; Navisworks
  has to be running with that model open, press **Connect** on its BIMja tab once). A material whose colour or transparency
  changed in Navisworks since the export takes the new one; materials that did not change are left alone, and so are your
  edits. The message says how many changed. It also holds for parts that stream in later, and a model exported after
  the sync keeps its own colours (it is newer). With **Auto apply materials** on, parts that have an automatic material
  keep it: press **Navisworks colours** to see the model's own. When Navisworks is not reachable it says so and changes
  nothing.
- **Rules (advanced)**: pick elements by Navisworks material, category, class, layer, name, source file, batch, tree branch
  or element id ("contains", `*` for all) and give them a library material, optionally with your own colour, or hide them.
  Later rules win; rules win over everything else.

Order when drawing an element: a rule, else its edited model material, else the automatic material, else the model's own.
Textures are drawn on this PC and laid at real size in metres on any element. Far-away parts (the overview) keep the
model's own colours until their detail loads.

## Light, sky and lens (Photo and Video)

Presets (Clear day, Soft morning, Golden hour, Overcast, Dusk), time of day and date; under **More light settings**:
latitude and project north (degrees from the model's +Y, clockwise), exposure, sun strength, sky haze, fill light, glow on
bright areas, distance haze and the ground (grass, paving, concrete, asphalt, none). **Lens**: field of view, with the
matching focal length on a full-frame camera.

## Photo

- **Render image**: the view on screen at the chosen size (Full HD, 1440p, 4K, portrait, draft), as **JPG** or **PNG**, at the
  chosen quality (samples per pixel: each sample is a slightly shifted pass, averaged, for clean edges). Before it renders,
  the studio waits until every cell this camera needs is in full detail, so an image never shows the overview.
- **Render the ticked views**: one image of every view ticked in Views.

## Video

The strip under the model holds the video's views in order, as in Twinmotion:

- **＋ Add view** adds the view on screen as the next stop, with a small picture of it. Click a stop to go to it; ⟳ replaces
  it with the view on screen; ✕ removes it.
- Between two stops: the seconds the move takes, and ⟶ (a smooth move) or ✂ (a cut: the picture jumps to the next view and
  a new shot starts).
- **From views** makes stops from the ticked views (or all saved and Navisworks views); **Orbit** makes a turn around the
  point you look at. **▶ Play** previews in the view.
- **Render MP4 video**: frame by frame at 24, 30 or 60 frames a second and the chosen size and quality, each frame waiting
  for its detail. The result is a real **MP4 (H.264)**.

How the MP4 is written: the browser's own H.264 encoder (WebCodecs, in Edge and Chrome on Windows) encodes the frames and
`studio/lib/mp4-mux.js` writes the file, so nothing else has to be installed. A browser without an H.264 encoder falls back
to FFmpeg on this PC (the frames go to the studio server), and without FFmpeg the PNG frames are kept and the studio says
where.

## Results

Rendered images and videos are listed under **Results** with a small picture, a link and a download button, and are saved in
`renders/studio/<date>/` in the BIMja Render folder. Without the studio server they download in the browser.

## Projects

**Save project** keeps which models are open, the materials and rules, light, views, videos, the camera and the workspace
under a name on this PC (`projects/_studio/<name>.json`). **Projects** lists them; opening one opens its models from the
Library when they are still there and tells you which ones to add by hand. The studio also remembers the last settings for
each set of models in this browser and restores them when the same files are opened again.

A **BIMja project** (`.BIMjaApp`, written by the add-in's **Project** button) is one small file that names the Navisworks
file, the last export's .bimja files and the studio project of the same name. *Save project as* in that dialog writes it
and has the open studio page save its setup under that name; *Open project* opens the Navisworks file, starts the studio
when needed and opens the studio project (or, when there is none yet, the exported files). The file holds paths and
names only, no geometry, and stays on this PC. It is opened from the Project dialog; double-clicking it in Explorer is
not set up.

## Limits

- Selecting, highlighting and material edits show on cells in detail, not on the overview.
- Textures from the source are not carried: colours and material names come from Navisworks, textures from the studio.
- Not in this version: artificial lights (light fittings), people and vegetation assets, depth of field, clouds, reflections
  computed per object (reflections come from the sky), two-point perspective correction.
- Render speed depends on the graphics card: a 4K image with 16 samples draws the scene 16 times at 4K; a 60-second video at
  30 frames a second is 1,800 frames. A long 4K video is held in memory until it is written.
- Tested in headless Chrome with software WebGL in CI (`tests/studio-browser.mjs`: opening, adding and removing models, the
  tree, the material editor, JPG and PNG images, an MP4 that plays back, an update from the add-in, project open and save,
  material sync through a stand-in for Navisworks), and on invented models only. Frame rates on a real
  graphics card and a real heavy model have to be measured on that PC (docs/handover/04-acceptance.md has the table).

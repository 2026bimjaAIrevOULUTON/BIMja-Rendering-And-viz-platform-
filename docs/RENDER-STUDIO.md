# The local rendering studio

`render.html`, served on this PC by `bimja-render studio` (or `serve`), is the rendering studio for `.bimja` files: the
final step of the route **Navisworks → BIMja: Export .bimja → studio**. It runs in Chrome or Edge, needs no AI and no
internet (three.js is served from this PC's `node_modules`), and streams very large models (format: [BIMJA-FORMAT.md](BIMJA-FORMAT.md)).

```
node bin/bimja-render.mjs studio     # prints and opens http://127.0.0.1:7788/render.html#token=...
```

## Opening models

- **Open .bimja**: pick one or more files on this PC. They are read in place (nothing is copied or uploaded), by byte range.
- **Library**: .bimja files in the projects folder, the add-in's export folder (`Documents\BIMja\navisworks-exports`) and
  folders listed in `BIMJA_FILES`. Tick every file of a batched export to open them together.
- `render.html?open=<file name or library id>,...` opens files at start (for links from another app).

Batches of one export share an origin offset and line up in place; files of different exports are moved by the difference of
their offsets.

## What happens while it loads

1. The overview of every file loads first (about 2 million triangles for the whole model at most) and is always drawn.
2. The model is divided into cells. Cells near the camera and large on screen load their full detail in a background worker,
   within the **Triangles in full detail** budget (15 million by default: lower it on a laptop, raise it on a strong GPU).
3. A cell's overview is replaced by its detail in one frame, and comes back before the detail is removed. So there are no
   empty areas and no flicker. Detail is kept a little past the budget, so moving back and forth reloads nothing.

The counter at the bottom right shows cells in detail, triangles in detail and in the overview.

## Moving, looking, picking

- Orbit (drag, right-drag to pan, scroll), Fly and Walk (eye height): W A S D, Q E down and up, Shift faster, drag to look.
- **Views**: the viewpoints saved in Navisworks, and views you save here (**Save view**). **Whole model** frames everything.
- **Sun and sky**: time of day, date, latitude and project north (degrees from the model's +Y, clockwise); the sky, sun
  light, shadows and reflections follow. **Look**: High (shadows and ambient occlusion), Medium, Fast.
- Click an element that is in detail to see its name, class, category, selection tree, batch and properties.

## Materials (right panel)

- **Automatic materials by component** (on by default): what an element is decides its look, with the same rules and colours
  the Blender renders use (`studio/lib/material-rules.js`): roads asphalt, road markings, paving, glazing and curtain walls
  glass, mullions aluminium, railings black metal, roofs and cladding metal, ducts and trays galvanised, pipes painted, plant
  and racks equipment, steel framing, columns and slabs concrete, walls white render, planting grass, furniture timber.
- **Rules**: pick elements by Navisworks material, category, class, layer, name, source file or batch ("contains", `*` for
  all) and give them a library material, optionally with your own colour. Later rules win; rules win over automatic ones.
  **From selected** fills a rule from the clicked element's category. **Hide match** hides what a match picks.
- Library materials carry textures drawn on this PC (concrete, plaster, brick, timber, stone, granite, paving, grass,
  asphalt), laid at real size in metres on any element.

While materials change, cells in detail are rebuilt; their overview covers them for that moment.

## Light and environment

Presets (Clear day, Soft morning, Golden hour, Overcast, Dusk), exposure, sun strength, sky haze, fill light, glow on bright
areas (bloom), distance haze, and the ground (grass, paving, concrete, asphalt, none). The sun position comes from the left
panel (time, date, latitude, project north).

## Cameras and walkthroughs

- **Lens**: field of view, with the matching focal length on a full-frame camera.
- **Walkthroughs**: **New**, then **Add view** for each key (the current camera, a set number of seconds after the last);
  edit each key's time, go to it, or remove it. **From all views** strings every saved and Navisworks view together;
  **Orbit** makes a turn around the point you look at. **Play** previews in real time. The camera follows a smooth curve
  through the keys.

## Render

- **Render still**: the current view at the chosen size (Full HD, 1440p, 4K, portrait, draft) and quality (samples per pixel:
  each sample is a slightly shifted pass, averaged, for clean edges). Before it renders, the studio waits until every cell
  this camera needs is in full detail, so a still never shows the overview.
- **Render video**: the selected walkthrough, frame by frame at 24, 30 or 60 frames per second, each frame waiting for its
  detail. Frames go to this PC and FFmpeg joins them into an MP4 (H.264). Without FFmpeg the PNG frames are kept and the
  studio says where.
- **Queue still / Queue video** and **Render queue**: several stills and videos one after another.
- Output: `renders/studio/<date>/` in the BIMja Render folder; links appear under the buttons.

## Studio scenes

**Save** keeps materials, rules, light, views, walkthroughs, the render queue and the camera under a name on this PC
(`projects/_studio/<name>.json`); click a saved scene to load it. The studio also remembers the last settings for each model
(by its batch set) in this browser and restores them when the same files are opened again.

## Limits (version 1)

- Picking works on cells in detail, not on the overview.
- Textures from the source are not carried: colours come from Navisworks, or from the studio's materials.
- Not in this version: artificial lights (light fittings), people and vegetation assets, depth of field, clouds, reflections
  computed per object (reflections come from the sky), two-point perspective correction.
- Render speed depends on the GPU: a 4K still with 16 samples draws the scene 16 times at 4K; a 60-second video at 30 fps is 1,800 frames.
- Tested in headless Chrome with software WebGL in CI, and on invented models only. Frame rates on a real GPU and a real
  heavy model have to be measured on that PC (docs/handover/04-acceptance.md has the table).

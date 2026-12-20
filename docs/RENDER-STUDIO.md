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

## Limits (version 1)

- Picking works on cells in detail, not on the overview.
- Textures from the source are not carried; colours come from Navisworks.
- Tested in headless Chrome with software WebGL in CI, and on invented models only. Frame rates on a real GPU and a real
  heavy model have to be measured on that PC (docs/handover/04-acceptance.md has the table).

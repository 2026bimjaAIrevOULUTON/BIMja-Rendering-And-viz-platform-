# Reference pictures on the site (site plan, aerial photo, PDF page)

A picture laid flat over the model, placed from places you know in both. Use it to check a model against a site plan,
to give a film a readable ground, or to line up surroundings by eye.

- **Only the picture is placed.** The model, its geometry and its shared coordinates are never moved or scaled.
- **A visual reference, not a survey.** Do not read coordinates or distances for engineering from it, and never work
  out a latitude and longitude from a picture. The site's place on the Earth is a separate thing (`site.set`,
  `site.align` with survey points).
- **It stays on this PC.** The picture file is kept by the app under `projects/_studio/overlays` and goes into a
  `.bimjaapp` project file, so the project opens whole on another PC. Nothing is sent anywhere.

Pictures: PNG, JPG or WebP. A PDF is refused with what to do: save the page you need as a PNG or JPG first (in a PDF
reader: Export, or a screenshot of the page).

## In the studio

**Timeline > Site: place, surroundings, map and intro > Reference picture.**

1. **Add a picture.** It appears over the model's footprint, not placed yet.
2. **Place with points.** Click a place on the picture (a building corner, a gate, a road crossing), then the same place
   on the model. Three places or more, spread out and not on one line. The list shows how far off each point is once
   three are in. Tick **check** on an extra point to measure the fit without using that point. You can also type a
   point's model x and y. **Place the picture.**
3. **Look from above** to compare, with the **See-through to solid** slider. **Height** lifts the picture above the
   roofs or lays it under the model. **Adjust** turns and moves it by hand.
4. **Approve** keeps the placement with the project as the approved one. Any later move takes the approval back.
5. **Undo** takes back the last change; **Reset** puts the picture back as it was added (and Undo brings it back).

## As commands (JSON file or MCP)

| Command | What it does |
|---|---|
| `overlay.add { path, name, points?, opacity?, elevation? }` | Add a picture from this PC. With `points` it is placed at once. |
| `overlay.align { name, points }` | Place it from control points. The receipt has the fit. |
| `overlay.set { name, opacity, elevation, on_ground, visible, rotate, scale_by, move, approve, note }` | How it is shown, corrections by hand, and the approval. |
| `overlay.list { name?, compare? }` | Read back. `compare: true` looks straight down on it, north up. |
| `overlay.undo`, `overlay.reset`, `overlay.remove` | Take back, start again, take out. |

The handover's names run as the same commands: `site.overlay.add`, `.align`, `.set`, `.get`, `.compare`, `.approve`,
`.undo`, `.reset`, `.remove`.

A control point is `{ "name": "Gate", "image": [u, v], "model": [x, y], "check": false }`: `image` in pixels from the
picture's top left corner (v counted down), `model` in metres. Example: `examples/site-overlay.example.json`, with the
invented plan `examples/site-plan-invented.png` for the invented data centre (`bimja-render demo data-centre`).

### What the fit tells

```json
"fit": {
 "points": [{ "name": "Gate", "image": [120, 480], "model": [5, 0], "placed": [5.02, -0.01], "off_m": 0.022 }],
 "control": { "count": 4, "rms_m": 0.02, "max_m": 0.03 },
 "check": { "count": 1, "rms_m": 0.05, "max_m": 0.05 },
 "span_m": 271.4,
 "quality": "good"
}
```

- `off_m` is what is left over at each point after the best shift, turn and one scale. The picture is never sheared or
  stretched, so a perspective photo or a plan that is not to one scale shows as large leftovers.
- `quality`: good (the largest leftover is within 0.5 m or 0.5 % of the points' span), fair (within 2 m or 2 %), poor.
- Warnings: points nearly on one line, two points at the same place, a mirrored picture, points that do not agree (the
  worst is named), three points alone (they always fit: add a check point), check points further off than the control
  points.

Show the person the dry run (`render_studio_run { dry_run: true }`) with the fit and the warnings, let them compare
from above, and send `approve: true` only after they agree.

### Read back

`overlay.list` (and `scene.context` under `reference_pictures`) gives, per picture: `placement` (metres a pixel, turn,
the four corners in the model), `elevation_m`, `opacity`, `points` with `off_m`, `fit`, `adjusted_after_points`,
`approved` (time, placement, fit, note), `undo_steps`, and `model_moved: false`.

## Command files that say what they need

A walkthrough file that names a saved view only works where that view exists. Two ways to make that safe:

- **Self-contained:** write the camera into the file (`view.save` with `position` and `target` before it is used,
  `video.add` with `keys` instead of `views`). `examples/walkthrough-self-contained.example.json`.
- **Declared:** list what the file needs. The studio refuses the file with a plain message when one is missing, before
  anything runs.

```json
{ "format": "bimja-studio-commands", "version": 1,
  "requires": { "models": ["Office"], "views": ["Gate"], "videos": [], "pictures": ["Site plan"] },
  "actions": [{ "do": "video.add", "name": "Approach", "views": ["Gate", "Lobby"] }] }
```

Every check answers with `dependencies`: `self_contained`, `needs` (views, videos, pictures, models with the first
action that uses each), `declared`, `undeclared`, and notes on files read from this PC. A dry run warns about what is
used without being made or declared. Views and videos made by a file are saved with the project (and with the model's
settings in this browser), so a later file finds them after the studio is opened again.

## Checking a file without the studio

```
node bin/bimja-render.mjs commands check walkthrough.json        (exit code 1 when it is not valid)
node bin/bimja-render.mjs commands catalogue --out catalogue     (every command and MCP tool with its schema)
```

The same check is the MCP tool `render_studio_check`. The catalogue gives each command its class (read or write),
whether it is slow, what must be there first, what needs the person's yes, how to read the result back and how to
take it back.

## Tests

`node tests/site-overlay.mjs`: the fit, the picture store and its routes, pictures inside a project file, the
dependency check, the catalogues, the example files and the validator. With `BIMJA_CHROME` set it also runs the real
studio page: a picture is added, placed, adjusted, undone, approved, saved and opened again, the three example files
run (the raw clip is rendered to an MP4), and the model's bounds are shown not to change.

Not tested: a real site plan against a real Navisworks model, and pictures larger than the graphics card's texture
size (they are drawn at 4,096 pixels a side; the control points still count in the picture's own pixels).

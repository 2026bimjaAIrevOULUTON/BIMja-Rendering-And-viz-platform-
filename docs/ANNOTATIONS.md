# Annotations

Labels, numbered pins, dimensions, areas, routes and titles on the model, in the rendering studio (`render.html`,
workspace **Annotate**). An annotation is tied to a place of the model, so it follows the camera. The same drawing is
used over the view and in photos, videos and films. Annotations are saved with the project (also in a `.bimjaapp` file).
The model file is never changed, and nothing leaves the PC. A project saved before annotations existed opens as it was.

## By hand

| Tool | What to do |
| --- | --- |
| Label | Click a part. Without a typed text the label takes the part's name. |
| Pin | Click each place; the pins number themselves. |
| Dimension | Click the two ends: straight, level distance, or height difference. |
| Area | Click the corners; Enter or a double click closes it. Its size in plan is shown. |
| Route | Click along the way; Enter or a double click ends it. Its length is shown. |
| Title | Type the text, then press Title. It sits on the picture, not on the model. |

You can still drag to turn the model while a tool is on. Drag a label to move it; **Place by itself** lets the studio
find a free place again. **Label the selected part** labels what is selected in the view or the model tree. **Label what
is in view** puts one label on each category, service, discipline, layer (and so on) that can be seen from the camera.

Each annotation can show always, only in one saved view, or only in a video or a clip, between two times of it. When
the model stands in front of its place it can stay, go faint or hide. A section box takes away the annotations of what
it cuts away. Annotations without a time do not show in the site intro from the globe.

**Draw in photos, videos and films** switched off gives a clean version of everything rendered.

Distances are measured between the places given on the drawn model. They are for presentation, not a survey.

## By command

`annotation.add`, `annotation.set`, `annotation.list`, `annotation.auto`, `annotation.remove`, `annotation.style`, in a
command file, through the MCP tools (`render_studio_run`) or from the studio chat ("label the services", "title Phase 1").

```json
{ "format": "bimja-studio-commands", "version": 1, "name": "Annotated photo",
  "actions": [
    { "do": "annotation.auto", "by": "service", "max": 8, "view": "DC overview" },
    { "do": "annotation.add", "kind": "title", "name": "Title", "text": "Cooling plant", "detail": "Presentation picture", "place": "bottom-left" },
    { "do": "annotation.add", "select": { "name": "Generator 1" }, "name": "Generator", "detail": "Standby power" },
    { "do": "annotation.add", "kind": "dimension", "name": "Depth", "points": [[0, 0, 0], [0, 42, 0]] },
    { "do": "annotation.list", "view": "DC overview" },
    { "do": "render.photo", "view": "DC overview", "name": "cooling" },
    { "do": "render.photo", "view": "DC overview", "name": "cooling-clean", "annotations": false } ] }
```

- `at` or `points` are metres, z up, in the model's frame. `select` points at the middle of the top of those elements.
- `{length}` and `{area}` in `text` or `detail` are filled in from the points, so a figure is measured, never typed.
- Leave `offset` out: labels keep clear of each other by themselves, and move smoothly in a video.
- `when: { "video": "Approach", "from": 2, "to": 6 }` shows it only in those seconds, with a short fade.
- `annotation.list` answers with `layout`: which annotations are in the picture, their places in pixels, and `problems`
  (one lies over another, or runs outside). Read it before rendering, and correct what it names.
- `history.undo` takes the last change back; the actions of one command file are one step.

Code: `studio/lib/annotations.js` (checks, projection, drawing; plain code), `studio/lib/render-annotate.js` (the
workspace), `studio/lib/history.js` and `render-history.js` (undo), `studio/lib/render-palette.js` (Ctrl+K). Tests:
`node tests/annotations.mjs`, and with `BIMJA_CHROME` set `node tests/annotations-browser.mjs`.

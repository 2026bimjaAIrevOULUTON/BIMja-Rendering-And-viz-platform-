# City builder, ArcGIS satellite pictures and instructions from GitHub

All three are in the rendering studio (`render.html`). A presentation backdrop, not a survey.

## City builder

Workspace **Timeline**, section **Site**: give the site's latitude and longitude, then press **Build the city**. Around
the model come tinted buildings with windows, pavements, roads, water, green, trees and street lamps.

| Data | How it gets in |
| --- | --- |
| OpenStreetMap | asked for the area around the site when you press the button. That tells the service where the site is. The answer stays on this PC, so a saved project opens without the internet. |
| Overture Maps buildings | **Add a building file**: GeoJSON, for example from the `overturemaps` command line tool with a box around the site |
| Microsoft Building Footprints | the same button: GeoJSON lines, also `.gz` |
| Google Open Buildings | the same button: CSV with outlines, also `.gz`; outlines Google is less sure of (under 0.65) are left out |

A file is read on this PC and cut to 3 km around the site; nothing of it is sent anywhere. Where the file and
OpenStreetMap both have a building, the file's is drawn. The credit each provider asks for is shown in the view and in
what is rendered.

What is real: outlines, road lines, water, green, trees and lamps, as mapped. What is not: windows, pavements and the
size of trees are indicative. A building without a height in the data gets one from its storeys, or a guess from its
kind; the studio says how many were guessed. **Fill empty streets** puts grey blocks where nothing is mapped: they are
made up, and the credit line says so.

By command: `city.build { radius_m, buildings_file, infill, trees, street_lamps, openstreetmap, look, credit }`.
`openstreetmap: false` uses the file alone and asks nobody. `site.context { surroundings: false }` takes the city out.

## ArcGIS satellite pictures with your own key

Under **Timeline**, **Site**: type the **ArcGIS key** from your own ArcGIS Location Platform account (it needs the
basemaps privilege), then choose *Satellite pictures (ArcGIS, my own key)* for the map on the ground, for the live
globe, or both. A wrong key is said in words. By command: `site.context { map: "arcgis", globe: "arcgis" }`.

The key stays in the browser it was typed in. It is not in the project, the `.bimjaapp` file, a command file or a
receipt, and it goes to Esri only. Use counts against your own account. Esri's credit line is drawn in the view and in
what you render: leave it there, and check Esri's terms for what you publish.

## Instructions (JSON) from a GitHub link

The **{ }** dialog takes a file, pasted text, or a link to a JSON file on GitHub (`github.com/.../blob/...`, a raw link
or a gist). The app reads the file, checks it and shows what each action would do. Nothing runs until you press **Run**.
For an assistant: `url` on `render_studio_check` and `render_studio_run`, with `dry_run: true` first.

Only public files, only from GitHub, only JSON, 8 MB at most; no sign-in is used or asked for. A public repository can be
read by anyone: never put client names, project data or locations in a file there. For those, import the file from the PC.

Code: `studio/lib/city.js`, `studio/lib/site-context.js`, `studio/lib/render-context.js`, `src/open-buildings.js`,
`studio/lib/arcgis.js`, `src/command-link.js`. Tests: `node tests/city.mjs` (the real studio too when `BIMJA_CHROME` is
set). The tests use invented data and stand-in services: the live services were not reached from the test machine.

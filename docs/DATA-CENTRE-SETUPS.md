# Data centre setups, role skills and updates from the repository

Three parts that work together so a data centre picture or film comes out well shown and technically correct:

1. **Setups**: ready-made looks and a chaptered film for data centre models, in the rendering studio's chat and as MCP tools.
2. **Role skills**: design manager, VDC lead, discipline lead and engineering review. Claude (with the BIMja Creative
   Studio plugin) follows them; the studio's chat uses their short briefs.
3. **Updates from the repository**: newer skills and setups are fetched from this repository online, shown to the
   person, and installed only when they confirm. No new zip, no reinstall.

Nothing here changes the model files: every look is a presentation override in the studio, and every picture is a
presentation image of a model, not a survey or engineering output.

## Try it on the invented data centre

1. Start the studio as usual (`START-RENDERING-STUDIO.cmd`, or `node bin/bimja-render.mjs studio`).
2. Open the studio chat (speech bubble in the toolbar) and type **data centre demo**, then press **Run**. The app writes
   an invented data centre (`projects/demo-data-centre/invented-data-centre.bimja`: a data hall with 240 racks in hot and
   cold aisles, CRAH units, roof chillers, chilled water, electrical rooms with UPS A and B, a generator yard) and opens it.
   From a shell: `node bin/bimja-render.mjs demo data-centre`.
3. Type the setups one at a time and press **Run** after reading each plan:
   **data centre overview**, **white space**, **hot and cold aisles**, **cooling**, **power chain**, **mep coordination**,
   **section through the data hall**, then **data centre overview** again and **data centre film**.
4. **play timeline** to watch the film in the view, then **render film** for the MP4 (say the frames first: 56 s at
   30 fps is 1,680 frames).

The same works on a real model: the setups find each part by the names the model already has.

## The setups

| Say in the chat | Setup | What it does |
|---|---|---|
| data centre overview | `dc-overview` | A material for every recognised part (racks, containment, raised floor, plant, generators, electrical rooms, roads, fence), late-morning sun, whole model framed, view "DC overview". |
| white space | `dc-white-space` | Only the data hall: racks, containment, raised floor, CRAH, trays, busway; section box around the racks; view "White space". |
| hot and cold aisles | `dc-aisles` | Cold aisle containment blue `#2f7fd8`, hot aisle red `#d8452f`, racks black; view "Hot and cold aisles". |
| cooling | `dc-cooling` | Architecture hidden; chillers, heat rejection, pumps, CRAH, AHU, ducts; chilled water supply `#1f5fbf`, return `#6fa8ff`, condenser water `#2e9e5b`. |
| power chain | `dc-power` | Generators yellow, UPS orange, switchgear and transformers grey, batteries dark grey, trays yellow; A path red, B path blue. |
| mep coordination | `dc-mep-coordination` | One colour per discipline: mechanical blue, electrical orange, containment yellow, fire red, plumbing green, structure grey. Not a clash test. |
| section through the data hall | `dc-section` | Everything shown, section box around the data hall with 4 m margin. |
| data centre film | `dc-demo-film` | Six chapters with fades: campus orbit, generator yard, cooling plant, electrical rooms (cut open), data hall (cut open), closing view. Builds videos and timeline; renders nothing. |

**data centre setups** lists them in the chat. Each answer says what was found (and by which category, layer or tree
branch), what is missing and left out, the legend, and the checks to make before a picture is issued (for example: rack
fronts face the cold aisle; the aisle colours are not an airflow or CFD result; A and B never share a colour).

### How parts are found

Each part (racks, CRAH, chillers, UPS, ...) has a list of words: the recognition classes of the Navisworks tools
(`src/navisworks-scene.js`, `CLASSES`) plus the pack's own classes (cold and hot aisle, chilled water supply and return,
condenser water, fire protection, A and B power, busway, plumbing). A part is matched against the open model's
categories, IFC classes, layers and file material names; when none names it, against the model tree's branches (the
studio's chat sends the tree four levels deep). A model whose racks are a category "Specialty Equipment" with the type
"Server Rack 42U" is found through the tree branch. A part nothing names is listed as missing and left out: the setup
never guesses. Rename it in the model, or select it in the tree and use `material.set`.

### Writing a setup

Setups are data in `skills/data-centre/setups.json` (format `bimja-setups`, version 1). A step is one of:

- `{"paint": "racks", "material": "server rack", "color": "#rrggbb"}`: a library material (see the Materials panel);
- `{"hide": [...]}`, `{"only": [...]}`, `{"section": [...], "margin": 2}`, `{"frame": [...]}`: classes by id;
- `{"view": "name"}`, `{"note": "text"}`;
- `{"move": {"name", "kind", "amount", "seconds", "around": [...]}}` and `{"clip": {"video", "in", "fade"}}`;
- `{"do": ...}` for one of `material.mode`, `material.reset`, `display.set`, `light.set`, `camera.frame`, `section.clear`,
  `visibility.set`, `timeline.clear`, `message`, `playback.stop`.

A setup can never render, open or save projects, open models, or call the map service: those stay the person's own
steps. `required` on a step, and `needs_one_of` on a setup, stop it with a plain message when the model lacks the parts.
After a change run `node tests/data-centre.mjs` and `node scripts/skills-catalog.mjs` (raise `pack_version` first).

## Role skills

| Skill | Use it for |
|---|---|
| `bimja-design-manager` | Brief (audience, length, outputs, deadline), shot list from the setups, two review gates (play, then technical), render, hand-over names and labels. |
| `bimja-vdc` | Model readiness: disciplines present, coordinates, failed parts, placeholders, recognition through `render_studio_setup`, site from survey data, looks as command files with receipts. |
| `bimja-discipline-lead` | Each discipline checked in its chapter: counts in view against the design, systems not mixed, legend matches, nothing implied. |
| `bimja-engineering` | Last check before issue: cooling path, aisle orientation, A/B power, redundancy, no implied analysis results, labels. |

They are in `plugin/skills/` (so the plugin installs them) and listed in `skills/catalog.json`. With the plugin, Claude
reads the newest one with `studio_skill {id}`. In the studio chat, naming a role ("vdc check", "design manager brief",
"engineering review") gives its brief; with a local model, the brief is added to the model's instructions.

## Updates from the repository

- Chat: **skills** (what is on this PC), **check skill updates** (fetches and shows what is newer), then
  **install skill updates `<code>`** with the code the check gave.
- MCP: `studio_skills`, `studio_skills_check`, `studio_skills_install {code}`, `studio_skill {id}`.
- Shell: `node bin/bimja-render.mjs skills [list | check | install <code> | show <id> | reset]`.
- HTTP (same token as the app): `GET /api/render-studio/skills`, `POST /api/render-studio/skills/check`,
  `POST /api/render-studio/skills/install {code}`, `GET /api/render-studio/skills/<id>`, `GET /api/render-studio/setups`.

Safety:

- One source: `https://raw.githubusercontent.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-/main/`.
  Any other address is refused (`BIMJA_SKILLS_SOURCE` may only name a server on 127.0.0.1, for tests).
- `skills/catalog.json` names each file with version, size and SHA-256. A file that does not match, is not `.md` or
  `.json`, or lies outside `skills/` and `plugin/skills/` is refused; a setups pack must also pass the checks above.
- Nothing is installed until the person has seen the list and confirmed with the code (valid for an hour). Files are
  instructions and data; nothing fetched is ever run.
- Installed files go to `%LOCALAPPDATA%\BIMja\skills` (Windows) or `~/.bimja/skills` (`BIMJA_SKILLS_DIR` to change).
  Each is checked against its recorded hash every time it is read. Delete the folder (or `skills reset`) to go back to
  the versions shipped with the app. The existing install, saved projects and `.BIMjaApp` files are not touched.

Publishing an update: change the skill or setups file on a branch, run `node scripts/skills-catalog.mjs --bump` (skills)
or raise `pack_version` (setups) and run it, then `npm test`, then merge to main. PCs see it at their next check.

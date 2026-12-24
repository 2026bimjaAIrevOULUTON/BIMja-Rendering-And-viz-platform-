---
name: creative-studio
description: Use when the person wants to open, show, present or render a BIM model with BIMja Render, or asks to open the BIMja studio, the real-time viewer or the chat. Launches the local web app and drives what they see.
---

# BIMja Creative Studio

BIMja Render is a web app that runs on the person's own PC (127.0.0.1, protected by a token). This plugin starts it from
their clone of the repository and lets you steer it while they watch.

0. For anything to be rendered, filmed, annotated or presented, follow the `bimja-brief` skill first: a few questions,
   agreed requirements, a check against the model, then the output.
1. `studio_launch` starts the app (or finds the one already running) and returns a link. Give the person the link; pass
   `open: true` only when they are at this PC and asked you to open it. The app stops when this Claude session ends,
   unless they started it themselves with `npm start`.
2. `studio_projects` lists the projects: an `id` for `studio_show` and an absolute `folder` for the `viz_*` tools.
3. `studio_show` changes every open tab: `{project}` opens it in the real-time viewer, `{viewpoint}` jumps to a saved
   view, `{path}` plays a walkthrough, `{sun_hour}` sets the time of day, `{mode: "walk"}`, `{message}` shows a note.
   After `viz_set_material`, `viz_set_visibility`, `viz_set_viewpoint` or `viz_set_path`, call `studio_show {reload: true}`.
4. A GLB to show (for example Navisworks → Datasmith → Unreal → GLB): `gltf_inspect {file}`, pass on its verdict, then
   `viz_project_update {project, from: [".../arc.glb", ".../str.glb"]}` (several files federate) and `studio_show {project}`.
   The person can also use Import IFC / USD / GLB and Add GLB in the viewer. See docs/GLB-ROUTE.md.
5. Renders: `viz_render_jobs` writes the jobs and an estimate. Tell the person the frames and time and get their yes
   before `render_start`. Cloud renders (`render_cloud_start`) run on GitHub under their account: ask first.

6. The rendering studio (`render.html`: materials, views, camera paths, section box, timeline, JPG, PNG and MP4) is
   driven with command files, plain JSON. `render_studio_commands` lists every command with its schema and what is not
   supported yet; `render_studio_context` says what the person has open (models, categories, tree branches, views with
   positions, videos, material names). Write the file, call `render_studio_run` with `dry_run: true`, show the person
   what each action will do and any warning, then run it. Before a render say the frames and the size. A long render
   answers `running` with an id for `render_studio_receipt`; `render_studio_cancel` stops it. Without MCP, give the
   person the JSON as a `.json` file: they import it with the **{ }** button (Commands) in the studio. A camera path is
   a file with one `video.add`. For MEP and data-centre models run `scene.inventory` (by service) before choosing
   materials, then `material.services` or selects by `service`; tell the person what stayed unclassified. `project.save` with a `path` ending in `.bimjaapp` writes the whole project (models
   inside) as one file the person can move to another PC; tell them the `file`, `revision` and anything in
   `not_embedded` from the receipt. Discover, never assume: the studio's address is the link it printed (port 7788 unless
   the person chose another), and the models, views and videos are whatever `render_studio_context` returns now.
   `render_studio_diagnostics` gives measured figures (geometry against the budget, frame time, each camera path in
   metres, seconds and average speed, what was drawn against what steadying made of it, clips against their videos):
   read it before explaining a long or odd camera path. A walk at walking speed across a site runs for many minutes;
   `video.set {name, duration}` fits the same path into a film length. `video.move` makes an orbit, dolly, truck,
   crane, pan, tilt or static shot as a video; `timeline.trim`, `timeline.split`, `timeline.copy`, `timeline.move` and
   `timeline.remove` cut and order clips. `playback.start` (then pause, seek, speed, stop) plays a video or the
   timeline in the view without rendering: use it to show the person a path before a long render. For a film that
   opens on the globe, ask the person for the site's latitude and longitude (never guess them), then `site.set` and
   `timeline.intro`; the globe is a stylised one drawn in the studio, with no map pictures. When the person gives survey
   data or the model is in shared coordinates, place the site with `site.align` (survey points known in the model and
   on the map, or `model_crs`; never guess a UTM zone) and pass on its fit and warnings. `site.context` brings in the
   surroundings from OpenStreetMap and a map on the ground: it sends the area around the site to the map service, so
   show its dry run and get the person's yes first. `site.context {globe}` puts the model on the live globe (real map
   pictures on a true Earth; `google` is Google's 3D tiles with the person's own key, for looking only and left out of
   renders). Say an action was done only when its receipt
   row says `ok`. Details: docs/STUDIO-COMMANDS.md.

   Annotations: `annotation.auto` and `annotation.add` (labels, pins, dimensions, areas, routes, titles) are drawn in
   photos, videos and films too; read `annotation.list {view}` and correct `layout.problems` before a render, and use
   `annotations: false` for a clean copy. `city.build` makes the city around the site from open building data (it asks
   a map service, so get a yes first). `render_studio_run` also takes `url`, a public JSON file on GitHub: always with
   `dry_run: true` first. `history.undo` takes the last command file back.

7. Data centres: `render_studio_setups` lists ready-made setups (overview, white space, hot and cold aisles, cooling and
   MEP, power chain, MEP coordination, section, a chaptered demonstration film). `render_studio_setup {setup}` turns one
   into a command file from the names in the open model and says what it found, what is missing, the legend and the
   checks; dry run it, show the person, then run. Never say a part is shown when the setup lists it as missing. To try
   it without a real model, the person types "data centre demo" in the studio chat (an invented data centre).
8. Role skills, newest first: at the start of a production call `studio_skills` and read the ones that apply with
   `studio_skill {id}`: `bimja-design-manager` (brief, shot list, review gates), `bimja-vdc` (model readiness, setups as
   command files), `bimja-discipline-lead` (each discipline shown correctly), `bimja-engineering` (technical review
   before issue). They also ship in this plugin; `studio_skill` gives the newer one when the person has installed an
   update. `studio_skills_check` fetches newer skills and setups from the repository online and lists them with a code:
   show the person the list and only after they agree call `studio_skills_install {code}`. Details:
   docs/DATA-CENTRE-SETUPS.md.

The app also has its own chat box (bottom right) that does the same from the browser, with a free local model through
Ollama or built-in commands. If `studio_setup` is the only tool, the repository isn't found yet: give the person its steps.

Rules: never print the token anywhere public; client models and renders stay in `projects/` (git-ignored); label renders
as presentation images, not survey or engineering outputs.

# BIMja Render: instructions for AI agents

People paste this repository's link into a chat and ask you to "set it up" or "render this". Do this:

1. **Clone and test.** `git clone https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-` then `npm test` (Node 20+, no install needed). `npm install` is optional: it adds That Open Company Fragments, three and web-ifc so Navisworks sends also produce `model.frag`.
2. **Check Blender.** `node bin/bimja-render.mjs engines`. If `blender-local` is not available, offer the user one of: install Blender 4.2+ from blender.org, or `pip install bpy` (Python 3.11+ matching the bpy wheel). Do not install software without asking.
3. **Connect MCP.** In Claude Code the repo's `.mcp.json` registers `bimja-render` when you work in this folder. Elsewhere add `{"command":"node","args":["<repo>/bin/bimja-render.mjs","mcp"]}` to the client's MCP config.
4. **Studio.** `node bin/bimja-render.mjs serve` prints a link with a token; give the user that link. Leave it running only while they use it.

Rendering with the tools: `render_engines` → `render_auto_shots {scene}` → edit shots → `render_estimate {job}` (tell the user frames and time before long jobs) → `render_start` → `render_wait`. Jobs and shots are documented in `src/job.js` and `studio/lib/shots.js`; examples in `examples/`.

Navisworks and viz projects (details in `docs/NAVISWORKS-BRIDGE.md`): `navisworks_status` → `navisworks_send_scene` (or `viz_project_update {project, from}` without Navisworks) → `viz_project` to see classes, categories and viewpoints → `viz_set_material`, `viz_set_visibility`, `viz_set_viewpoint`, `viz_set_path`, `viz_set_section_box` → `viz_view_state {action:"save"}` → `viz_render_jobs` → `render_estimate` and `render_start` on the jobs it wrote. Elements are chosen with a `select` object (`ids`, `ifc_class`, `category`, `discipline`, `layer`, `name`, `material`, `all`). Edits live in `viz.json` and survive model updates. Without MCP, call any tool with `node bin/bimja-render.mjs tool <name> '<json>'`.

Automatic walkthroughs from the open Navisworks model (details and exact formats in `docs/NAVISWORKS-WALKTHROUGH.md`): `navisworks_auto_walkthrough` does it all (site analysis → plan → saved viewpoints + animation in Navisworks → stills and video with Navisworks' renderer). Or step by step: `navisworks_site_analysis` → `navisworks_walkthrough_plan` → `navisworks_walkthrough_build` → `navisworks_render_video {plan_file}`. One viewpoint: `navisworks_viewpoint_save`; `navisworks_viewpoints` gives each view's `camera` (`pos`, `target`, `up`, `fov`). **Writing into the Navisworks file always takes two calls:** first without `confirm` (or with `dry_run: true`): nothing changes and you get a summary and a confirm code. Show the summary to the person; only after they agree, call again with `confirm` (and `dry_run: false`). Never write with a code the person hasn't seen the summary for. Positions are metres, z up, absolute model coordinates.

To have Navisworks render with its own renderer (Autodesk Rendering, with the materials and lights set in Navisworks): `navisworks_render_learn` once per PC, then `navisworks_render_still` or `navisworks_render_video`, then `navisworks_render_wait`. Details and what can't be automated: `docs/NAVISWORKS-RENDER.md`.

Open issues #10, #11 and #12 (Navisworks lines and points, the three-button ribbon, transport, support matrix, install and security): follow `docs/ISSUE-RESOLUTION-PLAN.md` step by step. It gives each issue's root cause, the files to change, the approach, the acceptance checks and the test commands, and points to tested reference code on branch `reference/issues-10-11-12`.

Rules:
- The agent listens on 127.0.0.1 with a token. Never bind it to other addresses or print the token anywhere public.
- Cloud renders (`render_cloud_start`) run on GitHub-hosted runners under the user's account: ask before starting one, and remind them the scene URL must be reachable by the runner (it becomes visible to anyone with that URL).
- Client or employer project data never goes into this public repository (examples use invented models only).
- Label renders as presentation images of a model, not survey or engineering outputs.
- Do not change files in `blender/` without keeping the GPL header; Blender runs as a separate program and is never imported into Node or the browser.
- Merge pull requests only when the owner asks.
- The Navisworks add-in's local API listens on 127.0.0.1 with a token in `%LOCALAPPDATA%\BIMja\navisworks-bridge.json`. Never print that token or send it anywhere. Sending from Navisworks replaces the project's `source/` and geometry; it never deletes viz edits.
- Never commit Autodesk DLLs. The add-in references them from the user's Navisworks folder.

Development: `npm test` runs `tests/core.mjs` (jobs, shots), `tests/agent.mjs` (HTTP agent security), `tests/mcp.mjs` (MCP protocol), `tests/navisworks.mjs` (export conversion, IFC, Fragments when installed), `tests/navisworks-render.mjs` (Navisworks render requests and jobs), `tests/navisworks-walkthrough.mjs` (site analysis, automatic walkthroughs, viewpoint writes) and `tests/viz.mjs` (viz edits and render jobs). The add-in's own tests: `dotnet run --project navisworks/tests -- <tmp dir>`; compile check without Navisworks: `dotnet build navisworks/src/BIMja.NavisworksBridge.csproj -p:NavisworksStubs=true`. Install on Windows (no admin): `navisworks\install.ps1`; the buttons are on Navisworks' *Tool add-ins* tab. Real Blender renders: `node bin/bimja-render.mjs render examples/pavilion.stills.json --out /tmp/r`.

# BIMja Render

A creative studio for BIM models. Open a model, set the sun, frame your shots and get:

- **Images**: stills up to 8K.
- **Videos**: orbits and camera paths, as MP4.
- **360° panoramas**: viewable inside the studio.
- **Interactive viewers**: a single HTML file that anyone can open.
- **Real-time fly-through of heavy models**: IFC files are converted to That Open Company Fragments and streamed in the browser, with a physical sky, sun shadows, ambient occlusion, trees and context massing, and fly or walk navigation.

The studio previews everything in realtime in the browser. For final output, the same shots are path-traced with **Blender**, either on your PC or in the cloud.

**On a Windows PC with Navisworks:** see [START-HERE.md](START-HERE.md). Download the zip, double-click `INSTALL-NAVISWORKS-ADDIN.cmd`, export .bimja from Navisworks, double-click `START-RENDERING-STUDIO.cmd`. No Git, no install of npm packages, no AI, no internet.

BIMja Render is one of the BIMja platforms. [BIMja](https://github.com/2026bimjaAIrevOULUTON/BIMja-platform) models, documents and coordinates the asset. BIMja Render turns that model into visual deliverables.

![The studio with the sample pavilion](docs/studio.png)

| Path-traced in Blender (Cycles) | 360° panorama, path-traced |
|---|---|
| ![Pavilion rendered with Blender](docs/pavilion-blender.jpg) | ![Panorama from under the dome](docs/pavilion-360.jpg) |

## The main route: Navisworks → .bimja → local rendering studio

```
Navisworks ──(BIMja tab: Export BIMja, whole or one file per model)──> .bimja ──(Library / Open / Add model)──> render.html on 127.0.0.1
```

- **.bimja** is BIMja's own model package: every item kept with its properties, repeated parts stored once, a light overview of
  the whole model, and detail in spatial cells that stream in where you look ([format](docs/BIMJA-FORMAT.md)).
- **The rendering studio** (`node bin/bimja-render.mjs studio`) opens .bimja files on this PC, shows the whole model at once and
  fills in detail without empty areas or flicker. Materials (automatic by component, or by rules), five display styles (Realistic, White model, Hidden line, Illustration, X-ray) with a picture that sharpens when the camera rests, light presets, sun and sky, cameras, walkthroughs, and stills and MP4 videos rendered on this PC. No AI and no internet needed ([guide](docs/RENDER-STUDIO.md)).
- Existing exports and GLBs from Unreal: `bimja-render bimja compile <folder | a.glb ...> -o out.bimja`.
- Setting it up on a Windows PC in one command, or copying it into another app with minimal assistant work: [docs/handover](docs/handover/README.md).

## How it works

```
             ┌──────────────── web studio (studio/) ────────────────┐
 BIMja  ──►  │ scene · sun dial · shots · timeline · outputs        │ ──► browser renders (instant)
 scene.json  └──────────┬───────────────────────────────┬───────────┘
                        │ same job (scene + look + shots + output)
              ┌─────────▼─────────┐            ┌────────▼──────────────┐
              │ PC agent          │            │ Cloud render          │
              │ 127.0.0.1 + token │            │ GitHub Actions runner │
              │ Blender / bpy     │            │ pip install bpy       │
              └─────────┬─────────┘            └────────┬──────────────┘
                        └──── PNG stills · MP4 · 2:1 panoramas ────┘
```

**Jobs.** A job is one JSON object holding the scene, the look (sun, sky, exposure), the shots and the output. A job renders the same way from the studio, from the CLI, from the MCP server and in the cloud. See [`examples/`](examples).

**Shots** are shared code (`studio/lib/shots.js`), so a camera path in the preview is exactly the path Blender renders. There are four kinds:

- `still`
- `orbit`
- `path`: a Catmull-Rom curve through keys
- `panorama`

**Blender is the main engine. It has two deployments:**

- **Blender on this PC.** `bimja-render serve` starts a small agent that:
  - listens on 127.0.0.1 only;
  - needs a token, which is printed in the link;
  - serves the studio;
  - runs Blender as a separate program, using either the Blender app or `pip install bpy`.

  Frames are resumable. The scene's geometry stays loaded between frames.
- **Blender in the cloud.** The [`Cloud render`](.github/workflows/cloud-render.yml) workflow installs `bpy` on a GitHub-hosted runner and renders the same job. The result comes back as a workflow artifact. Use it for long sequences while your PC does other work.

**Connectors.** The agent also reports which other tools are installed:

- **ZBrush:** files are exchanged as OBJ/FBX, because ZBrush has no open API for unattended use.
- **FreeCAD**
- **FFmpeg**

These are hand-offs, not remote control.

**Phones, tablets and where each render runs.** The studio works out what it is running on and uses that twice.

- **Layout.** On a phone the viewport sits on top and the panels move into three tabs (Scene & light, Shots, Render), with larger touch targets. Tablets get the viewport on top and two panels below. Desktop keeps the three columns. You can change the layout in **Engines → Layout**, or add `?layout=phone` to the address.
- **Where it renders.** With **Render with: Auto** (the default), each render goes to the browser, Blender on your PC or Blender in the cloud. The studio says which and why under the Render button. Pick any engine by hand to override it; your choice is remembered.

What it looks at, all read in the page and never sent anywhere:

| From the browser | From the PC agent (`/api/hardware`) |
|---|---|
| Phone, tablet or desktop: `userAgentData.mobile`, user agent, iPadOS touch, screen size, coarse or fine pointer | CPU model and cores, memory, load |
| GPU name and tier from WebGL (`WEBGL_debug_renderer_info`) and WebGPU adapter info and limits; largest texture | GPUs (`nvidia-smi`, then the system's own list) |
| CPU threads, device memory (Chrome only), battery and data saver (where the browser reports them) | Blender jobs running now; Blender renders on the CPU today |

The rule is a short list in [`studio/lib/device.js`](studio/lib/device.js), checked top to bottom; the first match decides. The numbers it uses are in `ROUTING` at the top of that file.

1. Interactive viewers → browser.
2. A glTF scene (not a BIMja render scene) → browser.
3. Phone or tablet without the PC agent: videos and anything over 9 megapixel-frames → cloud; the rest → browser.
4. Blender on the PC is already rendering → cloud.
5. The job would take more than 30 min on this PC (estimate scaled by its cores) → cloud, so the PC stays free.
6. Blender on the PC → PC.
7. Device saving power (low battery or data saver) and a heavy render → cloud.
8. A low-end GPU and more than 25 megapixel-frames → cloud.
9. Everything else → browser.

The cloud runner is not faster than a good PC; it takes long jobs off your machine. A phone cannot reach the agent on your PC (it listens on 127.0.0.1), so phones use the browser and the cloud unless you connect through an SSH tunnel.

## Run it on your PC and drive it by chat

The repository is the app. Clone it, start it, and tell it what to do in the chat box:

```bash
git clone https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-
cd BIMja-Rendering-And-viz-platform-
npm run setup      # viewer packages (Fragments, web-ifc, three); Blender and FFmpeg are optional
npm start          # opens http://127.0.0.1:7788/#token=… in your browser
```

Press **Chat** (bottom right) and type: `sample` (an invented pavilion to try it on), `projects`, `open pavilion`, `go to Hero`, `play Approach`, `sun 6pm`, `make walls glass`, `hide furniture`, `render`, then `start render`. The page follows: projects open in the real-time viewer, the camera moves, the sun changes.

- **Free by default.** With [Ollama](https://ollama.com) on the PC (`ollama pull gpt-oss:20b`, or `qwen3:8b` on smaller machines) the chat understands free-form requests and uses all of BIMja Render's tools. Nothing leaves your PC. Without a model it still runs the built-in commands above.
- **Any other model.** Set `BIMJA_CHAT_URL`, `BIMJA_CHAT_MODEL` and `BIMJA_CHAT_KEY` for any OpenAI-compatible server (LM Studio, OpenRouter, OpenAI and others) before `npm start`. The key stays in the app's process on your PC; you pay that provider for what you use.
- **From a shell:** `npm run chat -- "open pavilion"` talks to the running app.

### Plug it into Claude: BIMja Creative Studio

The plugin launches the app from your clone and lets Claude drive it while you watch (open a project, jump to a viewpoint, change materials, prepare renders). In Claude Code:

```
/plugin install bimja-creative-studio --marketplace 2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-
```

(Older Claude Code: `/plugin marketplace add 2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-`, then `/plugin install bimja-creative-studio@bimja`.) Set its **BIMja Render folder** to your clone, or start Claude Code inside the clone. Then ask "open BIMja Render". The tools are `studio_launch`, `studio_status`, `studio_projects` and `studio_show`, next to all the render and viz tools.

Other MCP clients can use the same server: `node <clone>/bin/bimja-render.mjs mcp` (stdio), or, while the app runs, `POST http://127.0.0.1:7788/mcp` with `Authorization: Bearer <token>` (MCP over HTTP). Details: [docs/CHAT-AND-PLUGIN.md](docs/CHAT-AND-PLUGIN.md).

## Quick start

You need Node 20+ and either Blender 4.2+ or Python with `bpy`. `npm run setup` installs and checks the rest (Fragments, web-ifc, three, `bpy` when possible) and reports anything missing, such as FFmpeg.

```bash
npx github:2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform- serve
# BIMja Render studio: http://127.0.0.1:7788/#token=…
```

Open the link. The sample pavilion loads. Choose a light, save a shot, pick an output and press **Render selected shot**. Use **Browser** for an instant result or **Blender on this PC** for a path-traced one.

To use your own model, export a render scene from BIMja:

```bash
node skills/bimja/scripts/render_scene.mjs project.bimja.json scene.json   # in the BIMja repo
```

Then use **Open scene** in the studio. glTF/GLB files also open, but Blender renders need the BIMja scene format.

### Heavy models: IFC to fly-through and film

```bash
npm run setup                                # once: npm packages, Blender bpy, FFmpeg check
bimja-render import model.ifc                # scene + model.frag + auto walkthroughs, in projects/<name>/
bimja-render import model.usdc               # OpenUSD too (pip install usd-core numpy): instancing, BIM attributes, cameras kept; or Import IFC / USD in the web viewer
bimja-render gltf inspect arc.glb            # GLB from Unreal (after Datasmith), Twinmotion or Blender: what it holds and what to fix
bimja-render import arc.glb str.glb --project projects/campus   # federate GLBs into one project (--add adds one later); or Import IFC / USD / GLB and Add GLB in the viewer
bimja-render serve                           # then open /fragments.html from the printed link (keep #token=...)
bimja-render viz render projects/<name> --quality draft    # Cycles jobs: stills, Drone, Approach, Interior walkthroughs
bimja-render render projects/<name>/renders/current/jobs/walk-Drone.json --out renders
```

The import works out the presentation for you from the model: Hero, Aerial and Entrance viewpoints; a drone orbit; a crane-style approach to the front door; an eye-height walk through the most open route on the main floors; trees, paving and white context massing from site footprints; ceiling lights inside; and a hide list for design-option and placeholder elements. All of it is ordinary viz data, so you or an agent can change it, and edits survive model updates.

In the viewer (`fragments.html`): **Orbit / Fly / Walk** (W A S D to move, Q E up and down, Shift faster, drag to look), the time-of-day slider moves the sun and sky, **Record path** saves a camera move back to the project as a walkthrough Blender can render, and **Record video** saves what you see as a video file. The HUD shows frame rate, draw calls and triangles.

**Sketch path** opens the floor plan: draw a rough route (Shift-click for stops where the camera slows, holds and moves on) and BIMja traces it into a smooth walkthrough that keeps clear of walls, finds the doors, looks ahead and slows through turns. **Save view** saves the camera as a viewpoint, and **Apply material** paints a preset onto the elements you click. Agents do the same with `viz_plan` and `viz_sketch_path`. Details: [docs/SKETCH-WALKTHROUGHS.md](docs/SKETCH-WALKTHROUGHS.md).

### Command line

```bash
bimja-render engines                         # what can render here
bimja-render shots scene.json                # suggested shots for a scene
bimja-render estimate examples/pavilion.video.json
bimja-render render examples/pavilion.stills.json --out renders
bimja-render cloud job.json                  # needs the GitHub CLI signed in; scene must be an https URL
```

## Connect an AI agent (paste the link)

Paste this repository's link into Claude Code, Codex or Cursor and ask it to set up BIMja Render. [`AGENTS.md`](AGENTS.md) tells the agent what to do:

1. Clone the repository.
2. Run the tests.
3. Check Blender.
4. Register the MCP server.

This repository's [`.mcp.json`](.mcp.json) registers the server automatically in Claude Code. In other MCP clients, add:

```json
{ "mcpServers": { "bimja-render": { "command": "npx", "args": ["-y", "github:2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-", "mcp"] } } }
```

Tools:

- **Setup:** `render_engines`, `render_looks`, `render_auto_shots`
- **Before a render:** `render_estimate`, `render_frames_preview`, `render_hardware`, `render_route` (browser, this PC or cloud, and why)
- **Rendering:** `render_start`, `render_status`, `render_wait`, `render_cancel`
- **Cloud:** `render_cloud_start`, `render_cloud_status`
- **Navisworks:** `navisworks_status`, `navisworks_selection`, `navisworks_viewpoints`, `navisworks_send_scene`, `navisworks_export_selection`, `navisworks_import`
- **Automatic walkthroughs:** `navisworks_auto_walkthrough`, `navisworks_site_analysis`, `navisworks_walkthrough_plan`, `navisworks_walkthrough_build`, `navisworks_viewpoint_save` ([docs/NAVISWORKS-WALKTHROUGH.md](docs/NAVISWORKS-WALKTHROUGH.md))
- **Review, camera paths, sets and look (Navisworks studio):** `navisworks_walkthrough_edit`, `navisworks_walkthrough_sync`, `navisworks_walkthrough_render`, `navisworks_path_from_selection`, `navisworks_path_from_redline`, `navisworks_path_from_image`, `navisworks_plan_image`, `navisworks_components`, `navisworks_sets_create`, `navisworks_preview_colours`, `navisworks_showcase_plan`, `navisworks_materials_apply_ui`, `navisworks_select`, `navisworks_ui_commands`, `navisworks_ui_command`, `navisworks_ui_tree`, `navisworks_ui_invoke` ([docs/NAVISWORKS-STUDIO.md](docs/NAVISWORKS-STUDIO.md))
- **Navisworks' own renderer:** `navisworks_render_still`, `navisworks_render_video`, `navisworks_render_wait`, `navisworks_render_status`, `navisworks_render_cancel`, `navisworks_render_learn`, `navisworks_render_options` ([docs/NAVISWORKS-RENDER.md](docs/NAVISWORKS-RENDER.md))
- **Viz projects:** `viz_project_update`, `viz_project`, `viz_find_elements`, `viz_set_material`, `viz_set_visibility`, `viz_set_viewpoint`, `viz_set_path`, `viz_set_section_box`, `viz_view_state`, `viz_render_jobs`

### Any agent, with or without MCP

BIMja Render is open source, and the tools don't depend on one AI product. Claude, Codex, Cursor, Gemini, Grok or any other agent that can run commands can use it:

1. Clone this repository and run `npm test`.
2. If the agent supports MCP, register `node <repo>/bin/bimja-render.mjs mcp`.
3. If it doesn't, call the same tools from a shell:

```bash
node bin/bimja-render.mjs tool list
node bin/bimja-render.mjs tool viz_project '{"project":"C:/Users/me/Documents/BIMja/projects/Tower"}'
node bin/bimja-render.mjs tool viz_set_material @args.json
```

Each call prints JSON. Errors say which argument was wrong.

## From Navisworks to walkthroughs

The Navisworks add-in in [`navisworks/`](navisworks/) adds a **BIMja** tab with four buttons to the ribbon of Navisworks Manage and Simulate. Install it on Windows without admin with `navisworks\install.ps1`.

The buttons:

- **Connect** opens the local rendering studio and links Navisworks to it (Materials > Sync from Navisworks in the studio).
- **Export BIMja** writes the selection or the whole model as `.bimja` files, whole or one per model file (each NWC, also inside an NWD).
- **Send / Update** sends only the model files that are new or changed since the last send (what the studio has, plus the selection) and updates the open studio page; studio edits are kept.
- **Project** saves and opens a `.BIMjaApp` file: the Navisworks file, the export and the studio setup together. Its *Link agent folder* button links the model to a viz project folder and copies the agent setup.

For agents, `navisworks_send_scene` sends the selected items to a viz project. BIMja Render turns them into a scene, IFC and That Open Company **Fragments** for fast web viewing. Sending again updates the geometry and keeps all viz edits.

Then ask your agent for the visualisation in plain words: change materials, add viewpoints and camera angles, draw walkthrough paths, cut a section box, save view states. It writes Blender jobs for stills, walkthrough videos and panoramas.

```bash
bimja-render navisworks send                 # same as the Send button
bimja-render viz show <project>
bimja-render viz render <project> --state "Cut view" --quality draft
```

Open `fragments.html` (from `bimja-render serve`) to fly through `model.frag` with its viewpoints, paths and section box in the browser.

Heavy federated models (over 3 million triangles) are streamed and saved as several Fragments parts, which the viewer opens together, and as render scene parts that Blender loads one after another, with presentation materials chosen by component (asphalt roads, glass, steel, concrete, planting). A 44 million triangle test model converted on a 4-core PC without a GPU; the figures and limits are in [docs/NAVISWORKS-BRIDGE.md](docs/NAVISWORKS-BRIDGE.md#heavy-models).

Models of hundreds of millions of triangles are simplified in the add-in while they export: repeated parts (racks, cooling units, generators) are saved once and placed as instances all the way to Blender, small parts such as bolts can be left out by size, and far-away parts get lighter copies at render time. An invented 302 million triangle data centre exported to an 8.3 MB file and rendered in 30 seconds on a 4-core PC; see [Simplifying very heavy models](docs/NAVISWORKS-BRIDGE.md#simplifying-very-heavy-models).

The format choice (why not DWFx or Datasmith), the API, security, and Windows build and install steps are in [docs/NAVISWORKS-BRIDGE.md](docs/NAVISWORKS-BRIDGE.md). To have Navisworks itself render stills and walkthroughs with Autodesk Rendering, see [docs/NAVISWORKS-RENDER.md](docs/NAVISWORKS-RENDER.md). To have it plan the whole walkthrough by itself and save it for review (site analysis, route, saved viewpoints, animation), see [docs/NAVISWORKS-WALKTHROUGH.md](docs/NAVISWORKS-WALKTHROUGH.md); for review, approval before rendering, camera paths along a road or a redline, sets, and data centre showcases, see [docs/NAVISWORKS-STUDIO.md](docs/NAVISWORKS-STUDIO.md).

## Hosted studio

[`pages.yml`](.github/workflows/pages.yml) publishes `studio/` to GitHub Pages. Enable it once in the repository settings: **Pages → Source: GitHub Actions**.

Browser renders work in the hosted studio. For Blender renders, the hosted studio connects to the agent on your PC: open **Engines** and paste the agent address and token.

## Security

- The agent binds to 127.0.0.1. It refuses other addresses unless `BIMJA_RENDER_ALLOW_REMOTE` is set. For remote access, use an SSH tunnel.
- Every API call needs the token. The token changes on every start unless you set `BIMJA_RENDER_TOKEN`.
- Browser access is limited to localhost and this project's GitHub Pages origin. You can add origins with `BIMJA_RENDER_ORIGINS`.
- The agent only serves files from `studio/` and from its own job folders.
- Nothing is uploaded anywhere unless you start a cloud render.

## What is in the box

| Path | What it does |
|---|---|
| `studio/` | The web studio (three.js): scene loader, sun dial, shots and timeline, browser outputs, in-app 360° viewer, interactive-viewer export |
| `studio/lib/shots.js` | Camera language shared by the studio and Blender |
| `src/job.js` | Job checks, looks, Blender config, time estimate |
| `studio/lib/device.js` | Device detection (phone, tablet, desktop; GPU tier) and the rule that picks browser, PC or cloud |
| `src/agent.js` | PC agent: studio, render API, token, CORS allowlist |
| `src/hardware.js` | This PC's CPU, memory, load and GPUs for the routing rule |
| `src/blender.js` | Runs Blender or `bpy`, tracks frames, assembles MP4 with FFmpeg |
| `src/mcp.js` | MCP server (stdio) |
| `src/cloud.js`, `.github/workflows/cloud-render.yml` | Cloud Blender |
| `blender/` | Cycles worker and Poly Haven fetcher (GPL-3.0-or-later) |
| `src/navisworks.js` | Talks to the Navisworks add-in; turns its export into a scene, IFC and Fragments |
| `src/navisworks-walkthrough.js`, `src/navisworks-auto.js` | Site analysis, automatic walkthrough plans, writing viewpoints into Navisworks, the one-tool flow |
| `src/navisworks-review.js`, `src/navisworks-paths.js`, `src/navisworks-scene.js` | Review, edits and approval before rendering; camera paths from a selection, redline or image; recognition, sets, colours, UI automation, showcases |
| `src/viz.js` | Viz projects: selectors, material presets, viewpoints, paths, section box, view states, render jobs |
| `src/glb.js`, `src/ifc.js`, `src/fragments.js` | GLB reader and writer, IFC4 writer, Fragments conversion (optional packages) |
| `navisworks/` | Navisworks add-in (C#, .NET Framework 4.8) and its tests |
| `studio/fragments.html`, `studio/lib/fragments-view.js` | Real-time viewer for Fragments: sky and sun shadows, AO, dressing, orbit / fly / walk, viewpoints and paths, section box, path and video recording, sketch mode, save viewpoint, click to apply materials |
| `src/ifc-import.js` | IFC2x3 / IFC4 to render scene (web-ifc): geometry, materials, storeys, GlobalIds |
| `src/gltf-import.js` | GLB / glTF from Unreal (Navisworks → Datasmith → Unreal), Twinmotion or Blender into the export folder format: federation, actor names, instances, cameras, `gltf inspect` ([docs/GLB-ROUTE.md](docs/GLB-ROUTE.md)) |
| `src/usd.js`, `scripts/usd_to_export.py` | OpenUSD (.usd/.usda/.usdc/.usdz) to the export folder format, then the same pipeline: instancing, PointInstancers, `ifc:*` / `bim:*` attributes, cameras ([docs/USD-IMPORT.md](docs/USD-IMPORT.md)) |
| `src/walkthrough.js`, `src/dressing.js` | Auto viewpoints and walkthroughs (free-space grid, eye-height routes), trees, paving, context massing, interior lights, hide list |
| `src/sketch.js`, `src/plan.js` | Sketched walkthroughs (trace a drawn route round walls and through doors, stops, pacing) and the floor plan drawing |
| `scripts/setup.mjs` | Installs and checks the stack before building (`npm run setup`) |
| `skills/bimja-render/` | Skill for Claude and other agents |

## Status and limits

This is version 0.1.

- **Interactive output** is a standalone HTML viewer. A packaged desktop app (.exe) is planned, wrapping the same viewer.
- **Browser renders** are realtime rasterised previews.
- **Path tracing** happens in Blender. On a 2-core CPU, a 1280 × 720 draft frame takes about 15–20 s; on a 4-core cloud CPU a 960 × 540 draft frame of a mid-size building takes about 15 s. A GPU is typically 5–20 times faster, and the worker uses one (OptiX, CUDA, HIP, oneAPI or Metal) when Blender finds it.
- **Look compared with Lumion, Twinmotion and Enscape**: the Cycles output is physically lit and comparable in light quality, but the scene dressing is procedural (simple trees, white massing, no people, cars or furniture libraries) and materials come from the model's own colours plus presets. Asset libraries are the main gap.
- **Real-time viewer** has not yet been measured on a desktop GPU; its frame rate depends on the PC.
- **GLB route** (Navisworks → Datasmith → Unreal → GLB) is tested on invented GLBs shaped like Unreal's exporter output (component nodes, shared meshes, quantised positions, GPU instancing, cameras) up to 5.3 million triangles; a GLB from a real Unreal export has not been tried yet. Navisworks properties do not travel this way; textures are left out ([docs/GLB-ROUTE.md](docs/GLB-ROUTE.md)).
- **OpenUSD import** is tested on public and synthetic samples up to 300 million triangles; it opens in the local web viewer (Import IFC / USD) with no Blender or Unreal; a Blender render of a USD project and USD from Omniverse or SP3D have not been tried yet ([docs/USD-IMPORT.md](docs/USD-IMPORT.md)).
- **Navisworks add-in** is built and tested without Navisworks. It has not yet been run inside Navisworks; see [what has been tested](docs/NAVISWORKS-BRIDGE.md#what-has-and-has-not-been-tested).
- **Renders** show the model with presentation dressing (sky, sun, ground). They are not survey or engineering outputs.

## Licence

Unless noted below, the BIMja-owned source code and accompanying documentation in the default branch are under the [MIT License](LICENSE). You can use, modify and redistribute that code, including in commercial products, as long as you retain the copyright and license notices. A proposed change on a review branch does not change the terms on the default branch.

- The separate Blender worker in `blender/` remains GPL-3.0-or-later; see [blender/COPYING](blender/COPYING). Blender itself is a separate GPL program. Final renders are made with [Blender](https://www.blender.org/) and its Cycles engine.
- The Navisworks add-in builds against Autodesk's Navisworks API DLLs from your own Navisworks install. They are not part of this repository, and their use follows Autodesk's terms.
- The studio's globe uses the land outline of [Natural Earth](https://www.naturalearthdata.com/) (1:110m, public domain), kept in `studio/lib/globe-land.js`.
- The studio's live globe is drawn by [3d-tiles-renderer](https://github.com/NASA-AMMOS/3DTilesRendererJS) (NASA-AMMOS, Apache-2.0), copied to `vendor/3d-tiles-renderer` with its licence. Google's 3D tiles are streamed only with the person's own key, for looking only, under Google's terms.
- The live globe's keyless satellite pictures come from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).
- The studio's site surroundings and streets map come from [OpenStreetMap](https://www.openstreetmap.org/copyright) (© OpenStreetMap contributors, ODbL), fetched only when the person asks; the credit is drawn into renders.
- Third-party components and assets keep their own terms. The MIT grant does not include BIMja names, logos or trademarks, or bundled media and model assets unless they are explicitly marked as reusable.
- This applies only to this BIMja Render repository, not to the separate BIMja Platform.

To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

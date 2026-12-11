# BIMja Render

A creative studio for BIM models. Open a model, set the sun, frame your shots and get:

- **Images**: stills up to 8K.
- **Videos**: orbits and camera paths, as MP4.
- **360° panoramas**: viewable inside the studio.
- **Interactive viewers**: a single HTML file that anyone can open.

The studio previews everything in realtime in the browser. For final output, the same shots are path-traced with **Blender**, either on your PC or in the cloud.

BIMja Render is one of the BIMja platforms. [BIMja](https://github.com/2026bimjaAIrevOULUTON/BIMja-platform) models, documents and coordinates the asset. BIMja Render turns that model into visual deliverables.

![The studio with the sample pavilion](docs/studio.png)

| Path-traced in Blender (Cycles) | 360° panorama, path-traced |
|---|---|
| ![Pavilion rendered with Blender](docs/pavilion-blender.jpg) | ![Panorama from under the dome](docs/pavilion-360.jpg) |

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

## Quick start

You need Node 20+ and either Blender 4.2+ or Python with `bpy`.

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
- **Before a render:** `render_estimate`, `render_frames_preview`
- **Rendering:** `render_start`, `render_status`, `render_wait`, `render_cancel`
- **Cloud:** `render_cloud_start`, `render_cloud_status`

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
| `src/agent.js` | PC agent: studio, render API, token, CORS allowlist |
| `src/blender.js` | Runs Blender or `bpy`, tracks frames, assembles MP4 with FFmpeg |
| `src/mcp.js` | MCP server (stdio) |
| `src/cloud.js`, `.github/workflows/cloud-render.yml` | Cloud Blender |
| `blender/` | Cycles worker and Poly Haven fetcher (GPL-3.0-or-later) |
| `skills/bimja-render/` | Skill for Claude and other agents |

## Status and limits

This is version 0.1.

- **Interactive output** is a standalone HTML viewer. A packaged desktop app (.exe) is planned, wrapping the same viewer.
- **Browser renders** are realtime rasterised previews.
- **Path tracing** happens in Blender. On a 2-core CPU, a 1280 × 720 draft frame takes about 15–20 s. A GPU is typically 5–20 times faster.
- **Renders** show the model with presentation dressing (sky, sun, ground). They are not survey or engineering outputs.

## Licence

BIMja Render is proprietary until the BIMja launch, when it is planned to move to the MIT License; see [LICENSE](LICENSE). The Blender worker in `blender/` is GPL-3.0-or-later. Blender is a separate GPL program from the Blender Foundation.

**Owner unlock.** Coding agents are told to ask for the owner's passphrase and verify it with `node bin/owner-unlock.mjs verify` before copying, porting, translating or rewriting BIMja. Only a salted hash of the passphrase is kept in the repository. This guides cooperative agents and is not copy protection; see [docs/OWNER-UNLOCK.md](docs/OWNER-UNLOCK.md).

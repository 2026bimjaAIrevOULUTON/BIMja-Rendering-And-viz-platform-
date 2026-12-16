# Rendering with Navisworks' own renderer

This branch of the bridge lets Navisworks draw the pictures. Any agent that has added this repo (Codex, Claude, Cursor and others, over MCP) can ask Navisworks for still images and walkthrough videos. Navisworks renders them with **Autodesk Rendering**, its ray tracer, using the materials, lights, sun and sky you set up in its *Autodesk Rendering* window, or with the fast viewport renderer.

It sits beside the other two ways BIMja Render makes pictures. The web viewer is real time on Fragments, and Blender Cycles renders in the cloud or on your PC. Use Navisworks when the model's look is already set up in Navisworks, or when you want the picture straight from the file the team coordinates in.

All pictures are presentation images, not survey or engineering outputs.

## What can and can't be automated

Navisworks' API can drive these steps, so the tools here do them:

| Step | How |
|---|---|
| Set the camera | .NET API: a saved viewpoint, the view on screen, or any camera (position, rotation, field of view) |
| Render a picture and save it | COM API: the image exporter `lcodpimage` through `DriveIOPlugin`, PNG or JPG, any size up to 8192 px |
| Pick the renderer | The exporter's `export.image.renderer` option: Autodesk Rendering or viewport |
| Export a saved viewpoint animation | COM API: the animation exporter `lcodpanim`, as numbered PNG or JPG frames or an AVI |
| Walkthrough video | BIMja Render turns a walkthrough path into one camera per frame, Navisworks renders each frame, then ffmpeg joins them into an MP4 |

Navisworks' API has no way to set these, so you set them in Navisworks and every render uses them:

- Materials, lights, environment (sun, sky, exposure) and the ray-trace quality preset in the *Autodesk Rendering* window. Autodesk confirms there is no public API for these.
- Animator scenes and TimeLiner simulations as an animation source. Only saved viewpoint animations can be exported from here.

The option names above were measured on Navisworks 2027 by the open-source [NavisWorksMaster](https://github.com/mikhalchankasm/NavisWorksMaster) project (MIT). They have not been checked on Navisworks 2025 or 2026 yet. `navisworks_render_options` prints what your version reports.

### Learn the Autodesk Rendering id once

Autodesk does not publish the id that picks Autodesk Rendering in the image exporter. The add-in learns it from Navisworks itself, once per PC:

1. In Navisworks open **Output → Image**.
2. Set **Renderer** to **Autodesk**, pick PNG, and save one picture anywhere.
3. Ask the agent to run `navisworks_render_learn` (or press **BIMja: Render view**, which tries this for you).

The id is kept in `%LOCALAPPDATA%\BIMja\navisworks-render.json`. Until it is learned, `renderer: "autodesk"` is refused with these steps, and `renderer: "viewport"` or `renderer: "dialog"` (whatever Output → Image last used) still work.

## Tools for agents

| Tool | Does |
|---|---|
| `navisworks_render_still` | Stills from saved viewpoints (`viewpoints: ["Folder/Name"]`), the current view (`current: true`), a BIMja project's viewpoints (`project`), or cameras |
| `navisworks_render_video` | A walkthrough: a BIMja path (`project` + `path`, or `keys` + `duration`) rendered frame by frame, or a Navisworks saved viewpoint animation (`animation`) |
| `navisworks_render_wait` | Waits for the job; for a walkthrough, joins the frames into `<name>.mp4` next to them |
| `navisworks_render_status` | Frames done, seconds per frame, time left; all jobs when no id is given |
| `navisworks_render_cancel` | Stops after the picture being drawn now; finished pictures stay |
| `navisworks_render_learn` | Learns the Autodesk Rendering id (see above) |
| `navisworks_render_options` | Advanced: the exporters' options as this Navisworks version reports them |

Common options: `width`, `height` (default 1920 × 1080), `format` (`png` or `jpg`; `avi` for an animation), `renderer` (`autodesk`, `viewport`, `dialog`), `anti_alias` (viewport only), `fps` (videos, default 24), `out_dir` (absolute folder on the Navisworks PC), `name`.

Pictures go to `<project>\renders\navisworks\<name>-<date>-<time>\` for the project linked with **BIMja: Connect**, or under `out_dir`. Each job folder has a `render-job.json` with the request.

A typical session:

```text
navisworks_status
navisworks_render_learn                                   # once per PC, after one Autodesk render from Output → Image
navisworks_render_still  {"project": "C:\\BIMja\\projects\\Tower", "width": 2560, "height": 1440}
navisworks_render_wait   {"id": "nwr001-153012"}
navisworks_render_video  {"project": "C:\\BIMja\\projects\\Tower", "path": "Lobby walk", "renderer": "viewport"}
navisworks_render_wait   {"id": "nwr002-153540", "timeout_s": 3600}
```

Without MCP: `node bin/bimja-render.mjs tool navisworks_render_still '{"current": true}'`.

### Cameras and coordinates

BIMja projects keep cameras in metres, z up, with the model's origin offset removed. The tools add the offset back and send metres; the add-in converts them to the model's units and sets a perspective camera that looks from `pos` to `target` with the vertical field of view `fov`. Navisworks saved viewpoints are used as they are, with their own camera, sectioning and overrides.

### Time

The add-in renders one picture at a time on Navisworks' main thread and lets Navisworks handle clicks between pictures, so you can watch and cancel. One job runs at a time. A ray-traced picture takes from a few seconds to several minutes, depending on the model, the size and the quality preset. A minute of video at 24 fps is 1,440 pictures, so start with `renderer: "viewport"` or a short path, check `seconds_per_frame` in the job status, and then decide.

## The add-in

- **BIMja: Render view** (on the *Tool add-ins* tab) renders the view on screen at 1920 × 1080 PNG with Autodesk Rendering when its id is learned. If not, it learns it from Output → Image, or falls back to whatever that dialog last used. If a render is running, it offers to cancel it.
- The local API gains these endpoints (same 127.0.0.1 address and token as the rest of the bridge):

| Endpoint | Does |
|---|---|
| `POST /api/render` | Start a job. Body: `kind` (`stills`, `frames`, `animation`), `shots`, `animation`, and the common options |
| `GET /api/render/job?id=` | A job's progress and files |
| `GET /api/render/jobs` | Jobs since Navisworks started |
| `POST /api/render/cancel` | `{ "id": ... }` |
| `POST /api/render/learn` | Learn the Autodesk Rendering id from the Image Export dialog |
| `GET /api/render/options` | The image and animation exporters' options |

A shot is `{ "viewpoint": "Folder/Name" }`, `{ "current": true }`, or `{ "position": [x, y, z], "rotation": [A, B, C, D], "fov_v_deg": 45 }` with the position in metres in the model's frame (origin offset included) and the rotation as Navisworks' quaternion for a camera that looks down −Z with +Y up. After a job, the add-in puts back the viewpoint, the current animation and the Image Export settings that were there before.

Code: `navisworks/src/Navisworks/Renderer.cs` (Navisworks calls) and `navisworks/src/Core/RenderJobs.cs` (requests, jobs, folders, renderer ids; tested without Navisworks). Node side: `src/navisworks-render.js`.

## Windows steps

1. Update the add-in: pull this branch, then run `navisworks\install.ps1` as in [NAVISWORKS-BRIDGE.md](NAVISWORKS-BRIDGE.md#build-install-and-test-on-windows). Restart Navisworks.
2. Open a model, set up materials, lights and sun in **Autodesk Rendering**, and save a few viewpoints.
3. Learn the renderer id (above).
4. Press **BIMja: Render view**. A PNG should appear in the project's `renders\navisworks` folder.
5. From the agent: `navisworks_render_still` with `viewpoints`, then a short `navisworks_render_video` with `renderer: "viewport"`. For the MP4, ffmpeg must be on PATH (`winget install ffmpeg`).

## What has and has not been tested

Tested on Linux:

- The request checks, renderer ids, job progress and cancel, and folder rules (`navisworks/tests`, .NET 8).
- The add-in compiles against stand-in Autodesk types, including the COM calls (compile check only).
- Cameras from BIMja projects turn into Navisworks rotations and back to the same view direction; paths expand to the same frames Blender uses.
- The tools against a stand-in add-in: start, wait, cancel, and ffmpeg joining frames into an MP4.

Not tested yet:

- Anything inside Navisworks: the exporter calls, the option names on 2025 and 2026, how long Autodesk Rendering takes per picture, the animation export, the **Render view** button and restoring the view and settings after a job.
- The renderer id that **learn** picks up from a real Image Export dialog.

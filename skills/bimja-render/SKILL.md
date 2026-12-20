---
name: bimja-render
description: Render BIMja models as path-traced images, MP4 videos, 360° panoramas or interactive HTML viewers with BIMja Render (Blender on the PC or in the cloud). Use when asked for renders, a flythrough, an orbit video, a 360 view or a shareable 3D viewer of a BIMja model.
---

# BIMja Render

Repository: https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform- (see its AGENTS.md for setup).

## Steps
0. **Stack.** Before building or testing, `npm run setup` in the repo (npm packages, Blender `bpy`, FFmpeg check). Ask before installing on the user's own PC.
1. **Scene.** From a BIMja project: `node skills/bimja/scripts/render_scene.mjs project.bimja.json scene.json` (in the BIMja repo). Metres, z up.
2. **Engines.** `render_engines` (MCP) or `bimja-render engines`. Blender local = path tracing here; cloud = GitHub Actions runner; browser = instant previews in the studio.
3. **Shots.** `render_auto_shots {scene}` gives a hero still, an orbit, an approach path and a panorama from the design bounding box (site layers L/C ignored). Adjust: `still {pos,target,fov}`, `orbit {center,radius,height,from_deg,to_deg,duration}`, `path {keys:[{pos,target,fov}],duration}`, `panorama {pos,look_deg}`.
4. **Look.** `golden`, `daylight`, `overcast`, `night`, or `{sun_az_deg (compass), sun_el_deg, sun_strength, sun_color, exposure, sky:{polyhaven:id, res, sun_u}}`.
5. **Output.** `stills` (PNG), `video` (MP4 per moving shot), `panorama` (2:1 equirectangular). `quality: draft` (16 samples, fast bounces) for checking; `final` (128 samples) for delivery.
6. **Where to render.** `render_route {job, device}` applies the same rule as the studio (studio/lib/device.js): browser, Blender on this PC, or cloud, with the reason. `render_hardware` shows this PC's cores, GPUs and running jobs.
7. **Estimate first.** `render_estimate` gives frames and CPU minutes; tell the user before anything over ~10 minutes, and offer draft or cloud.
8. **Render and check.** `render_start` → `render_wait`; open the first image yourself before sending. Video: check a few frames.
9. **From Navisworks.** `navisworks_status` → `navisworks_send_scene` (the user selects items first; the project is the one linked with *Project > Link agent folder* on the add-in's BIMja tab, or the `project` you pass). Then `viz_project` to see classes and categories, and edit with `viz_set_material`, `viz_set_visibility`, `viz_set_viewpoint`, `viz_set_path`, `viz_set_section_box`; save looks with `viz_view_state`. To draw a walkthrough: `viz_plan {project, level}` for the plan and its coordinates, then `viz_sketch_path {project, name, points, stops}` (walls avoided, doors found, stops hold, `save: false` previews); details in docs/SKETCH-WALKTHROUGHS.md. `viz_render_jobs {project, state}` writes the Blender jobs; estimate and render them as above. Details: docs/NAVISWORKS-BRIDGE.md.

10. **From an IFC.** `bimja-render import model.ifc` or `viz_project_update {project, from: "model.ifc"}`: scene, `model.frag`, auto viewpoints and walkthroughs (Drone, Approach, Interior per main floor), dressing and the `showcase` look. Real-time fly-through: `fragments.html` from `serve`. Paths recorded there come back as viz paths for Blender.
11. **Show it in the web app.** `studio_launch` starts the app on the PC and returns the link; `studio_show {project, viewpoint, path, sun_hour, reload}` moves what the person sees in every open tab. The app's own chat box does the same from the browser (docs/CHAT-AND-PLUGIN.md).

11. **From OpenUSD.** `usd_status` (Python with `usd-core` and `numpy`), then `bimja-render import model.usdc` or `viz_project_update {project, from: "model.usdc"}`: same project as from IFC; USD instancing, PointInstancers, `ifc:*` / `bim:*` attributes and cameras are kept. Say what was left out. Details: docs/USD-IMPORT.md. The person views it in the local web app (Import IFC / USD in the real-time viewer does the same import); no Blender or Unreal is needed to view it.

12. **From GLB (Navisworks → Datasmith → Unreal → GLB, or Twinmotion, Blender).** `gltf_inspect {file}` first and pass on its verdict lines (merged meshes, textures, distance from origin, compression to turn off). Then `bimja-render import arc.glb str.glb mep.glb --project campus` or `viz_project_update {project, from: ["arc.glb", "str.glb"]}` (several GLBs federate; `add: true` adds one to the project). Elements are named after their Unreal actors, cameras become viewpoints, heavy files stream as Fragments parts. Navisworks properties do not travel through glTF: when they matter, use the add-in's Send scene instead. Details: docs/GLB-ROUTE.md. In the web app: Import IFC / USD / GLB, and Add GLB.

## Practice
- Delivery-focused captions only; no hype words on screen.
- State that renders show the model with presentation dressing; illustrative, not survey or engineering outputs.
- Never put client or employer data in the public repository or in cloud-run scene URLs without the owner's say-so.
- On a 2-core CPU: 1280 × 720 draft ≈ 15–20 s/frame. For long videos render at 12 fps and interpolate, or use the cloud workflow.

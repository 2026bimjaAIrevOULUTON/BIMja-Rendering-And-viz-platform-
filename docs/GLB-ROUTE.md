# GLB route: Navisworks → Datasmith → Unreal → GLB → BIMja Render

This is the route for work that already exists as Datasmith or Unreal scenes, or as GLB files from any program. The GLB
becomes a normal BIMja Render project: viewed in the local web app (real-time viewer, streamed as Fragments parts when it is
heavy), rendered with Blender, with automatic cameras and walkthroughs. No Unreal or Blender is needed to view it.

## Which route to use

| Route | Element identity | Navisworks properties | Instancing | Size limit | Use it for |
|---|---|---|---|---|---|
| **BIMja add-in, Send scene** (Navisworks → `model.glb` direct) | every Navisworks item, with its id | yes (basic or all) | yes, plus simplify for very heavy models | none in practice (simplify runs in the add-in) | new work; the best route |
| **Datasmith → Unreal → GLB** (this page) | every Unreal actor, named after the Navisworks item | no (Unreal keeps them as metadata, the glTF exporter does not write them) | shared static meshes and GPU instances | a GLB holds at most 4 GB; Unreal also writes normals and UVs | existing Datasmith or Unreal work |
| Navisworks FBX → anything | per item | no | no (every copy written in full) | very large files | not recommended |
| `.udatasmith` read directly | | | | | not possible: its mesh files are Oodle-compressed and the Datasmith SDK is under Unreal's EULA |

When the properties matter (filters by system, discipline from Revit categories), use the add-in's Send scene. When the work
is already in Unreal, this route is quicker than exporting again.

## Steps

1. **Navisworks → Datasmith.** Use Epic's Datasmith exporter for Navisworks.
   - **Merge**: this decides whether items stay separate. A low level merges many items into one static mesh, and they can
     no longer be picked one by one in BIMja Render (or in Unreal). For per-item selection, use a level deep enough to reach
     the items. More actors make Unreal slower, so on a very large model export by discipline or zone.
   - **Origin**: set it near the site. A model hundreds of kilometres from 0,0,0 loses precision in a GLB.
2. **Datasmith → Unreal.** Import the `.udatasmith` (the BIMja Unreal repository's import keeps the selection tree as
   the actor tree). Fix materials there only if you need them in Unreal: base colours travel to BIMja Render, textures do not.
3. **Unreal → GLB.** Enable the glTF Exporter plugin, then File > Export All (or select actors > Export Selected) and pick
   `.glb`. Mesh quantisation is fine (it makes the file smaller and BIMja Render reads it). Leave lightmaps off, and leave
   textures out if the exporter offers it (they are not used). Keep each GLB under 2 GB by exporting disciplines or zones
   separately: they federate back into one project.
4. **Check it.** `node bin/bimja-render.mjs gltf inspect arc.glb` (MCP: `gltf_inspect`) reads only the file's JSON and says
   how many elements and triangles it holds, how much is instanced, whether items were merged, whether textures or
   compression need attention, and whether the model is far from the origin.
5. **Import it.**
   - Web app: real-time viewer (`fragments.html` from `bimja-render serve`) > **Import IFC / USD / GLB**, then **Add GLB**
     for the other disciplines.
   - Shell: `node bin/bimja-render.mjs import arc.glb str.glb mep.glb --project projects/campus`, later
     `node bin/bimja-render.mjs import fire.glb --project projects/campus --add`.
   - MCP: `viz_project_update {project, from: ["arc.glb", "str.glb"]}`, `{..., add: true}` to add one.

## What happens on import

- Each GLB is copied into the project's `source/models/<name>.glb` (an upload is moved, not copied) and listed in
  `source/manifest.json` in the same layout the Navisworks add-in writes, so the existing pipeline takes over.
- **Elements**: one per actor. Unreal puts each mesh on a component node (`StaticMeshComponent0`) under its actor; the
  element takes the actor's name and the actor tree above it, which classifies it (wall, slab, column, duct, pipe, tray ...)
  the same way as a Navisworks send. A mesh with several material sections stays one element. Every GPU instance is its own
  element. Ids are `<model>:<node>`, unique across federated models, and stay the same when the same file is imported again.
- **Instancing**: a static mesh used by many actors, and GPU instancing (`EXT_mesh_gpu_instancing`), stay instances through
  the scene parts, IFC and Fragments, and Blender.
- **Heavy models**: above 3 million triangles the import streams, as for a heavy Navisworks send: Fragments in parts for the
  web viewer and the render scene in parts for Blender.
- **Materials**: base colours are kept. A grey or textured GLB gets materials by component instead
  (`src/component-materials.js`); `viz_set_material` changes any of them.
- **Cameras**: Unreal CineCameras (glTF perspective cameras) become viewpoints, in a folder named after the model; two or more
  in one model become a walkthrough.
- **Read**: `.glb`, and `.gltf` with its buffer files next to it or embedded (the web app takes `.glb` only, as one file),
  `KHR_mesh_quantization`, `EXT_mesh_gpu_instancing`, any material or texture extensions (ignored safely).
  **Not read**: Draco and meshopt compression (export again without it); points, lines, strips and fans.

## Measured (invented model, cloud computer, 4 CPUs, no GPU)

An invented data hall exported the way Unreal writes it: 2,000 duct actors with their own meshes, 4,000 cable trays sharing
one mesh, 40,000 GPU-instanced racks. 90 MB GLB, 46,000 elements, 5.3 million triangles drawn (4.8 million stored).
Import to scene parts and automatic cameras: 5.4 s, 579 MB peak (without the Fragments step, which the CI test covers;
for scale, a Navisworks send of 16.8 million triangles took 3 min 24 s including Fragments).

## What comes next

This route gets existing work into the platform. The native `.bimja` format (one package with instanced geometry, levels of
detail and BIM data), a compiler that writes it from these same export folders, and a browser runtime that keeps a light
overview of the whole model on screen while detail streams in near the camera, follow as separate pull requests.

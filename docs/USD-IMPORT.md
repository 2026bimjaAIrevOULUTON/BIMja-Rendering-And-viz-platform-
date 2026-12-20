# OpenUSD import

BIMja Render opens OpenUSD files (`.usd`, `.usda`, `.usdc`, `.usdz`) next to IFC and Navisworks exports, and shows them in the **local web app**: the real-time viewer (`studio/fragments.html`) served by `bimja-render serve` on 127.0.0.1. No Blender or Unreal is needed to open, review or walk through a USD model. A USD stage becomes a viz project with That Open Company Fragments for the web viewer (instancing and properties kept), automatic viewpoints and walkthroughs; the Blender render scene and render jobs are made too, for when a still or film is wanted later.

## In the local web app

1. `python -m pip install usd-core numpy` once (Python 3.9 or newer), then `bimja-render serve` and open the link it prints.
2. In the real-time viewer press **Import IFC / USD** and pick the file. It is uploaded to the agent on this PC only (written straight to disk, up to 16 GB, `BIMJA_MAX_UPLOAD_GB` to change), converted, and opened in the viewer with its walkthroughs. The project stays in the project list.
3. If usd-core is missing the viewer says so and prints the pip command; nothing is uploaded.

Upload one self-contained file: a `.usdz` package, or a `.usd`/`.usdc`/`.usda` that does not reference other files. A stage that pulls in sublayers or references by relative path needs those files beside it, so import it with the CLI from its own folder instead.

API behind the button: `GET /api/usd` (can this PC import USD) and `POST /api/projects/<id>/import?file=<name>&name=<title>` with the file as the body (`.ifc` works too; optional `simplify` and `properties`).

## From the command line and agents

```bash
python -m pip install usd-core numpy          # once; Python 3.9 or newer
bimja-render usd status                       # checks the Python, usd-core and numpy it will use
bimja-render import model.usdc                # project in projects/model/: scene, Fragments, auto walkthroughs, jobs
bimja-render viz update projects/model --from model.usdc   # update later; viz edits are kept
bimja-render usd convert model.usdc out/      # only the conversion, with a summary (items, triangles, time, memory)
```

Agents use `viz_project_update {project, from: "model.usdc"}`, `usd_status` and `usd_convert`. `BIMJA_PYTHON` picks the Python when there are several.

## How it works

USD is not a new path through the viewer or the renderer. `scripts/usd_to_export.py` (MIT, on Pixar's `usd-core`) turns the stage into the folder the Navisworks add-in writes: `model.glb` + `manifest.json` + `viewpoints.json` (format `bimja-navisworks-export`, see `docs/NAVISWORKS-BRIDGE.md`). `src/usd.js` runs it and `updateProject` (`src/viz.js`) takes over as for a Navisworks export (Fragments for the web viewer, served from the project folder): the streaming path above 3 million triangles, scene parts, instances through IFC and Fragments, materials by component, level of detail for Blender. Blender never reads USD; it reads the render scene, as for every other source.

From the CLI or an agent the USD file is not copied into the project (it can be gigabytes); the export folder is in `source/` and its manifest records the USD path. A file uploaded from the web app is kept as `source/upload.<ext>`.

## What is kept

| From USD | In BIMja Render |
| --- | --- |
| Instanceable prims (`instanceable = true`) | One mesh per prototype, placed by a matrix per instance: prototypes in the scene parts, `IfcMappedItem` in IFC, instances in Fragments, shared meshes in Blender |
| `UsdGeomPointInstancer` | Same as above; `primvars:bim_assetTag` (or `ids`) names each instance |
| Repeated flat meshes (same shape, moved or turned by 90° about the vertical) | Found by shape and made instances (lossless) |
| `ifc:class` | IFC class (`IfcWallStandardCase` becomes `IfcWall`); category rules still pick the discipline and render role |
| `ifc:globalId` | Element id and the IFC GlobalId in `model.ifc` and Fragments, when it is a valid, unique 22-character GlobalId |
| `ifc:name`, `ifc:type`, `bim:category` | Name, type, category |
| `ifc:pset:<Set>:<Property>`, `bim:*`, `revit:*` | Property sets in the scene and in `model.ifc` / Fragments (`properties: "basic"` or `"none"` to keep less) |
| `Site_ / Building_ / BuildingStorey_<name>` prims | Storey (also the layer); `bim:hall` gives "Hall N" when there is no storey |
| `primvars:displayColor`, bound `UsdPreviewSurface` diffuse colour and opacity | Model colours (`materials: "model"`). A file with no colours gets `presentation` materials and materials by component (racks, cable trays, pipes ...) |
| `UsdGeomCamera` | Viewpoints; cameras under one parent prim become a walkthrough |
| `metersPerUnit`, `upAxis` | Metres, z up (`meters_per_unit` overrides a stage that is wrong) |

Left out: `IfcSpace`, `IfcOpeningElement` and `IfcSite` (as the IFC import; `--keep-spaces` keeps rooms), invisible prims, guide and proxy purpose, and orthographic cameras. Curves, points and volumes are not read. Animation is not read (time code default). Ids shared by several prims (often a `bim:assetTag` authored on a referenced asset, which every instance inherits) are made unique from the USD path and the manifest says so.

Simplify works as in the Navisworks add-in: `simplify: "light"` also leaves out items under 5 cm and merges detail under 5 mm, `"strong"` under 15 cm and 2 cm, `"auto"` (default) is light above 50,000 items; `min_size_m` and `detail_m` override; `instances: false` writes every instance in full. Always tell the person what was left out (`left_out_small` and the manifest's `simplify` block).

## Measured (pilot sample files)

Container with 4 CPU cores and 15 GB RAM, usd-core 0.26.11, Node 22. "Convert" is USD to export folder (Python); "Project" is the whole `updateProject` (convert, scene, IFC, Fragments, auto cameras). Memory is the peak of the Python process and the Node process's resident memory at the end.

| File | Elements | Triangles | Stored | Convert | Project | Memory (Python / Node) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Bridge (IFC sample, instanced) | 48 | 13,240 | 13,240 | 0.1 s | 1.8 s | 120 / 248 MB |
| Office architecture (Revit IFC, instanced) | 2,527 | 423,466 | 94,748 | 1.5 s | 7.8 s | 176 / 596 MB |
| Office MEP (Revit IFC, instanced) | 3,964 | 994,146 | 196,600 | 3.0 s | 18.5 s | 230 / 819 MB |
| Residential building (flat meshes) | 5,586 | 581,045 | 304,008 | 3.1 s | 12.4 s | 206 / 594 MB |
| Data centre, 5M, flat meshes | 828 | 5,703,600 | 199,276 | 1.5 s | 5.9 s | 172 / 340 MB |
| Data centre, 50M, instanced | 7,388 | 51,059,760 | 16,396 | 2.2 s | 22.3 s | 175 / 345 MB |
| Data centre, 300M, instanced | 43,468 | 300,518,640 | 16,396 | 11.1 s | 108 s | 450 / 810 MB |
| Data centre, 300M, PointInstancer | 43,468 | 300,518,640 | 16,396 | 3.4 s | 99 s | 234 / 821 MB |

The data centres are synthetic (racks, cable trays, pipes, CRAH units). For the 300M instanced data centre, `viz_render_jobs` then took 1.4 s: materials by component (33,080 equipment, 8,480 galvanised trays, 1,908 painted pipes), the showcase look, and level of detail bringing 300.5M placed triangles to 3.9M for the job cameras. The web viewer gets one Fragments part of 11 MB.

Through the web app's **Import IFC / USD** route (upload to the local agent, then the same project build), the 300M instanced data centre took 109 s and the PointInstancer one 93 s; the office architecture model 6.5 s; the residential building 9.4 s. Each project's Fragments were then served to the viewer from the project folder.

Not measured here: drawing the models in a real browser (the test container has no browser; the viewer code that opens the Fragments is the same as for IFC projects), a Blender render of a USD project (Blender was not installed in the test container; the jobs pass `checkJob` and are the same kind as for Navisworks exports), and USD from Omniverse connectors or SP3D, which may use other attribute names. Attribute names beyond `ifc:*`, `bim:*`, `revit:*`, `userProperties:*` and `assetInfo:*` are not read yet.

## Licences

`usd-core` is under the Tomorrow Open Source Technology License (Pixar's modified Apache 2.0); `numpy` is BSD-3-Clause. Both are compatible with BIMja Render's MIT licence. Neither is bundled: they are installed by the person with pip, and the converter lives in `scripts/` (MIT), not in the GPL `blender/` folder.

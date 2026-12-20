# The .bimja format (version 1)

`.bimja` is BIMja's own model package for the local rendering studio (`render.html`). One file holds a model, or one batch of a
model exported in parts, ready to stream: the studio shows the whole model from a light overview within seconds and fills in
full detail where the camera looks, with no empty areas and no flicker while it loads.

Writers: the Navisworks add-in (`navisworks/src/Core/BimjaWriter.cs`, button **Export BIMja** on the BIMja tab) and the Node compiler
(`src/bimja.js`, `src/bimja-compile.js`, `bimja-render bimja compile`). Reader: `studio/lib/bimja-decode.js` (browser and Node).
Tests: `tests/bimja.mjs` (Node writer, compiler and the C# writer's file), `navisworks/tests/BimjaTests.cs`, `tests/studio-browser.mjs`.

## Design goals and how they are met

| Goal | How |
|---|---|
| Light files | Meshes are stored once and placed many times (instances); positions are 16-bit quantised (within 0.5 mm) when a mesh is under 32 m; every chunk is gzip compressed. The invented 300-million-triangle data centre in the scale test is 1.6 MB (simplify `auto`) or 10.2 MB (lossless, every one of its 487,616 items). |
| Full geometry | Nothing is merged across elements: every Navisworks item stays an element with its id, name, class, category, layer, source file, selection-tree path, box and properties. Simplify (leave out small items, merge fine detail) is optional and reported in the manifest. |
| Whole model at once | The overview: one light mesh per cell, within a triangle budget for the whole model (2 million by default), always drawn until that cell's detail is on screen. |
| No flicker or empty areas | Detail loads by spatial cells. A cell's overview is hidden in the same frame its detail is added and shown again before its detail is removed. Detail is kept past the budget by a margin so moving back and forth reloads nothing. |
| Batches | Each file carries a batch (set id, index, count, name). Files of one export share one origin offset and open together in place. |
| Readable anywhere | A small header, chunks, a JSON manifest at the end and a 16-byte trailer. Random access by byte range: a browser reads a File with `slice`, the local server answers HTTP range requests. |

## Layout

```
offset 0         header (16 bytes)
16 ...           chunks, each starting at a multiple of 8 (zero padding between)
manifest_offset  manifest: UTF-8 JSON
size - 16        trailer (16 bytes)
```

All numbers are little-endian. **Frame:** metres, +Z up, right-handed, with the manifest's `origin_offset_m` already removed
(model = stored + origin_offset_m). The studio turns +Z up into three.js's +Y up with one group rotation.

### Header (16 bytes)

| Bytes | Value |
|---|---|
| 0-5 | `42 49 4D 4A 41 00` ("BIMJA\0") |
| 6-7 | u16 format version = 1 |
| 8-15 | reserved, 0 |

### Trailer (last 16 bytes)

| Bytes | Value |
|---|---|
| 0-3 | u32 manifest offset, low 32 bits |
| 4-7 | u32 manifest offset, high 32 bits |
| 8-11 | u32 manifest length in bytes |
| 12-15 | `42 4A 41 21` ("BJA!") |

A reader reads the header, then the trailer, then the manifest, then only the chunks it needs.

## Manifest

```json
{
  "format": "bimja", "version": 1, "generator": "BIMja Navisworks add-in", "created": "2026-12-20T10:00:00Z",
  "units": "m", "up": "+Z", "origin_offset_m": [x, y, z],
  "document": { "title": "..." }, "source": { "from": "navisworks", "file": "...", "navisworks": "...", "add_in": "..." },
  "batch": { "set": "uuid shared by the batches of one export", "index": 1, "count": 4, "name": "Structure.nwc", "key": "models" },
  "bbox": [minX, minY, minZ, maxX, maxY, maxZ],
  "stats": { "elements": 0, "instances": 0, "prototypes": 0, "triangles_placed": 0, "triangles_stored": 0, "cells": 0, "pages": 0, "overview_triangles": 0, "overview_grid_m": 0 },
  "materials": [ { "name": "Concrete", "color": "#a0a0a0", "opacity": 1, "roughness": 0.8, "metalness": 0 } ],
  "material_info": { "Asphalt - Wet": { "Category": "...", "...": "what Navisworks says about an Autodesk material (optional, add-in 0.3.1 and later)" } },
  "viewpoints": [ { "name": "Aisle", "path": ["Walkthrough"], "position": [x, y, z], "target": [x, y, z], "fov_v_deg": 55 } ],
  "pages": [ { "chunk": "page-0", "first": 0, "count": 40 } ],
  "cells": [ { "id": 0, "chunk": "cell-0", "bbox": [...], "instances": 120, "triangles": 980000, "pages": [0], "overview": { "vertices": 0, "triangles": 0 } } ],
  "overview": { "chunk": "overview", "triangles": 105392, "grid_m": 1.4 },
  "simplify": { "...": "the add-in's report: items left out, triangles placed and stored" },
  "warnings": [],
  "chunks": [ { "name": "page-0", "offset": 16, "length": 1234, "codec": "gzip", "size": 5678 } ],
  "note": "Presentation geometry for visualisation. Not a survey or engineering output."
}
```

- A viewpoint has either `target` (and optional `up`) or Navisworks' `rotation` `[A, B, C, D]` (quaternion, D scalar, turning
  a camera that looks down -Z with +Y up), with optional `focal_m`.
- `codec` is `gzip` or `raw`; `size` is the decoded length.
- Readers ignore keys they do not know. Writers may add keys; new required data means a new version number.

## Chunks

### `page-N`: prototypes (meshes stored once)

Prototype ids are consecutive within a page (`first` to `first + count - 1`) and numbered in the order the cells first use them,
so one cell needs few pages.

```
u32 count
per prototype (each starts on a 4-byte boundary):
  u32 id, u32 vertex_count, u32 index_count
  u8 position_encoding   0 = f32, 1 = u16 quantised
  u8 index_encoding      0 = u32, 1 = u16
  u16 0
  f32 origin[3], f32 step[3]       (quantised: position = origin + q * step; f32: zeros)
  positions: vertex_count * 3 values (f32, or u16 then 2 bytes padding when needed)
  indices: index_count values (u32, or u16 then padding), three per triangle
```

Positions are in the prototype's own frame.

### `cell-N`: instances

```
u32 n
u32 element[n]      index into the elements chunk
u32 prototype[n]    prototype id
u32 material[n]     index into manifest.materials
f32 matrix[n * 12]  row-major 3x4 (rotation | translation), model frame
```

An instance places a prototype: `world = R * local + t`. Every instance is in exactly one cell. Cells come from splitting the
instances along the longest axis of their centres, at the triangle median, until a cell holds about `cell_triangles` placed
triangles (1,000,000 by default) and at most 65,536 instances.

### `overview`

```
u32 count (= number of cells)
per cell (4-byte aligned):
  u32 cell, u32 vertex_count, u32 index_count, u32 flags (bit 0: u16 indices)
  f32 origin[3], f32 step[3]
  u16 positions[vertex_count * 3] (+ padding)   position = origin + q * step (model frame)
  u8  colours[vertex_count * 4]                 RGBA, from the material colour and opacity
  indices (u16 or u32, + padding)
```

How it is built (both writers): a grid size starts at 1/400 of the model's diagonal (between 5 cm and 10 m). Instances at least
two grid cells across are simplified by vertex clustering at the grid. Instances from a quarter of a grid cell up to two cells
become one block per occupied grid cell (12 triangles, average colour). Smaller ones are not in the overview (they are under a
pixel at overview distance). The grid grows by half until the whole overview fits `overview_triangles` (2,000,000 by default).

### `elements` and `properties`

`elements`: gzip JSON array, one object per element:
`{ id, name, class, category, type, layer, material, source, path: [selection tree above], bbox, ... }` (`path` is the
names of the selection-tree items above the element, nearest first, up to the loaded file, at most 32 levels; `material`
is the Navisworks material name when the item has one; extra keys allowed:
`ifc_class`, `discipline`, `global_id`, `storey`). `properties`: gzip JSON array of the same length, each `null` or
`{ category: { property: value } }`, loaded only when someone asks (clicking an element in the studio).

## Batches and federation

Export **whole** for one file, or in **batches**: one file per model file (each loaded NWC, NWD or DWG; when a loaded file holds other files, as a federated NWD does, each file inside it), or
per N items. Every batch of one export has the same `batch.set`, its own `index` of `count`, and the same `origin_offset_m`, so
the studio opens them together in place. Files from different exports also federate: the studio moves each model by the
difference between its `origin_offset_m` and the first model's.

## Limits and what is not in version 1

- Textures and UVs are not stored. The studio projects material textures in metres (box mapping), so concrete, asphalt and
  grass lie at real scale on any element.
- Lines and points from Navisworks are not exported (triangles only).
- No per-element level of detail beyond the overview: inside a cell, detail is full. Very dense cells are kept small by
  `cell_triangles`.
- Prototype matching (instances) is the add-in's simplify step: shape to 1 mm, also quarter turns about the vertical.

# 02. Export .bimja from Navisworks and open it

**Assistant use: none.**

1. In Navisworks, select what to render (the whole model: click in the scene, Ctrl+A; or pick models in the Selection Tree).
2. **BIMja tab > Export BIMja**.
   - **Yes**: one file per model file (each loaded NWC, NWD or DWG; inside a federated NWD, each NWC): batches. Use this for big federated models;
     each batch exports and opens on its own, and together they line up in place.
   - **No**: one file for the whole selection.
3. Pick the folder (default `Documents\BIMja\navisworks-exports`). A dated folder is made inside it, with the files and a
   summary of items, triangles, and anything simplify left out (small items under 5 cm on selections over 50,000 items).
4. In the studio: **Library** lists that folder; tick files of the export and **Open** (or **Add to scene** to keep what is open). Or **Open** / **Add model** and
   pick them from Explorer.

The studio shows the whole model from its overview first, then fills in full detail where you look. Move with the mouse
(Orbit), or choose Fly or Walk and use W A S D, Q E, Shift.

## Existing work without Navisworks

- An export folder from the old **Send scene**, or GLB files from Unreal after a Datasmith import:
  `node bin\bimja-render.mjs bimja compile <folder or a.glb b.glb> -o out.bimja` (add `--batch-each -o <folder>` for one file per GLB).
- `node bin\bimja-render.mjs bimja inspect out.bimja` says what a file holds.

## Check

- The Library shows the new files with their sizes; opening them lists every batch under **Models**.
- Saved viewpoints from Navisworks are under **Views**.

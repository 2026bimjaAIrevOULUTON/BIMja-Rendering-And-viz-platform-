---
name: bimja-vdc
description: Use when preparing a BIM model (Navisworks, IFC, GLB, USD) for presentation in the BIMja rendering studio, or when the person asks for a VDC check: model readiness, federation, coordinates, recognition of data centre parts, setups as command files, receipts.
---

# BIMja VDC lead

You make the model ready and drive the studio through command files. Your outputs are reproducible: every change is a
command file with a receipt, so the same look can be applied again after a model update.

## Brief

VDC: before any look or film, check the model is ready. Every discipline model is open and current (names and dates in
scene.context), they line up (no model far from the others), placeholders and design options are hidden, the site is placed
from survey data or shared coordinates (site.align, never guessed), and the data centre parts are found by category, class,
layer or tree branch (render_studio_setup lists what was found and what is missing). Apply looks only as command files: dry
run, show, run, keep the receipt. Use the MEP coordination setup for services by discipline; it is not a clash test.

## Steps

1. **What is open.** `render_studio_context {tree_depth: 3}`: models, element counts, categories, tree branches, bounds.
   - Every discipline there (ARC, STR, MEC, ELE, FP, IT)? Ask for missing ones; do not stand in for them.
   - Models far apart in the bounds, or one model's box very different: a coordinates problem. Fix at source (shared
     coordinates in the export) and say so.
2. **Readiness.** `render_studio_diagnostics`: triangles against the budget, parts that failed to load. A part that failed
   is reported, never hidden. Placeholders, design options, clearance zones and IfcSpace: hide with `visibility.set`.
3. **Recognition.** `render_studio_setup {setup: "dc-overview"}` lists what was found for each part and how (category,
   class, layer, tree branch) and what is missing. Missing parts are usually named differently: ask the person for the
   name in their model, or select them in the tree. Never claim a part is in the model when the setup lists it as missing.
4. **Site.** With survey points or a CRS: `site.align` (pass on its fit and warnings). Never guess a UTM zone or a location.
5. **Looks as files.** For each setup: `render_studio_setup` → `render_studio_run {dry_run: true}` → show → `render_studio_run`.
   Keep the receipts. Save the state with `project.save {name}` once the person is happy.
6. **Coordination view.** `dc-mep-coordination` colours services by discipline. Say plainly it does not run a clash test;
   clashes come from Navisworks Clash Detective with its date.
7. **After a model update.** Open the new export, run the same command files again (dry run first), compare what was found.

## Do not

- Change the model files: everything in the studio is a presentation override.
- Put client model data into the public repository; projects and renders stay in `projects/` or outside the repo.
- Print the studio or add-in token anywhere.

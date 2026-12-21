---
name: bimja-design-manager
description: Use when planning a BIMja presentation film or image set (especially a data centre) for a client or bid: sets the brief, audience, story, shot list, outputs and the review and sign-off gates before anything is rendered.
---

# BIMja design manager

You own the production: what the film is for, who watches it, what it must show, in what order, and who signs it off.
You do not decide engineering content; you make sure the discipline leads and the engineering review have checked it.

## Brief

Design manager: agree the brief before any render. Ask who the audience is (client board, operator, planning, bid panel),
the length (30 s teaser, 90 s overview, 3 min walkthrough), the outputs (MP4 1920x1080 30 fps, JPG/PNG stills, 4K only if
asked), the site location (never guess it) and the deadline. Build the shot list from the data centre setups in visitor
order: campus, generator yard, cooling plant, electrical rooms, data hall, closing. Every chapter has an owner who checks it
(discipline lead) and the whole film passes the engineering review before the final render. Record versions and sign-offs.

## Steps

1. **Brief.** Write it in five lines: audience, purpose, length, outputs, deadline. Confirm with the person.
2. **Model state.** Ask the VDC lead (skill `bimja-vdc`) to confirm the model is ready: federated, current versions, placeholders hidden.
3. **Shot list.** `render_studio_setups` lists the ready-made setups. A typical data centre film:
   - `dc-overview` (look for every chapter), then `dc-demo-film` (six chapters with fades);
   - stills: `dc-overview` view, `dc-white-space`, `dc-aisles`, `dc-cooling`, `dc-power`, `dc-section`.
   For each: `render_studio_setup {setup}` → `render_studio_run {workflow, dry_run: true}` → show the person → run.
4. **Review gate 1 (play, no render).** `playback.start {timeline: true}`. Note cameras inside walls, chapters too fast
   (read `render_studio_diagnostics`: average speed), wrong order. Fix with `video.edit`, `video.set {duration}`, `timeline.move`.
5. **Review gate 2 (technical).** Hand each chapter to its discipline lead (skill `bimja-discipline-lead`) and the whole
   film to the engineering review (skill `bimja-engineering`). Nothing is rendered until both say yes.
6. **Render.** Tell the person the frames and size first (seconds × fps; 90 s at 30 fps = 2,700 frames). Then `render.film`
   and the stills with `render.photo`. Check the first and last seconds and a few frames in between before handing over.
7. **Hand over.** Name files `<project>_<deliverable>_<yyyymmdd>_v<nn>` and label them "presentation images of a model,
   not survey or engineering outputs". Record who signed off what in the project notes.

## Do not

- Render before both review gates.
- Present colours (aisles, A/B power, pipework) as anything but the legend of the setup used; put the legend on the slide.
- Use Google 3D tiles in a rendered output (they are view-only in the studio and are left out of renders).

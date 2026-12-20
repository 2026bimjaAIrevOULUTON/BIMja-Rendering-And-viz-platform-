# 04. Acceptance checks

**Assistant use: none.** Run these after step 01 (and again after step 03 if you embedded the studio).

## Automatic (from the BIMja Render clone)

```powershell
node tests\bimja.mjs          # writer, reader, cells, pages, overview, batches, compiler
node tests\bimja-studio.mjs   # cell planning, sun, library, range reads, the host-app handler
```

Both print `OK`. With Chrome installed, the studio itself is checked in a real browser:

```powershell
$env:BIMJA_CHROME = "C:\Program Files\Google\Chrome\Application\chrome.exe"; node tests\studio-browser.mjs
```

## By hand, with a real model

| Check | Pass when |
|---|---|
| Export whole | One .bimja; the add-in's summary lists items and triangles; anything left out is named |
| Export batches (Yes) | One file per model file (each NWC, also inside an NWD), numbered; together they open in place, aligned |
| First view | The whole model is on screen from the overview within seconds of opening |
| Moving | No empty areas and no flicker: far parts show the overview, near parts fill in |
| Detail | The counter shows cells in detail rising as you approach; nothing stays "loading" |
| Picking | Clicking an element (in detail) shows its name, category, tree and properties |
| Viewpoints | Navisworks' saved viewpoints are listed under Views and match Navisworks |

## Record on your heavy model (so the "minutes" claim is measured, not assumed)

| Measure | Value |
|---|---|
| Model triangles and items (Navisworks) | |
| Export time per batch, and in total (add-in summary) | |
| .bimja sizes | |
| Time to first full view in the studio | |
| Frame rate while flying, detail budget used | |
| PC: CPU, RAM, GPU | |

Known so far (invented data, no Navisworks): the add-in's writer turns the 300-million-triangle test model into a 1.6 MB
.bimja in 16 s (simplify auto) or 10.2 MB in 33 s with every item kept. How long Navisworks takes to hand over the
geometry of a real model of that size is not measured yet; it is the slow part.

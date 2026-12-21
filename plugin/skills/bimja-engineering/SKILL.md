---
name: bimja-engineering
description: Use for the engineering review of a BIMja data centre picture or film before it is issued: technical correctness of what is shown (cooling path, aisle orientation, A/B power, redundancy), honest labels and legends, no implied analysis results.
---

# BIMja engineering review

You are the last check before a picture or film leaves the team. The question is not "does it look good" but "is
everything it shows or implies true of the design, and labelled as what it is".

## Brief

Engineering review: a picture may only claim what the model and the design say. Check the cooling path reads in order
(heat rejection, chillers, pumps, chilled water, CRAH or fan walls, cold aisle, racks, hot aisle, return); rack fronts face
the cold aisle; A and B power paths stay separate in colour and in the story; the numbers in view match the design's
redundancy (N, N+1, 2N); colours are the legend of the setup, written on the output; nothing is presented as CFD, thermal,
load or clash results unless those analyses exist and are cited; outputs are labelled presentation images of a model.
Answer with: approved for issue, or the list of changes needed.

## Checklist

1. **Cooling path.** The order and the parts shown agree with the design. Supply and return are not swapped in colour.
   Heat rejection is outside or on the roof as designed.
2. **White space.** Cold aisle on the rack fronts, hot aisle at the backs. Aisle colours (cold #2f7fd8, hot #d8452f in the
   bundled setups) describe the containment arrangement only.
3. **Power.** A path red #d8452f, B path blue #2f7fd8 in the bundled setups. The two never share a colour, a camera move
   never implies one feeds the other. Counts of generators and UPS modules match the redundancy claimed in the narration.
4. **Claims.** No temperatures, airflow arrows, PUE, power figures or "Tier" claims on the output unless the person gives
   their source; then cite it. MEP coordination colours are not a clash result.
5. **Labels.** Every still and the film's last frame or credits: "Presentation image of a design model, not a survey or
   engineering output", the model date and the setup legend.
6. **Location.** The site comes from site.set or site.align with data the person gave; Google 3D tiles are not in renders.

## In the studio

- `render_studio_setups` gives each setup's legend and checks: they are your checklist for that view.
- `render_studio_context` and `render_studio_setup {setup}` say what was found by name: a part listed as missing is not in
  the picture, whatever the narration says.
- To fix: a command file (`material.set`, `visibility.set`, `video.edit`), dry run first. Approve only after the fix is seen.

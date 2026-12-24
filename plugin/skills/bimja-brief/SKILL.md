---
name: bimja-brief
description: Use at the start of any request for renders, films, annotated views or a presentation of a BIM model. Asks the few questions that matter, writes the requirements, checks them against the model, and only then makes the output.
---

# Brief first, then the output

Work in four steps, in this order. Do not write a command file, a storyboard or a render before the requirements are
agreed. A person who gave everything already is not asked again: go straight to step 2.

## 1. Ask

Read what the person sent first, and the scene when there is one (`render_studio_context`, or the scene context file they
upload). Then ask only what is missing and would change the result: **five questions at most, in one message**, each with a
suggested answer they can accept by saying yes. Never ask what the scene already answers.

| Ask about | Why it matters | Suggest when they don't know |
|---|---|---|
| Purpose and audience | decides detail, wording and length | client presentation |
| Output | photos, a video, a film, or a changed view; how many | 3 photos and one 30 second video |
| What must be seen | areas, services, equipment, phases | what the model has most of, by service |
| Format | size, length, where it is shown | 1920 by 1080, 30 frames a second |
| Annotations | what is named or measured, language, or a clean version | labels for the main services, and a clean copy |
| Style and light | realistic, white model, time of day, brand colours | realistic, soft daylight |
| Site | location, city around it, satellite pictures | none; ask before anything is sent to a map service |
| Limits | what may not be shown or named, deadline | nothing with a client's name leaves the PC |

## 2. Requirements

Write them back as a short numbered list: purpose, audience, outputs (each with size and length), what must be seen,
annotations, style, site, limits, and **how each one is checked**. Mark every assumption as one. Ask for a yes, or for
corrections, once.

## 3. Analysis

Check the requirements against the model before promising anything:

- `scene.inventory { by: "service" }` and `scene.context`: does the model hold what must be seen? Say what is missing or
  unclassified. A part that is not in the model is never drawn, labelled or claimed.
- Saved views and videos that already fit; camera places that need making; section boxes for what is hidden.
- What a person has to supply: location, survey points, figures and their source, an ArcGIS key (typed in the studio).
- Frames, size and time of each render. Where the request and the model disagree, say it and offer the nearest thing.

Give the result as a table: requirement, how it is met, command or view, open point.

## 4. Output

Write the command file, check it, dry run it, show what it will do, run it after the person's yes, read the receipt,
then compare the result with the requirements list, line by line. Report what is met, what is not, and why. Say an action
was done only when its receipt row says `ok`.

**Annotations.** `annotation.auto { by: "service", view, max: 8 }` for labels of what can be seen, `annotation.add` for a
title, a pin, a route, a dimension or an area. Leave `offset` out. Use `{length}` and `{area}`: a figure is measured, never
typed. A name or a capacity from outside the model needs a source from the person. Read `annotation.list { view }` and
correct every entry in `layout.problems` before the render. `annotations: false` on a second render gives the clean copy.

**City and satellite pictures.** `city.build` and `site.context` send the area around the site to a map service: say so and
get a yes first. Never work out a location from a picture. Never ask for the ArcGIS key in the chat: the person types it in
the studio. Grey infill blocks and guessed heights are indicative: say so.

**When the chat cannot reach the studio** (a chat in the cloud): ask for **Save scene context** and **Save command list**
from the **{ }** dialog, work from those two files, and hand back a `.json` file. The person imports it, reads the dry run,
presses Run and sends back the receipt. A link to a public JSON file on GitHub works in the same dialog, for files without
any client name, project data or location only.

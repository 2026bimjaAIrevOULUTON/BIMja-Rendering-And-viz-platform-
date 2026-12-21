# The local rendering studio

`render.html`, served on this PC by `bimja-render studio` (or `serve`), is the rendering studio for `.bimja` files: the
final step of the route **Navisworks → Export BIMja → studio**. It runs in Chrome or Edge, needs no AI and no
internet (three.js is served from this PC's `node_modules`), and streams very large models (format: [BIMJA-FORMAT.md](BIMJA-FORMAT.md)).

```
node bin/bimja-render.mjs studio     # prints and opens http://127.0.0.1:7788/render.html#token=...
```

## The screen

- **Top bar**: icon buttons (hover for the full name): New scene, Open, **Add model**, Library, Save project, Projects, Whole
  model, and Orbit / Fly / Walk. On the right the five workspaces: **Materials**, **Photo**, **Video**, **Interior**, **Timeline**.
- **Left**: Models, the Model tree, Views, Display.
- **Right**: the controls of the workspace you are in.
- **Over the view**: the display style (Realistic, White model, Hidden line, Illustration, X-ray) and the light.

## Opening and adding models

- **Open**: pick one or more .bimja files on this PC. They replace what is open. Files are read in place (nothing is copied
  or uploaded), by byte range.
- **Add model**: pick .bimja files to add to the scene. What is open stays, with its materials, views and videos. A file that
  is already open is not opened twice. Each model has a tick (show or hide) and a ✕ (remove it) in **Models**.
- **Library**: .bimja files in the projects folder, the add-in's export folder (`Documents\BIMja\navisworks-exports`) and
  folders listed in `BIMJA_FILES`. Tick files, then **Add to scene** or **Open**.
- **New scene** closes every model.
- `render.html?open=<file name or library id>,...` opens files at start; `?project=<name>` opens a saved project;
  `?mode=photo` (or `video`, `materials`) chooses the workspace.

Models exported with different origin offsets are moved by the difference of their offsets, so they line up in place.

### From the Navisworks buttons

The add-in's buttons on the **BIMja** tab talk to the studio page that is open (this PC only, same token as the page):

- **Connect** opens the studio, starting it from the installed BIMja folder when it is not running.
- **Export BIMja** ends with *Show them in the rendering studio now?*; **Send / Update** looks again at what was
  sent from this model before, plus what is selected now, exports only the model files that are new or changed (an item
  added, removed or moved, a colour, a material, a refreshed source file) and shows the result without asking. In both cases
  the new files are added, and an open model with the same batch name (the same Navisworks model file) from an earlier
  export is removed, so a model is updated in place. Materials, rules, light, views and videos stay.
- **Project** saves and opens `.BIMjaApp` files (see [Projects](#projects)).

Behind this: `POST /api/render-studio/live` (`open`, `add`, `update`, `save`; the export folders named in the call are
readable for this session only) and `studio/lib/render-live.js`, which listens on the studio's event stream.

## What happens while it loads

1. The overview of every file loads first (about 2 million triangles for the whole model at most) and is always drawn.
2. The model is divided into cells. Cells near the camera and large on screen load their full detail in a background worker,
   within the **Triangles in full detail** budget (Display; 15 million by default: lower it on a laptop, raise it on a strong
   graphics card).
3. A cell's overview is replaced by its detail in one frame, and comes back before the detail is removed. So there are no
   empty areas and no flicker. Detail is kept a little past the budget, so moving back and forth reloads nothing.

The counter at the bottom right shows cells in detail, triangles in detail and in the overview.

### Keeping heavy models smooth

- While the camera moves the studio draws a lighter frame: no ambient occlusion, and a smaller picture when frames take
  longer than about 45 ms. A quarter of a second after it stops, the full picture is drawn once, and then sharpened
  (Display styles, below) while nothing changes.
- Sharpening never gets in the way: any movement or change drops it at once, it waits while files open and while a photo
  or video renders, and on a PC where one picture takes longer than about half a second it stops by itself for that rest.
  Quality **Fast** does not sharpen at all.
- The shadow map is drawn again only when the sun, the model or the area in view changes, not on every frame.
- The depth buffer is a plain one with the near and far planes fitted to the model each frame, so the graphics card skips
  hidden surfaces before shading them.
- A click tests the cells along the ray nearest first, not every triangle in detail.
- Automatic materials are worked out once per kind of element, not once per element.

## Moving, looking, selecting

- **Orbit**: drag to turn the model around the point you grab (what is under the pointer when the drag starts), as in
  Navisworks: a building far from the middle of a large site turns in place. The wheel zooms towards what is under the
  pointer and stops at it. The middle button (wheel pressed), the right button, or Ctrl or Shift with a drag, pans, and what
  you grabbed stays under the pointer. A drag that starts on the sky turns around the last point looked at.
- **Fly** and **Walk** (eye height): W A S D, Q E down and up, Shift faster, drag to look.
- **Whole model** (top bar) shows everything that is open, whatever the shape of the window. Adding a model that lies outside
  what was open does the same; a model added inside it leaves the view where it was.
- **Views**: the viewpoints saved in Navisworks (grouped by folder), and views you save here (**Save this view**). Tick views
  to render them all from Photo, or to make a video from them.
- **Display**: Quality (High: shadows, ambient occlusion, sharpens fully; Medium: shadows, sharpens a little; Fast: very
  heavy models), outlines, line weight, shadow softness, colours and the detail budget (next section).
- Click an element that is in detail: it is highlighted, its properties show under **Selected** (Materials workspace), and
  the Model tree opens at it. **Ctrl-click** (or Shift-click, Cmd-click on a Mac) adds an element to the selection, or takes
  it out; **Esc** clears the selection.

## Display styles

The bar over the view (keys **1** to **5**) changes how the model is drawn. It is a way of looking, not an edit: materials,
selections and the model stay as they are, nothing is loaded again, and the switch is immediate on any model size.

| Style | What you see | Use it for |
|---|---|---|
| **Realistic** (1) | Materials, sun, sky, shadows, ambient occlusion | The presentation picture |
| **White model** (2) | Everything matte white in a neutral light, glass stays clear | Form, massing and shadows without the materials |
| **Hidden line** (3) | Black lines on white, the sun's shade and shadows in light grey | A drawing of the model; prints well |
| **Illustration** (4) | The materials in true colours, with drawn outlines | Diagrams and explanatory pictures |
| **X-ray** (5) | The whole model see-through and glowing on a dark background | Seeing what is inside and behind |

- **Outlines** (Display) switches the drawn lines on or off for the style you are in; the studio remembers it per style.
  Hidden line always has them. A line is drawn where one part stops in front of another and where a surface turns a corner
  of more than about 30 degrees; **Line weight** is 1 to 4 pixels (at Full HD; larger pictures scale it up so a 4K photo
  matches the screen). Lines inside a far, busy part of the model fade to grey so it does not turn black; the model's
  outline against the sky keeps its weight.
- **The picture sharpens when you stop.** Once the camera rests, the studio draws the same view again a few times, each
  time shifted by less than a pixel and with the sun at another point of its disc, and averages the pictures: edges come
  out clean, and shadows get the soft edge of a real sun (sharp where an object touches the ground, softer further away).
  High uses 16 pictures, Medium 8. The counter at the bottom right shows "sharpening 5 of 16", then "picture sharp".
  **Shadow softness** (0 to 3 degrees; 0.8 by default, a sun about three times its real width, which reads well on
  buildings) sets how wide that edge is; 0 keeps hard shadows.
- **Colours** (for Realistic): Natural (soft contrast, the look projects always had), Vivid (film contrast) or True colours.
  White model and Illustration always use true colours, so a white model is white.
- **Light** (the list beside the style bar): Clear day, Soft morning, Golden hour, Overcast, Dusk or Studio soft (a high
  sun with a strong, even fill: good with White model and Illustration) in one choice. Fine-tune in Photo or Video; the list
  then shows "Light: your own".
- **Photos and videos** are rendered in the style on screen, with the same outlines and soft shadows.
- The style and these settings are saved with the scene and the project. A project saved before the styles existed opens
  as Realistic with the Natural colours: the picture it always had.

## Model tree

Every open model with its branches, as in Navisworks' selection tree (file, level, category, ... down to each element).

- Click a branch or an element to select it: it is highlighted in the view (in the cells that are in detail).
- **Several at once**: Ctrl-click adds a row to the selection or takes it out; Shift-click selects every row from the one
  clicked before to this one. Rows of different models can be selected together (two model files, a level of one and a
  branch of another, single elements...), and elements picked in the view with Ctrl-click join the same selection. The
  **Selected** box lists what is selected.
- **Hide** hides the selected branches and elements; **Only this** shows only those; **Show all** brings everything back;
  **Zoom to** looks at the selection. Hidden branches are listed under Materials → Rules, where each can be removed.
- **Find in the tree** searches branch and element names.
- Branches with very many rows show 250 at a time (**Show more**).

The tree comes from each element's `path` in the .bimja file. Files exported with the add-in up to version 0.2 carry only the
four nearest levels; export again with the current add-in (0.3 and later) for the whole tree and the Navisworks material
names.

## Materials (workspace)

The **material editor** lists every material of the open models (the Navisworks material names when the export has
them, named ones first, else one entry per colour), the materials assigned in Navisworks since the export, and the library
materials in use. Each has a small picture of how it is drawn.

- **Automatic materials / Navisworks colours** (the two-part switch at the top; automatic is on by default). With
  **Automatic materials**:
  - a material of the model whose name says what it is keeps its Navisworks name and gets the library's look: "Asphalt - Wet"
    looks like wet asphalt, "Glass - Clear" like clear glass, "Steel - Galvanized" like galvanised steel. A paint, a plastic,
    a tile or a carpet keeps the model's colour and gets the finish (`lookForName` in `studio/lib/material-rules.js`);
  - a part with a plain colour gets a library material by what it is: its category, name, class and layer, then the branches
    of the model tree above it, nearest first ("Roads", "Kerbs", "Curtain wall"; the names of the model files are not used):
    roads asphalt, glazing glass, mullions aluminium, roofs and cladding metal, ducts galvanised, pipes painted, plant and
    racks equipment, steel framing, columns and slabs concrete, walls white render, planting grass, furniture timber.

  The line under the switch says what it did: how many parts have a library material and from where, and how many keep their
  Navisworks colour because nothing says what they are. **Navisworks colours** shows the colours the model came with; your
  own edits and changes stay.
- **Material library**: every library material as a picture, in groups (sitework, concrete, masonry, stone, metal, roofing
  and cladding, glass, paint, plastic, wood, flooring, liquid, equipment and services), with a search. About 150 materials,
  physically based: colour, roughness, metal, a clear coat (wet asphalt, polished stone and concrete, gloss and car paint,
  glazed tiles), a soft sheen (carpet, fabric) and textures drawn on this PC (asphalt, gravel, sand, cobbles, brick and
  block bonds, slate, planks, tiles, panels, brushed metal, rust, standing seams, corrugated sheet, roof tiles, fabric...).
  Nothing is downloaded.
- **Selected** (below the editor): click a part in the view or a branch in the model tree (the selection is drawn red), then
  - **Change material** opens the library and gives what you picked to *only this part or branch*, or, your choice in the
    dialog, to *every part drawn with its material*. **Undo change** takes it off again;
  - with several parts selected (Ctrl-click or Shift-click in the model tree, Ctrl-click in the view), **Change material**
    gives all of them the one material you pick, across models, and **Undo change** takes it off all of them. Each part
    keeps its own entry under Rules, so one of them can be changed or undone later;
  - **Edit material: <name>** opens the material it is drawn with in the editor.
- **Click a material** in the list to edit it: a library material to use instead (**Library...** shows the pictures), colour,
  opacity, a texture (or a **Picture** from this PC), the texture's size in metres, roughness, metal and clear coat. The
  view changes as you drag. **Reset** takes the edit away. **Select its elements** selects what is drawn with it. *As it is
  in Navisworks* lists what Navisworks says about an Autodesk material, when the export or the last sync has it.
- A material of the model that you edited is drawn as edited. An edit of a library material ("concrete") also reaches the
  model materials that look like it and have no edit of their own.
- **Sync from Navisworks**: reads the materials as they are now in the open Navisworks model (through the add-in; Navisworks
  has to be running with that model open, press **Connect** on its BIMja tab once). Navisworks reads what is selected
  there, else what was exported to the studio in this Navisworks session, else the whole model; select the part you changed
  to make it quick on a large model. Two things come across:
  - an Autodesk material assigned to a branch or an item since the export (Autodesk Rendering > assign to selection): the
    parts under it are drawn here with that material, under its Navisworks name, with the library's look when the name
    says what it is, else with the colour Navisworks has for it. They are listed under *Assigned in Navisworks since the
    export* and saved with the project;
  - a material whose colour or transparency changed in Navisworks since the export takes the new one.

  A material taken off a branch in Navisworks is taken off here too when the sync read that branch. With **Navisworks
  colours** an assigned material is drawn in the colour Navisworks has for it. Materials that did not change are left
  alone, and so are your edits and your own material changes (they win). The message
  says what was read and what changed. A model exported after the sync keeps what its file says (it is newer). When
  Navisworks is not reachable, or stopped reading early, it says so.
- **Rules (advanced)**: pick elements by Navisworks material, category, class, layer, name, source file, batch, tree branch
  or element id ("contains", `*` for all) and give them a library material, optionally with your own colour, or hide them.
  Later rules win; rules win over everything else.

Order when drawing an element: a rule, else its edited model material, else the automatic material, else the model's own.
Textures are drawn on this PC and laid at real size in metres on any element. Far-away parts (the overview) keep the
model's own colours until their detail loads.

## Light, sky and lens (Photo and Video)

Presets (Clear day, Soft morning, Golden hour, Overcast, Dusk, Studio soft; the same list is over the view), time of day and date; under **More light settings**:
latitude and project north (degrees from the model's +Y, clockwise), exposure, sun strength, sky haze, fill light, glow on
bright areas, distance haze and the ground (grass, paving, concrete, asphalt, none). **Lens**: field of view, with the
matching focal length on a full-frame camera.

## Photo

- **Render image**: the view on screen at the chosen size (Full HD, 1440p, 4K, portrait, draft), as **JPG** or **PNG**, at the
  chosen quality (samples per pixel: each sample is a slightly shifted pass, averaged, for clean edges). Before it renders,
  the studio waits until every cell this camera needs is in full detail, so an image never shows the overview.
- **Render the ticked views**: one image of every view ticked in Views.

## Video

The strip under the model holds the video's views in order, as in Twinmotion:

- **＋ Add view** adds the view on screen as the next stop, with a small picture of it. Click a stop to go to it; ⟳ replaces
  it with the view on screen; ✕ removes it.
- Between two stops: the seconds the move takes, and ⟶ (a smooth move) or ✂ (a cut: the picture jumps to the next view and
  a new shot starts).
- **From views** makes stops from the ticked views (or all saved and Navisworks views); **Orbit** makes a turn around the
  point you look at. **▶ Play** previews in the view.
- **Render MP4 video**: frame by frame at 24, 30 or 60 frames a second and the chosen size and quality, each frame waiting
  for its detail. The result is a real **MP4 (H.264)**.

How the MP4 is written: the browser's own H.264 encoder (WebCodecs, in Edge and Chrome on Windows) encodes the frames and
`studio/lib/mp4-mux.js` writes the file, so nothing else has to be installed. A browser without an H.264 encoder falls back
to FFmpeg on this PC (the frames go to the studio server), and without FFmpeg the PNG frames are kept and the studio says
where.

## Interior (workspace)

For walks inside a building: cut the model open, see what is in the cut, draw the way to walk.

- **Section box**: **Fit to selection** puts a box around what is selected (a room, a floor, a branch of the model tree,
  several parts with Ctrl-click), **Whole model** around everything; the six sliders move its sides; **Off** draws the
  whole model again. Only what is inside the box is drawn, in every display style, and only that can be clicked. The box is
  kept with the project.
- **In the box** lists what the box holds, by category (or class). A click on a line selects those parts, for Materials
  or the model tree.
- **Walk**: set the **floor level** (or **Pick floor** and click the floor), eye height and speed, then **Draw the walk
  on the plan**. The floor is shown from above, cut over the furniture as a plan is: walls and columns dark, furniture
  grey. Click along the way you want to walk; rough is fine. The blue line is the walk the studio makes of it:
  - it keeps about 45 cm clear of walls, columns and furniture, and walks around things that have free floor beside them;
  - it goes through thin things that reach across the way (a door leaf, a glass panel), near their middle, and says so;
  - corners are rounded, the camera looks ahead along the way, turns before a corner, and starts and stops gently.
  A point that lies inside something thick is reported: move it. **Use this path** keeps it as a walk (also listed in
  Video, where it can be rendered on its own). ▶ plays it in the view.
- **Move into the section**: a clip in which the section box closes in from the whole model to the box as it is now,
  while the camera moves to the view on screen: the step from the outside into a cut building.

## Timeline (workspace)

One film of several clips, in order: for example the approach to the site (a video), the move into the section, then the
walk through a room.

- Clips come from **Video** (**Add this video to the timeline**) and from **Interior** (**＋ Timeline** on a walk, **Add to
  timeline** for a move into the section). Each clip keeps its camera move, its section box and the display style it was
  made in.
- The strip under the view shows the clips with their length. ◀ ▶ change the order, ✕ takes a clip off, the mark between
  two clips switches between a **cut** and a **fade**. A click on a clip shows its start; **Play** runs the whole film in
  the view.
- **Render the film (MP4)**: size, frames a second, quality and the length of the fades. The film is rendered frame by
  frame like a video and saved under Results. The timeline is kept with the project.
- A clip remembers the video it was made from. When that video is changed later the clip keeps the path it was added
  with and gets a **⟳**: click it to take the video as it is now (the total under the strip says how many clips fell
  behind). With **New clips follow their video** ticked, a clip you add changes together with its video instead.

## How long a camera path runs

- Under the Video list the studio says what the chosen video is: metres, time and average speed, and for a walk drawn
  on a floor plan how long the drawn line was and what steadying added or took off.
- **Whole length (s)** and **Set length** fit the same path into the seconds you give: every move keeps its share of
  the time. A walk drawn across a whole site at walking speed runs for many minutes (1,500 m is about half an hour);
  set 30 and it is a 30 second film along the same line. **Reverse** runs the path backwards, **Duplicate** copies it.
- In **Interior**, **Timing** chooses between **Walking speed** (a person's pace, for a room) and **Film length** (the
  seconds you give) before the walk is made. The note under the plan gives the drawn and the steadied length; the plan
  shows both lines. The steadied line never moves more than 0.9 m from the drawn one.
- A drawn path with more than 240 stops is not listed stop by stop in the strip; the buttons above work on all of it.

## Editing a camera path

**Video**, **Edit the camera path** draws the chosen video beside the view: the line the camera travels, a dot for every
stop (green: the first; orange: the chosen one, with a line to the point it looks at) and the model as a frame. **Seen
from** switches between above, the front and the side.

- Click a stop to choose it; ◀ ▶ step through the stops and show each in the view. Drag a stop to move it in the two
  directions drawn; it keeps looking the same way. From the front or the side, dragging changes its height.
- Under the drawing: the camera's x, y and height, the point it looks at, the lens, and the seconds from the stop
  before. Type a number and the path changes.
- **Use the view** makes the stop the view on screen. **Insert** adds a stop halfway to the next one (after the last
  stop: at the view on screen). **Hold** keeps the camera at the stop for 2 seconds (change the copy's seconds).
  **Earlier** and **Later** change the order; the seconds between places stay. **Remove** takes the stop out and the
  move around it takes the time of both moves, so the video stays as long as it was.
- **Show and drag the stops in the 3D view** (on by default) draws the same path over the view while the editor is
  open: the line, a numbered dot for every stop, the chosen one in orange with a line to the point it looks at. Drag a
  dot and the stop moves along the ground at its own height, under the pointer; hold **Shift** while dragging and it
  goes straight up or down. It keeps looking the same way. Beside the dots the view orbits, zooms and selects as always.
- Both drawings are on canvases of their own, not objects in the scene, so nothing of them can appear in a photo or video.
- By command: `video.edit` (docs/STUDIO-COMMANDS.md).

## Ready-made camera moves

**Video**, **Camera move** makes a move from the view on screen as a new video (Orbit 1, Crane 1 and so on):

| Move | What the camera does | Amount |
|---|---|---|
| Orbit | circles the point it looks at, at its height and distance | degrees (360 when empty) |
| Dolly in | goes towards the point it looks at | metres (half the distance when empty) |
| Truck right | slides sideways, looking the same way | metres |
| Crane up | rises, still looking at the same point | metres |
| Pan right | stays and turns | degrees (45 when empty) |
| Tilt up | stays and looks up | degrees (15 when empty) |
| Hold the view | does not move | none |

A negative amount goes the other way (orbit the other way round, dolly out, truck left, crane down). **Seconds** is
how long the move takes. The point the camera looks at is the one it orbits around in the view: zoom to an element
first (Zoom to) and the orbit goes around it. The move is an ordinary video: play it, set its length, edit its stops,
put it on the timeline. By command: `video.move`.

Play, pause, a jump to a time and the speed of a video or of the timeline can also be driven by command
(`playback.start`, `playback.pause`, `playback.resume`, `playback.seek`, `playback.speed`, `playback.stop`), so an
assistant can show the person a moment of a path before anything is rendered.

## Cutting clips on the timeline

**Timeline**: choose a clip under **Clip**. **Trim** keeps the part between **From** and **To** (seconds of the clip);
**Split at From** cuts it in two at that time, and the second part starts with a cut so the film plays through as
before; **Duplicate** puts the same clip again after it. The video the clip came from is not changed. A trimmed clip
that is updated from its video (⟳, or a clip that follows its video) takes the same seconds of the changed path. By
command: `timeline.trim`, `timeline.split`, `timeline.copy`, `timeline.move`, `timeline.remove`.

## Site intro from the globe

**Timeline**, **Site: place, surroundings, map and intro**: type the site's latitude and longitude (and the angle of north, the same
as under Photo, Sun), put the view on screen where the intro should arrive, and press **Add the intro, ending at this
view**. The timeline gets a first clip that starts with the whole Earth, north up, a ring around the site, and comes
down in one steady zoom to that view of the model; over the last stretch the camera turns to the view's side.

- The Earth is drawn by the studio itself from an outline of the land (Natural Earth 1:110m, public domain) that is
  part of the download. Nothing is fetched, and the location is not sent anywhere: it is saved with the project only.
- It is a stylised globe: sea, land, a line every 15 degrees, a band of air. There are no map tiles, satellite pictures
  or terrain, so near the ground the land is one plain colour to the horizon, under a sky. The model keeps its shadow.
- The intro is a clip like any other: Play shows it in the view, it can be trimmed, split and followed by a fade, and
  **Render the film** renders it with the rest. Adding it again replaces it (for another view or length).
- By command: `site.set`, `timeline.intro` (docs/STUDIO-COMMANDS.md).

## The site's place, surroundings and map

The same panel places the model on the Earth and brings its surroundings in.

- **Place from coordinates.** When the model's own x and y are eastings and northings (shared coordinates), type the
  system under **Model drawn in** (`UTM 43N`, `EPSG:32643`) and press **Place from coordinates**: latitude, longitude
  and north are worked out. Survey points are aligned with a command file (`site.align`, which an assistant writes
  from the survey data): it reports how well the points fit. Built in are UTM on WGS 84, EPSG:4326 and EPSG:3857;
  for other systems give the points' latitude and longitude.
- **Get the surroundings.** Buildings, roads, water and green within 250 m to 2 km of the model come from
  OpenStreetMap and stand around the model as plain white massing. They are kept on this PC after the first request.
- **Map on the ground.** OpenStreetMap's streets map, or satellite pictures from your own imagery provider: paste the
  tile address they give you (it holds your key and looks like `https://.../{z}/{x}/{y}.jpg?key=...`) and the credit
  line they ask for. The address stays in this browser; it is not saved in the project file.
- **Live globe under the model.** The real Earth in place of the studio's own sky and ground, streamed while you look.
  Choose **Streets map (OpenStreetMap)** or **Satellite pictures (my own tile address)** and fly up: the site sits in
  its district, its country and on the planet, and a site intro comes down onto real map pictures. **NASA daily satellite** needs no key
  or account: the real satellite picture of the latest full day (NASA GIBS, clouds included, about 250 m a pixel) on
  the planet and the region, and the streets map near the site, where that picture is too coarse. These are also
  in rendered pictures and films. Sharp satellite pictures of the site itself are not free of a key anywhere: Esri's
  World Imagery needs an ArcGIS account (a free ArcGIS Location Platform key covers 2 million tiles a month; paste
  its tile address under **Tile address for satellite pictures**), MapTiler and Mapbox the same, and Sentinel-2
  cloudless (EOX) needs their licence for commercial work. **Google 3D tiles** shows Google's photorealistic 3D city model around the site with
  your own Google Map Tiles API key (from your Google Cloud account; kept in this browser only). It is for looking
  only: rendered pictures and films leave Google's tiles out, because Google's terms allow no saving and no tracing.
  **Model above its ground** raises or lowers the model on the globe. The globe is drawn behind the model, so ground
  that rises above the model's own ground does not hide it. While it is on, the globe fetches pictures for whatever
  you look at. Tried on a stand-in map service only: OpenStreetMap's own tiles, a real imagery address and Google's
  tiles have not been tried from this repository.
- **What is sent.** Until you press one of these buttons nothing leaves the PC. Pressing them sends the area around
  the site to the map service, which tells it where the site is. On a confidential project, leave them alone.
- **Credits.** "© OpenStreetMap contributors" (and your imagery credit) shows in the view and is drawn into the
  corner of every rendered picture and film while the map data is in the scene. Your imagery provider's terms decide
  what you may publish. Google Earth and Google Maps pictures cannot be used here: their terms forbid it.
- Limits: everything lies flat at the model's ground level (no terrain), building heights are as mapped (8 m where
  nothing is mapped), and the result is a presentation backdrop, not a survey. Not yet tried on a real site from this
  repository's tests, which use an invented neighbourhood and a stand-in map service.

## The studio's chat

The speech bubble in the toolbar opens a chat. Say what you want ("make the walls concrete", "white model with
outlines", "an orbit of 10 seconds"); the answer is a plan, listed step by step as a dry run. Nothing changes until
you press **Run**.

- With a language model server on this PC the model writes the plan. It is found by itself on 127.0.0.1 port 11434
  (Ollama), 8000 (`transformers serve`, vLLM), 1234 (LM Studio) or 8080 (llama.cpp); the chat's first line names the
  model. The model gets your request and the names in the open scene (models, categories, views, videos, materials),
  nothing else, and nothing leaves the PC. A model on a CPU can take minutes for one answer (`BIMJA_CHAT_TIMEOUT`,
  seconds, default 240).
- Short plain phrases are answered at once without the model, and are all there is when no model runs: say `help`
  in the chat for the list.
- The plan is an ordinary command file (docs/STUDIO-COMMANDS.md), checked against the command schemas before you see
  it. A plan the model gets wrong goes back to it once; after that the chat says what was wrong instead of running it.

## What a render checks

Before an image or a video frame is rendered, the studio waits until the parts the picture shows are loaded, and for a
render it asks for **every** part in view in full detail, also the far ones that the moving view draws simplified. The
result then says how complete the picture was:

- Every part in view in full detail: nothing is said.
- Some parts drawn simplified because the detail budget is full: the Results list and the receipt say how many
  ("12 of 340 parts in view drawn simplified"). Raise **Detail budget** in Display and render again.
- A part of the file that could not be read: it is tried three times, then left as its simplified shape, and the box in
  the corner, the Results list and the receipt say so. Nothing keeps retrying in the background.

Removing a model leaves the others exactly where they are, also when the removed one was opened first: saved views,
videos and the section box keep their place. The scene's frame is saved with the project.

## Commands (JSON)

The **{ }** button on the toolbar opens **Commands (JSON)**: import or paste a command file written by an assistant
(materials, visibility, views, camera paths, section box, timeline, light, renders), read what each action will do, press
**Run**, and save the receipt. **Save scene context** and **Save command list** give the assistant what it needs to write
the file. In the Video workspace, **Save path** and **Load path** (beside the strip) keep a camera path as a file to use
again, in this project or another. The commands, the file format, the receipt and the MCP tools are in
[STUDIO-COMMANDS.md](STUDIO-COMMANDS.md).

## Results

Rendered images and videos are listed under **Results** with a small picture, a link and a download button, and are saved in
`renders/studio/<date>/` in the BIMja Render folder. Without the studio server they download in the browser.

## Projects

**Save project** keeps which models are open, the materials and rules, light, views, videos, the camera and the workspace
under a name on this PC (`projects/_studio/<name>.json`). **Projects** lists them; opening one opens its models from the
Library when they are still there and tells you which ones to add by hand. The studio also remembers the last settings for
each set of models in this browser and restores them when the same files are opened again.

**Engineering services.** Clicking an element shows its service and discipline with where they were read from (its
layer, tree branch, name or source file), or "not classified". Material rules can go by *Engineering service*,
*Discipline* and *System*. Counting, materials by service and property search are commands:
[STUDIO-COMMANDS.md](STUDIO-COMMANDS.md) (Engineering services).

**The whole project as one file.** In **Projects**, type a path (or press **Browse** on Windows) and press **Save as
file**: one `.bimjaapp` file with every open model and everything set in the studio. Keep it in any folder, copy it to
another PC, and open it there with **Open file**: the exported .bimja files are not needed. The dialog shows the real
path, the revision and the size, and lists the project files used lately. The toolbar's Save then saves to that file
(the next revision). Another project's file is never written over without **Replace that file**, and a save that would
lose a model is refused with the reason. A model opened by picking the file in the browser cannot go into the file: open
it from the Library. Commands and the file's layout: [STUDIO-COMMANDS.md](STUDIO-COMMANDS.md) (The whole project as one
file).

A **BIMja project** (`.BIMjaApp`, written by the add-in's **Project** button) is one small file that names the Navisworks
file, the last export's .bimja files and the studio project of the same name. *Save project as* in that dialog writes it
and has the open studio page save its setup under that name; *Open project* opens the Navisworks file, starts the studio
when needed and opens the studio project (or, when there is none yet, the exported files). The file holds paths and
names only, no geometry, and stays on this PC. It is opened from the Project dialog; double-clicking it in Explorer is
not set up.

## Limits

- Selecting, highlighting and material edits show on cells in detail, not on the overview.
- Textures from the source are not carried: colours and material names come from Navisworks, textures from the studio.
- Outlines are found in the finished picture (depth and surface direction per pixel), not in the geometry: two parts that
  lie in one plane get no line between them, and glass is left out of the lines so that what is behind it stays readable.
  In X-ray every part is added to the picture, so a very dense model glows brightly where many parts overlap.
- Sharpening and soft shadows are not path tracing: light still comes from the sun and the sky only, without bounced light.
- Not in this version: artificial lights (light fittings), people and vegetation assets, depth of field, clouds, reflections
  computed per object (reflections come from the sky), two-point perspective correction.
- Render speed depends on the graphics card: a 4K image with 16 samples draws the scene 16 times at 4K; a 60-second video at
  30 frames a second is 1,800 frames. A long 4K video is held in memory until it is written.
- Tested in headless Chrome with software WebGL in CI (`tests/studio-browser.mjs`: opening, adding and removing models, the
  tree, the material editor, JPG and PNG images, an MP4 that plays back, an update from the add-in, project open and save,
  material sync through a stand-in for Navisworks, the five display styles, sharpening, a photo in a style, old and new
  projects), and on invented models only. Frame rates on a real
  graphics card and a real heavy model have to be measured on that PC (docs/handover/04-acceptance.md has the table).

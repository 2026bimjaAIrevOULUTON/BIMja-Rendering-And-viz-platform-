# Sketched walkthroughs, viewpoints and materials

Draw a rough route over the floor plan and BIMja Render turns it into a smooth camera path. The same path plays in the
real-time viewer and renders in Blender, because both use the same camera maths (`studio/lib/shots.js`).

## In the viewer

Open `fragments.html` from `bimja-render serve` and pick a project.

- **Sketch path** opens the floor plan, cut at eye height: walls and columns dark, rooms shaded, open air white, with a
  metre grid, the project's viewpoints (arrows) and walkthroughs. Pick the floor, then drag or click to draw the route.
  **Shift-click** adds a stop: the camera slows down, holds for the seconds set in *Hold at stops* and moves on. A stop on
  a viewpoint arrow uses that viewpoint's exact camera. **Trace** shows the camera path in blue; **Save and play** saves
  it to the project and plays it.
- **Save view** saves the current camera as a named viewpoint. Viewpoints render as stills and can be stops.
- **Apply material** picks a preset; then click elements in the model to give them that material (the change shows
  straight away and is saved as a material rule; *Remove material change* takes it off again).

## What the tracer does

Walk mode (default), at eye height (1.6 m) on the chosen floor:

1. Points drawn inside walls or columns move to the nearest free spot.
2. The route goes from anchor to anchor (the ends, the stops and every corner you drew in free space). Each stretch is
   routed over the floor as close to your line as the walls allow, so a line drawn through a wall finds the nearest
   door or opening instead of zig-zagging. Loops where two stretches meet are cut out.
3. Grid steps are straightened and the line is smoothed while it keeps 0.45 m from walls.
4. Camera keys every 1.5 m. The camera moves on a smooth curve through the keys; where that curve would cut a corner
   into a wall, an extra key is added from the traced line (reported as `corner_keys`). The camera looks ahead along the route (4 m, only as far as it can see) and slightly down;
   near a stop it turns towards the stop's view.
5. Timing: 1.2 m/s, slower where the view turns faster than 40 degrees per second, easing into and out of every stop.

Doors the walk passes through are noted on the path (`open_doors`). The Blender render of that walkthrough leaves
them out, and so does the viewer while the walkthrough plays, so the camera never ends up inside a door leaf. Other
shots keep the doors.

Fly mode is a drone line at a height above the floor (5 m/s, looking down 18 degrees), with no wall checks.

The answer reports what was done: points moved, stretches re-routed, length, duration, average speed, when each stop is
reached, and warnings (for example a part of the line with no way through). The path keeps the sketch, so when the
model is updated the walkthrough is traced again on the new geometry.

## For agents (MCP or `bimja-render tool`)

- `viz_plan {project, level}` writes the plan SVG and returns the cut height and the pixel-to-metre mapping, so
  coordinates can be read from it.
- `viz_sketch_path {project, name, points: [[x, y], ...], stops, mode, level, speed, ...}`; `save: false` previews.
  A stop is a viewpoint name or `{at: [x, y], hold: 3, look_at: [x, y, z] | "Viewpoint", speed}`. With stops and no
  points, the walk is routed from stop to stop.
- `viz_set_path` also takes holds and pacing: keys `{viewpoint: "Lobby", hold: 3}` or `{pos, target, fov, hold}`,
  `pace: true`, `turn_rate`.
- `viz_set_viewpoint`, `viz_set_material` as before; `viz_render_jobs` renders the result.

Command line: `bimja-render viz plan <project> --level <name>` and
`bimja-render viz sketch <project> '{"name":"Walk","points":[[x,y],[x,y]],"stops":["Lobby"]}'`.

Local API used by the viewer (127.0.0.1, with the agent's token): `GET /api/projects/<id>/plan.svg?level=`,
`GET /api/projects/<id>/summary`, `POST /api/projects/<id>/sketch`, `POST /api/projects/<id>/viewpoints`,
`POST /api/projects/<id>/materials`.

## Timed path keys

A path key may carry `t` (seconds from the start when the camera reaches it) and `hold` (seconds it stays). Between
keys the camera follows a Catmull-Rom curve, easing out of and into stops. Paths without `t` play as before (spread by
distance over the duration).

## Limits

- The floor plan is a cut at eye height through the model's triangles. Doors count as open; a model whose doors are
  modelled as solid walls, or with no openings at that height, gives no way through (the answer warns).
- Stairs and ramps are not followed: a walk stays on one floor. Use fly mode, or one sketch per floor.
- Material preview in the viewer covers rules made by element id (clicked in the viewer or set by `ids`); rules by
  class, category or name show in the Blender renders.

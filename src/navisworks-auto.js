// One call from the open Navisworks model to a walkthrough ready for review: analyse the site, plan the walkthrough and
// write it into Navisworks as saved viewpoints and a viewpoint animation. It never renders: the person plays the animation
// in Navisworks, asks for changes (navisworks_walkthrough_edit), and approves the render separately
// (navisworks_walkthrough_render). MIT licence, see LICENSE. See docs/NAVISWORKS-WALKTHROUGH.md and docs/NAVISWORKS-STUDIO.md.
//
// First call (no confirm): plans and dry-runs the write, changes nothing, and answers what it will write, with a confirm
// code. Second call, after the person agreed, with that confirm: writes the viewpoints and the animation.
import { reviewWalkthrough, keyStills } from "./navisworks-review.js";

export { keyStills };
export const autoWalkthrough = (a = {}, opts) => reviewWalkthrough(a, opts);

export const NAVISWORKS_AUTO_TOOLS = [
  { name: "navisworks_auto_walkthrough", description: "The automatic flow in one tool, for the open Navisworks model: analyse the site and building, plan a walkthrough (aerial overview, approach, main entrance, every level by the stairs, closing view) and save it in Navisworks as numbered key viewpoints and a viewpoint animation for the person to review. It never renders. Call it first without confirm: nothing changes, and it returns what it will write, with a confirm code. Show that to the person; after they agree, call again with the same options and confirm. Then they play it in Navisworks; change it with navisworks_walkthrough_edit; render only after their approval with navisworks_walkthrough_render. Takes every navisworks_walkthrough_plan option too, or plan_file for a plan made by another tool (a road or redline path, a showcase).",
    inputSchema: { type: "object", properties: { name: { type: "string" }, building: {}, levels: { type: "array", items: {} }, entrance: { type: "string" }, exterior: { type: "boolean" }, interior: { type: "boolean" }, walk_speed: { type: "number" }, pause_s: { type: "number" }, max_stops_per_level: { type: "integer" },
      start_viewpoints: { type: "array", items: { type: "string" } }, plan_file: { type: "string", description: "save this plan instead of planning a new one" }, plan: { type: "object" },
      folder: { type: "string" }, replace: { type: "boolean", description: "replace an existing folder of the same name" }, anim_step_s: { type: "number", description: "seconds between animation keys (default 1)" },
      confirm: { type: "string", description: "the confirm code from the first call, after the person agreed" } } },
    run: (a) => autoWalkthrough(a) },
];

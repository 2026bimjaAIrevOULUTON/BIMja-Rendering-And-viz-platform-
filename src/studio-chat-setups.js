// What the studio chat answers before it asks a language model: the ready-made setups (src/studio-setups.js), the invented
// data centre to try them on, the role skills and their updates from the repository (src/skills-online.js). These answers do
// not depend on a model, so they are the same on every PC, with or without Ollama. A setup comes back as a command file that
// the page shows as a plan and runs only when the person presses Run. MIT licence, see LICENSE.
import { buildSetup, setupFor, listSetups, loadSetups } from "./studio-setups.js"; import { skillsList, checkOnline, installChecked, roleIn, roleBrief } from "./skills-online.js";
import { ensureDemo, DEMO_FILE } from "./demo-data-centre.js"; import { COMMAND_FORMAT, COMMAND_VERSION } from "../studio/lib/commands.js";

export const SETUP_PHRASES = ["data centre setups (the list)", "data centre demo (opens an invented data centre)", "data centre overview, white space, hot and cold aisles, cooling, power chain, mep coordination, section through data hall, data centre film", "skills, check skill updates, install skill updates <code>", "vdc check, design manager brief, discipline lead check, engineering review"];
const lo = (t) => String(t).toLowerCase().trim().replace(/[.!?]+$/, "");

/** An answer for the message, or null to go on (plain phrases, then the model). opts: { projectsRoot }. */
export async function setupTurn(text, scene, { projectsRoot, model = false } = {}) {
  const t = lo(text); let m;
  if (/^(list |show )?(the )?(data cent(re|er) )?setups$|^what setups/.test(t)) { const l = listSetups(); return { reply: `${l.title} (${l.pack_version}, ${l.from}). Say one of:\n- ${l.setups.map((s) => `${s.say}: ${s.title}. ${s.purpose}`).join("\n- ")}\n\nEach comes as a plan from the names in your model; nothing changes until you press Run.`, workflow: null, engine: "setups" }; }
  if (/\b(demo|demonstration|sample|example|invented) (data cent(re|er)|dc)\b|\bdata cent(re|er) (demo|sample|example)\b/.test(t) && !/\bfilm|video\b/.test(t)) {
    if (!projectsRoot) return { reply: "The demo can only be made by the studio app on this PC.", workflow: null, engine: "setups" }; const d = ensureDemo(projectsRoot);
    return { reply: `${d.written ? "Made" : "Found"} an invented data centre (${DEMO_FILE}: data hall with 240 racks in hot and cold aisles, CRAH units, roof chillers, chilled water, electrical rooms with UPS A and B, a generator yard). Press Run to open it, then say "data centre overview", "hot and cold aisles", "cooling", "power chain" or "data centre film".`,
      workflow: { format: COMMAND_FORMAT, version: COMMAND_VERSION, name: "Open the data centre demo", actions: [{ do: "models.open", files: [DEMO_FILE], replace: true }, { do: "camera.frame" }] }, engine: "setups" }; }
  if (/^(list |show |my )?skills$|^which skills/.test(t)) { const l = skillsList(); return { reply: `Skills and setups on this PC:\n- ${l.items.map((i) => `${i.title} ${i.in_use} (${i.from})`).join("\n- ")}\n\nSay "check skill updates" to look for newer ones in the repository.`, workflow: null, engine: "setups" }; }
  if (/^(check( for)?|look for|get|update) (the )?(skills?|skill updates|updates)( online)?$|^(update|refresh) skills$/.test(t)) {
    try { const r = await checkOnline(); if (!r.code) return { reply: `Checked ${r.source}: everything on this PC is up to date (${r.unchanged.join(", ")}).${r.refused.length ? ` Refused: ${r.refused.map((x) => `${x.id} (${x.why})`).join("; ")}.` : ""}`, workflow: null, engine: "setups" };
      return { reply: `Newer in the repository:\n${r.updates.map((u) => `- ${u.title}: ${u.from} → ${u.to}. ${u.summary}`).join("\n")}${r.refused.length ? `\nRefused (did not pass the checks): ${r.refused.map((x) => x.id).join(", ")}.` : ""}\n\nThese are instructions and setups (text and data), checked against the repository's catalogue; nothing is run. To install them say: install skill updates ${r.code}`, workflow: null, engine: "setups", skills_check: r }; }
    catch (e) { return { reply: `Could not check the repository: ${e.message}`, workflow: null, engine: "setups" }; } }
  if ((m = t.match(/^install (the )?(skill )?updates?\s+([0-9a-f]{8})$/))) { try { const r = installChecked({ code: m[3] }); return { reply: `Installed: ${r.installed.map((i) => `${i.id} ${i.version}`).join(", ")}. In use from now on.`, workflow: null, engine: "setups" }; } catch (e) { return { reply: e.message, workflow: null, engine: "setups" }; } }
  const id = setupFor(text, loadSetups().pack);
  if (id) { const r = buildSetup(id, scene, { from: loadSetups().from }); if (!r.ok) return { reply: r.say, workflow: null, engine: "setups" }; return { reply: r.say.slice(0, 2000), workflow: r.workflow, engine: "setups", setup: r.setup }; }
  const role = roleIn(text); if (role && !model) return { reply: `${roleBrief(role)}\n\n(Role skill ${role}. With a language model on this PC I can apply it to your requests; the plugin reads the full skill.)`, workflow: null, engine: "setups" };
  return null;
}
/** Extra lines for the model's instructions: the role skill the person named, and the setups it can point to. */
export function setupPrompt(text) { const role = roleIn(text); const l = listSetups(); return [role ? `Act with this role's checks:\n${roleBrief(role)}` : "", `Ready-made data centre setups the person can ask for by name (they run without you): ${l.setups.map((s) => s.say).join(", ")}.`].filter(Boolean).join("\n\n"); }

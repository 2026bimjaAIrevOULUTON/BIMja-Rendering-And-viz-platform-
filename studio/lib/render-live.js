// The live link from the Navisworks add-in to this page (through the studio server on this PC): after Export BIMja,
// Send / Update or Project in Navisworks, the server tells the open studio pages which .bimja files to open, add or
// replace, or to save the setup as a project. Nothing here reaches outside this PC. MIT licence, see LICENSE.
import { agentInfo, runtime, openSources, removeModel, librarySource, modelName, info } from "./render-studio.js";
import { openProjectOr, saveProject } from "./render-panels.js";

const key = (m) => m.manifest?.batch?.name || m.name; // what a model is known by across exports: its batch (the loaded Navisworks file), else its file name

/** Apply one message: { action: open | add | update | save, files: [{ id, name, size }], project }. */
export async function applyLive(msg) {
  const sources = (msg.files || []).map((f) => librarySource(f.id, f.name, f.size));
  if (msg.action === "save") { if (!runtime.models.length) { info("Navisworks asked to save the project, but no model is open here."); return; } await saveProject(msg.project); return; }
  if (msg.action === "open") { if (msg.project) await openProjectOr(msg.project, sources); else if (sources.length) await openSources(sources, { replace: true }); return; }
  if (!sources.length) return;
  const before = new Set(runtime.models); await openSources(sources, { replace: false });
  if (msg.action !== "update") return;
  // update: a model that came again (same Navisworks file) replaces the one that was open; materials, light, views and videos stay
  const fresh = new Set(runtime.models.filter((m) => !before.has(m)).map(key)); const old = [...before].filter((m) => fresh.has(key(m)));
  for (const m of old) removeModel(m);
  if (old.length) info(`Updated from Navisworks: ${old.map(modelName).join(", ")} replaced by the new export. Materials, light, views and videos are kept.`);
}

const agent = agentInfo();
if (agent?.token && typeof EventSource !== "undefined") {
  const es = new EventSource(`${agent.base}/api/events?page=render&token=${encodeURIComponent(agent.token)}`); let chain = Promise.resolve();
  es.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } if (m.type !== "bimja") { document.dispatchEvent(new CustomEvent("bimja:server", { detail: m })); return; } /* other messages (command files from an assistant: render-commands.js) */ chain = chain.then(() => applyLive(m)).catch((err) => info(err.message)); };
  window.addEventListener("pagehide", () => es.close());
}
window.bimjaLive = { applyLive };

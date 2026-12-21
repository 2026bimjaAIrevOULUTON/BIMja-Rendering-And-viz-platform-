// The chat of the rendering studio: the person says what they want, the app on this PC answers with a command file
// (src/studio-chat.js: written by a language model on this PC when there is one, else from a few plain phrases), the
// plan is shown here as a dry run, and nothing changes until the person presses Run. MIT licence, see LICENSE.
import { mountChat } from "./chat-panel.js"; import { agentInfo } from "./render-studio.js"; import { runCommands, sceneContext } from "./render-commands.js";

const CSS = `.bj-chat .bj-plan { margin: 6px 0 0; padding: 0; list-style: none; font-size: 12.5px; display: block; } .bj-chat .bj-plan li { max-width: none; padding: 2px 0; background: none; border-radius: 0; align-self: auto; }
.bj-chat .bj-plan li.bad { color: #b3261e; } .bj-chat .bj-plan li.warn { color: #8a5a00; } .bj-chat .bj-run { margin-top: 6px; border: 0; border-radius: 8px; padding: 6px 14px; background: #f0b25a; color: #1b2027; font: 600 13px system-ui, sans-serif; cursor: pointer; } .bj-chat .bj-run:disabled { opacity: .5; cursor: default; }`;
const style = document.createElement("style"); style.textContent = CSS; document.head.append(style);
const lines = (receipt, ul) => { const out = []; for (const a of receipt.actions || []) { const li = document.createElement("li"); li.textContent = `${a.ok ? "✓" : "✗"} ${a.ok ? a.text || a.do : `${a.do}: ${a.error}`}`; if (!a.ok) li.className = "bad"; ul.append(li); out.push(li.textContent); for (const w of a.warnings || []) { const x = document.createElement("li"); x.className = "warn"; x.textContent = `! ${w}`; ul.append(x); out.push(x.textContent); } }
  for (const e of receipt.errors || []) { const li = document.createElement("li"); li.className = "bad"; li.textContent = `✗ ${e.path || ""} ${e.message || e}`.trim(); ul.append(li); out.push(li.textContent); } return out; };

const button = document.getElementById("tbChat");
export const chat = mountChat({ agent: agentInfo(), toggle: button, events: false, key: "bimja-render:studio-chat", title: "Studio chat", paths: { chat: "/render-studio/chat", status: "/render-studio/chat/status" },
  placeholder: "e.g. make the walls concrete, hot and cold aisles, data centre film, data centre demo", hint: "Say what you want done. You see the plan first; nothing changes until you press Run.", style: "top: 64px; bottom: auto; right: 12px; height: min(560px, calc(100vh - 90px));",
  body: async (messages) => ({ messages, context: await sceneContext({ tree_depth: 4 }) }),
  onReply: async (r, bubble) => { if (!r.workflow) return ""; const ul = document.createElement("ul"); ul.className = "bj-plan"; bubble.append(ul); const dry = await runCommands(r.workflow, { dry: true }), said = lines(dry, ul); if (!dry.ok) return `(plan not runnable: ${said.join("; ")})`;
    const run = Object.assign(document.createElement("button"), { type: "button", className: "bj-run", textContent: `Run (${r.workflow.actions.length} step${r.workflow.actions.length === 1 ? "" : "s"})` }); bubble.append(run);
    run.onclick = async () => { run.disabled = true; run.textContent = "Running..."; const done = document.createElement("ul"); done.className = "bj-plan"; try { const rec = await runCommands(r.workflow); bubble.append(done); lines(rec, done); run.textContent = rec.ok ? "Done" : "Stopped"; } catch (e) { run.textContent = "Stopped"; const li = document.createElement("li"); li.className = "bad"; li.textContent = e.message; done.append(li); bubble.append(done); } };
    return `(plan shown: ${said.join("; ")})`; } });
window.bimjaChat = chat;

// Chat box for the web app: type what you want ("open the pavilion", "go to Hero", "make walls glass", "render"), the agent
// on this PC does it with BIMja Render's tools (src/chat.js) and the page follows. The page also follows commands sent by
// AI agents through MCP (studio_show), live over server-sent events. No dependencies; styles are injected here.
const CSS = `
.bj-chat-toggle { position: fixed; right: 12px; bottom: 118px; z-index: 20; border: 0; border-radius: 999px; padding: 10px 16px; font: 600 14px/1 system-ui, sans-serif; background: #f0b25a; color: #1b2027; box-shadow: 0 4px 14px rgba(0,0,0,.25); cursor: pointer; }
.bj-chat { position: fixed; right: 12px; bottom: 162px; z-index: 20; width: min(380px, calc(100vw - 24px)); height: min(520px, calc(100vh - 190px)); display: flex; flex-direction: column; background: #fff; color: #1b2027; border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.3); font: 14px/1.45 system-ui, sans-serif; overflow: hidden; }
.bj-chat[hidden] { display: none; }
.bj-chat header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #2a323d; color: #fff; }
.bj-chat header strong { flex: 1; } .bj-chat header button { background: none; border: 0; color: #fff; font-size: 18px; cursor: pointer; padding: 0 4px; }
.bj-chat .bj-engine { font-size: 12px; color: #5b6673; padding: 6px 12px; border-bottom: 1px solid #e3e7ec; background: #f6f8fa; }
.bj-chat ol { list-style: none; margin: 0; padding: 10px 12px; flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
.bj-chat li { max-width: 88%; padding: 8px 10px; border-radius: 10px; white-space: pre-wrap; word-wrap: break-word; }
.bj-chat li.user { align-self: flex-end; background: #2a323d; color: #fff; } .bj-chat li.assistant { align-self: flex-start; background: #eef1f5; }
.bj-chat li.note { align-self: center; background: none; color: #5b6673; font-size: 12px; padding: 2px; text-align: center; }
.bj-chat li .bj-steps { margin-top: 6px; font-size: 12px; color: #5b6673; } .bj-chat li .bj-steps .bad { color: #b3261e; }
.bj-chat form { display: flex; gap: 6px; padding: 10px; border-top: 1px solid #e3e7ec; }
.bj-chat textarea { flex: 1; resize: none; height: 40px; padding: 8px; border: 1px solid #c9d1da; border-radius: 8px; font: inherit; }
.bj-chat form button { border: 0; border-radius: 8px; padding: 0 14px; background: #2a323d; color: #fff; font: 600 14px system-ui, sans-serif; cursor: pointer; }
.bj-chat form button:disabled { opacity: .5; cursor: default; }
`;
const KEY = "bimja-render:chat";
const agentFromPage = () => { const t = new URLSearchParams(location.hash.slice(1)).get("token"); if (t) return { base: location.origin, token: t };
  try { return JSON.parse(localStorage.getItem("bimja-render:agent")); } catch { return null; } };

/**
 * mountChat({ agent?, project: () => id of the open project or null, onShow: (cmd) => apply {project, viewpoint, path, sun_hour, mode, reload, message} })
 * Returns { panel, send(text) }.
 * For another page with its own chat route (the rendering studio, render-chat.js): paths { chat, status }, body(messages) -> what
 * to post, onReply(answer, bubble) to add to the answer's bubble, toggle (a button of the page instead of the floating one),
 * events: false (no live commands), key (where the conversation is kept), title, placeholder, hint, style (the panel's place).
 */
export function mountChat({ agent: given, project = () => null, onShow = () => {}, paths = { chat: "/chat", status: "/chat/status" }, body = null, onReply = null, toggle: button = null, events = true, key = KEY, title = "BIMja chat", placeholder = "e.g. open the pavilion, go to Hero, make walls glass, render", hint = "Ask in your own words, or say \"help\" for the commands.", style: place = "" } = {}) {
  let agent = given || agentFromPage(); const connected = () => (agent ||= agentFromPage()); // a connection made later (Engines dialog) is picked up
  const style = document.createElement("style"); style.textContent = CSS; document.head.append(style);
  const toggle = button || Object.assign(document.createElement("button"), { className: "bj-chat-toggle", textContent: "Chat", title: "Tell BIMja Render what to do" }); toggle.setAttribute("aria-expanded", "false"); const label = (t) => { if (!button) toggle.textContent = t; else toggle.classList.toggle("has-news", t !== "Chat"); };
  const panel = document.createElement("section"); panel.className = "bj-chat"; panel.hidden = true; panel.setAttribute("aria-label", "Chat with BIMja Render");
  if (place) panel.style.cssText = place; panel.innerHTML = `<header><strong>${title}</strong><button type="button" data-act="clear" title="Clear the conversation">⟲</button><button type="button" data-act="close" aria-label="Close">×</button></header>
    <div class="bj-engine">Connecting...</div><ol aria-live="polite"></ol>
    <form><textarea placeholder="${placeholder}" aria-label="Message"></textarea><button type="submit">Send</button></form>`;
  document.body.append(...(button ? [panel] : [toggle, panel]));
  for (const t of ["keydown", "keyup"]) panel.addEventListener(t, (e) => e.stopPropagation()); // typing here never moves the viewer's camera (W A S D, Q E, H)
  const list = panel.querySelector("ol"), box = panel.querySelector("textarea"), sendBtn = panel.querySelector("form button"), engine = panel.querySelector(".bj-engine");
  let history = []; try { history = JSON.parse(sessionStorage.getItem(key)) || []; } catch {}
  const save = () => { try { sessionStorage.setItem(key, JSON.stringify(history.slice(-40))); } catch {} };
  const add = (role, text, steps) => { const li = document.createElement("li"); li.className = role; li.textContent = text;
    if (steps?.length) { const d = document.createElement("div"); d.className = "bj-steps"; for (const s of steps) { const p = document.createElement("div"); p.textContent = `${s.ok ? "✓" : "✗"} ${s.tool.replace(/_/g, " ")}${s.summary ? `: ${s.summary}` : ""}`; if (!s.ok) p.className = "bad"; d.append(p); } li.append(d); }
    list.append(li); list.scrollTop = list.scrollHeight; return li; };
  const draw = () => { list.textContent = ""; for (const m of history) add(m.role, m.content, m.steps); if (!history.length) add("note", hint); };
  const api = async (path, body) => { const r = await fetch(`${agent.base}/api${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${agent.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` })); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j; };
  const open = (on) => { panel.hidden = !on; toggle.setAttribute("aria-expanded", String(on)); if (on) { label("Chat"); draw(); box.focus(); status(); } };
  toggle.onclick = () => open(panel.hidden); panel.querySelector("[data-act=close]").onclick = () => open(false);
  panel.querySelector("[data-act=clear]").onclick = () => { history = []; save(); draw(); };

  async function status() { if (connected()) live(); if (!agent) { engine.textContent = "Chat runs with the app on your PC: run npm start in the repository and open the link it prints."; sendBtn.disabled = true; return; } sendBtn.disabled = false;
    try { const s = await api(paths.status); engine.textContent = s.engine === "llm" ? `Model: ${s.model} · ${s.cost}` : `Built-in commands · ${s.cost}${s.enable_model ? " · Install Ollama for free-form chat" : ""}`; engine.title = s.enable_model || s.url || ""; }
    catch (e) { engine.textContent = `Not connected to the app on this PC (${e.message}).`; } }
  async function send(text) { text = text.trim(); if (!text || !connected()) return; history.push({ role: "user", content: text }); save(); add("user", text); box.value = ""; sendBtn.disabled = true;
    const wait = add("note", "Working...");
    try { const messages = history.map(({ role, content }) => ({ role, content })); const r = await api(paths.chat, body ? await body(messages) : { messages, project: project() || undefined }); wait.remove();
      const turn = { role: "assistant", content: r.reply, steps: r.steps }; history.push(turn); save(); const li = add("assistant", r.reply, r.steps); if (r.note) add("note", r.note); if (onReply) { const more = await onReply(r, li); if (more) { turn.content = `${r.reply}\n${more}`; save(); } list.scrollTop = list.scrollHeight; } }
    catch (e) { wait.remove(); add("note", `Could not reach the app: ${e.message}`); history.pop(); save(); }
    finally { sendBtn.disabled = false; box.focus(); } }
  panel.querySelector("form").onsubmit = (e) => { e.preventDefault(); send(box.value); };
  box.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(box.value); } };

  // live commands from the chat (this tab or another), MCP tools and the plugin
  let es = null; function live() { if (!events || es || !agent || typeof EventSource === "undefined") return; es = new EventSource(`${agent.base}/api/events?token=${encodeURIComponent(agent.token)}`);
    es.onmessage = async (ev) => { let c; try { c = JSON.parse(ev.data); } catch { return; } if (c.type !== "show") return;
      if (c.message) { if (!panel.hidden) add("note", c.message); else { label("Chat •"); } }
      try { await onShow(c); } catch (e) { add("note", `Could not show that: ${e.message}`); } }; }
  live();
  return { panel, send, open };
}

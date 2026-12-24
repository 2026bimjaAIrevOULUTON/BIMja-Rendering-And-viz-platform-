// The chat of the rendering studio (render.html): the person says what they want ("make the walls concrete", "an orbit
// around the plant, 10 seconds", "white model with outlines"), and the answer is a command file (studio/lib/commands.js)
// that the page shows as a plan and runs when the person presses Run. Nothing is changed from here.
//
//  - With a language model on this PC (found by chat.js: Ollama, `transformers serve`, LM Studio, llama.cpp, or the
//    server named by BIMJA_CHAT_URL) the model writes the command file from the request and a short summary of what
//    is open. It is asked for plain JSON, not for tool calls, so small local servers work too. Its answer is checked
//    against the command schemas; a wrong one goes back to it once with the errors.
//  - Without a model, a few plain phrases are understood (materials, hide, show, display style, sun, views, moves).
//
// What the model sees: the request, the names in the open scene (models, categories, views, videos, materials). With a
// model on this PC nothing leaves it; with BIMJA_CHAT_URL set to a service, that service gets them. MIT licence, see LICENSE.
import { COMMANDS, COMMAND_FORMAT, COMMAND_VERSION, checkWorkflow } from "../studio/lib/commands.js"; import { findModel, askModel, forgetModel, chatStatus } from "./chat.js"; import { setupTurn, setupPrompt, SETUP_PHRASES } from "./studio-chat-setups.js";

const fail = (m) => { throw Object.assign(new Error(m), { code: "bad_arg" }); };
const OFFERED = ["material.set", "material.reset", "visibility.set", "camera.frame", "view.save", "view.go", "light.set", "display.set", "section.set", "section.clear", "video.add", "video.move", "video.set", "timeline.add", "timeline.clear", "timeline.intro", "site.set", "site.align", "site.context", "city.build", "annotation.add", "annotation.auto", "annotation.remove", "history.undo", "playback.start", "playback.stop", "render.photo", "render.video", "render.film", "message"];
const LEFT_OUT = { "site.context": [], "city.build": ["look", "buildings_file", "credit", "openstreetmap", "refresh", "trees", "street_lamps"], "site.align": [], "timeline.intro": [], "video.move": [], "annotation.add": ["anchor", "color", "size", "offset", "place", "measure", "number", "behind", "when"], "annotation.auto": ["only_there", "prefix", "count"], "annotation.remove": ["names"], "history.undo": ["steps"], "render.video": ["quality"], "render.film": ["quality"], "render.photo": ["samples"] }; /* fields a small model does not need to know of */
const typeOf = (p) => (p.enum ? p.enum.map((v) => JSON.stringify(v)).join("|") : p.type === "array" ? "[...]" : p.anyOf ? "select" : p.type || "any");
/** The commands the chat may plan with, one short line each (a small local model has a small window). */
export function commandSheet() { return OFFERED.map((n) => { const c = COMMANDS.find((x) => x.name === n); if (!c) return null; const req = new Set(c.schema.required || []); return `${n} {${Object.entries(c.schema.properties).filter(([k]) => !LEFT_OUT[n]?.includes(k)).map(([k, p]) => `${k}${req.has(k) ? "" : "?"}: ${typeOf(p)}`).join(", ")}} ${c.description.split(/(?<=\.)\s/)[0].slice(0, LEFT_OUT[n] ? 60 : 150)}`; }).filter(Boolean).join("\n"); }
const top = (o, n) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} (${v})`).join(", ");
/** What is open in the studio, in a few lines (from the page's scene.context). */
export function sceneSheet(c) {
  if (!c || !Array.isArray(c.models) || !c.models.length) return "No model is open in the studio."; const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s), sum = (k) => { const o = {}; for (const m of c.models) for (const [x, v] of Object.entries(m[k] || {})) o[x] = (o[x] || 0) + v; return o; };
  return cut([`Models: ${c.models.map((m) => `${m.name} (${m.elements} elements)`).join(", ")}.`, `Categories: ${top(sum("categories"), 30) || "none"}.`, top(sum("classes"), 12) ? `Classes: ${top(sum("classes"), 12)}.` : "", top(sum("layers"), 12) ? `Layers: ${top(sum("layers"), 12)}.` : "",
    c.bounds ? `Model box in metres (z up): min ${JSON.stringify(c.bounds.min)}, max ${JSON.stringify(c.bounds.max)}.` : "", `Saved views: ${(c.views || []).slice(0, 30).map((v) => v.name).join(", ") || "none"}.`, `Videos: ${(c.videos || []).map((v) => `${v.name} (${v.seconds} s)`).join(", ") || "none"}.`, `Timeline clips: ${(c.timeline || []).map((t) => t.name).join(", ") || "none"}.`,
    `Materials to use by name: ${(c.materials?.library || []).slice(0, 60).join(", ")}.`, `Display style now: ${c.display?.style || "?"}. Site: ${c.site ? `${c.site.latitude}, ${c.site.longitude}` : "not placed"}.`].filter(Boolean).join("\n"), 5000);
}
function systemPrompt(scene, more = "") {
  return [`You plan work in the BIMja rendering studio, a web app on the person's PC that shows BIM models and makes presentation pictures and films.`,
    `Answer with one JSON object and nothing else: {"say": "<one or two short sentences to the person>", "actions": [ ... ]}. Each action is {"do": "<command>", ...its fields}. Use an empty list when the person only asks a question, and answer it in "say".`,
    `A "select" picks elements: {"category": "Walls"} or {"name": "pump"} or {"class": "IfcWall"} or {"layer": "..."} or {"all": true}, or a list of those. Only use names that are listed below. Positions are metres, z up.`,
    `The person sees the plan and presses Run; renders are only added when they ask for a picture or a film. Never invent a site location: ask for it in "say".`,
    `Commands (a ? marks an optional field):\n${commandSheet()}`, `Open now:\n${scene}`, more].filter(Boolean).join("\n\n");
}
/** The JSON object in a model's answer: plain, in a code fence, or with words around it. */
export function jsonIn(text) {
  const t = String(text || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(); for (const c of [t, (/```(?:json)?\s*([\s\S]*?)```/.exec(t) || [])[1]]) { if (!c) continue; try { const j = JSON.parse(c); if (j && typeof j === "object") return j; } catch { /* next */ } }
  for (let i = t.indexOf("{"); i >= 0; i = t.indexOf("{", i + 1)) { let depth = 0, str = false, esc = false; for (let k = i; k < t.length; k++) { const ch = t[k]; if (str) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') str = false; continue; } if (ch === '"') str = true; else if (ch === "{") depth++; else if (ch === "}" && --depth === 0) { try { const j = JSON.parse(t.slice(i, k + 1)); if (j && typeof j === "object" && !Array.isArray(j)) return j; } catch { /* a later brace */ } break; } } }
  return null;
}
const workflowOf = (actions, name) => ({ format: COMMAND_FORMAT, version: COMMAND_VERSION, name: String(name || "From the chat").slice(0, 80), actions });

// ---------------------------------------------------------------- without a model: a few plain phrases
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const pick = (q, list) => { const n = norm(q); if (!n) return null; const sing = n.replace(/ies$/, "y").replace(/s$/, ""); return list.find((x) => norm(x) === n) || list.find((x) => norm(x).replace(/s$/, "") === sing) || list.find((x) => norm(x).startsWith(n)) || list.find((x) => norm(x).includes(sing)) || null; };
export const PHRASES = [...SETUP_PHRASES, "make <category> <material> (for example: make walls concrete)", "hide <category>, show everything", "reset materials", "white model, realistic, hidden line, illustration, x-ray", "sun 9am (5 to 20)", "go to <view>, save view <name>", "orbit 10 seconds (also dolly, crane, pan, truck)", "section around <category>, no section", "label the <categories / services / layers>, title <text>, remove annotations", "build the city (needs the site's location)", "undo, redo", "render picture, render film (without annotations)", "play <video>, stop"];
export function phraseTurn(text, c) {
  const t = String(text).trim().replace(/[.!?]+$/, ""), lo = t.toLowerCase(), cats = [...new Set((c?.models || []).flatMap((m) => Object.keys(m.categories || {})))].filter((x) => x !== "(none)"), lib = c?.materials?.library || [], views = (c?.views || []).map((v) => v.name), videos = (c?.videos || []).map((v) => v.name); let m;
  const sel = (words) => { const w = norm(words).replace(/^(the|all|every)\s+/, ""); if (!w || w === "everything" || w === "all" || w === "model") return { all: true }; const cat = pick(w, cats); return cat ? { category: cat } : { name: words.trim() }; }, plan = (say, ...actions) => ({ say, actions });
  if (!lo || /^(help|\?|commands|what can (you|i) (do|say))/.test(lo)) return plan(`Without a language model I understand:\n- ${PHRASES.join("\n- ")}`);
  if ((m = lo.match(/^(white model|realistic|hidden line|illustration|x-?ray)( with outlines)?$/))) { const style = { "white model": "white", realistic: "realistic", "hidden line": "hidden", illustration: "illustration" }[m[1]] || "xray"; return plan(`Display style: ${m[1]}.`, { do: "display.set", style, ...(m[2] ? { outlines: true } : {}) }); }
  if (/^(show|unhide) (everything|all)( again)?$/.test(lo)) return plan("Everything shown again.", { do: "visibility.set", show: "all" });
  if ((m = lo.match(/^(?:build|make|add|show) (?:me )?(?:the |a )?city(?: around(?: the (?:model|site))?)?(?: (?:within )?(\d+(?:\.\d+)?) ?(m|km))?$/))) return plan("The city around the site from OpenStreetMap. This asks the map service for the area around the site, so it learns where the site is.", { do: "city.build", ...(m[1] ? { radius_m: Math.min(3000, Math.max(50, Number(m[1]) * (m[2] === "km" ? 1000 : 1))) } : {}) });
  if (/^(undo|redo)( that| it| the last change)?$/.test(lo)) return lo.startsWith("undo") ? plan("The last change taken back.", { do: "history.undo" }) : plan("Brought back.", { do: "history.redo" });
  if (/^(remove|delete|clear) (the |all )?(annotations?|labels?)$/.test(lo)) return plan("Annotations removed.", { do: "annotation.remove", all: true });
  if ((m = lo.match(/^(hide|show) (the |all )?(annotations?|labels?)$/))) return plan(`Annotations ${m[1] === "hide" ? "hidden" : "shown"}.`, { do: "annotation.style", show: m[1] === "show" });
  if ((m = t.match(/^(?:add (?:a )?)?title:?\s+(.+)/i))) return plan("A title on the picture.", { do: "annotation.add", kind: "title", name: "Title", text: m[1].replace(/^["']|["']$/g, "") });
  if ((m = lo.match(/^(?:label|annotate)(?: (?:the|all|every|each))?(?: (?:parts|elements|model))?(?: by)? ?(categor(?:y|ies)|services?|layers?|disciplines?|systems?|class(?:es)?|models?|view|picture)?$/))) { const by = { categ: "category", servi: "service", layer: "layer", disci: "discipline", syste: "system", class: "class", model: "model" }[(m[1] || "").slice(0, 5)] || "category"; return plan(`One label for each ${by} that can be seen from here.`, { do: "annotation.auto", by }); }
  if ((m = lo.match(/^(?:label|annotate) (?:the )?(.+)$/))) { const s = sel(m[1]); return plan(`A label on ${m[1]}.`, { do: "annotation.add", kind: "label", text: (s.category || m[1]).slice(0, 80).replace(/^./, (x) => x.toUpperCase()), select: s }); }
  if (/^(reset|undo|clear) (the |all )?materials?( changes)?$/.test(lo)) return plan("Material changes taken back.", { do: "material.reset", all: true });
  if (/^(no|clear|remove)( the)? section( box)?$/.test(lo)) return plan("Section box off.", { do: "section.clear" });
  if ((m = lo.match(/^section (?:box )?(?:around|on|of)\s+(.+)/))) return plan(`Section box around ${m[1]}.`, { do: "section.set", select: sel(m[1]) });
  if ((m = lo.match(/^hide\s+(.+)/))) return plan(`Hide ${m[1]}.`, { do: "visibility.set", select: sel(m[1]), show: "hide" });
  if ((m = lo.match(/^(?:set\s+)?(?:the\s+)?(?:sun|time)\b.*?(\d{1,2})(?::(\d\d))?\s*(am|pm)?/))) { let h = Number(m[1]) + (m[2] ? Number(m[2]) / 60 : 0); if (m[3] === "pm" && h < 12) h += 12; if (!(h >= 4 && h <= 21)) return plan("The sun's hour goes from 4 to 21."); return plan(`Sun at ${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}.`, { do: "light.set", hour: h }); }
  if ((m = t.match(/^save (?:this )?view(?: as)?\s+(.+)/i))) return plan(`Save this view as ${m[1]}.`, { do: "view.save", name: m[1].trim().slice(0, 80) });
  if ((m = lo.match(/^(?:go to|goto|view|show me|look at)\s+(?:the\s+)?(?:view\s+)?(.+)/))) { const v = pick(m[1], views); if (v) return plan(`Go to ${v}.`, { do: "view.go", name: v }); const cat = pick(m[1], cats); if (cat) return plan(`Frame ${cat}.`, { do: "camera.frame", select: { category: cat } }); return plan(`No saved view or category "${m[1]}". Views: ${views.join(", ") || "none yet"}.`); }
  if ((m = lo.match(/^(orbit|dolly|truck|crane|pan|tilt)\b(?:.*?(\d+(?:\.\d+)?)\s*(?:s|sec|seconds))?/))) { const kind = m[1], name = `${kind[0].toUpperCase()}${kind.slice(1)} from the chat`; return plan(`${kind === "orbit" ? "An" : "A"} ${kind} from the view on screen${m[2] ? `, ${m[2]} s` : ""}, as a video.`, { do: "video.move", name, kind, ...(m[2] ? { seconds: Number(m[2]) } : {}) }); }
  if ((m = lo.match(/^play\s+(?:the\s+)?(?:video\s+)?(.+)/))) { if (/timeline|film/.test(m[1])) return plan("Play the timeline.", { do: "playback.start", timeline: true }); const v = pick(m[1], videos); return v ? plan(`Play ${v}.`, { do: "playback.start", video: v }) : plan(`No video "${m[1]}". Videos: ${videos.join(", ") || "none yet"}.`); }
  if (/^stop( playing| it)?$/.test(lo)) return plan("Stop playing.", { do: "playback.stop" });
  const clean = /without (the )?(annotations|labels)|\bclean\b/.test(lo) ? { annotations: false } : {}; if (/^render (a |the )?(clean )?(picture|photo|still|image)/.test(lo)) return plan("Render a picture of the view on screen.", { do: "render.photo", ...clean }); if (/^render (the |a )?(clean )?(film|timeline)/.test(lo)) return plan("Render the timeline as a film.", { do: "render.film", ...clean });
  if ((m = t.match(/^(?:make|paint|set|turn|change)\s+(.+?)\s+(?:to\s+|into\s+|as\s+|in\s+)?([a-z][a-z -]*)$/i))) { const words = norm(`${m[1]} ${m[2]}`), mat = [...lib].sort((a, b) => b.length - a.length).find((x) => words.endsWith(norm(x))) || [...lib].sort((a, b) => b.length - a.length).find((x) => norm(x).split(" ").includes(norm(m[2]))); if (mat) { const what = words.endsWith(norm(mat)) ? words.slice(0, -norm(mat).length).trim() : norm(m[1]); return plan(`${mat} on ${what || "everything"}.`, { do: "material.set", select: sel(what), material: mat }); }
    return plan(`I don't know the material "${m[2]}". Some of the library: ${lib.slice(0, 12).join(", ")}.`); }
  return null;
}

/** One turn. body: { messages: [{ role, content }], context: the page's scene.context }. Returns { reply, workflow | null, engine, model?, problems? }. */
export async function studioChatTurn(body, chat, { projectsRoot } = {}) {
  const msgs = (Array.isArray(body?.messages) ? body.messages : []).filter((m) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string").slice(-8).map((m) => ({ role: m.role, content: m.content.slice(0, 3000) })); const last = [...msgs].reverse().find((m) => m.role === "user"); if (!last) fail("messages: at least one {role: 'user', content}");
  const scene = body.context && typeof body.context === "object" ? body.context : null, done = (plan, extra) => { const actions = Array.isArray(plan?.actions) ? plan.actions : []; if (!actions.length) return { reply: String(plan?.say || "Done.").slice(0, 2000), workflow: null, ...extra }; const c = checkWorkflow(workflowOf(actions, last.content)); return c.ok ? { reply: String(plan.say || "Here is the plan.").slice(0, 2000), workflow: c.workflow, ...extra } : { reply: null, errors: c.errors, ...extra }; };
  const phrases = () => { const p = phraseTurn(last.content, scene); if (p) { const r = done(p, { engine: "commands" }); if (r.reply != null) return r; } return null; };
  const { cfg, found, local } = await findModel(chat);
  const pre = await setupTurn(last.content, scene, { projectsRoot, model: found.engine === "llm" }); if (pre) return pre; /* ready-made setups, the demo and the skills: the same answer with or without a model */
  if (found.engine !== "llm") { const st = await chatStatus(chat); return phrases() || { reply: `I didn't catch that. Without a language model I understand:\n- ${PHRASES.join("\n- ")}\n\n${st.enable_model}`, workflow: null, engine: "commands" }; }
  if (last.content.trim().split(/\s+/).length <= 6 && !/,|;|\band\b|\bthen\b/i.test(last.content)) { const p = phraseTurn(last.content, scene); if (p?.actions?.length) { const r = done(p, { engine: "commands" }); if (r.reply != null) return r; } } /* a short plain phrase needs no model: a model on a CPU can take minutes */
  const convo = [{ role: "system", content: systemPrompt(sceneSheet(scene), setupPrompt(last.content)) }, ...msgs], extra = { engine: "llm", model: found.model, local };
  try { let text = await askModel(cfg, found.model, convo), plan = jsonIn(text), r = plan ? done(plan, extra) : { reply: null, errors: [{ path: "", message: "the answer was not a JSON object" }] };
    if (r.reply == null) { text = await askModel(cfg, found.model, [...convo, { role: "assistant", content: text.slice(0, 3000) }, { role: "user", content: `That could not be used: ${r.errors.slice(0, 6).map((e) => `${e.path} ${e.message}`.trim()).join("; ")}. Answer again with one corrected JSON object only.` }]); plan = jsonIn(text); r = plan ? done(plan, extra) : r; }
    if (r.reply != null) return r; const p = phrases(); return p ? { ...p, note: "The model's plan did not pass the checks, so the built-in phrases were used." } : { reply: `The model (${found.model}) did not give a plan I can check: ${r.errors.slice(0, 3).map((e) => `${e.path} ${e.message}`.trim()).join("; ")}. Say it another way, or use one of: ${PHRASES.slice(0, 4).join("; ")}.`, workflow: null, problems: r.errors.slice(0, 10), ...extra };
  } catch (e) { forgetModel(); const p = phrases(); const why = `The model at ${cfg.url} did not answer (${e.name === "TimeoutError" ? `no answer in ${cfg.timeout_s} s` : e.message}).`; return p ? { ...p, note: `${why} The built-in phrases were used.` } : { reply: `${why} Without it I understand:\n- ${PHRASES.join("\n- ")}`, workflow: null, engine: "commands" }; }
}
/** The agent's routes: GET /api/render-studio/chat/status, POST /api/render-studio/chat. */
export function studioChatRoutes({ json, readBody, chat, projectsRoot }) {
  return async (req, res, p) => { if (p === "/api/render-studio/chat/status" && req.method === "GET") { const s = await chatStatus(chat); return json(res, 200, { ...s, phrases: PHRASES }); }
    if (p !== "/api/render-studio/chat" || req.method !== "POST") return false;
    try { const b = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString("utf8") || "{}"); return json(res, 200, await studioChatTurn(b, chat, { projectsRoot })); } catch (e) { return json(res, e.code === "bad_arg" || e instanceof SyntaxError ? 400 : 500, { error: e.message }); } };
}

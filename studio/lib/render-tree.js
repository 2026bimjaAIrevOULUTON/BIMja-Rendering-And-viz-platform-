// The model tree in the left panel of the rendering studio: every open model with its branches as in Navisworks' selection
// tree. Click a branch or an element to select it (highlighted in the view), hide it, show only it, or look at it; a click
// in the view shows the element in the tree. The tree itself is built by model-tree.js (pure, tested in tests/bimja-studio.mjs).
import { runtime, select, selection, zoomToSelection, state, modelName, esc, info } from "./render-studio.js";
import { buildTree, elementsUnder, nodeOfElement, searchTree } from "./model-tree.js";

const $ = (id) => document.getElementById(id); const PAGE = 250; // rows drawn per branch at a time: a branch with thousands of items stays quick
const trees = new Map(); // model -> { root, elements }
let current = null; // the row that is selected: { row, model, node?, element? }
const el = (tag, cls, html) => { const d = document.createElement(tag); if (cls) d.className = cls; if (html != null) d.innerHTML = html; return d; };

async function treeOf(model) { let t = trees.get(model); if (!t) { const elements = await runtime.elements(model); t = { elements, root: buildTree(modelName(model), elements) }; trees.set(model, t); } return t; }
/** Draw the tree again: one top row per open model. */
export async function listTree() {
  const box = $("tree"); for (const m of [...trees.keys()]) if (!runtime.models.includes(m)) trees.delete(m); current = null;
  if (!runtime.models.length) { box.innerHTML = "<p class='hint'>The tree of the open models appears here, as in Navisworks.</p>"; return; }
  const frag = document.createDocumentFragment(); for (const m of runtime.models) { const t = await treeOf(m); frag.append(nodeRow(m, t.root, 0)); }
  box.textContent = ""; box.append(frag); if (runtime.models.length === 1) openNode(trees.get(runtime.models[0]).root);
}
function mark(row, sel) { if (current?.row) current.row.classList.remove("on"); current = sel ? { row, ...sel } : null; if (row) row.classList.add("on"); }
function nodeRow(model, node, depth) {
  const has = node.children.length + node.items.length > 0; const wrap = el("div", "tnode"); const row = el("div", "trow", `<span class="caret">${has ? "▸" : ""}</span><span class="grow" title="${esc(node.name)}">${esc(node.name || "(no name)")}</span><small>${node.count.toLocaleString()}</small>`);
  row.style.paddingLeft = `${4 + depth * 13}px`; row.setAttribute("role", "treeitem"); const kids = el("div", "tkids"); kids.hidden = true; wrap.append(row, kids);
  node.dom = { row, kids, depth, model, open: false, shown: 0 };
  row.querySelector(".caret").onclick = (e) => { e.stopPropagation(); node.dom.open ? closeNode(node) : openNode(node); };
  row.ondblclick = () => (node.dom.open ? closeNode(node) : openNode(node));
  row.onclick = () => { mark(row, { model, node }); select(model, elementsUnder(node), { label: node.key || modelName(model), from: "tree", branch: node.key }); };
  return wrap;
}
function leafRow(model, e, depth) {
  const rec = trees.get(model).elements[e] || {}; const row = el("div", "trow leaf", `<span class="caret">·</span><span class="grow" title="${esc(rec.name)}">${esc(rec.name || rec.id || "(no name)")}</span>`);
  row.style.paddingLeft = `${4 + depth * 13}px`; row.dataset.e = String(e); row.setAttribute("role", "treeitem");
  row.onclick = () => { mark(row, { model, element: e }); select(model, [e], { from: "tree" }); }; return row;
}
function openNode(node) { const d = node.dom; if (!d || d.open) return; d.open = true; d.kids.hidden = false; d.row.querySelector(".caret").textContent = "▾"; if (!d.shown) more(node); }
function closeNode(node) { const d = node.dom; d.open = false; d.kids.hidden = true; d.row.querySelector(".caret").textContent = "▸"; }
/** Draw the next page of a branch's rows (its branches first, then its elements), up to `until` rows when given. */
function more(node, until = 0) {
  const d = node.dom, total = node.children.length + node.items.length; d.kids.querySelector(".tmore")?.remove(); const end = Math.min(total, Math.max(d.shown + PAGE, until));
  const frag = document.createDocumentFragment(); for (let i = d.shown; i < end; i++) frag.append(i < node.children.length ? nodeRow(d.model, node.children[i], d.depth + 1) : leafRow(d.model, node.items[i - node.children.length], d.depth + 1));
  d.shown = end; d.kids.append(frag);
  if (end < total) { const b = el("div", "trow tmore", `<span class="caret"></span><span class="grow">Show ${Math.min(PAGE, total - end).toLocaleString()} more of ${(total - end).toLocaleString()}</span>`); b.style.paddingLeft = `${4 + (d.depth + 1) * 13}px`; b.onclick = () => more(node); d.kids.append(b); }
}
/** Show an element in the tree: open the branches down to it and mark its row. */
async function reveal(model, e) {
  if (!$("secTree").open || $("treeSearch").value.trim()) return; const t = await treeOf(model); const node = nodeOfElement(t.root, t.elements[e]); if (!node?.items.includes(e)) return;
  const chain = []; for (let n = node; n; n = n.parent) chain.unshift(n);
  for (const n of chain) { if (!n.dom) { const p = n.parent; if (!p?.dom) return; openNode(p); more(p, p.children.indexOf(n) + 1); } openNode(n); }
  const at = node.children.length + node.items.indexOf(e) + 1; if (node.dom.shown < at) more(node, at);
  const row = node.dom.kids.querySelector(`:scope > .leaf[data-e="${e}"]`); if (row) { mark(row, { model, element: e }); row.scrollIntoView({ block: "nearest" }); }
}
document.addEventListener("bimja:selected", (ev) => { const d = ev.detail; if (!d) { mark(null, null); return; } if (d.from === "view") reveal(d.model, d.element); });
document.addEventListener("bimja:opened", () => { listTree().catch((e) => info(e.message)); });
document.addEventListener("bimja:closed", () => { trees.clear(); listTree(); });

// ---------------------------------------------------------------- find
let finding = null;
$("treeSearch").oninput = () => { clearTimeout(finding); finding = setTimeout(async () => {
  const text = $("treeSearch").value.trim(); if (!text) { listTree(); return; } const box = $("tree"); const frag = document.createDocumentFragment(); let n = 0;
  for (const m of runtime.models) { const t = await treeOf(m); for (const hit of searchTree(t.root, t.elements, text, 200 - n)) { n++;
      const name = hit.element != null ? t.elements[hit.element].name : hit.node.name; const row = el("div", `trow found${hit.element != null ? " leaf" : ""}`, `<span class="caret">${hit.element != null ? "·" : "▸"}</span><span class="grow" title="${esc(hit.node.key)}">${esc(name)}<small> ${esc(hit.node.key)}</small></span>`);
      row.onclick = () => { if (hit.element != null) { mark(row, { model: m, element: hit.element }); select(m, [hit.element], { from: "tree" }); } else { mark(row, { model: m, node: hit.node }); select(m, elementsUnder(hit.node), { label: hit.node.key, from: "tree", branch: hit.node.key }); } }; frag.append(row); } }
  box.textContent = ""; if (!n) box.innerHTML = "<p class='hint'>Nothing in the tree has that name.</p>"; else box.append(frag); current = null;
}, 250); };

// ---------------------------------------------------------------- hide, show only, show all, look at
const rules = () => { state.materials.hide ??= []; state.materials.only ??= []; return state.materials; };
const changed = () => document.dispatchEvent(new CustomEvent("bimja:rules"));
/** The selection as a rule: a tree branch, an element id, or null when nothing (or a whole model) is selected. */
async function selectionRule() {
  const model = current?.model || selection.model; if (!model) return null; const name = modelName(model);
  if (current?.node) return current.node.key ? { field: "tree", text: current.node.key, model: name } : { whole: model };
  const e = current?.element ?? (selection.elements?.length === 1 ? selection.element : null); if (e == null) return null; const rec = (await runtime.elements(model))[e]; return rec?.id != null ? { field: "id", text: String(rec.id), model: name } : null;
}
$("treeHide").onclick = async () => { const r = await selectionRule(); if (!r) { info("Select a branch or an element first: in the tree, or by a click in the view."); return; }
  if (r.whole) { r.whole.group.visible = false; runtime.plan(true); document.dispatchEvent(new CustomEvent("bimja:opened", { detail: { added: true } })); return; } rules().hide.push(r); changed(); };
$("treeIsolate").onclick = async () => { const r = await selectionRule(); if (!r || r.whole) { info("Select a branch or an element inside a model first."); return; } rules().only = [r]; changed(); };
$("treeShowAll").onclick = () => { const m = rules(); m.hide = m.hide.filter((h) => h.field !== "tree" && h.field !== "id"); m.only = []; for (const x of runtime.models) x.group.visible = true; runtime.plan(true); changed(); document.dispatchEvent(new CustomEvent("bimja:opened", { detail: { added: true } })); };
$("treeZoom").onclick = () => { if (!selection.model) { info("Select something first."); return; } zoomToSelection(); };

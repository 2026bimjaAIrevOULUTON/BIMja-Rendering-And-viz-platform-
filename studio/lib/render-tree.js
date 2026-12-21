// The model tree in the left panel of the rendering studio: every open model with its branches as in Navisworks' selection
// tree. Click a branch or an element to select it (highlighted in the view), hide it, show only it, or look at it; a click
// in the view shows the element in the tree. Ctrl-click adds a row to the selection (or takes it out), Shift-click selects
// the rows from the last clicked one to this one: the material editor then gives them all one material. The tree itself is
// built by model-tree.js (pure, tested in tests/bimja-studio.mjs).
import { runtime, select, selectItems, selection, zoomToSelection, state, modelName, esc, info } from "./render-studio.js";
import { buildTree, elementsUnder, nodeOfElement, searchTree, itemKey, coveredBy, rangeBetween, treeKey } from "./model-tree.js";

const $ = (id) => document.getElementById(id); const PAGE = 250; // rows drawn per branch at a time: a branch with thousands of items stays quick
const trees = new Map(); // model -> { root, elements }
const rows = new Map(); // the listed rows, by the key of the part they stand for (model-tree.js itemKey)
const partOf = new WeakMap(); // row element -> what it stands for: { model, node } (a branch) or { model, element }
let marked = []; // the rows drawn as selected
let anchor = null; // the row clicked last without Shift: where a Shift-click's range starts
const el = (tag, cls, html) => { const d = document.createElement(tag); if (cls) d.className = cls; if (html != null) d.innerHTML = html; return d; };

async function treeOf(model) { let t = trees.get(model); if (!t) { const elements = await runtime.elements(model); t = { elements, root: buildTree(modelName(model), elements) }; trees.set(model, t); } return t; }
/** Draw the tree again: one top row per open model. */
export async function listTree() {
  const box = $("tree"); for (const m of [...trees.keys()]) if (!runtime.models.includes(m)) trees.delete(m); rows.clear(); marked = []; anchor = null;
  if (!runtime.models.length) { box.innerHTML = "<p class='hint'>The tree of the open models appears here, as in Navisworks.</p>"; return; }
  const frag = document.createDocumentFragment(); for (const m of runtime.models) { const t = await treeOf(m); frag.append(nodeRow(m, t.root, 0)); }
  box.textContent = ""; box.append(frag); if (runtime.models.length === 1) openNode(trees.get(runtime.models[0]).root); paint(selection.items);
}
/** A row's part as a selection item: a branch with everything under it, or one element. */
const itemOf = (p) => (p.node ? { model: p.model, elements: elementsUnder(p.node), label: p.node.key || modelName(p.model), branch: p.node.key } : { model: p.model, elements: [p.element] });
const keyOf = (p) => itemKey(p.node ? { model: p.model, branch: p.node.key } : { model: p.model, elements: [p.element] });
function listed(row, part) { partOf.set(row, part); rows.set(keyOf(part), row); row.onclick = (ev) => clickRow(ev, row); if (selection.items.some((it) => itemKey(it) === keyOf(part))) { row.classList.add("on"); marked.push(row); } }
/** Draw the rows of the selected parts as selected. */
function paint(items) { for (const r of marked) r.classList.remove("on"); marked = []; for (const it of items || []) { const r = rows.get(itemKey(it)); if (r) { r.classList.add("on"); marked.push(r); } } }
/** A click on a row: select it; with Ctrl (or Cmd) add it or take it out; with Shift select from the row clicked before to this one. */
function clickRow(ev, row) {
  const part = partOf.get(row);
  if (ev.shiftKey && anchor?.isConnected && anchor !== row) { const shown = [...$("tree").querySelectorAll(".trow")].filter((r) => partOf.has(r) && r.offsetParent !== null); const range = rangeBetween(shown, anchor, row);
    const items = range.map((r) => { const q = partOf.get(r); return { ...itemOf(q), key: q.node ? q.node.key : treeKey(trees.get(q.model).elements[q.element]) }; }); // a row under a branch that is in the range too adds nothing: the branch has it
    selectItems(items.filter((it) => !coveredBy(it, it.key, items)), { from: "tree" }); return; }
  anchor = row; const it = itemOf(part); select(it.model, it.elements, { label: it.label || "", from: "tree", branch: it.branch ?? null, add: ev.ctrlKey || ev.metaKey });
}
function nodeRow(model, node, depth) {
  const has = node.children.length + node.items.length > 0; const wrap = el("div", "tnode"); const row = el("div", "trow", `<span class="caret">${has ? "▸" : ""}</span><span class="grow" title="${esc(node.name)}">${esc(node.name || "(no name)")}</span><small>${node.count.toLocaleString()}</small>`);
  row.style.paddingLeft = `${4 + depth * 13}px`; row.setAttribute("role", "treeitem"); const kids = el("div", "tkids"); kids.hidden = true; wrap.append(row, kids);
  node.dom = { row, kids, depth, model, open: false, shown: 0 };
  row.querySelector(".caret").onclick = (e) => { e.stopPropagation(); node.dom.open ? closeNode(node) : openNode(node); };
  row.ondblclick = () => (node.dom.open ? closeNode(node) : openNode(node));
  listed(row, { model, node }); return wrap;
}
function leafRow(model, e, depth) {
  const rec = trees.get(model).elements[e] || {}; const row = el("div", "trow leaf", `<span class="caret">·</span><span class="grow" title="${esc(rec.name)}">${esc(rec.name || rec.id || "(no name)")}</span>`);
  row.style.paddingLeft = `${4 + depth * 13}px`; row.dataset.e = String(e); row.setAttribute("role", "treeitem");
  listed(row, { model, element: e }); return row;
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
  const row = node.dom.kids.querySelector(`:scope > .leaf[data-e="${e}"]`); if (row) { paint(selection.items); anchor = row; row.scrollIntoView({ block: "nearest" }); }
}
document.addEventListener("bimja:selected", (ev) => { const d = ev.detail; paint(d?.items); if (d?.from === "view" && d.items.some((it) => it.model === d.model && it.branch == null && it.element === d.element)) reveal(d.model, d.element); }); // a part taken out by a Ctrl-click in the view is not looked up
document.addEventListener("bimja:opened", () => { listTree().catch((e) => info(e.message)); });
document.addEventListener("bimja:closed", () => { trees.clear(); listTree(); });

// ---------------------------------------------------------------- find
let finding = null;
$("treeSearch").oninput = () => { clearTimeout(finding); finding = setTimeout(async () => {
  const text = $("treeSearch").value.trim(); if (!text) { listTree(); return; } const box = $("tree"); const frag = document.createDocumentFragment(); let n = 0; const found = [];
  for (const m of runtime.models) { const t = await treeOf(m); for (const hit of searchTree(t.root, t.elements, text, 200 - n)) { n++;
      const name = hit.element != null ? t.elements[hit.element].name : hit.node.name; const row = el("div", `trow found${hit.element != null ? " leaf" : ""}`, `<span class="caret">${hit.element != null ? "·" : "▸"}</span><span class="grow" title="${esc(hit.node.key)}">${esc(name)}<small> ${esc(hit.node.key)}</small></span>`);
      found.push([row, hit.element != null ? { model: m, element: hit.element } : { model: m, node: hit.node }]); frag.append(row); } }
  rows.clear(); marked = []; anchor = null; for (const [row, part] of found) listed(row, part);
  box.textContent = ""; if (!n) box.innerHTML = "<p class='hint'>Nothing in the tree has that name.</p>"; else box.append(frag);
}, 250); };

// ---------------------------------------------------------------- hide, show only, show all, look at
const rules = () => { state.materials.hide ??= []; state.materials.only ??= []; return state.materials; };
const changed = () => document.dispatchEvent(new CustomEvent("bimja:rules"));
/** The selected parts as rules: a tree branch, an element id, or { whole: model } for a whole model. Parts that are neither (a selection by material) are left out. */
function selectionRules() {
  const out = []; for (const it of selection.items) { const name = modelName(it.model);
    if (it.branch != null) out.push(it.branch ? { field: "tree", text: it.branch, model: name } : { whole: it.model });
    else if (it.elements.length === 1 && it.record?.id != null && it.record.id !== "") out.push({ field: "id", text: String(it.record.id), model: name }); }
  return out;
}
$("treeHide").onclick = () => { const list = selectionRules(); if (!list.length) { info("Select a branch or an element first: in the tree, or by a click in the view."); return; }
  let whole = false; for (const r of list) { if (r.whole) { r.whole.group.visible = false; whole = true; } else rules().hide.push(r); }
  if (whole) { runtime.plan(true); document.dispatchEvent(new CustomEvent("bimja:opened", { detail: { added: true } })); } if (list.some((r) => !r.whole)) changed(); };
$("treeIsolate").onclick = () => { const list = selectionRules(); if (!list.length || list.some((r) => r.whole)) { info("Select branches or elements inside a model first."); return; } rules().only = list; changed(); };
$("treeShowAll").onclick = () => { const m = rules(); m.hide = m.hide.filter((h) => h.field !== "tree" && h.field !== "id"); m.only = []; for (const x of runtime.models) x.group.visible = true; runtime.plan(true); changed(); document.dispatchEvent(new CustomEvent("bimja:opened", { detail: { added: true } })); };
$("treeZoom").onclick = () => { if (!selection.items.length) { info("Select something first."); return; } zoomToSelection(); };

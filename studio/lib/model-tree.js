// The model tree of the rendering studio (the left panel's tree, like Navisworks' selection tree): pure functions, no DOM
// and no three.js, so `npm test` checks them (tests/bimja-studio.mjs). An element's `path` in a .bimja file lists the
// items above it in the source's tree, nearest first (docs/BIMJA-FORMAT.md); the tree is built from those, root first.

/** The tree path of an element, root first, as one string ("File.nwc / Level 1 / Walls"): what tree rules match on. */
export const treeKey = (el) => (Array.isArray(el?.path) ? [...el.path].reverse().join(" / ") : "");

/**
 * Build the tree of one model. elements: the .bimja element records. Returns the root node.
 * A node: { name, parent, children: [nodes, in first-seen order], items: [element indices directly under it], count: elements under it, key: its tree path }.
 */
export function buildTree(name, elements) {
  const root = { name, parent: null, children: [], items: [], count: 0, key: "", byName: new Map() };
  let lastPath = null, lastNode = root; // neighbouring elements usually share their parents: reuse the node
  for (let e = 0; e < elements.length; e++) { const el = elements[e]; if (!el) continue; const p = Array.isArray(el.path) ? el.path : [];
    let node;
    if (lastPath && p.length === lastPath.length && p.every((x, i) => x === lastPath[i])) node = lastNode;
    else { node = root; for (let i = p.length - 1; i >= 0; i--) { const part = String(p[i] ?? ""); let c = node.byName.get(part);
        if (!c) { c = { name: part, parent: node, children: [], items: [], count: 0, key: node.key ? `${node.key} / ${part}` : part, byName: new Map() }; node.byName.set(part, c); node.children.push(c); } node = c; }
      lastPath = p; lastNode = node; }
    node.items.push(e); for (let n = node; n; n = n.parent) n.count++;
  }
  // a model whose only top branch is the model itself (the source file, named like the batch): show its contents directly
  const plain = (s) => String(s).toLowerCase().replace(/\.(nw[dcf]|ifc|rvt|glb|gltf|usd[acz]?|bimja)$/, "").trim();
  if (root.children.length === 1 && !root.items.length && plain(root.children[0].name) === plain(name)) { const only = root.children[0]; only.parent = null; only.name = name; only.skip = 1; return only; }
  return root;
}

/** Every element index under a node (the node's own items and its children's). */
export function elementsUnder(node, out = []) { const stack = [node]; while (stack.length) { const n = stack.pop(); for (const e of n.items) out.push(e); for (const c of n.children) stack.push(c); } return out; }

/** The node that holds an element directly (to show a picked element in the tree), or null. */
export function nodeOfElement(root, el) { let node = root; const p = Array.isArray(el?.path) ? el.path : []; for (let i = p.length - 1 - (root.skip || 0); i >= 0; i--) { node = node.byName.get(String(p[i] ?? "")); if (!node) return null; } return node; }

/** Nodes and elements whose name contains the text (case ignored), at most `limit`: [{ node } | { node, element }]. */
export function searchTree(root, elements, text, limit = 200) {
  const t = String(text || "").trim().toLowerCase(); const out = []; if (!t) return out; const stack = [root];
  while (stack.length && out.length < limit) { const n = stack.pop(); if (n !== root && n.name.toLowerCase().includes(t)) out.push({ node: n });
    for (const e of n.items) { if (out.length >= limit) break; const nm = elements[e]?.name; if (typeof nm === "string" && nm.toLowerCase().includes(t)) out.push({ node: n, element: e }); }
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]); }
  return out;
}

// ---------------------------------------------------------------- the selection: one part or several (Ctrl-click, Shift-click)
// A selected part ("item"): { model, elements: [element indices], branch, label, record }. branch: the tree branch that was
// selected ("" = the whole model) or null for elements picked one by one. model.id tells the open models apart.

/** What makes two picks the same part: the same branch, or the same single element, of the same model. */
export const itemKey = (it) => `${it.model?.id ?? ""}|${it.branch != null ? `b:${it.branch}` : it.elements.length === 1 ? `e:${it.elements[0]}` : `l:${it.label ?? ""}:${it.elements.length}:${it.elements[0]}`}`;

/** Ctrl-click: the selection with this part added, or taken out when it was in it. Returns a new list. */
export function toggleItem(items, item) { const k = itemKey(item); const out = items.filter((x) => itemKey(x) !== k); if (out.length === items.length) out.push(item); return out; }

/** Is this part inside a branch (or whole model) that is selected too? key: the tree path of the part itself (a branch's own key, or treeKey of an element). */
export function coveredBy(item, key, others) {
  for (const o of others) { if (o === item || o.model !== item.model || o.branch == null) continue; if (item.branch != null && item.branch === o.branch) continue; // the same branch twice is one part, not a part inside another
    if (o.branch === "" || key === o.branch || key.startsWith(`${o.branch} / `)) return true; }
  return false;
}

/** Shift-click: the rows from the anchor to the clicked row, in the order they are listed (either may come first). rows: what is listed, top to bottom. */
export function rangeBetween(rows, a, b) { const i = rows.indexOf(a), j = rows.indexOf(b); if (j < 0) return []; if (i < 0) return [b]; return rows.slice(Math.min(i, j), Math.max(i, j) + 1); }

/** The elements to highlight, per model: Map(model -> element indices, each once). */
export function elementsByModel(items) {
  const out = new Map(); for (const it of items) { const have = out.get(it.model); if (!have) out.set(it.model, it.elements); else { const set = have instanceof Set ? have : new Set(have); for (const e of it.elements) set.add(e); out.set(it.model, set); } }
  for (const [m, v] of out) if (v instanceof Set) out.set(m, [...v]); return out;
}

/** One line for the Selected box: how much is selected. */
export function selectionSummary(items) {
  const models = new Set(items.map((it) => it.model)); let n = 0; for (const list of elementsByModel(items).values()) n += list.length;
  return { parts: items.length, elements: n, models: models.size, text: `${items.length.toLocaleString()} part${items.length === 1 ? "" : "s"} (${n.toLocaleString()} element${n === 1 ? "" : "s"})${models.size > 1 ? ` in ${models.size} models` : ""}` };
}

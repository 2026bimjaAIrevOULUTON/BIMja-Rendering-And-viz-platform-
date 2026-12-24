// Undo and redo as plain data: a list of states, each a set of named parts kept as text. A part that did not change is the
// same text in both states, so a hundred steps cost little more than what changed in them. No page and no three.js:
// render-history.js uses it, tests/annotations.mjs checks it. MIT licence, see LICENSE.

/** The parts that differ between two states. */
export const changedParts = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

export class History {
  constructor({ steps = 100, chars = 40_000_000 } = {}) { this.max = steps; this.chars = chars; this.clear(null); }
  /** Start again from this state: nothing to undo. */
  clear(state) { this.now = state; this.past = []; this.future = []; }
  /** A new state. Returns the parts that changed ([] when it is the same as before: no step is made). */
  push(state, label) {
    if (!this.now) { this.now = state; return []; } const parts = changedParts(this.now, state); if (!parts.length) return parts; const words = typeof label === "function" ? label(parts, this.now, state) : label;
    this.past.push({ state: this.now, label: words || parts.join(", ") }); this.future = []; this.now = state; while (this.past.length > this.max || (this.past.length > 1 && this.size() > this.chars)) this.past.shift(); return parts;
  }
  /** How much text the kept states hold; text shared by two states next to each other counts once. */
  size() { let n = 0, next = this.now; for (const { state } of [...this.past].reverse()) { for (const k of changedParts(state, next)) n += (state[k] || "").length; next = state; } return n; }
  /** Go one step back (or forward). Returns { label, state, parts } to put back, or null. */
  undo() { const p = this.past.pop(); if (!p) return null; const parts = changedParts(this.now, p.state); this.future.push({ state: this.now, label: p.label }); this.now = p.state; return { label: p.label, state: p.state, parts }; }
  redo() { const p = this.future.pop(); if (!p) return null; const parts = changedParts(this.now, p.state); this.past.push({ state: this.now, label: p.label }); this.now = p.state; return { label: p.label, state: p.state, parts }; }
  list() { return { undo: this.past.map((p) => p.label).reverse(), redo: this.future.map((p) => p.label).reverse() }; }
}

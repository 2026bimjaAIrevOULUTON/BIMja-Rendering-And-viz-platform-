// The .bimja files the local rendering studio can open from this PC without picking them one by one: the projects folder,
// the Navisworks add-in's export folder (Documents\BIMja\navisworks-exports) and any folders in BIMJA_FILES (separated by ; or :
// on Linux and macOS). Files are named by an opaque id (root number + path), so the browser never sends a path to read.
import { existsSync, readdirSync, statSync } from "node:fs"; import { join, resolve, relative, sep, delimiter } from "node:path"; import { homedir } from "node:os";
import { isBimja } from "./bimja.js";

/** The folders searched, in order. */
export function bimjaRoots({ projectsRoot, env = process.env } = {}) {
  const roots = [projectsRoot, join(homedir(), "Documents", "BIMja", "navisworks-exports"), join(homedir(), "Documents", "BIMja", "bimja"), ...String(env.BIMJA_FILES || "").split(new RegExp(`[;${delimiter === ";" ? "" : ":"}]`)).filter(Boolean)];
  return [...new Set(roots.filter(Boolean).map((r) => resolve(r)))];
}

const idOf = (k, rel) => Buffer.from(`${k}:${rel}`).toString("base64url");
/** Every .bimja under the roots (three folders deep), newest first, grouped by batch folder. */
export function listBimja(roots, { depth = 3, max = 2000 } = {}) {
  const files = [];
  roots.forEach((root, k) => {
    if (!existsSync(root)) return;
    const walk = (dir, d) => { let names = []; try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const n of names) { if (files.length >= max) return; const f = join(dir, n.name);
        if (n.isDirectory() && d < depth && !n.name.startsWith(".") && n.name !== "node_modules") walk(f, d + 1);
        else if (n.isFile() && isBimja(n.name)) { const st = statSync(f); const rel = relative(root, f); files.push({ id: idOf(k, rel), name: n.name, folder: relative(root, dir) || ".", root, size: st.size, modified: st.mtime.toISOString() }); } } };
    walk(root, 0);
  });
  files.sort((a, b) => b.modified.localeCompare(a.modified));
  return { roots, files };
}

/** The path of a listed file from its id, or null (never outside the roots). */
export function bimjaFile(roots, id) {
  let s; try { s = Buffer.from(String(id), "base64url").toString("utf8"); } catch { return null; }
  const i = s.indexOf(":"); const root = roots[Number(s.slice(0, i))]; if (!root || i < 1) return null;
  const f = resolve(root, s.slice(i + 1)); if (!f.startsWith(root + sep) || !isBimja(f) || !existsSync(f)) return null;
  return f;
}

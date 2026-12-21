// Copies the 3D tiles renderer (3d-tiles-renderer by NASA-AMMOS, Apache-2.0) that the rendering studio's live globe
// (studio/lib/render-earth.js) loads into vendor/3d-tiles-renderer/, so the studio works from a plain zip download with
// no `npm install`. Run after changing its version:  node scripts/vendor-tiles.mjs [path-to-3d-tiles-renderer]
// `--check` compares instead of copying (CI uses it). Only the three.js builds are copied (no React, Babylon, PlayCanvas).
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join, dirname, resolve, relative, posix } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2); const check = args.includes("--check");
const SRC = resolve(args.find((a) => !a.startsWith("--")) || join(ROOT, "node_modules", "3d-tiles-renderer"));
const OUT = join(ROOT, "vendor", "3d-tiles-renderer");
if (!existsSync(join(SRC, "package.json"))) { console.error(`3d-tiles-renderer not found in ${SRC} (run npm install first)`); process.exit(2); }

const files = new Set(); const todo = ["build/index.three.js", "build/index.three-plugins.js", "build/index.core-plugins.js"];
while (todo.length) { const rel = todo.pop(); if (files.has(rel)) continue; files.add(rel);
  for (const m of readFileSync(join(SRC, rel), "utf8").matchAll(/(?:import|export)\s[^;]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\s*["'](\.{1,2}\/[^"']+)["']/g)) { const dep = posix.normalize(posix.join(posix.dirname(rel), m[1] || m[2])); if (!files.has(dep)) todo.push(dep); } }
const version = JSON.parse(readFileSync(join(SRC, "package.json"), "utf8")).version; const list = [...files].sort(); let diff = 0;
if (check) { const vf = join(OUT, "VERSION.json"); const have = existsSync(vf) ? JSON.parse(readFileSync(vf, "utf8")).version : null;
  if (have && have !== version) { console.log(`vendor/3d-tiles-renderer holds ${have}; ${relative(ROOT, SRC) || SRC} is ${version}, so nothing to compare (run the script to update the copy)`); process.exit(0); } }
if (!check) rmSync(OUT, { recursive: true, force: true });
for (const rel of [...list, "LICENSE"]) { const from = join(SRC, rel), to = join(OUT, rel); const data = readFileSync(from);
  if (check) { if (!existsSync(to) || !readFileSync(to).equals(data)) { console.error(`differs: vendor/3d-tiles-renderer/${rel}`); diff++; } continue; }
  mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, data); }
const manifest = JSON.stringify({ name: "3d-tiles-renderer", version, license: "Apache-2.0", note: "Copied by scripts/vendor-tiles.mjs for the offline rendering studio. Do not edit.", files: list }, null, 2) + "\n";
if (check) { const m = join(OUT, "VERSION.json"); if (!existsSync(m) || readFileSync(m, "utf8") !== manifest) { console.error("differs: vendor/3d-tiles-renderer/VERSION.json"); diff++; }
  if (diff) { console.error(`vendor/3d-tiles-renderer is out of date (${diff}); run: node scripts/vendor-tiles.mjs`); process.exit(1); } console.log(`vendor/3d-tiles-renderer OK: ${version}, ${list.length} files`); }
else { writeFileSync(join(OUT, "VERSION.json"), manifest); console.log(`vendor/3d-tiles-renderer: ${version}, ${list.length} files from ${relative(ROOT, SRC) || SRC}`); }

// Copies the parts of three.js that the rendering studio (studio/render.html) loads into vendor/three/, so the studio
// works from a plain zip download with no `npm install` and no internet. Run after changing the three.js version or the
// studio's imports:  node scripts/vendor-three.mjs [path-to-three]   (default node_modules/three)
// `--check` compares instead of copying (CI uses it). three.js is MIT (vendor/three/LICENSE).
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join, dirname, resolve, relative, posix } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2); const check = args.includes("--check");
const SRC = resolve(args.find((a) => !a.startsWith("--")) || join(ROOT, "node_modules", "three"));
const OUT = join(ROOT, "vendor", "three");
if (!existsSync(join(SRC, "package.json"))) { console.error(`three.js not found in ${SRC} (run npm install first)`); process.exit(2); }

// Every three.js import of the rendering studio's own scripts (render.html and what it loads).
const studioFiles = ["render-studio.js", "render-panels.js", "render-tree.js", "render-materials.js", "render-modes.js", "render-interior.js", "render-commands.js", "render-earth.js", "video-encode.js", "bimja-runtime.js", "outputs.js"].map((f) => join(ROOT, "studio", "lib", f)).filter(existsSync);
const entries = new Set(["build/three.module.js"]);
// What the 3D tiles renderer of the live globe imports from three.js (vendor/3d-tiles-renderer, scripts/vendor-tiles.mjs), and the Draco decoder its tiles need.
for (const f of ["examples/jsm/loaders/GLTFLoader.js", "examples/jsm/utils/BufferGeometryUtils.js", "examples/jsm/postprocessing/Pass.js", "examples/jsm/loaders/DRACOLoader.js"]) entries.add(f);
const ASSETS = ["examples/jsm/libs/draco/gltf/draco_decoder.js", "examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js", "examples/jsm/libs/draco/gltf/draco_decoder.wasm"]; /* loaded by address, not imported */
for (const f of studioFiles) for (const m of readFileSync(f, "utf8").matchAll(/from\s+["']three\/addons\/([^"']+)["']/g)) entries.add(`examples/jsm/${m[1]}`);

// Follow relative imports inside three.js so each file brings what it needs.
const files = new Set(); const todo = [...entries];
while (todo.length) {
  const rel = todo.pop(); if (files.has(rel)) continue; files.add(rel);
  const src = readFileSync(join(SRC, rel), "utf8");
  for (const m of src.matchAll(/(?:import|export)\s[^;]*?from\s*["'](\.{1,2}\/[^"']+)["']|import\s*["'](\.{1,2}\/[^"']+)["']/g)) {
    const dep = posix.normalize(posix.join(posix.dirname(rel), m[1] || m[2])); if (!files.has(dep)) todo.push(dep);
  }
  // addons import the core as "three"; the importmap maps it to build/three.module.js, which is already an entry
}
const version = JSON.parse(readFileSync(join(SRC, "package.json"), "utf8")).version;
const list = [...files, ...ASSETS].sort();
let diff = 0;
if (check) { const vf = join(OUT, "VERSION.json"); const have = existsSync(vf) ? JSON.parse(readFileSync(vf, "utf8")).version : null;
  if (have && have !== version) { console.log(`vendor/three holds three ${have}; ${relative(ROOT, SRC) || SRC} is ${version}, so nothing to compare (run the script to update the copy)`); process.exit(0); } }
if (!check) rmSync(OUT, { recursive: true, force: true });
for (const rel of [...list, "LICENSE"]) {
  const from = join(SRC, rel), to = join(OUT, rel); const data = readFileSync(from);
  if (check) { if (!existsSync(to) || !readFileSync(to).equals(data)) { console.error(`differs: vendor/three/${rel}`); diff++; } continue; }
  mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, data);
}
const manifest = JSON.stringify({ name: "three", version, note: "Copied by scripts/vendor-three.mjs for the offline rendering studio. Do not edit.", files: list }, null, 2) + "\n";
if (check) { const m = join(OUT, "VERSION.json"); if (!existsSync(m) || readFileSync(m, "utf8") !== manifest) { console.error("differs: vendor/three/VERSION.json"); diff++; }
  if (diff) { console.error(`vendor/three is out of date (${diff}); run: node scripts/vendor-three.mjs`); process.exit(1); } console.log(`vendor/three OK: three ${version}, ${list.length} files`); }
else { writeFileSync(join(OUT, "VERSION.json"), manifest); console.log(`vendor/three: three ${version}, ${list.length} files from ${relative(ROOT, SRC) || SRC}`); }

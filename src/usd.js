// OpenUSD import, Node side. A USD stage (.usd, .usda, .usdc, .usdz) is turned into the same export folder the Navisworks
// add-in writes (model.glb + manifest.json + viewpoints.json, see src/navisworks.js) by scripts/usd_to_export.py, which
// runs on Pixar's usd-core Python package. From there the existing pipeline takes over: scene JSON for Blender, scene parts
// and instances for heavy models, IFC + Fragments for the web viewer, auto cameras and render jobs. See docs/USD-IMPORT.md.
//
// What is kept: USD instancing (instanceable prims and PointInstancers become shared meshes placed many times), repeated
// flat meshes (found by shape and turned into instances), BIM attributes (ifc:*, bim:*, revit:*) as element class, name,
// GlobalId and property sets, storeys, display colours or UsdPreviewSurface colours, and USD cameras as viewpoints.
import { spawn, spawnSync } from "node:child_process"; import { existsSync, mkdirSync, statSync } from "node:fs"; import { dirname, join, resolve } from "node:path"; import { fileURLToPath } from "node:url";

export const USD_EXT = /\.(usd|usda|usdc|usdz)$/i;
export const isUsd = (f) => USD_EXT.test(String(f || ""));
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "usd_to_export.py");
const PIP = "python -m pip install usd-core numpy";
const fail = (m, code = "bad_arg") => { throw Object.assign(new Error(m), { code }); };
let found; // cached { python, usd_core, numpy } or null

/** Find a Python that has usd-core and numpy: BIMJA_PYTHON, then python3, python, and `py -3` on Windows. */
export function findPython({ refresh = false } = {}) {
  if (found !== undefined && !refresh) return found;
  const tries = [process.env.BIMJA_PYTHON && [process.env.BIMJA_PYTHON], ["python3"], ["python"], process.platform === "win32" && ["py", "-3"]].filter(Boolean);
  for (const [cmd, ...pre] of tries) {
    try {
      const r = spawnSync(cmd, [...pre, "-c", "import numpy, sys; from pxr import Usd; print('.'.join(map(str, Usd.GetVersion())), numpy.__version__, '%d.%d' % sys.version_info[:2])"], { encoding: "utf8", timeout: 30000 });
      if (r.status === 0) { const [v, np, py] = r.stdout.trim().split(/\s+/); found = { python: cmd, args: pre, usd_core: v, numpy: np, python_version: py }; return found; }
    } catch { /* not on PATH */ }
  }
  found = null; return found;
}

/** Can this machine import USD? { ready, python, usd_core, numpy, install } */
export function usdStatus() {
  const f = findPython({ refresh: true });
  return f ? { ready: true, python: [f.python, ...f.args].join(" "), python_version: f.python_version, usd_core: f.usd_core, numpy: f.numpy, licences: "usd-core: Tomorrow Open Source Technology License (Apache 2.0 based); numpy: BSD-3-Clause" }
    : { ready: false, install: PIP, note: "USD import needs Python 3.9+ with Pixar's usd-core and numpy. Set BIMJA_PYTHON to pick a Python." };
}

/**
 * Convert a USD file into an export folder (model.glb + manifest.json + viewpoints.json) in outDir.
 * opts: { simplify: none|light|strong|auto (default auto), min_size_m, detail_m, instances (default true), properties: none|basic|all (default all),
 *         meters_per_unit, keep_spaces, name, onProgress(obj) }. Returns the converter's summary (items, triangles, instanced, seconds, peak_rss_mb ...).
 */
export async function usdToExport(file, outDir, opts = {}) {
  file = resolve(file || fail("a .usd, .usda, .usdc or .usdz file is required"));
  if (!isUsd(file)) fail(`${file} is not a USD file (.usd, .usda, .usdc or .usdz)`);
  if (!existsSync(file) || !statSync(file).isFile()) fail(`USD file not found: ${file}`);
  const py = findPython(); if (!py) fail(`USD import needs Python with usd-core and numpy: ${PIP}`, "missing_dependency");
  outDir = resolve(outDir || fail("an output folder is required")); mkdirSync(outDir, { recursive: true });
  const a = [...py.args, "-I", SCRIPT, file, outDir, "--simplify", String(opts.simplify || "auto")];
  if (opts.min_size_m != null) a.push("--min-size-m", String(Number(opts.min_size_m)));
  if (opts.detail_m != null) a.push("--detail-m", String(Number(opts.detail_m)));
  if (opts.instances === false) a.push("--no-instances");
  if (opts.properties) { if (!["none", "basic", "all"].includes(opts.properties)) fail("properties must be none, basic or all"); a.push("--properties", opts.properties); }
  if (opts.meters_per_unit != null) a.push("--meters-per-unit", String(Number(opts.meters_per_unit)));
  if (opts.keep_spaces) a.push("--keep-spaces");
  if (opts.name) a.push("--name", String(opts.name).slice(0, 120));
  return await new Promise((ok, no) => {
    const ch = spawn(py.python, a, { stdio: ["ignore", "pipe", "pipe"] }); let out = "", err = "", tail = [];
    ch.stdout.on("data", (d) => { out += d; });
    ch.stderr.on("data", (d) => { err += d; const lines = err.split(/\r?\n/); err = lines.pop();
      for (const l of lines) { let j = null; try { j = JSON.parse(l); } catch { /* traceback text */ } if (j && opts.onProgress) opts.onProgress(j); if (!j) tail = [...tail, l].slice(-20); } });
    ch.on("error", (e) => no(Object.assign(new Error(`could not start Python: ${e.message}`), { code: "missing_dependency" })));
    ch.on("close", (code) => {
      const last = out.trim().split(/\r?\n/).pop(); let j = null; try { j = JSON.parse(last); } catch { /* none */ }
      if (code === 0 && j && !j.error) return ok(j);
      const msg = j?.error || [...tail, err].filter(Boolean).join("\n").trim().split(/\r?\n/).slice(-6).join("\n") || `converter exited with code ${code}`;
      no(Object.assign(new Error(`USD conversion failed: ${msg}`), { code: j?.code || (code === 3 ? "missing_dependency" : "usd_failed") }));
    });
  });
}

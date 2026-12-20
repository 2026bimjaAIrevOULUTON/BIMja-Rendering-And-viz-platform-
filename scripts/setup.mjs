#!/usr/bin/env node
// Install and check the BIMja Render stack. Agents (Codex, Claude, Cursor, Grok, Gemini...) run this before building or
// testing: `node scripts/setup.mjs` or `npm run setup`. `--check` only reports. `--no-blender` skips the Blender module.
//
//   1. Node 20+ (required to run anything here)
//   2. npm packages: @thatopen/fragments, web-ifc, three (IFC import, Fragments conversion, the real-time viewer)
//   3. Blender for Cycles renders: a Blender 4.2+ install, or Python's `bpy` module (pip install bpy; needs Python 3.11 to 3.13)
//   4. FFmpeg (frames to MP4)
//   5. Optional, reported only: Python usd-core + numpy for OpenUSD import (docs/USD-IMPORT.md)
// Only these well-known packages are installed, from npm and PyPI. Nothing is installed system-wide by this script:
// Blender and FFmpeg installs are printed as instructions when missing, because they need the owner's package manager.
import { spawnSync } from "node:child_process"; import { existsSync } from "node:fs"; import { dirname, join } from "node:path"; import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), ".."); const win = process.platform === "win32";
const run = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: "utf8", cwd: ROOT, shell: win, timeout: o.timeout || 30000, stdio: o.inherit ? "inherit" : "pipe" });
const ok = (cmd, args) => { try { const r = run(cmd, args); return r.status === 0 ? (r.stdout || r.stderr || "").trim().split(/\r?\n/)[0] : null; } catch { return null; } };
const line = (state, what, detail = "") => console.log(`${{ ok: "  ok  ", miss: " MISS ", warn: " warn ", do: "  ..  " }[state]} ${what}${detail ? `: ${detail}` : ""}`);

export async function setup({ check = false, blender = true } = {}) {
  let missing = 0;
  const [maj] = process.versions.node.split(".").map(Number);
  if (maj >= 20) line("ok", "Node", process.versions.node); else { line("miss", "Node 20 or newer", `found ${process.versions.node}; install from nodejs.org`); return 1; }

  const pkgs = ["@thatopen/fragments", "web-ifc", "three"]; const have = () => pkgs.filter((p) => existsSync(join(ROOT, "node_modules", ...p.split("/"), "package.json")));
  if (have().length < pkgs.length && !check) { line("do", "npm install", "Fragments, web-ifc, three"); const r = run(win ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], { inherit: true, timeout: 600000 }); if (r.status !== 0) line("warn", "npm install failed", "see the output above"); }
  for (const p of pkgs) { const got = have().includes(p); if (!got) missing++; line(got ? "ok" : "miss", p, got ? "installed" : "run `npm install`"); }

  const py = process.env.PYTHON || (win ? "python" : "python3"); const pyv = ok(py, ["-c", "import sys;print('%d.%d' % sys.version_info[:2])"]);
  const blenderBin = process.env.BLENDER || (ok("blender", ["--version"]) ? "blender" : null);
  let bpy = ok(py, ["-c", "import bpy;print(bpy.app.version_string)"]);
  if (blender && !bpy && !blenderBin && !check && pyv) {
    const [a, b] = pyv.split(".").map(Number);
    if (a === 3 && b >= 11 && b <= 13) { line("do", "pip install bpy", `Python ${pyv}, about 400 MB`); run(py, ["-m", "pip", "install", "--user", "bpy"], { inherit: true, timeout: 1800000 }); bpy = ok(py, ["-c", "import bpy;print(bpy.app.version_string)"]); }
    else line("warn", `Python ${pyv} has no bpy wheel`, "use Python 3.11 to 3.13 (set PYTHON=...) or install Blender 4.2+ from blender.org");
  }
  if (bpy) line("ok", "Blender (bpy module)", bpy); else if (blenderBin) line("ok", "Blender", ok(blenderBin, ["--version"]));
  else if (blender) { missing++; line("miss", "Blender", "install Blender 4.2+ (blender.org, set BLENDER=path) or `pip install bpy` with Python 3.11-3.13; needed for Cycles renders only"); }

  // OpenUSD import (optional): Pixar's usd-core and numpy in a Python 3.9+. Reported only; not counted as missing.
  const usd = ok(py, ["-c", "import numpy; from pxr import Usd; print('.'.join(map(str, Usd.GetVersion())))"]);
  if (usd) line("ok", "OpenUSD import (usd-core)", usd); else line("warn", "OpenUSD import (optional)", `${py} -m pip install usd-core numpy`);

  const ff = ok("ffmpeg", ["-version"]); if (ff) line("ok", "FFmpeg", ff.replace(/^ffmpeg version /, "").split(" ")[0]);
  else { missing++; line("miss", "FFmpeg", win ? "winget install Gyan.FFmpeg" : process.platform === "darwin" ? "brew install ffmpeg" : "sudo apt install ffmpeg"); }

  const gpu = ok("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]); line(gpu ? "ok" : "warn", "GPU for Cycles", gpu || "none found; renders use the CPU (slower, same image)");
  console.log(missing ? `\n${missing} part(s) missing. The web studio and viewer work without them; renders need Blender, videos need FFmpeg.` : "\nStack ready. Next: npm test, then `bimja-render import <model.ifc>` and `bimja-render serve`.");
  return missing ? 3 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await setup({ check: process.argv.includes("--check"), blender: !process.argv.includes("--no-blender") }));

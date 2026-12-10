// Engines BIMja Render can drive on this PC. Detection only looks for programs; nothing is launched or installed.
// Blender is the main engine (Cycles path tracing, stills, frames, 360 panoramas). It runs in two places:
//   - here, through `blender -b` or Python's `bpy` module (pip install bpy), driven by the PC agent;
//   - in the cloud, through the GitHub Actions workflow (.github/workflows/cloud-render.yml) on a hosted runner.
// Other tools are connectors: BIMja Render hands them a file and picks up the result.
import { spawnSync } from "node:child_process"; import { existsSync } from "node:fs"; import { join } from "node:path";

const run = (cmd, args) => { try { const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 20000 }); return r.status === 0 ? (r.stdout || r.stderr || "").trim() : null; } catch { return null; } };
const firstLine = (s) => (s || "").split(/\r?\n/)[0];
const win = process.platform === "win32", mac = process.platform === "darwin";
const pf = process.env.ProgramFiles || "C:\\Program Files";
const candidates = {
  blender: [process.env.BLENDER, "blender", ...(mac ? ["/Applications/Blender.app/Contents/MacOS/Blender"] : []), ...(win ? [4.2, 4.3, 4.4, 4.5, 5.0, 5.1, 5.2, 5.3].map((v) => join(pf, "Blender Foundation", `Blender ${v}`, "blender.exe")) : [])],
  zbrush: win ? [join(pf, "Maxon ZBrush 2025", "ZBrush.exe"), join(pf, "Maxon ZBrush 2024", "ZBrush.exe"), join(pf, "Pixologic", "ZBrush 2022", "ZBrush.exe")] : mac ? ["/Applications/Maxon ZBrush 2025/ZBrush.app", "/Applications/ZBrush 2022/ZBrush.app"] : [],
  freecad: ["freecadcmd", "FreeCADCmd", ...(win ? [join(pf, "FreeCAD 1.0", "bin", "FreeCADCmd.exe")] : [])],
};
const found = (list) => list.filter(Boolean).find((c) => (c.includes("/") || c.includes("\\") ? existsSync(c) : run(c, ["--version"]) != null));

export function detectEngines({ python = process.env.PYTHON || (win ? "python" : "python3") } = {}) {
  const out = [];
  const b = found(candidates.blender); const bpy = run(python, ["-c", "import bpy,sys;print(bpy.app.version_string)"]);
  out.push({ id: "blender-local", name: "Blender (this PC)", role: "main renderer: Cycles stills, animation frames, 360 panoramas", available: !!(b || bpy),
    via: bpy ? { python, bpy: firstLine(bpy), ...(b ? { blender: b } : {}) } : b ? { blender: b, version: firstLine(run(b, ["--version"])) } : null,
    install: "Install Blender 4.2+ (blender.org) or run: pip install bpy" });
  out.push({ id: "blender-cloud", name: "Blender (cloud, GitHub Actions)", role: "the same renderer on a hosted runner; for long sequences while the PC is busy", available: !!run("gh", ["--version"]),
    via: { workflow: ".github/workflows/cloud-render.yml" }, install: "Install the GitHub CLI (gh) and sign in, or start the workflow from the repository's Actions tab" });
  out.push({ id: "ffmpeg", name: "FFmpeg", role: "assembles frames into MP4", available: !!run("ffmpeg", ["-version"]), install: "Install FFmpeg (ffmpeg.org)" });
  const z = found(candidates.zbrush);
  out.push({ id: "zbrush", name: "ZBrush (connector)", role: "sculpted detail: export OBJ/FBX from ZBrush, import into Blender, publish to the scene", available: !!z, via: z ? { path: z } : null,
    install: "ZBrush has no open scripting API for unattended use; BIMja Render exchanges OBJ/FBX files with it (GoZ-style hand-off)" });
  const f = found(candidates.freecad);
  out.push({ id: "freecad", name: "FreeCAD (connector)", role: "parametric CAD parts as STEP/OBJ for the scene", available: !!f, via: f ? { path: f } : null, install: "Install FreeCAD 1.0 (freecad.org)" });
  out.push({ id: "browser", name: "Browser realtime (studio)", role: "instant previews, WebM video, 360 panoramas and interactive viewers in the web studio", available: true, via: { studio: "studio/index.html" } });
  return out;
}

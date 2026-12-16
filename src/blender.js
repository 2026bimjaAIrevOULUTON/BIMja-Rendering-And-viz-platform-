// Runs render jobs with Blender (Cycles) on this machine: writes the worker config, starts Blender or Python's bpy
// module as a separate program (Blender is GPL; it is never loaded into this process) and assembles video with FFmpeg.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, copyFileSync, statSync } from "node:fs";
import { join, resolve, dirname, basename, relative } from "node:path"; import { fileURLToPath } from "node:url"; import { randomBytes } from "node:crypto";
import { checkJob, blenderConfig } from "./job.js"; import { isScenePartsFile, readScenePartsIndex } from "./heavy.js"; import { detectEngines } from "./engines.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER = join(ROOT, "blender", "cycles_render.py"), POLYHAVEN = join(ROOT, "blender", "polyhaven.py");
export const jobs = new Map(); // id -> {id, status, job, dir, total, done, outputs, log, error, started, finished}

/**
 * The job's scene, in the job folder. A scene-parts index (a heavy model, src/heavy.js) is written with each part's
 * absolute path and the parts stay where they are (local) or are downloaded next to it (URL), never joined into one file.
 */
async function fetchScene(src, dir) {
  const q = join(dir, "scene.json");
  if (/^https?:\/\//.test(src)) {
    const get = async (u, f) => { const r = await fetch(u); if (!r.ok) throw new Error(`scene download failed: ${r.status} ${u}`); writeFileSync(f, Buffer.from(await r.arrayBuffer())); };
    await get(src, q); if (!isScenePartsFile(q)) return q;
    const idx = JSON.parse(readFileSync(q, "utf8")); mkdirSync(join(dir, "scene-parts"), { recursive: true });
    for (const [i, p] of idx.parts.entries()) { const f = join(dir, "scene-parts", `part-${String(i + 1).padStart(3, "0")}.json`); await get(new URL(p.file, src).href, f); p.path = f; }
    writeFileSync(q, JSON.stringify(idx)); return q;
  }
  const p = resolve(src); if (!existsSync(p)) throw Object.assign(new Error(`scene not found: ${src}`), { code: "bad_arg" });
  if (isScenePartsFile(p)) { const idx = readScenePartsIndex(p); for (const part of idx.parts) if (!existsSync(part.path)) throw Object.assign(new Error(`scene part not found: ${part.path}`), { code: "bad_arg" });
    writeFileSync(q, JSON.stringify(idx)); return q; }
  copyFileSync(p, q); return q;
}
const tail = (s, n = 4000) => (s.length > n ? s.slice(-n) : s);

/** Start a job; returns its record immediately. Progress is read from the frames on disk. */
export function startJob(rawJob, { outRoot = join(ROOT, "renders"), assets = process.env.BIMJA_RENDER_ASSETS || join(ROOT, "assets"), python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"), blender = process.env.BLENDER || null } = {}) {
  outRoot = resolve(outRoot); assets = resolve(assets); // the worker runs inside the job folder, so every path it gets is absolute
  if (!blender && !process.env.PYTHON) { const b = detectEngines({ python }).find((e) => e.id === "blender-local"); if (b?.via?.blender && !b.via.bpy) blender = b.via.blender; } // Blender app, no bpy module
  const job = checkJob(structuredClone(rawJob)); const id = `${new Date().toISOString().slice(0, 10)}-${(job.name || "job").replace(/[^\w-]+/g, "-").slice(0, 40)}-${randomBytes(3).toString("hex")}`;
  const dir = join(outRoot, id); mkdirSync(join(dir, "frames"), { recursive: true });
  const rec = { id, status: "starting", job, dir, total: 0, done: 0, outputs: [], log: "", error: null, started: Date.now(), finished: null };
  jobs.set(id, rec);
  (async () => {
    try {
      const sceneFile = await fetchScene(job.scene, dir);
      const sky = job.look.sky || {};
      if (sky.polyhaven && !sky.hdri) { mkdirSync(assets, { recursive: true }); const r = spawnSync(python, [POLYHAVEN, "hdri", sky.res || "2k", sky.polyhaven], { cwd: assets, encoding: "utf8" });
        if (r.status !== 0) throw new Error(`HDRI download failed: ${tail(r.stderr || "", 400)}`); job.look.sky.hdri = join(assets, sky.polyhaven, `${sky.polyhaven}_${sky.res || "2k"}.hdr`); }
      const cfg = blenderConfig(job, { sceneFile, outDir: join(dir, "frames"), assetsDir: assets }); rec.total = cfg.views.length;
      const cf = join(dir, "config.json"); writeFileSync(cf, JSON.stringify(cfg, null, 1)); writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 1));
      rec.status = "rendering";
      const [cmd, args] = blender ? [blender, ["-b", "-P", WORKER, "--", cf]] : [python, [WORKER, cf]];
      const code = await new Promise((ok) => { const p = spawn(cmd, args, { cwd: dir }); rec.pid = p.pid; rec.child = p;
        const on = (d) => { const s = d.toString(); rec.log = tail(rec.log + s); rec.done += (s.match(/^rendered /gm) || []).length; };
        p.stdout.on("data", on); p.stderr.on("data", on); p.on("close", ok); p.on("error", (e) => { rec.log += `\n${e.message}`; ok(-1); }); });
      delete rec.child;
      if (rec.status === "cancelled") return;
      if (code !== 0) throw new Error(`Blender exited with ${code}; see log`);
      const frames = join(dir, "frames"); const pngs = readdirSync(frames).filter((f) => f.endsWith(".png")).sort();
      if (job.output.kind === "video") {
        rec.status = "encoding";
        for (const shot of [...new Set(cfg.views.map((v) => v.shot))]) {
          const own = pngs.filter((f) => f.startsWith(`${shot}_`)); if (own.length < 2) continue;
          const mp4 = join(dir, `${shot}.mp4`);
          const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(job.output.fps), "-i", join(frames, `${shot}_%04d.png`), "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4], { encoding: "utf8" });
          if (r.status !== 0) throw new Error(`ffmpeg failed: ${tail(r.stderr || "", 400)}`); rec.outputs.push({ kind: "video", shot, file: mp4, bytes: statSync(mp4).size });
        }
      } else for (const f of pngs) rec.outputs.push({ kind: job.output.kind === "panorama" ? "panorama" : "still", shot: basename(f, ".png"), file: join(frames, f), bytes: statSync(join(frames, f)).size });
      rec.status = "done";
    } catch (e) { rec.status = "failed"; rec.error = e.message; }
    finally { rec.finished = Date.now(); writeFileSync(join(dir, "status.json"), JSON.stringify(publicJob(rec), null, 1)); }
  })();
  return rec;
}
export function cancelJob(id) { const r = jobs.get(id); if (!r) return null; if (r.child) { r.status = "cancelled"; r.child.kill(); } return publicJob(r); }
export const publicJob = (r) => ({ id: r.id, status: r.status, name: r.job.name || null, output: r.job.output.kind, total: r.total, done: r.done, outputs: r.outputs.map((o) => ({ ...o, name: basename(o.file), rel: relative(r.dir, o.file).split("\\").join("/") })), error: r.error, started: r.started, finished: r.finished, dir: r.dir, log_tail: r.log.slice(-1200) });
export const waitJob = (id, ms = 500) => new Promise((ok) => { const t = setInterval(() => { const r = jobs.get(id); if (!r || ["done", "failed", "cancelled"].includes(r.status)) { clearInterval(t); ok(r && publicJob(r)); } }, ms); });

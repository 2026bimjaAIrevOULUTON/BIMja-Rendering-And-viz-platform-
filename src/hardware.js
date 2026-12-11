// What this PC can do for Blender: CPU, memory, load and GPUs. The studio and the MCP server use it with the routing rule
// in studio/lib/device.js to decide whether a render runs here or in the cloud. Detection only reads; nothing is installed.
import os from "node:os"; import { spawnSync } from "node:child_process";

const run = (cmd, args) => { try { const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 8000, windowsHide: true }); return r.status === 0 ? (r.stdout || "").trim() : null; } catch { return null; } };
let gpuCache = null;

/** GPUs by name, with memory where the system says. NVIDIA through nvidia-smi on every OS, then the OS's own list. */
export function detectGpus() {
  if (gpuCache) return gpuCache;
  const gpus = [];
  const nv = run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  if (nv) for (const l of nv.split(/\r?\n/).filter(Boolean)) { const [name, mem] = l.split(",").map((s) => s.trim()); gpus.push({ name, vendor: "NVIDIA", memoryMB: +mem || null }); }
  if (process.platform === "darwin") {
    const sp = run("system_profiler", ["SPDisplaysDataType", "-json"]);
    try { for (const g of JSON.parse(sp || "{}").SPDisplaysDataType || []) if (!gpus.some((x) => x.name === g.sppci_model)) gpus.push({ name: g.sppci_model || g._name, vendor: g.spdisplays_vendor || (/Apple/.test(g.sppci_model) ? "Apple" : null), cores: +g.sppci_cores || null }); } catch {}
  } else if (process.platform === "win32") {
    const ps = run("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json"]);
    try { for (const g of [].concat(JSON.parse(ps || "[]"))) if (g?.Name && !gpus.some((x) => x.name === g.Name)) gpus.push({ name: g.Name, vendor: null, memoryMB: g.AdapterRAM ? Math.round(g.AdapterRAM / 2 ** 20) : null }); } catch {}
  } else {
    const ls = run("lspci", []);
    if (ls) for (const l of ls.split("\n").filter((x) => /VGA|3D controller|Display controller/.test(x))) { const name = l.replace(/^.*?(VGA compatible controller|3D controller|Display controller):\s*/, ""); if (!gpus.some((x) => name.includes(x.name))) gpus.push({ name, vendor: null }); }
  }
  return (gpuCache = gpus);
}

/** CPU, memory, load and GPUs of this PC. `busy` is the number of Blender jobs running now. */
export function detectHardware({ busy = 0 } = {}) {
  const cpus = os.cpus();
  return {
    platform: process.platform, arch: os.arch(),
    cpu: cpus[0]?.model?.trim() || null, cores: os.availableParallelism ? os.availableParallelism() : cpus.length,
    memoryGB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10, freeMemoryGB: Math.round((os.freemem() / 2 ** 30) * 10) / 10,
    load: process.platform === "win32" ? null : Math.round(os.loadavg()[0] * 100) / 100,
    gpus: detectGpus(),
    cyclesDevice: "CPU", // blender/cycles_render.py renders on the CPU, so the time estimate counts CPU cores only
    busy,
  };
}

#!/usr/bin/env node
// bimja-render: serve | mcp | engines | render <job.json> | estimate <job.json> | shots <scene.json> | cloud <job.json>
import { readFileSync, writeFileSync } from "node:fs";
const [cmd, arg, ...rest] = process.argv.slice(2); const opt = (k, d) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : d; };
const json = (p) => JSON.parse(readFileSync(p, "utf8")); const out = (o) => console.log(JSON.stringify(o, null, 1));
const help = `bimja-render — BIMja Render & Viz platform
  serve [--port 7788]        web studio + render API on this PC (prints the link with its token)
  mcp                        MCP server on stdio for Claude / Codex / Cursor
  engines                    what can render here (Blender, FFmpeg, ZBrush, FreeCAD, cloud)
  shots <scene.json>         suggested shots for a scene
  estimate <job.json>        frames and CPU time
  render <job.json> [--out renders]   render with Blender on this PC and wait
  cloud <job.json> [--repo owner/repo]   render with Blender on a GitHub-hosted runner`;
if (!cmd || cmd === "help" || cmd === "--help") { console.log(help); process.exit(0); }
if (cmd === "serve") { const { createAgent } = await import("../src/agent.js"); const a = createAgent({ port: +(opt("--port", arg === "--port" ? rest[0] : 7788)) }); const link = await a.listen();
  console.log(`BIMja Render studio: ${link}\n(the token in the link protects the API; it changes every start unless BIMJA_RENDER_TOKEN is set)`); }
else if (cmd === "mcp") { const { serveMcp } = await import("../src/mcp.js"); serveMcp(); }
else if (cmd === "engines") { const { detectEngines } = await import("../src/engines.js"); out(detectEngines()); }
else if (cmd === "shots") { const { sceneBBox } = await import("../src/mcp.js"); const { autoShots } = await import("../studio/lib/shots.js"); const b = sceneBBox(arg); out({ ...b, shots: autoShots(b.bbox) }); }
else if (cmd === "estimate") { const { estimate } = await import("../src/job.js"); out(estimate(json(arg))); }
else if (cmd === "render") { const { startJob, waitJob } = await import("../src/blender.js"); const r = startJob(json(arg), { outRoot: opt("--out", "renders") });
  console.error(`job ${r.id} -> ${r.dir}`); const t = setInterval(() => process.stderr.write(`\r${r.status} ${r.done}/${r.total}   `), 2000); const f = await waitJob(r.id); clearInterval(t); console.error(""); out(f); process.exit(f.status === "done" ? 0 : 1); }
else if (cmd === "cloud") { const { cloudStart } = await import("../src/cloud.js"); out(cloudStart(json(arg), { repo: opt("--repo") })); }
else { console.error(help); process.exit(2); }

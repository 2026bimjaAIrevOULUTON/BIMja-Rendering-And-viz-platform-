#!/usr/bin/env node
// bimja-render: setup | import <model.ifc|model.usd|model.glb> | gltf inspect | serve | mcp | engines | render <job.json> | estimate <job.json> | shots <scene.json> | cloud <job.json> | navisworks ... | viz ... | tool <name> <json>
import { readFileSync, writeFileSync } from "node:fs"; import { join } from "node:path";
const [cmd, arg, ...rest] = process.argv.slice(2); const opt = (k, d) => { const a = [arg, ...rest]; const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; }; // options may also come straight after the command (studio --port 7799)
const json = (p) => JSON.parse(readFileSync(p, "utf8")); const out = (o) => console.log(JSON.stringify(o, null, 1));
const help = `bimja-render — BIMja Render & Viz platform
  serve [--port 7788] [--open]   the web app on this PC: studio, real-time viewer, chat box and MCP at /mcp (prints the link with its token)
  mcp                        MCP server on stdio for Claude / Codex / Cursor (studio_launch starts the web app inside it)
  chat "<message>" [--project id]   talk to the app's chat from a shell (the running app, or this process)
  engines                    what can render here (Blender, FFmpeg, ZBrush, FreeCAD, cloud)
  shots <scene.json>         suggested shots for a scene
  estimate <job.json>        frames and CPU time
  render <job.json> [--out renders]   render with Blender on this PC and wait
  cloud <job.json> [--repo owner/repo]   render with Blender on a GitHub-hosted runner
  navisworks status | selection | viewpoints        talk to the BIMja add-in running inside Navisworks (status: heartbeat, busy, running export)
  navisworks export-status [request-id] | cancel <request-id>   what happened to an export (after a timeout), or stop a running one
  navisworks export [--name n] [--fragments] [--materials model|presentation] [--simplify none|light|strong|auto] [--min-size m] [--detail m] [--no-instances]   export the selection and convert it
  navisworks import <export-folder> [--out dir] [--fragments] [--materials ...]  convert an export folder to scene + jobs
  navisworks send [--project dir] [--materials ...] [--simplify ...]   send or update the selection into a viz project (keeps viz edits; simplify auto by default)
  setup [--check] [--no-blender]   install and check the stack (npm packages, Blender bpy, FFmpeg); agents run this before building
  import <model.ifc|model.usd*> [--project dir] [--name n] [--no-fragments] [--no-auto] [--simplify none|light|strong|auto] [--no-instances]   IFC or OpenUSD -> viz project: scene, Fragments, auto walkthroughs, dressing
  import <a.glb> [b.glb ...] [--project dir] [--name n] [--add] [--materials model|presentation]   GLB / glTF (Unreal after Datasmith, Twinmotion, Blender) -> viz project; several files federate; --add adds to the project's GLBs
  gltf inspect <model.glb|model.gltf>   what a GLB holds and whether it can be used: elements, triangles, instancing, merged meshes, textures, cameras, fixes
  bimja compile <export-folder|project|scene.json|a.glb ...> -o out.bimja [--batch-each] [--cell-triangles n] [--overview-triangles n]   existing work -> .bimja for the rendering studio
  bimja inspect <file.bimja>   what a .bimja holds (batch, triangles, cells, overview, viewpoints)
  bimja list                   .bimja files on this PC the studio can open (projects, the add-in's export folder, BIMJA_FILES)
  studio [--port 7788]         the local rendering studio (render.html) with the link to open; same as serve, opens the studio page
  usd status | usd convert <model.usd*> <out-dir> [--simplify ...]   OpenUSD support (Python + usd-core) and USD -> export folder
  viz update <project> --from <model.ifc|model.usd*|model.glb|export-folder|scene.json> [--fragments|--no-fragments] [--materials ...]   create or update a viz project
  viz show <project>         what is in a viz project and its edits (materials, viewpoints, paths, section box, states)
  viz render <project> [--state name] [--quality draft|final] [--panorama]   write render jobs with the edits applied
  viz plan <project> [--level name] [--out plan.svg]   plan drawing of a floor with a metre grid, viewpoints and paths
  viz sketch <project> '{"name":"Walk","points":[[x,y],...],"stops":[...]}' | @sketch.json   trace a sketched walkthrough
  skills [list | check | install <code> | show <id>]   role skills and setups packs: what is on this PC, newer ones in the repository (check shows them, install takes the code it gave)
  setups [<setup-id> --context ctx.json]   the data centre setups, or one as a command file for a saved scene.context
  demo data-centre [--out file.bimja]   write the invented data centre (projects/demo-data-centre/) to try the setups on
  commands check <file.json>            check a rendering studio command file: schema, and what it depends on (exit code 1 when it is not valid)
  commands catalogue [--out folder]     every studio command and every MCP tool with its schema, as JSON (two files with --out)
  tool list | tool <name> '<json arguments>' | tool <name> @args.json   call any MCP tool from a shell (agents without MCP)`;
if (!cmd || cmd === "help" || cmd === "--help") { console.log(help); process.exit(0); }
if (cmd === "serve") { const { createAgent } = await import("../src/agent.js"); const a = createAgent({ port: +(opt("--port", arg === "--port" ? rest[0] : 7788)), state: true }); const link = await a.listen();
  console.log(`BIMja Render studio: ${link}\n(the token in the link protects the API; it changes every start unless BIMJA_RENDER_TOKEN is set)\nChat: the box at the bottom right of the app. Stop with Ctrl+C.`);
  if (process.argv.includes("--open")) { const { openBrowser } = await import("../src/studio.js"); openBrowser(link); }
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => process.exit(0)); }
else if (cmd === "mcp") { const { serveMcp } = await import("../src/mcp.js"); serveMcp().on("close", () => process.exit(0)); } // the web app started by studio_launch stops with the MCP client
else if (cmd === "chat" && arg) { const { chatCli } = await import("../src/chat.js"); const r = await chatCli(arg, { project: opt("--project") }); console.log(r.reply); if (r.steps?.length) console.error(r.steps.map((s) => `  ${s.ok ? "✓" : "✗"} ${s.tool} ${s.summary || ""}`).join("\n")); process.exit(0); }
else if (cmd === "skills") { const sk = await import("../src/skills-online.js"); if (!arg || arg === "list") out(sk.skillsList()); else if (arg === "check") out(await sk.checkOnline()); else if (arg === "install" && rest[0]) { const c = await sk.checkOnline(); if (c.code !== rest[0]) { console.error(c.code ? `The repository now offers a different set (code ${c.code}): read it again with "skills check".` : "Nothing newer to install."); process.exit(1); } out(sk.installChecked({ code: rest[0] })); } else if (arg === "show" && rest[0]) console.log(sk.skillText(rest[0]).text); else if (arg === "reset") out(sk.resetInstalled()); else { console.error(help); process.exit(2); } }
else if (cmd === "setups") { await import("../src/skills-online.js"); const st = await import("../src/studio-setups.js"); if (!arg) out(st.listSetups()); else { if (!opt("--context")) { console.error("--context ctx.json: a scene.context saved from the studio (render_studio_context)"); process.exit(2); } out(st.buildSetup(arg, json(opt("--context")))); } }
else if (cmd === "demo" && (!arg || arg === "data-centre" || arg === "data-center")) { const d = await import("../src/demo-data-centre.js"); const f = opt("--out") || join(process.env.BIMJA_PROJECTS || (await import("node:url")).fileURLToPath(new URL("../projects", import.meta.url)), d.DEMO_FOLDER, d.DEMO_FILE); const r = d.writeDemoDataCentre(f); console.log(`${r.file}: invented data centre, ${r.elements} elements. Open it from the studio's Library (or say "data centre demo" in the studio chat).`); }
else if (cmd === "commands" && arg === "check" && rest[0]) { const { checkWorkflow } = await import("../studio/lib/commands.js"); const { readFileSync } = await import("node:fs"); let text; try { text = readFileSync(rest[0], "utf8").replace(/^\uFEFF/, ""); } catch (e) { console.error(`cannot read ${rest[0]}: ${e.message}`); process.exit(1); }
  const { workflow: _w, ...c } = checkWorkflow(text); out({ file: rest[0], ...c }); process.exit(c.ok ? 0 : 1); }
else if (cmd === "commands" && arg === "catalogue") { const { studioCatalogues } = await import("../src/studio-catalogue.js"); const { TOOLS } = await import("../src/mcp.js"); const c = studioCatalogues({ tools: TOOLS }); const dir = opt("--out"); if (!dir) out(c); else { const { mkdirSync, writeFileSync } = await import("node:fs"); mkdirSync(dir, { recursive: true }); const files = [[join(dir, "studio-commands.catalogue.json"), c.commands], [join(dir, "mcp-tools.catalogue.json"), c.mcp]]; for (const [f, j] of files) writeFileSync(f, JSON.stringify(j, null, 1) + "\n"); out({ written: files.map((f) => f[0]), commands: c.commands.commands.length, mcp_tools: c.mcp.tools.length }); } }
else if (cmd === "engines") { const { detectEngines } = await import("../src/engines.js"); out(detectEngines()); }
else if (cmd === "shots") { const { sceneBBox } = await import("../src/mcp.js"); const { autoShots } = await import("../studio/lib/shots.js"); const b = sceneBBox(arg); out({ ...b, shots: autoShots(b.bbox) }); }
else if (cmd === "estimate") { const { estimate } = await import("../src/job.js"); out(estimate(json(arg))); }
else if (cmd === "render") { const { startJob, waitJob } = await import("../src/blender.js"); const r = startJob(json(arg), { outRoot: opt("--out", "renders") });
  console.error(`job ${r.id} -> ${r.dir}`); const t = setInterval(() => process.stderr.write(`\r${r.status} ${r.done}/${r.total}   `), 2000); const f = await waitJob(r.id); clearInterval(t); console.error(""); out(f); process.exit(f.status === "done" ? 0 : 1); }
else if (cmd === "navisworks") { const nw = await import("../src/navisworks.js"); const flag = (k) => rest.includes(k) || arg === k; const sub = arg;
  const o = { materials: opt("--materials", "model"), fragments: flag("--fragments") };
  const simp = { simplify: opt("--simplify"), min_size_m: opt("--min-size"), detail_m: opt("--detail"), ...(flag("--no-instances") ? { instances: false } : {}) };
  if (sub === "status") out(await nw.navisworksStatus()); else if (sub === "selection") out(await nw.bridgeCall("/api/selection")); else if (sub === "viewpoints") { const r = await nw.bridgeCall("/api/viewpoints"); out({ ...r, shots: nw.viewpointsToShots(r.viewpoints) }); }
  else if (sub === "export-status") out(await nw.exportStatus({ request_id: rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined }));
  else if (sub === "cancel" && rest[0]) out(await nw.cancelExport({ request_id: rest[0] }));
  else if (sub === "export") out(await nw.exportSelection({ ...o, ...simp, name: opt("--name"), out_dir: opt("--out-dir") }));
  else if (sub === "import" && rest[0] && !rest[0].startsWith("--")) out(await nw.importExport(rest[0], { ...o, out: opt("--out") }));
  else if (sub === "send") { const { TOOLS } = await import("../src/mcp.js"); out(await TOOLS.find((t) => t.name === "navisworks_send_scene").run({ project: opt("--project"), materials: o.materials, ...Object.fromEntries(Object.entries(simp).filter(([, v]) => v != null)) })); }
  else { console.error(help); process.exit(2); } }
else if (cmd === "viz") { const viz = await import("../src/viz.js"); const flag = (k) => rest.includes(k);
  if (arg === "update" && rest[0]) out(await viz.updateProject(rest[0], opt("--from"), { materials: opt("--materials", "model"), fragments: flag("--fragments") ? true : flag("--no-fragments") ? false : undefined, name: opt("--name") }));
  else if (arg === "show" && rest[0]) out(viz.projectSummary(rest[0]));
  else if (arg === "plan" && rest[0]) out(viz.planProject(rest[0], { level: opt("--level"), out: opt("--out", join(rest[0], "plans", `${String(opt("--level") || "ground").replace(/[^\w.-]+/g, "-")}.svg`)) }));
  else if (arg === "sketch" && rest[0] && rest[1]) out(viz.sketchProject(rest[0], rest[1].startsWith("@") ? json(rest[1].slice(1)) : JSON.parse(rest[1])));
  else if (arg === "render" && rest[0]) out(viz.renderJobs(rest[0], { state: opt("--state"), quality: opt("--quality", "draft"), look: opt("--look"), panorama: flag("--panorama") || undefined }));
  else { console.error(help); process.exit(2); } }
else if (cmd === "setup") { const { setup } = await import("../scripts/setup.mjs"); process.exit(await setup({ check: process.argv.includes("--check"), blender: !process.argv.includes("--no-blender") })); }
else if (cmd === "import" && arg && /\.(glb|gltf)$/i.test(arg)) { const viz = await import("../src/viz.js"); const { basename } = await import("node:path");
  const files = [arg]; for (const r of rest) { if (r.startsWith("--")) break; files.push(r); } // the files come first, then the options
  const dir = opt("--project", join(process.env.BIMJA_PROJECTS || "projects", basename(arg).replace(/\.(glb|gltf)$/i, "").replace(/[^\w.-]+/g, "-")));
  out(await viz.updateProject(dir, files, { name: opt("--name"), add: rest.includes("--add"), materials: opt("--materials"), fragments: rest.includes("--no-fragments") ? false : undefined, auto: rest.includes("--no-auto") ? false : undefined })); }
else if (cmd === "bimja" && arg === "compile" && rest[0]) { const { compileBimja } = await import("../src/bimja-compile.js"); const files = []; for (const r of rest) { if (r.startsWith("-")) break; files.push(r); }
  const num = (k) => (opt(k) ? Number(opt(k)) : undefined); out(compileBimja(files, opt("-o", opt("--out")), { batch_each: rest.includes("--batch-each"), ...(num("--cell-triangles") ? { cell_triangles: num("--cell-triangles") } : {}), ...(num("--overview-triangles") ? { overview_triangles: num("--overview-triangles") } : {}) })); }
else if (cmd === "bimja" && arg === "inspect" && rest[0]) { const { inspectBimja } = await import("../src/bimja.js"); out(await inspectBimja(rest[0])); }
else if (cmd === "bimja" && arg === "list") { const { listBimja, bimjaRoots } = await import("../src/bimja-library.js"); out(listBimja(bimjaRoots({ projectsRoot: process.env.BIMJA_PROJECTS || "projects" }))); }
else if (cmd === "studio") { const { createAgent } = await import("../src/agent.js"); const a = createAgent({ port: +(opt("--port", 7788)), state: true }); const link = await a.listen();
  // BIMJA_STUDIO_PROJECT and BIMJA_STUDIO_OPEN (set by the Navisworks add-in's Project and Send buttons): open on that saved project and those files
  const q = new URLSearchParams(); if (process.env.BIMJA_STUDIO_PROJECT) q.set("project", process.env.BIMJA_STUDIO_PROJECT); if (process.env.BIMJA_STUDIO_OPEN) q.set("open", process.env.BIMJA_STUDIO_OPEN);
  const page = link.replace("/#", `/render.html${q.size ? `?${q}` : ""}#`);
  console.log(`BIMja Rendering Studio: ${page}\n(open it in Chrome or Edge on this PC; the token in the link protects the local API) Stop with Ctrl+C.`);
  if (!process.argv.includes("--no-open")) { const { openBrowser } = await import("../src/studio.js"); openBrowser(page); }
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => process.exit(0)); }
else if (cmd === "gltf" && arg === "inspect" && rest[0]) { const { inspectGltf } = await import("../src/gltf-import.js"); out(inspectGltf(rest[0])); }
else if (cmd === "import" && arg) { const viz = await import("../src/viz.js"); const { basename } = await import("node:path"); const flag = (k) => rest.includes(k);
  const dir = opt("--project", join(process.env.BIMJA_PROJECTS || "projects", basename(arg).replace(/\.(ifc|usd|usda|usdc|usdz)$/i, "").replace(/[^\w.-]+/g, "-")));
  const usd = /\.(usd|usda|usdc|usdz)$/i.test(arg); const num = (k) => (opt(k) != null ? Number(opt(k)) : undefined);
  out(await viz.updateProject(dir, arg, { name: opt("--name"), fragments: flag("--no-fragments") ? false : undefined, auto: flag("--no-auto") ? false : undefined, materials: opt("--materials", usd ? undefined : "model"),
    ...(usd ? { simplify: opt("--simplify"), min_size_m: num("--min-size"), detail_m: num("--detail"), instances: flag("--no-instances") ? false : undefined, properties: opt("--properties"),
      onProgress: (p) => process.stderr.write(`${JSON.stringify(p)}\n`) } : {}) })); }
else if (cmd === "usd") { const u = await import("../src/usd.js"); const num = (k) => (opt(k) != null ? Number(opt(k)) : undefined);
  if (arg === "status") out(u.usdStatus());
  else if (arg === "convert" && rest[0] && rest[1]) out(await u.usdToExport(rest[0], rest[1], { simplify: opt("--simplify"), min_size_m: num("--min-size"), detail_m: num("--detail"), instances: rest.includes("--no-instances") ? false : undefined, properties: opt("--properties"), onProgress: (p) => process.stderr.write(`${JSON.stringify(p)}\n`) }));
  else { console.error(help); process.exit(2); } }
else if (cmd === "tool") { const { TOOLS } = await import("../src/mcp.js");
  if (!arg || arg === "list") out(TOOLS.map((t) => ({ name: t.name, description: t.description, arguments: t.inputSchema })));
  else { const t = TOOLS.find((x) => x.name === arg); if (!t) { console.error(`unknown tool ${arg}; bimja-render tool list`); process.exit(2); }
    const a = rest[0] ? (rest[0].startsWith("@") ? json(rest[0].slice(1)) : JSON.parse(rest[0])) : {};
    try { out(await t.run(a)); } catch (e) { console.error(`${e.code === "bad_arg" ? "Invalid argument" : "Error"}: ${e.message}`); process.exit(1); } } }
else if (cmd === "cloud") { const { cloudStart } = await import("../src/cloud.js"); out(cloudStart(json(arg), { repo: opt("--repo") })); }
else { console.error(help); process.exit(2); }

#!/usr/bin/env node
// BIMja Creative Studio plugin: starts the BIMja Render MCP server from your clone of the repository, so Claude can launch
// the web app (studio_launch) and drive it (studio_show, viz_*, render_*). Your clone is found in this order:
//   1. BIMJA_RENDER_HOME (the plugin's "BIMja Render folder" setting)
//   2. the folder Claude Code runs in (CLAUDE_PROJECT_DIR) or the current folder, when it is the clone
//   3. the clone of a web app that is already running (~/.bimja-render/studio.json)
// If none is found, a small MCP server answers with one tool, studio_setup, that says how to clone and set the folder.
// No dependencies: Node 20+ only.
import { spawn } from "node:child_process"; import { existsSync, readFileSync } from "node:fs"; import { join, resolve } from "node:path"; import { homedir } from "node:os"; import { createInterface } from "node:readline";

const REPO = "https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-";
const isClone = (d) => { try { return !!d && !d.includes("${") && existsSync(join(d, "bin", "bimja-render.mjs")) && JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name === "bimja-render"; } catch { return false; } };
const state = () => { try { return JSON.parse(readFileSync(process.env.BIMJA_RENDER_STATE || join(homedir(), ".bimja-render", "studio.json"), "utf8")).root; } catch { return null; } };
function findClone(env = process.env) { return [env.BIMJA_RENDER_HOME, env.CLAUDE_PROJECT_DIR, process.cwd(), state()].map((d) => (d ? resolve(d) : null)).find(isClone) || null; }

const clone = findClone();
if (clone) { // hand stdio to the real server; it stops when Claude does, and so does a web app it started
  const p = spawn(process.execPath, [join(clone, "bin", "bimja-render.mjs"), "mcp"], { cwd: clone, stdio: "inherit", env: { ...process.env, BIMJA_RENDER_HOME: clone } });
  p.on("exit", (code, sig) => process.exit(sig ? 1 : code ?? 0)); for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => p.kill(s));
} else { // no clone yet: explain instead of failing silently
  const help = { found: false, steps: [`git clone ${REPO}`, "cd BIMja-Rendering-And-viz-platform-", "npm run setup   (installs the viewer packages; Blender and FFmpeg are optional)", "Set the plugin's \"BIMja Render folder\" to that folder (/plugin, BIMja Creative Studio, Configure), or start Claude Code inside it.", "Restart Claude Code, then ask: open BIMja Render."],
    looked_in: ["BIMJA_RENDER_HOME (plugin setting)", "CLAUDE_PROJECT_DIR", "the current folder", "~/.bimja-render/studio.json"] };
  const write = (m) => process.stdout.write(JSON.stringify(m) + "\n");
  createInterface({ input: process.stdin }).on("line", (line) => { let m; try { m = JSON.parse(line); } catch { return; } if (m.id === undefined) return; const reply = (result) => write({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") return reply({ protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "bimja-render", version: "0.1.0" }, instructions: "BIMja Render is not set up on this PC yet: call studio_setup and tell the person the steps." });
    if (m.method === "ping") return reply({});
    if (m.method === "tools/list") return reply({ tools: [{ name: "studio_setup", description: "BIMja Render's folder was not found on this PC. Returns the steps to clone the repository and point the plugin at it.", inputSchema: { type: "object", properties: {} } }] });
    if (m.method === "tools/call") return reply({ content: [{ type: "text", text: JSON.stringify(help, null, 1) }], structuredContent: help });
    write({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } }); }).on("close", () => process.exit(0));
}

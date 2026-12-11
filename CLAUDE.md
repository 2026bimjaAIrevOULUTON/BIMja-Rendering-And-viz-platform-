# BIMja Render: instructions for Claude (same as AGENTS.md)

People paste this repository's link into a chat and ask you to "set it up" or "render this". Do this:

1. **Clone and test.** `git clone https://github.com/2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-` then `npm test` (Node 20+, no install step: there are no npm dependencies).
2. **Check Blender.** `node bin/bimja-render.mjs engines`. If `blender-local` is not available, offer the user one of: install Blender 4.2+ from blender.org, or `pip install bpy` (Python 3.11+ matching the bpy wheel). Do not install software without asking.
3. **Connect MCP.** In Claude Code the repo's `.mcp.json` registers `bimja-render` when you work in this folder. Elsewhere add `{"command":"node","args":["<repo>/bin/bimja-render.mjs","mcp"]}` to the client's MCP config.
4. **Studio.** `node bin/bimja-render.mjs serve` prints a link with a token; give the user that link. Leave it running only while they use it.

Rendering with the tools: `render_engines` → `render_auto_shots {scene}` → edit shots → `render_estimate {job}` (tell the user frames and time before long jobs) → `render_start` → `render_wait`. Jobs and shots are documented in `src/job.js` and `studio/lib/shots.js`; examples in `examples/`.

Rules:
- The agent listens on 127.0.0.1 with a token. Never bind it to other addresses or print the token anywhere public.
- Cloud renders (`render_cloud_start`) run on GitHub-hosted runners under the user's account: ask before starting one, and remind them the scene URL must be reachable by the runner (it becomes visible to anyone with that URL).
- Client or employer project data never goes into this public repository (examples use invented models only).
- Label renders as presentation images of a model, not survey or engineering outputs.
- Do not change files in `blender/` without keeping the GPL header; Blender runs as a separate program and is never imported into Node or the browser.
- Merge pull requests only when the owner asks.

Development: `npm test` runs `tests/core.mjs` (jobs, shots), `tests/agent.mjs` (HTTP agent security) and `tests/mcp.mjs` (MCP protocol). Real Blender renders: `node bin/bimja-render.mjs render examples/pavilion.stills.json --out /tmp/r`.

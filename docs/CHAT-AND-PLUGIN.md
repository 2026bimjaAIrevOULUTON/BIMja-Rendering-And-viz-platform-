# Chat, live commands and the BIMja Creative Studio plugin

BIMja Render runs as a web app on the person's own PC: `npm start` (or `bimja-render serve`) serves the studio, the
real-time viewer and a small API on `127.0.0.1` behind a token. This page covers the three ways to drive it in words.

```
 browser tab (studio / fragments.html)            agent on this PC (src/agent.js)                MCP clients
 ┌──────────────────────────┐   POST /api/chat    ┌───────────────────────────────┐   stdio      Claude Code + plugin
 │ chat box (chat-panel.js) │ ──────────────────► │ src/chat.js: model or commands│ ◄────────── Codex, Cursor, ...
 │                          │ ◄── /api/events ─── │ tools of src/mcp.js           │   POST /mcp
 │ viewer follows commands  │     (SSE "show")    │ studio_show → every open tab  │ ◄────────── HTTP MCP clients
 └──────────────────────────┘                     └───────────────────────────────┘
```

## The chat box

`studio/lib/chat-panel.js` adds a **Chat** button to the studio and the real-time viewer. Messages go to
`POST /api/chat` with the conversation and the id of the project open in the tab. `src/chat.js` answers with one of
two engines, chosen by itself (`GET /api/chat/status` says which, and the panel shows it):

| Engine | When | Cost |
|---|---|---|
| Language model with tool calls | A model answers at `BIMJA_CHAT_URL` (default Ollama, `http://127.0.0.1:11434/v1`). The model is `BIMJA_CHAT_MODEL`, or the first installed of gpt-oss, qwen3, qwen2.5, llama3.x, mistral | Free on this PC with Ollama or LM Studio. A hosted endpoint bills you for tokens with your `BIMJA_CHAT_KEY` |
| Built-in commands | No model found, or `BIMJA_CHAT=commands` | Free, no setup |

Built-in commands: `sample` (makes and opens an invented pavilion), `projects`, `open <project>`, `go to <viewpoint>`, `play <walkthrough>`, `sun 9am` (5 to 20 h),
`walk mode` / `fly mode` / `orbit mode`, `make <walls | IfcSlab | name> <preset>`, `hide <...>`, `unhide <...>`,
`render` (stills; also `render video`, `render all`, `render final`, `render 360`, or names of viewpoints and walkthroughs), then
`start render`, `status`, `engines`, `help`. `render` only prepares the jobs and shows the frames and estimated time;
nothing starts until `start render`.

With a model, the chat gets the viz, render and studio tools (and the Navisworks tools when the message mentions
Navisworks). It never gets `render_cloud_start` or tools that block for minutes (`render_wait`). The system prompt asks
it to show the estimate and ask before `render_start`, and Navisworks writes keep their two-call confirmation. The API
key, if any, stays in the agent process and is never sent to the browser. Recommended local models: `gpt-oss:20b`
(16 GB RAM or more) or `qwen3:8b`. Small models may pick the wrong tool more often; the steps under each answer show
what ran.

From a shell: `bimja-render chat "open pavilion" [--project id]` (or `npm run chat -- "..."`) talks to the running app,
so its tabs follow, or runs in-process when no app is running.

## Live commands (`studio_show`)

Every open tab listens on `GET /api/events?token=…` (server-sent events). A `show` command can carry `project` (open it
in the real-time viewer), `viewpoint`, `path` (play a walkthrough), `sun_hour`, `mode` (orbit, fly, walk), `reload`
(re-read `viz.json` after edits) and `message`. Names are checked against the project before anything is sent. Sources:

- the chat (its `studio_show` tool or the built-in commands),
- the MCP tool `studio_show`, in-process when the MCP server started the app, else `POST /api/studio/command`.

The studio page hands projects over to the real-time viewer (`fragments.html?project=…`), where the chat continues.

## MCP

The same tools are served three ways:

1. **stdio:** `node bin/bimja-render.mjs mcp` (the repository's `.mcp.json` does this in Claude Code).
2. **HTTP:** `POST /mcp` on the running app, JSON-RPC with `Authorization: Bearer <token>`, JSON responses
   (notifications get `202`). Requests from browser origins outside the allowlist are refused.
3. **The plugin** (below), which runs (1) from your clone.

Studio tools: `studio_launch` (start the app, or find the running one, and return its link; `open: true` opens the
browser), `studio_status` (running, tabs connected, chat engine), `studio_projects` (ids for `studio_show`, absolute
folders for the `viz_*` tools) and `studio_show`.

Rendering studio tools (`render.html`, the studio with materials, videos, the timeline and MP4 output):
`render_studio_commands` (every command with its schema), `render_studio_check`, `render_studio_context` (what is open),
`render_studio_run` (a command file, with `dry_run` to preview), `render_studio_receipt` and `render_studio_cancel`.
See [STUDIO-COMMANDS.md](STUDIO-COMMANDS.md).

An app started by `studio_launch` lives inside the MCP server's process and stops when the MCP client disconnects. An
app started with `npm start` keeps running; the MCP server finds it through `~/.bimja-render/studio.json` (address,
token, process id; readable only by you; removed when the app stops; `BIMJA_RENDER_STATE` moves it).

## The BIMja Creative Studio plugin

`plugin/` is a Claude Code plugin, published from this repository's marketplace (`.claude-plugin/marketplace.json`):

```
/plugin install bimja-creative-studio --marketplace 2026bimjaAIrevOULUTON/BIMja-Rendering-And-viz-platform-
```

- `plugin/.claude-plugin/plugin.json`: the MCP server `bimja-render` and one setting, **BIMja Render folder**.
- `plugin/server/launch.mjs`: finds your clone (the setting, then the folder Claude Code runs in, then the running app)
  and starts `bin/bimja-render.mjs mcp` from it. Without a clone it serves one tool, `studio_setup`, with the steps.
- `plugin/skills/creative-studio/SKILL.md`: how Claude should use the studio tools.

The plugin carries no copy of the app: the clone stays the single source, so `git pull` updates what the plugin runs.
Check it with `claude plugin validate ./plugin` and `claude plugin validate .` (marketplace).

## Security

- The app listens on `127.0.0.1` only, every API call and the event stream need the token, and `/mcp` and `/api/*`
  refuse browser origins outside the allowlist (localhost and the hosted studio).
- The state file holds the token; it is created with mode 600 and deleted when the app stops.
- Chat tools run with your user's rights on this PC, like the MCP tools. Cloud renders are not available from the chat.

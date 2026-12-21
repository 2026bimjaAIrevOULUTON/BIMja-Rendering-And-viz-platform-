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

## The rendering studio's chat

Data centre setups ("hot and cold aisles", "cooling", "power chain", "data centre film", "data centre setups" for the list), the invented data centre ("data centre demo") and the role skills and their updates from the repository ("skills", "check skill updates") are answered before any model is asked, the same on every PC: docs/DATA-CENTRE-SETUPS.md.

The rendering studio (`render.html`, what opens after Export BIMja) has its own chat: the speech bubble in its
toolbar. It answers with a command file (docs/STUDIO-COMMANDS.md) shown as a plan, and runs it when the person
presses Run (`src/studio-chat.js`, `studio/lib/render-chat.js`; routes `GET /api/render-studio/chat/status` and
`POST /api/render-studio/chat { messages, context }`).

- The model is asked for plain JSON, not tool calls, so small local servers work: with no `BIMJA_CHAT_URL` the app
  looks on 127.0.0.1 for Ollama (11434), `transformers serve` or vLLM (8000), LM Studio (1234) and llama.cpp (8080),
  and uses the first that lists a model. `BIMJA_CHAT_LOCAL_URLS` (comma separated, local addresses only) changes the
  list; `BIMJA_CHAT_URL`, `BIMJA_CHAT_MODEL`, `BIMJA_CHAT_KEY` name one server; `BIMJA_CHAT=commands` turns models off.
- A model already on the PC under `transformers serve` (for example gpt-oss-20b) is started by the person, bound to
  127.0.0.1, for example `transformers serve <model folder> --host 127.0.0.1 --port 8000`; the studio then finds it
  on its next chat message. Whether a given model loads and how fast it answers on that PC is for the person to try:
  a 20B model on a CPU can take minutes an answer, which is why short plain phrases never go to the model.
- The model sees the request and the names in the open scene (models, categories, views, videos, material names).
  With a local server nothing leaves the PC. With `BIMJA_CHAT_URL` set to a service, that service receives them: on
  client projects keep to a local model. The browser never talks to the model server; the app does.

### A gpt-oss-20b model already downloaded on the PC

For a model folder that is already on the PC (for example gpt-oss-20b with its own Python and Transformers), nothing
has to be wired into BIMja: start the model server yourself, on this PC only, and both chats find it.

1. Start it bound to 127.0.0.1, with a short context to begin with (an example; flags differ between Transformers
   versions, `transformers serve --help` lists them):

   ```powershell
   & '<model PC folder>\Runtime\Scripts\transformers.exe' serve '<model PC folder>\Models\gpt-oss-20b' --host 127.0.0.1 --port 8000 --device cpu
   ```

   Keep it on `127.0.0.1` and leave CORS off: only the BIMja app (also on this PC) talks to it, never the browser and
   never the network.
2. Check that it loaded and answers: `http://127.0.0.1:8000/health`, then `http://127.0.0.1:8000/v1/models` (the id
   it lists is the one BIMja uses; set `BIMJA_CHAT_MODEL` only to pick another).
3. Start BIMja (`START-RENDERING-STUDIO.cmd` or `bimja-render serve`) and open the chat: it says "Language model" and
   the model's id. `GET /api/chat/status` says the same.

What BIMja does for gpt-oss: it asks for low reasoning effort (`Reasoning: low` in the system prompt;
`BIMJA_CHAT_REASONING=medium`, `high` or `off` changes that), and it never shows the model's reasoning, whether the
server parses gpt-oss's Harmony channels or sends them inside the text (`<|channel|>analysis ...`, also `<think>`).
An answer that is only reasoning is reported as such and the built-in commands answer instead.

Speed: gpt-oss-20b needs about 16 GB of memory. A laptop GPU with 8 GB cannot hold it, so it runs on the CPU, which
can take minutes per answer; `BIMJA_CHAT_TIMEOUT` (seconds, default 240) is how long the app waits. Short plain
phrases ("go to hero", "sun 6pm") never wait for the model. If it is too slow, Ollama with `gpt-oss:20b` (or
`qwen3:8b` on smaller PCs) usually answers faster on the same machine.

Tool calls: the web app's chat sends the viz, render and studio tools as OpenAI tool definitions; a server that does
not support tool calls still answers in text. The rendering studio's chat asks for plain JSON and needs no tool calls.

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

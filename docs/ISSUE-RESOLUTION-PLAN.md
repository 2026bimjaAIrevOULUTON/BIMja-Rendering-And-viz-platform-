# Resolution plan for issues #10, #11 and #12

A step-by-step guide for the agent (Codex, Claude, Cursor, or a person) resolving the open Navisworks issues. Work through the steps in order: each one lists the root cause found in this repository, the files to change, the approach, the acceptance checks and the commands that prove it. MIT licence, see LICENSE.

Issue #12 is the master list. It numbers its items #5 to #9; in this repository they map as follows.

| #12 item | Repository issue | Step in this guide |
|---|---|---|
| #5 Lines and other primitives end to end | #10 | [Step 1](#step-1-lines-and-points-end-to-end-10--12-item-5) |
| #6 Three branded ribbon actions | #11 | [Step 2](#step-2-three-branded-ribbon-actions-11--12-item-6) |
| #7 Transport, timeouts, reconnection, cancel | none yet | [Step 3](#step-3-transport-heartbeat-timeouts-and-retries-12-item-7) |
| #8 Honest support matrix | none yet | [Step 4](#step-4-support-matrix-12-item-8) |
| #9 Versioned install, updates, runbook | none yet | [Step 5](#step-5-install-versions-doctor-and-runbook-12-item-9) |
| Runtime alignment, stale docs, config | (checklist in #12) | [Step 6](#step-6-version-alignment-and-stale-docs) |
| Local security review | (checklist in #12) | [Step 7](#step-7-local-security-review) |
| Capability update boundaries, retention | (checklist in #12) | [Step 5](#step-5-install-versions-doctor-and-runbook-12-item-9) |
| Scaling, large models | (checklist in #12) | [Step 8](#step-8-scaling-measure-first) |
| Autonomous workflow, human review | (section in #12) | [Step 9](#step-9-autonomous-workflow-and-human-review-points) |

## Ground rules

- **No project data.** Fixtures are invented (boxes, grid lines, a pavilion). Never commit or post model files, file paths, model names, screenshots, tokens or geometry from real projects, in code, tests, issues or pull requests (#12 says so too).
- **Scope.** #12 also describes a separate in-process MCP host and a separate three-action UI assembly that are **not in this repository**. This guide covers what is here: the add-in in `navisworks/`, the Node agent and MCP server in `src/` and `bin/`, the studio in `studio/` and the Blender worker in `blender/`. Where #12 asks for the same behaviour in that other code, the approach below applies there too, but it has to be built and tested there.
- **One branch and one pull request per step**, named `fix/<issue>-<topic>`. Do not merge; the owner merges. Draft PR #9 (`feat/heavy-viz`) also edits `bin/bimja-render.mjs`, `src/agent.js`, `src/mcp.js`, `src/viz.js` and `package.json`; keep edits to those files small and rebase on main after #9 merges.
- **Tests on every step.** All of these must pass before a pull request is marked ready:

  ```bash
  npm test
  dotnet run --project navisworks/tests -- /tmp/nw
  BIMJA_CSHARP_GLB=/tmp/nw/test.glb node tests/navisworks.mjs
  dotnet build navisworks/src/BIMja.NavisworksBridge.csproj -p:NavisworksStubs=true -o /tmp/nwbuild --no-incremental
  ```

  CI also runs `BIMJA_REQUIRE_FRAGMENTS=1 node tests/navisworks.mjs` after installing the optional packages. Green CI is fixture evidence only: every step ends with the checks that only a Windows PC with Navisworks Manage 2026 can give.
- **Say what was not verified.** In each pull request, list the checks that need Navisworks, a browser or Blender and were not run.

## Reference implementation (optional head start)

Branch `reference/issues-10-11-12` holds tested code for Step 1 and groundwork for Steps 2, 3 and 7. It is not a pull request. Use it as a reference, or cherry-pick from it:

```bash
git fetch origin reference/issues-10-11-12
git log --oneline main..origin/reference/issues-10-11-12
#   ed45b79  Keep Navisworks line and point geometry end to end; refuse silent omissions (#10)
#   3ab1500  Groundwork for #11 and #12: export request ids, heartbeat, studio discovery, safe diagnostics, Host guard
git cherry-pick ed45b79   # Step 1, complete
git cherry-pick 3ab1500   # helpers for Steps 2, 3 and 7 (not yet wired into the ribbon or the Node client)
```

Both commits pass all four commands above on Linux (Fragments not installed locally; CI installs it). Neither has been run in Navisworks, on Windows or in a browser.

---

## Step 1. Lines and points end to end (#10 = #12 item 5)

> **Status (December 2026):** done on main's current pipeline, which has moved on a long way since the reference branch (simplify, instances, streaming, .bimja). Instead of new line primitives in every downstream format, the add-in turns lines into thin rods and points into small markers itself (`navisworks/src/Core/Linework.cs`), so the .bimja studio files, GLB, IFC, Fragments and Blender need no changes; omitted items are listed with reasons (`complete`, `omitted`, `primitives` in `manifest.json`). Tests: `navisworks/tests/LineworkTests.cs`, `tests/navisworks.mjs`. Details: [NAVISWORKS-BRIDGE.md, Lines, points and what was left out](NAVISWORKS-BRIDGE.md#lines-points-and-what-was-left-out). Still needs the owner's check in Navisworks with a model that has grid lines. The plan below is kept for the record.

**Root cause (main).**
- `navisworks/src/Navisworks/Geometry.cs`: `PrimitiveCollector.Line` and `Point` ignore what Navisworks sends; only `Triangle` reaches `MeshBuilder`.
- `navisworks/src/Core/MeshBuilder.cs` stores triangles only, so a line-only item is "empty".
- `navisworks/src/Navisworks/Exporter.cs` skips an item with no triangles using `continue`, so grid lines, setting-out and 2D linework vanish without a record, and a selection of only lines ends with nothing to export.
- `navisworks/src/Core/GlbWriter.cs` writes `mode 4` (triangles) only; `src/glb.js` reads only triangle primitives.
- Nothing downstream (scene.json, IFC, Fragments, Blender, studio viewer) knows about lines.

**Approach.**
1. `MeshBuilder`: keep triangles, lines and points per fragment. Count snap points (`SnapPoint` callback) but never export them. `IsEmpty` is true only when all three are empty. `WorldBox` and `BestConvention` use every kind, so the matrix convention can be found from a line-only item. `Build(...)` returns positions plus triangle, line and point indices, dropped counts (degenerate triangles, zero-length lines) and a `Kind` (`triangles`, `lines`, `points`, `mixed`, `empty`). Welding must not leave stray vertices from dropped primitives.
2. `GlbWriter`: one shared `POSITION` accessor per mesh with up to three primitives, `mode 4`, `1` and `0`. Validate index counts (multiples of 3 and 2) before anything is written; refuse bad input with `ArgumentException`.
3. `Exporter`: no silent skip. Every selected item is either exported or listed in `omitted` with a reason (empty, only snap points, welded away, writer refused, read failure). Write manifest `version: 2` with `selected_items`, `complete`, `omitted_count`, `omitted` (first 200), `primitives` (triangles, lines, points, snap points ignored, dropped counts) and `item_kinds`. Each node's `extras.geometry` records its kind.
4. New `navisworks/src/Core/ExportCompleteness.cs`: `IsComplete(dir)` and `Accept(dir, by, when)`, which stamps `accepted_incomplete: {by, at}` into the manifest. A person accepts a known gap; nothing accepts it silently.
5. `src/glb.js`: read every primitive mode (points, lines, line loop, line strip, triangles, strips, fans) and return `{meshes, lines, points, counts}`. `writeGlb` writes the same three kinds.
6. `src/navisworks.js`: `readExport` throws code `incomplete_export` for an incomplete v2 manifest (message lists the first omissions and how to accept). Add `acceptExport(dir, {by, reason})` and `exportCompleteness`. `checkAgainstManifest` compares per-kind counts and item counts between GLB and manifest and throws `export_mismatch`. Line and point items become scene parts with `edges` / `points` and `linework: true`; triangle parts keep their vertex order.
7. New `src/linework.js`: turn lines into thin square rods (1 cm) and points into small octahedra (2.5 cm) so IFC, Fragments and Blender, which have no line primitive for rendering, still show them. `src/ifc.js` uses it. Mirror the same shapes in `blender/cycles_render.py` (keep the GPL header).
8. `src/viz.js`: the section box clips linework too (Liang-Barsky on segments, points inside the box). `updateProject` reads the incoming export before replacing `source/`, so a refused export leaves the project untouched.
9. `studio/lib/scene3d.js`: parts with `edges` render as `THREE.LineSegments`, parts with `points` as `THREE.Points`.
10. MCP and CLI: `navisworks_send_scene` exports into `<project>/incoming` and returns completeness; new tool `navisworks_accept_export {dir, by, reason}`; CLI `bimja-render navisworks accept <export-folder> --by <name>`.

**Acceptance checks.**
- C# tests (invented geometry): line-only item, points, mixed item, an item 5 km from the origin, an instanced item, an empty item; GLB primitive modes `1`, `0`, `4,1` with shared positions; dropped counts reported; completeness accept round trip.
- Node tests: GLB unroll of every mode; scene parts with edges and points; IFC with face sets for linework; incomplete export refused, accepted, then imported; manifest mismatch refused; section box clips linework; a refused update leaves `source/` and `scene.json` as they were; the C# GLB read by Node when `BIMJA_CSHARP_GLB` is set.
- Windows, Navisworks 2026 (owner, with an approved or invented model): select a model with grid lines only, then mixed geometry; send; check that `manifest.json` counts match what Navisworks shows, that `complete` is true or the omissions are listed, and that the lines appear in the studio and a Blender still.

---

## Step 2. Three branded ribbon actions (#11 = #12 item 6)

> Update (add-in 0.3.0, issue #32): the add-in now has its own **BIMja** tab with four buttons with icons (Connect, Export BIMja, Send / Update, Project; `navisworks/src/Navisworks/Ribbon.cs`, `navisworks/src/Ribbon/`), built in three fallback stages so that an API difference never costs the buttons. The owner asked for these four in issue #32, so the three-button design below is superseded for the buttons. Update (December 2026): **Connect** now opens the connection window described in point 6 (`navisworks/src/Navisworks/StatusWindow.cs`): resizable, live heartbeat at `/api/ping` every 2 s off the main thread, model, units, selection, project folder, studio, last export and its completeness, versions, *Open studio*, *Copy diagnostics* (redacted, `Core/Diagnostics.cs`), *Restart connection*; tests in `navisworks/tests/ConnectionTests.cs`. Points 7 and 8 are covered by Send / Update and Connect, which already export and open the studio. What is left is the owner's check in Navisworks (point "Windows, Navisworks 2026" below, with four buttons instead of three).

**Root cause (main).** `navisworks/src/Navisworks/Plugins.cs` registers two `AddInPlugin` commands, *BIMja: Connect* and *BIMja: Send / Update scene*, which Navisworks puts on the generic *Tool add-ins* tab without icons. Feedback is a `MessageBox`. There is no status view, no heartbeat, and no way to open the studio from Navisworks. The automatic bridge start (`BridgePlugin`, an `EventWatcherPlugin`) is correct and must stay.

**Approach.**
1. Keep `BridgePlugin` exactly as the always-on host: it starts the local API when Navisworks loads and stops it on unload.
2. Remove `ConnectCommand` and `SendCommand` (the `AddInPlugin` classes). Replace them with one `CommandHandlerPlugin` that owns a **BIMja** ribbon tab with exactly three commands:

   ```csharp
   [Plugin("BIMjaRibbon", "BIMJ", DisplayName = "BIMja")]
   [RibbonLayout("BIMjaRibbon.xaml")]
   [RibbonTab("ID_BIMja_Tab", DisplayName = "BIMja")]
   [Command("ID_BIMja_Status", DisplayName = "Connector status", Icon = "BIMjaStatus_16.ico", LargeIcon = "BIMjaStatus_32.ico", ToolTip = "...")]
   [Command("ID_BIMja_Export", DisplayName = "Export & open studio", Icon = "BIMjaExport_16.ico", LargeIcon = "BIMjaExport_32.ico", ToolTip = "...")]
   [Command("ID_BIMja_Studio", DisplayName = "Launch studio", Icon = "BIMjaStudio_16.ico", LargeIcon = "BIMjaStudio_32.ico", ToolTip = "...")]
   public sealed class BIMjaRibbon : CommandHandlerPlugin
   {
       public override int ExecuteCommand(string name, params string[] parameters) { /* switch on name */ }
       public override CommandState CanExecuteCommand(string name) { /* Export needs an open document */ }
   }
   ```

   The ribbon XAML goes in an `en-US` folder next to the DLL (`navisworks/src/Ribbon/en-US/BIMjaRibbon.xaml`), using `xmlns="clr-namespace:Autodesk.Windows;assembly=AdWindows"` and `xmlns:local="clr-namespace:Autodesk.Navisworks.Gui.Roamer.AIRLook;assembly=navisworks.gui.roamer"`, one `RibbonTab`, one `RibbonPanel` / `RibbonPanelSource`, and three `local:NWRibbonButton` with `Size="Large"`, `ShowText="True"`, `Orientation="Vertical"`. Follow the *CustomRibbon* sample in the Navisworks 2026 SDK for the exact layout and the optional `.name` file; check member names against the SDK, not memory.
3. Icons: `.ico` files with 16, 20, 24, 32, 40, 48 and 64 px images so they stay sharp at 100 to 200% display scaling. A solid brand-colour square with a white glyph reads on both the light and dark Navisworks themes; give each action a different glyph shape (pulse for status, arrow out of a box for export, play/window for studio), not only a different colour. Keep the source drawings (SVG or a small script that draws them) in the repo next to the icons.
4. `navisworks/check/AutodeskStubs.cs`: add `CommandHandlerPlugin`, `CommandState`, `RibbonLayoutAttribute`, `RibbonTabAttribute`, `CommandAttribute` so the CI compile check still covers the plug-in.
5. `navisworks/src/BIMja.NavisworksBridge.csproj`: copy the XAML to `en-US\` and the icons next to the DLL. `navisworks/install.ps1`: copy them too, detect installed Navisworks versions (prefer 2026, then 2025) instead of defaulting to 2025, and update the "Next" text.
6. **Connector status** opens one resizable window (not a message box): `AutoScaleMode.Dpi`, system message font, a `TableLayoutPanel` that stretches, a sensible `MinimumSize`, every control with an `AccessibleName`, tab order top to bottom, Esc closes. It shows: bridge state and URL, the bridge file location (never the token), a **live heartbeat** (a timer every 2 s calls `GET /api/ping` off the UI thread and shows "Alive: answered in N ms" or "No answer for N s"), open document, units, selection count, linked project folder, converter found or not, add-in and Navisworks versions, and the completeness of the last export. Buttons: *Refresh*, *Copy diagnostics* (redacted, see below), *Copy agent setup* (the MCP config the old Connect button copied), *Link project folder* (the folder picker the old Connect button had), *Restart bridge*.
7. **Export & open studio**: export the selection into `<project>\incoming`. If the manifest says incomplete, show the omitted items (name and reason, in a resizable list) and ask: accept and continue, or stop. Accept calls `ExportCompleteness.Accept(dir, Environment.UserName, now)`. Then run the converter off the UI thread (`viz update <project> --from <project>\incoming --fragments`), and on success open the studio for that project. Show progress and a Cancel button for the export (wire Cancel to the job's cancel flag from Step 3).
8. **Launch studio**: if `%LOCALAPPDATA%\BIMja\render-agent.json` names a running studio that answers `/api/health`, open `<url>#token=<token>` in the default browser. Otherwise start `bimja-render serve` with a fresh `BIMJA_RENDER_TOKEN` in its environment (never on the command line), wait up to 15 s for `/api/health`, then open the link. If the converter is not found, say exactly what to install (`npm link` in the repo, or set `BIMJA_RENDER_CLI`).
9. Update `docs/NAVISWORKS-BRIDGE.md`, `AGENTS.md` and `README.md`: the BIMja tab and its three buttons replace *Tool add-ins*.

**Helpers already on the reference branch** (commit 3ab1500, all tested, all in `navisworks/src/Core` so the tests run without Navisworks): `LocalHttp.Get` (loopback-only GET with no proxy) and `Heartbeat` (the "Alive / No answer for N s" text); `StudioAgent` (reads `render-agent.json`, ignores files from ended processes or other hosts, builds the `#token=` link, builds `serve` arguments without the token); `Diagnostics.Report` / `Redact` (removes tokens, replaces model and project names with `<model>` / `<project>` and the user folder with `%USERPROFILE%`). On the Node side, `src/agent-file.js` and the `serve` change that writes and removes `render-agent.json`.

**Acceptance checks.**
- Stub build has 0 errors; C# tests cover heartbeat against a real `BridgeServer` (alive, then "No answer" after it stops), studio file reading and redaction.
- Windows, Navisworks 2026 (owner): exactly one BIMja tab with exactly three buttons, and nothing from BIMja on *Tool add-ins*; icons sharp at 100%, 150% and 200% scaling and readable in light and dark themes; the status window resizes without clipping and works with the keyboard and a screen reader; each button does what it says; close and restart Navisworks, open Connector status, and see the heartbeat alive again without pressing anything.

---

## Step 3. Transport: heartbeat, timeouts and retries (#12 item 7)

**Status:** implemented on branch `claude/project-thread-k281mb` (fixture tests pass on Linux; the Windows checks below are still to do). Details: [NAVISWORKS-BRIDGE.md, Connection, timeouts and retries](NAVISWORKS-BRIDGE.md#connection-timeouts-and-retries).

**Root cause (main).**
- `src/navisworks.js` `bridgeCall` reports every fetch failure as `not_connected`, including a timeout while Navisworks is still exporting. A caller cannot tell "never arrived" from "still working" from "failed".
- `POST /api/export` has no request id. A client that times out and retries starts a second export.
- Nothing stops two exports at once; the second waits on the Navisworks UI thread with no message.
- There is no cancel endpoint, and no way to check that the document open now is the one the caller meant.
- After a crash the bridge file stays behind; callers then wait for a connection that will never come.

**Approach.**
1. Add-in: use `ExportJobs` (reference branch, `navisworks/src/Core/ExportJobs.cs`). `POST /api/export` takes `request_id`; the same id again returns the earlier job instead of exporting again; a different id while one runs gets `409` naming the running one. Add `GET /api/export/status?request_id=` (running, done, failed, cancelled, with the result or error) and `POST /api/export/cancel?request_id=`. Add `Func<bool> Cancelled` to `ExportOptions` and check it next to `progress.Update` in the export loop. `GET /api/health` returns `document_id` (`ExportJobs.DocumentId` of the document's full path) and `export_running`; `POST /api/export` takes `expect_document` and returns `409` when the open document is a different one. These status calls must not need the UI thread.
2. Bridge file: already has `pid`. Node `bridgeInfo` on Windows checks that the process is alive and returns code `stale_bridge` otherwise ("Navisworks closed without removing the bridge file; start Navisworks").
3. Node `bridgeCall`: distinguish `not_connected` (refused or no file), `stale_bridge`, `timeout` (`AbortSignal.timeout` fired: the bridge may still be working), `conflict` (409), `bridge_error` (5xx) and `bad_arg` (400). Return `retryable` with each.
4. Node `exportSelection`: make a `request_id` with `crypto.randomUUID()` and send `expect_document` from a fresh `/api/health`. On `timeout` or a dropped connection, **reconcile before retrying**: poll `/api/export/status` until the job is done, failed or unknown; only then decide. Never re-POST a write blindly.
5. MCP: `navisworks_status` reports heartbeat, document id and whether an export runs; add `navisworks_export_status` and `navisworks_cancel_export`.
6. Tests: a fake bridge server in `tests/fixtures/` that can delay, drop the connection after accepting, return 409 and finish later; assert one export per request id, the right error codes, and that a timeout is followed by a status check, not a second export. C# tests for `ExportJobs` are already on the reference branch.

**Acceptance checks.** Node tests above; C# `ExportJobs` tests (idempotency, lock, cancel, retention). Windows: start an export of a large invented model, cancel it from the status window and from MCP; kill the network call mid-export and see the client reconcile; restart Navisworks mid-session and see `not_connected` then recovery; open a different document between status and export and see the 409.

---

## Step 4. Support matrix (#12 item 8)

**Root cause.** No document says what each input format gives, so expectations differ from what the code does.

**Approach.** Add `docs/SUPPORT-MATRIX.md` with one row per route, filled in from what the code does and marked *verified* only where a test or a recorded check proves it:

| Input | Route in this repo | Geometry | Properties | Materials | Coordinates and units | Known limits |
|---|---|---|---|---|---|---|
| NWD / NWC | Open in Navisworks, then the add-in exports the selection (GLB + manifest) | triangles, lines, points (after Step 1) | basic / all, per item | display colour and transparency only | model frame + `origin_offset_m`, metres | needs Navisworks; no textures; no animation or TimeLiner |
| IFC | Direct: `bimja-render import <model.ifc>` from draft PR #9 (not on main yet; main only turns IFC into Fragments for the viewer) via web-ifc | as web-ifc tessellates | IFC attributes | IFC styles where present | IFC placement | web-ifc version limits |
| IFC | Via Navisworks (append, then send) | as Navisworks tessellates | Navisworks property tabs | display colour | as above | two tessellations can differ; compare |
| FBX | Via Navisworks only (no direct importer here) | as Navisworks reads it | little or none | display colour | check units on append | no animation |
| DWFx | Via Navisworks only | as above | sheet/model dependent | display colour | check units | 2D sheets are linework only |
| GLB from the add-in | Direct: `navisworks import` | all three kinds | from manifest | colour | manifest | needs manifest v2 for completeness |

For each row, add a check with invented or explicitly approved files: compare element count, per-kind counts, bounding box (in metres) and placement between the source tool and the result, then one Blender still. Record the versions used. Do not list a route as supported until that check exists.

---

## Step 5. Install, versions, doctor and runbook (#12 item 9)

**Approach.**
1. `bimja-render doctor` (new `src/doctor.js`, one line in `bin/bimja-render.mjs`): print JSON and a short summary of Node version and this package's version and git commit; installed `@thatopen/fragments`, `three` and `web-ifc` versions next to `package.json` and the versions in `studio/fragments.html` and `studio/index.html` import maps (flag any difference); Blender found and its version, or `bpy`; add-in DLL found in each `%APPDATA%\Autodesk Navisworks <Product> <Version>\Plugins\BIMja.NavisworksBridge\` with its file version and SHA-256; bridge file and studio file present, process alive, `/api/ping` answering. Exit code 0 when ready, 1 when something needed is missing, with the fix for each. No tokens, no project paths in the output.
2. `navisworks/install.ps1`: before replacing the DLL, keep the previous install as `BIMja.NavisworksBridge.previous\`; add `-Rollback` to restore it. Print the installed version and SHA-256. Refuse while Navisworks runs (already done).
3. `docs/OPERATOR-RUNBOOK.md`: install, update, roll back, uninstall, clean start and stop, where logs and runtime data live (`%LOCALAPPDATA%\BIMja`, project folders) and how long to keep them. Retention: `incoming\` is replaced on each send; `renders\_scenes` and old render folders can be deleted after delivery; the bridge and studio files are removed on clean shutdown.
4. Capability update boundaries, in the runbook:

   | What changed | Takes effect | Needs |
   |---|---|---|
   | Studio files (`studio/`) | next browser reload | nothing |
   | Blender worker (`blender/cycles_render.py`) | next render job | nothing |
   | MCP server code (`src/mcp.js` and what it imports) | next MCP server start | restart the MCP server in the client (tool list refresh) |
   | Agent code (`src/agent.js`, `bin/`) | next `serve` | restart `serve` |
   | Add-in DLL, ribbon XAML, icons | next Navisworks start | close Navisworks, `install.ps1`, start Navisworks |

   A merged pull request is not a deployment: nothing above changes on a PC until these steps run there.
5. Do not switch or retire a working connector until the replacement passes the Windows checks in Steps 1 to 3 on that PC.

**Acceptance checks.** Node tests for `doctor` with fake folders (version mismatch flagged, missing Blender reported, no token printed). Windows: install, update, roll back, uninstall with `install.ps1`; `doctor` before and after each.

---

## Step 6. Version alignment and stale docs

**Found on main.**
- `package.json` allows `@thatopen/fragments ^3.6.2`, `three ^0.187.0`, `web-ifc ^0.0.81` with no lock file, so the Node side can drift. `studio/fragments.html` pins the same versions from a CDN, but `studio/index.html` uses `three@0.170.0`. (#12's 3.4.8 / 0.182.0 / 0.0.77 belong to the other setup it describes.)
- `docs/NAVISWORKS-BRIDGE.md` says `/api/health` needs no token; in `BridgeServer.cs` only `/api/ping` is open. It calls the manifest field `offset_m`; the code writes `origin_offset_m`. It describes the *Tool add-ins* buttons and Navisworks 2025 as the default.
- `install.ps1` and the `.csproj` default to Navisworks Manage 2025.

**Approach.** Pin exact versions in `package.json` and commit a `package-lock.json`; move `studio/index.html` to the same `three` as the rest or document why not; have `doctor` (Step 5) and a CI step compare the lock file with both import maps. Fix the doc lines above. Make 2026 the default where a default is needed, and detect the installed version where possible. Decide with the owner whether the studio may load libraries from a CDN or must work offline from vendored files (see Decisions).

---

## Step 7. Local security review

**Found on main and the approach for each.**
- **DNS rebinding:** `src/agent.js` checks `Origin` but not `Host`. A page on another site can point its own name at 127.0.0.1. Refuse any `Host` other than `127.0.0.1`, `localhost` or `[::1]` (on the reference branch, with a test). The add-in's `BridgeServer` already does this.
- **Token in the query string:** the agent accepts `?token=`, which can end up in logs and history. Keep the `#token=` link (fragments are never sent), accept the header only for API calls, and keep `?token=` only where a browser cannot send headers (for example a video `src`), documented.
- **Symlinks:** `fileUnder` in `src/agent.js` uses `normalize`, which does not resolve symlinks. Use `realpathSync` on both base and target before the prefix check; add a test with a symlink pointing out of `studio/`.
- **Resource limits:** request bodies up to 512 MB are buffered in memory. Stream uploads to disk, and cap concurrent jobs.
- **Token lifecycle:** both tokens are random per start and stored in `%LOCALAPPDATA%\BIMja`; make sure diagnostics, logs and errors never include them (the `Diagnostics` helper does this for the add-in).
- **External calls:** CDN loads and cloud renders send data or requests off the PC. Keep project data local by default; make cloud renders an explicit choice each time (already asked by agents per `AGENTS.md`) and decide the default with the owner.

---

## Step 8. Scaling: measure first

Before changing technology (for example Rust workers), measure. Add a benchmark script that builds invented models of 10k, 100k and 1M items (repeated boxes and lines), runs export conversion, IFC, Fragments and a draft Blender still, and records time and peak memory. Then fix the measured bottlenecks: stream GLB reading instead of holding everything, batch IFC writing, keep add-in work per item bounded with progress and cancel (Step 3). The add-in's `MaxTriangles` (30 million) is a guard, not evidence of large-federation readiness.

---

## Step 9. Autonomous workflow and human review points

Map #12's five stages onto the tools so an agent stops where a person must decide:

1. **Discover (read only):** `navisworks_status`, `viz_project`, `doctor`. Report the document id, versions and anything unknown. *Person confirms the model and project scope.*
2. **Plan:** the agent lists what it will export, where it writes and the render estimate (`render_estimate`). *Person approves anything that changes source files, uses the cloud or cannot be undone.*
3. **Extract and validate:** `navisworks_send_scene`; stop on `incomplete_export`, `export_mismatch` or a document change. *Person accepts omissions with `navisworks_accept_export` (records who and when).*
4. **Visualize and render:** viz edits are reversible (`viz.json`); local renders only after the estimate. *Person accepts the look and the deliverables.*
5. **Release:** agents never merge, publish or change model data. *Person approves promotion.*

Put this list in `AGENTS.md` once Steps 1 to 3 land, so every agent follows the same stops.

---

## Decisions for the owner

- **Offline studio:** vendor three, Fragments and web-ifc into `studio/vendor/` (works offline, larger repo) or keep the pinned CDN (smaller, needs internet)?
- **Cloud render default:** keep cloud renders opt-in per job (current), or allow them by default for invented or public models only?
- **Navisworks version:** support 2026 only, or 2025 and 2026?

## Final acceptance (from #12)

A reviewer can trace each item to tests, versions and outcomes; exactly three BIMja ribbon actions with icons; the status window resizes; the bridge survives a Navisworks restart; an approved model exports with no hidden omissions and matching counts, units and placement; studio and Blender output checked separately; failures, cancel and rollback demonstrated. Only the owner's Windows PC with Navisworks Manage 2026 can supply the live evidence.

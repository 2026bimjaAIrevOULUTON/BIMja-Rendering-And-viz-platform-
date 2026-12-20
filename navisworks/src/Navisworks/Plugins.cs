// What Navisworks loads from this DLL. MIT licence, see LICENSE.
//  - BridgePlugin (loads with Navisworks): starts the local API on 127.0.0.1:7790 and writes
//    %LOCALAPPDATA%\BIMja\navisworks-bridge.json so BIMja Render's CLI and MCP server (and any agent using them) can find it.
//  - Tool add-ins tab, "BIMja: Connect": starts the bridge if it stopped, links this Navisworks file to a BIMja project
//    folder, and copies the agent setup to the clipboard.
//  - Tool add-ins tab, "BIMja: Send / Update scene": exports the selection into the project's source folder and runs BIMja
//    Render's converter, so the project's scene.json and model.frag are replaced while the viz edits (viz.json) stay.
//  - Tool add-ins tab, "BIMja: Export .bimja": writes the selection as .bimja files (whole, or one per loaded model) for
//    the local rendering studio (docs/BIMJA-FORMAT.md, docs/RENDER-STUDIO.md); no converter or agent is needed.
//  - Tool add-ins tab, "BIMja: Render view" (Renderer.cs): renders the current view with Navisworks' Autodesk renderer.
//  - Site facts (Site.cs) and writing saved viewpoints and animations (ViewpointWriter.cs) for automatic walkthroughs.
// Plugin names have no dots: Navisworks builds each plugin's id as "<name>.<developer id>".
// Navisworks' API is single threaded: every API request runs on the main thread through a hidden WinForms control.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Autodesk.Navisworks.Api.Plugins;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    static class Bridge
    {
        static BridgeServer _server;
        static Control _ui;
        internal static string Status = "not started";
        internal static bool Running => _server != null;
        internal static Control Ui => _ui;

        internal static void Start()
        {
            if (_server != null) return;
            try
            {
                if (_ui == null) { _ui = new Control(); var _ = _ui.Handle; } // window handle made now, on the main thread; Invoke runs work there
                var port = int.TryParse(Environment.GetEnvironmentVariable("BIMJA_NAVISWORKS_PORT"), out var p) ? p : BridgeServer.DefaultPort;
                var s = new BridgeServer(Handle);
                s.Start(port);
                BridgeFile.Write(BridgeFile.DefaultPath, s.Url, s.Token, Exporter.NavisworksVersion);
                _server = s; Status = "listening on " + s.Url + " (this PC only)";
            }
            catch (Exception e) { Status = "could not start: " + e.Message; Debug.WriteLine("BIMja bridge: " + Status); }
            LoadLog();
        }

        /// <summary>One line in %LOCALAPPDATA%\BIMja\navisworks-addin.log each time Navisworks loads the add-in (never the token),
        /// so CHECK-NAVISWORKS-ADDIN.cmd can tell "Navisworks did not load it" from "loaded, but the bridge could not start".</summary>
        static void LoadLog()
        {
            try
            {
                var f = Path.Combine(Path.GetDirectoryName(BridgeFile.DefaultPath), "navisworks-addin.log");
                Directory.CreateDirectory(Path.GetDirectoryName(f));
                if (File.Exists(f) && new FileInfo(f).Length > 64 * 1024) File.Delete(f);
                File.AppendAllText(f, $"{DateTime.UtcNow:o} loaded by Navisworks {Exporter.NavisworksVersion} (process {Process.GetCurrentProcess().Id}), add-in {typeof(Bridge).Assembly.GetName().Version}; bridge {Status}{Environment.NewLine}");
            }
            catch (Exception) { /* a log line must never stop Navisworks */ }
        }

        internal static void Stop()
        {
            if (_server != null) { BridgeFile.Remove(BridgeFile.DefaultPath, _server.Token); _server.Dispose(); _server = null; }
            _ui?.Dispose(); _ui = null; Status = "stopped";
        }

        static object OnMain(Func<object> f)
        {
            if (_ui == null || _ui.IsDisposed) throw new BridgeException(503, "Navisworks is closing");
            object result = null; Exception error = null;
            _ui.Invoke(new Action(() => { try { result = f(); } catch (Exception e) { error = e; } }));
            if (error is BridgeException) throw error;
            if (error != null) throw new BridgeException(500, error.GetType().Name + ": " + error.Message);
            return result;
        }

        internal static string DocumentKey()
        {
            var doc = NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");
            return string.IsNullOrEmpty(doc.FileName) ? "untitled:" + doc.Title : Path.GetFullPath(doc.FileName);
        }

        /// <summary>GET /api/health. While an export holds the main thread, the last answer marked busy (no waiting); else a fresh one.</summary>
        static object Health()
        {
            if (ExportJobs.Shared.Running != null) return ExportJobs.Shared.BusyHealth(DateTime.UtcNow);
            var h = (Dictionary<string, object>)OnMain(() =>
            {
                var d = Exporter.Health();
                d["document_id"] = NwApp.ActiveDocument == null ? null : ExportJobs.DocumentId(DocumentKey()); // pass back as expect_document
                return d;
            });
            ExportJobs.Shared.RememberHealth(h);
            return ExportJobs.Shared.BusyHealth(DateTime.UtcNow); // adds busy: false, export_running: null
        }

        static string QueryValue(BridgeRequest r, string name) =>
            (r.Query ?? "").Split('&').Select(kv => kv.Split(new[] { '=' }, 2)).Where(kv => kv.Length == 2 && kv[0] == name).Select(kv => Uri.UnescapeDataString(kv[1].Replace('+', ' '))).FirstOrDefault();

        /// <summary>The BIMja project folder linked to the open file, or the default one (not yet linked).</summary>
        internal static (string folder, bool linked) Project()
        {
            var key = DocumentKey(); var f = ProjectLinks.Get(ProjectLinks.DefaultPath, key);
            return f != null ? (f, true) : (BridgeFile.DefaultProjectFolder(NwApp.ActiveDocument.Title ?? "navisworks"), false);
        }

        static object Handle(BridgeRequest r)
        {
            switch (r.Method + " " + r.Path)
            {
                case "GET /api/health": return Health();
                // Transport (issue #12): request ids, one export at a time, status and cancel. These never wait for the main thread.
                case "GET /api/export/status":
                    {
                        var id = QueryValue(r, "request_id");
                        var job = id != null ? ExportJobs.Shared.Get(id) : ExportJobs.Shared.Running ?? ExportJobs.Shared.Last;
                        if (job == null) throw new BridgeException(404, id != null ? $"no export with request_id {id} (Navisworks may have restarted since; only the last 20 are kept)" : "no export since Navisworks started");
                        return job.ToJson();
                    }
                case "POST /api/export/cancel":
                    {
                        var id = QueryValue(r, "request_id") ?? Json.GetString(r.JsonBody(), "request_id") ?? throw new BridgeException(400, "request_id is required");
                        var job = ExportJobs.Shared.Get(id) ?? throw new BridgeException(404, $"no export with request_id {id}");
                        var asked = ExportJobs.Shared.Cancel(id);
                        var o = job.ToJson(); o["cancel_requested"] = asked; if (!asked) o["note"] = $"the export is already {job.State}"; return o;
                    }
                case "GET /api/selection": return OnMain(Exporter.Selection);
                case "GET /api/viewpoints": return OnMain(Exporter.Viewpoints);
                case "GET /api/project":
                    return OnMain(() => { var (f, linked) = Project(); return new Dictionary<string, object> { ["project"] = f, ["linked"] = linked, ["source"] = Path.Combine(f, "source") }; });
                case "GET /api/site": return OnMain(Site.Facts); // read only: levels, floors, doors, stairs for walkthrough planning (Navisworks/Site.cs)
                case "POST /api/viewpoints/save": // dry run first, then write with the confirm code (Navisworks/ViewpointWriter.cs)
                    {
                        var b = r.JsonBody(); var q = ViewpointWriteRequest.Parse(b);
                        return OnMain(() => ViewpointWriter.Save(q, b, DocumentKey()));
                    }
                // Studio (Navisworks/Studio.cs): read a heavy model in place and dress it. Writes are dry run first, then confirm.
                case "POST /api/selection/footprint": { var b = r.JsonBody(); return OnMain(() => StudioApi.Footprint(b)); }
                case "GET /api/redlines": return OnMain(StudioApi.Redlines);
                case "POST /api/components": { var b = r.JsonBody(); return OnMain(() => StudioApi.Components(b)); }
                case "POST /api/sets/save": { var b = r.JsonBody(); var q = SetsRequest.Parse(b); return OnMain(() => StudioApi.SaveSets(q, b, DocumentKey())); }
                case "POST /api/appearance/colours": { var b = r.JsonBody(); var q = ColoursRequest.Parse(b); return OnMain(() => StudioApi.Colours(q, b, DocumentKey())); }
                case "POST /api/selection/set": { var b = r.JsonBody(); return OnMain(() => StudioApi.SelectItems(b)); }
                // UI automation (Navisworks/UiAutomation.cs): runs on this worker thread, never on Navisworks' main thread.
                case "GET /api/ui/commands":
                    {
                        var contains = (r.Query ?? "").Split('&').Select(kv => kv.Split(new[] { '=' }, 2)).Where(kv => kv[0] == "contains" && kv.Length == 2).Select(kv => Uri.UnescapeDataString(kv[1].Replace('+', ' '))).FirstOrDefault();
                        return UiAutomation.Commands(contains);
                    }
                case "POST /api/ui/command": { var b = r.JsonBody(); var key = (string)OnMain(DocumentKey); return UiAutomation.Command(b, key, OnMain); }
                case "POST /api/ui/tree": { var b = r.JsonBody(); return UiAutomation.Tree(b); }
                case "POST /api/ui/invoke": { var b = r.JsonBody(); var q = UiInvokeRequest.Parse(b); var key = (string)OnMain(DocumentKey); return UiAutomation.Invoke(q, b, key); }
                case "POST /api/export":
                    {
                        var b = r.JsonBody();
                        var props = Json.GetString(b, "properties", "basic");
                        if (props != "none" && props != "basic" && props != "all") throw new BridgeException(400, "properties must be none, basic or all");
                        var o = new ExportOptions { Name = Json.GetString(b, "name"), OutDir = Json.GetString(b, "out_dir"), ExactDir = Json.GetString(b, "dir"), IncludeHidden = Json.GetBool(b, "include_hidden"), Properties = props,
                            MaxTriangles = (long)Json.GetNumber(b, "max_triangles", 150000000), Simplify = Json.GetString(b, "simplify", "none"),
                            MinSizeM = b.ContainsKey("min_size_m") ? Json.GetNumber(b, "min_size_m", 0) : (double?)null, DetailM = b.ContainsKey("detail_m") ? Json.GetNumber(b, "detail_m", 0) : (double?)null,
                            Instances = !b.ContainsKey("instances") || Json.GetBool(b, "instances"),
                            Format = Json.GetString(b, "format", "glb"), Batches = Json.GetString(b, "batches", "whole"), BatchMaxItems = (int)Json.GetNumber(b, "batch_max_items", 200000) };
                        var expect = Json.GetString(b, "expect_document");
                        var (job, isNew) = ExportJobs.Shared.Begin(Json.GetString(b, "request_id"), DateTime.UtcNow); // 409 while another export runs
                        if (!isNew) { var seen = job.ToJson(); seen["repeated"] = true; return seen; } // same request again: never a second export
                        o.Job = job;
                        var result = ExportJobs.Shared.Run(job, () => OnMain(() =>
                        {
                            if (!string.IsNullOrEmpty(expect) && ExportJobs.DocumentId(DocumentKey()) != expect)
                                throw new BridgeException(409, "the document open in Navisworks is not the one this export was meant for (expect_document differs); check Navisworks and ask again");
                            return Exporter.Export(o);
                        }));
                        if (result is Dictionary<string, object> d) { d["request_id"] = job.Id; d["state"] = "done"; }
                        return result;
                    }
                default:
                    if (r.Path.StartsWith("/api/render")) return Renderer.Handle(r, OnMain); // Navisworks' own renderer: Navisworks/Renderer.cs
                    throw new BridgeException(404, $"no such endpoint: {r.Method} {r.Path} (GET /api/health, /api/selection, /api/viewpoints, /api/project, /api/site, /api/redlines, /api/ui/commands; GET /api/export/status; POST /api/export, /api/export/cancel, /api/viewpoints/save, /api/render, /api/selection/footprint, /api/selection/set, /api/components, /api/sets/save, /api/appearance/colours, /api/ui/command, /api/ui/tree, /api/ui/invoke; see docs/NAVISWORKS-STUDIO.md)");
            }
        }
    }

    [Plugin("BIMjaBridge", "BMJR", DisplayName = "BIMja Render bridge", ToolTip = "Lets BIMja Render export the selection and read saved viewpoints, from this PC only")]
    public sealed class BridgePlugin : EventWatcherPlugin
    {
        public override void OnLoaded() => Bridge.Start();
        public override void OnUnloading() => Bridge.Stop();
    }

    [Plugin("BIMjaConnect", "BMJR", DisplayName = "BIMja: Connect", ToolTip = "Connect this model to a BIMja Render project and set up AI agents")]
    [AddInPlugin(AddInLocation.AddIn)]
    public sealed class ConnectCommand : AddInPlugin
    {
        public override int Execute(params string[] parameters)
        {
            try
            {
                Bridge.Start();
                var (folder, linked) = Bridge.Project();
                using (var pick = new FolderBrowserDialog { Description = "BIMja project folder for this model (scene, Fragments, viz edits and renders go here)", SelectedPath = folder, ShowNewFolderButton = true })
                {
                    Directory.CreateDirectory(folder);
                    if (pick.ShowDialog() != DialogResult.OK) return 0;
                    folder = pick.SelectedPath;
                }
                ProjectLinks.Set(ProjectLinks.DefaultPath, Bridge.DocumentKey(), folder);
                var (file, prefix) = Converter.Find();
                var mcp = file == null ? "(install BIMja Render first: see the repository README)" : Json.Write(new Dictionary<string, object>
                {
                    ["mcpServers"] = new Dictionary<string, object> { ["bimja-render"] = new Dictionary<string, object> { ["command"] = file, ["args"] = file == "node" ? new object[] { prefix.Trim().Trim('"'), "mcp" } : new object[] { "mcp" } } }
                }, true);
                Clipboard.SetText("BIMja project: " + folder + Environment.NewLine + "MCP server for your agent (Claude, Codex, Cursor, Gemini, ...):" + Environment.NewLine + mcp);
                MessageBox.Show($"Bridge: {Bridge.Status}\nProject folder: {folder}\nConverter: {(file == null ? "not found: set BIMJA_RENDER_CLI to bin\\bimja-render.mjs, or run npm link in the repo" : "found")}\n\n" +
                    "The project folder and the agent's MCP setup are on the clipboard. Next: select items and press \"BIMja: Send / Update scene\".", "BIMja Render");
                return 0;
            }
            catch (Exception e) { MessageBox.Show(e.Message, "BIMja Render"); return 1; }
        }
    }

    [Plugin("BIMjaExportBimja", "BMJR", DisplayName = "BIMja: Export .bimja", ToolTip = "Export the selected items as .bimja files for the BIMja rendering studio (whole, or one file per loaded model)")]
    [AddInPlugin(AddInLocation.AddIn)]
    public sealed class ExportBimjaCommand : AddInPlugin
    {
        public override int Execute(params string[] parameters)
        {
            try
            {
                var ask = MessageBox.Show("Export the selection as .bimja for the BIMja rendering studio.\n\nYes: one file per loaded model (batches, opened together in the studio)\nNo: one file for the whole selection\nCancel: stop",
                    "BIMja: Export .bimja", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                if (ask == DialogResult.Cancel) return 0;
                string outDir;
                using (var pick = new FolderBrowserDialog { Description = "Folder for the .bimja files (a new dated folder is made inside it)", ShowNewFolderButton = true,
                    SelectedPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "BIMja", "navisworks-exports") })
                {
                    Directory.CreateDirectory(pick.SelectedPath);
                    if (pick.ShowDialog() != DialogResult.OK) return 0;
                    outDir = pick.SelectedPath;
                }
                var (job, _) = ExportJobs.Shared.Begin("ribbon-bimja-" + DateTime.UtcNow.ToString("yyyyMMddHHmmss"), DateTime.UtcNow);
                var r = (Dictionary<string, object>)ExportJobs.Shared.Run(job, () => Exporter.Export(new ExportOptions { Format = "bimja", Batches = ask == DialogResult.Yes ? "models" : "whole", OutDir = outDir, Simplify = "auto", Job = job }));
                var files = (List<object>)r["files"]; var warnings = (List<object>)r["warnings"];
                var list = string.Join("\n", files.Cast<Dictionary<string, object>>().Select(f => $"  {Path.GetFileName((string)f["file"])}: {f["items"]:N0} items, {f["triangles"]:N0} triangles"));
                MessageBox.Show($"Wrote {files.Count} .bimja file(s) to\n{r["dir"]}\n\n{list}\n\nOpen them in the BIMja rendering studio (render.html): Open .bimja, and pick all files of the folder to see the batches together." +
                    (warnings.Count > 0 ? "\n\nCheck: " + string.Join("\n", warnings.Take(8)) : ""), "BIMja Render");
                try { Process.Start("explorer.exe", "\"" + r["dir"] + "\""); } catch (Exception) { }
                return 0;
            }
            catch (Exception e) { MessageBox.Show(e.Message, "BIMja Render"); return 1; }
        }
    }

    [Plugin("BIMjaSend", "BMJR", DisplayName = "BIMja: Send / Update scene", ToolTip = "Send the selected items to the linked BIMja project, replacing the last send; viz edits are kept")]
    [AddInPlugin(AddInLocation.AddIn)]
    public sealed class SendCommand : AddInPlugin
    {
        public override int Execute(params string[] parameters)
        {
            try
            {
                Bridge.Start();
                var (folder, linked) = Bridge.Project();
                if (!linked) ProjectLinks.Set(ProjectLinks.DefaultPath, Bridge.DocumentKey(), folder);
                var source = Path.Combine(folder, "source");
                var (job, _) = ExportJobs.Shared.Begin("ribbon-send-" + DateTime.UtcNow.ToString("yyyyMMddHHmmss"), DateTime.UtcNow); // API callers see it and get a 409, not a hang
                var r = (Dictionary<string, object>)ExportJobs.Shared.Run(job, () => Exporter.Export(new ExportOptions { ExactDir = source, Simplify = "auto", Job = job })); // auto: instances always; light (leave out under 5 cm, 5 mm detail) above 50,000 items
                var warnings = (List<object>)r["warnings"];
                var simplified = (long)r["instanced"] > 0 || (long)r["left_out_small"] > 0 ? $"\n{r["instanced"]:N0} repeated items sent as instances ({r["triangles_stored"]:N0} triangles stored); {r["left_out_small"]:N0} small items left out (simplify {r["simplify"]})." : "";
                var sent = $"Sent {r["items"]} items ({r["triangles"]:N0} triangles) and {r["viewpoints"]} saved viewpoints to\n{source}" + simplified + (warnings.Count > 0 ? "\n\nCheck: " + string.Join("\n", warnings) : "");
                var (file, prefix) = Converter.Find();
                if (file == null)
                {
                    MessageBox.Show(sent + "\n\nBIMja Render's converter was not found on this PC, so the scene is not updated yet. Ask your agent to run viz_project_update on\n" + folder +
                        "\nor set BIMJA_RENDER_CLI to bin\\bimja-render.mjs and send again.", "BIMja Render");
                    return 0;
                }
                var ui = Bridge.Ui;
                Task.Run(() =>
                {
                    string msg;
                    try
                    {
                        var (code, output, error) = Converter.Run(file, Converter.UpdateArguments(prefix, folder, source), TimeSpan.FromMinutes(120)); // about 5 min per 20M triangles on a 4-core PC
                        msg = code == 0 ? sent + "\n\nScene updated:\n" + Summary(output) : sent + "\n\nThe converter failed:\n" + (error.Length > 0 ? error : output);
                    }
                    catch (Exception e) { msg = sent + "\n\nThe converter could not run: " + e.Message; }
                    if (ui != null && !ui.IsDisposed) ui.BeginInvoke(new Action(() => MessageBox.Show(msg, "BIMja Render")));
                });
                return 0;
            }
            catch (Exception e) { MessageBox.Show(e.Message, "BIMja Render"); return 1; }
        }

        static string Summary(string output)
        {
            try
            {
                var o = (IDictionary<string, object>)Json.Parse(output);
                return $"{Json.GetString(o, "update")}: {Json.GetNumber(o, "elements", 0)} elements ({Json.GetNumber(o, "added", 0)} new, {Json.GetNumber(o, "removed", 0)} removed, {Json.GetNumber(o, "kept", 0)} kept)\n" +
                       $"Fragments: {Json.GetString(o, "fragments") ?? "not written (run npm install in BIMja Render)"}" +
                       (Json.GetNumber(o, "fragment_parts", 0) > 1 ? $" ({Json.GetNumber(o, "fragment_parts", 0)} parts: a heavy model, opened together in the viewer)" : "") + "\nViz edits kept.";
            }
            catch (Exception) { return output.Length > 800 ? output.Substring(0, 800) : output; }
        }
    }
}

// What Navisworks loads from this DLL. MIT licence, see LICENSE.
//  - BridgePlugin (loads with Navisworks): starts the local API on 127.0.0.1:7790 and writes
//    %LOCALAPPDATA%\BIMja\navisworks-bridge.json so BIMja Render's CLI and MCP server (and any agent using them) can find it.
//  - The buttons: Connect, Export BIMja, Send / Update and Project. They are on the BIMja ribbon tab (Ribbon.cs); the same
//    four are registered here as plain add-in buttons, which show on the "Tool add-ins" tab only when the BIMja tab is
//    missing. What they do is in Commands.cs.
//  - Navisworks' own renderer for the API (Renderer.cs); it has no button.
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
        /// <summary>The local API's address, or null when it is not running.</summary>
        internal static string Url => _server?.Url;
        /// <summary>For the connection window's heartbeat only (it asks its own API). Never shown, logged or copied.</summary>
        internal static string Token => _server?.Token;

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
                case "GET /api/materials": // the materials as they are now, for the studio's "Sync from Navisworks" (read only)
                    {
                        var scope = QueryValue(r, "scope"); var secs = double.TryParse(QueryValue(r, "max_seconds"), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out var ms) ? Math.Max(1, Math.Min(600, ms)) : 25;
                        if (scope == "auto" || scope == "") scope = null;
                        if (scope != null && scope != "all" && scope != "selection" && scope != "export") throw new BridgeException(400, "scope must be selection, export or all");
                        return OnMain(() => Exporter.Materials(scope, secs));
                    }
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
                            LineWidthM = b.ContainsKey("line_width_m") ? Json.GetNumber(b, "line_width_m", Linework.DefaultWidthM) : Linework.DefaultWidthM,
                            Format = Json.GetString(b, "format", "glb"), Batches = Json.GetString(b, "batches", "whole"), BatchMaxItems = (int)Json.GetNumber(b, "batch_max_items", 200000) };
                        if (!(o.LineWidthM >= 0.001 && o.LineWidthM <= 1)) throw new BridgeException(400, "line_width_m must be 0.001 to 1 (metres)");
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
                    throw new BridgeException(404, $"no such endpoint: {r.Method} {r.Path} (GET /api/health, /api/selection, /api/viewpoints, /api/project, /api/materials, /api/site, /api/redlines, /api/ui/commands; GET /api/export/status; POST /api/export, /api/export/cancel, /api/viewpoints/save, /api/render, /api/selection/footprint, /api/selection/set, /api/components, /api/sets/save, /api/appearance/colours, /api/ui/command, /api/ui/tree, /api/ui/invoke; see docs/NAVISWORKS-STUDIO.md)");
            }
        }
    }

    [Plugin("BIMjaBridge", "BMJR", DisplayName = "BIMja Render bridge", ToolTip = "Lets BIMja Render export the selection and read saved viewpoints, from this PC only")]
    public sealed class BridgePlugin : EventWatcherPlugin
    {
        public override void OnLoaded() => Bridge.Start();
        public override void OnUnloading() => Bridge.Stop();
    }

    // The four buttons as plain add-in buttons on the "Tool add-ins" tab. With the BIMja tab on the ribbon (Ribbon.cs) they
    // hide themselves; without it (a Navisworks release that does not build the tab) they are how the add-in is used.
    [Plugin("BIMjaConnect", "BMJR", DisplayName = "BIMja Connect", ToolTip = "Connect Navisworks to the BIMja rendering studio on this PC and open it")]
#if BIMJA_HIDE
    [AddInPlugin(AddInLocation.AddIn, LoadForCanExecute = true, CallCanExecute = CallCanExecute.Always)]
#else
    [AddInPlugin(AddInLocation.AddIn)]
#endif
    public sealed class ConnectCommand : AddInPlugin
    {
#if BIMJA_HIDE
        public override CommandState CanExecute() => RibbonState.FallbackState();
#endif
        public override int Execute(params string[] parameters) => Commands.Run(Commands.Connect);
    }

    [Plugin("BIMjaExportBimja", "BMJR", DisplayName = "Export BIMja", ToolTip = "Export the selection (or the whole model) as .bimja files for the rendering studio")]
#if BIMJA_HIDE
    [AddInPlugin(AddInLocation.AddIn, LoadForCanExecute = true, CallCanExecute = CallCanExecute.Always)]
#else
    [AddInPlugin(AddInLocation.AddIn)]
#endif
    public sealed class ExportBimjaCommand : AddInPlugin
    {
#if BIMJA_HIDE
        public override CommandState CanExecute() => RibbonState.FallbackState();
#endif
        public override int Execute(params string[] parameters) => Commands.Run(Commands.ExportBimja);
    }

    [Plugin("BIMjaSend", "BMJR", DisplayName = "BIMja Send / Update", ToolTip = "Export again and update the open studio page: geometry and properties are replaced, materials and views are kept")]
#if BIMJA_HIDE
    [AddInPlugin(AddInLocation.AddIn, LoadForCanExecute = true, CallCanExecute = CallCanExecute.Always)]
#else
    [AddInPlugin(AddInLocation.AddIn)]
#endif
    public sealed class SendCommand : AddInPlugin
    {
#if BIMJA_HIDE
        public override CommandState CanExecute() => RibbonState.FallbackState();
#endif
        public override int Execute(params string[] parameters) => Commands.Run(Commands.Send);
    }

    [Plugin("BIMjaProject", "BMJR", DisplayName = "BIMja Project", ToolTip = "Open a saved BIMja project (.BIMjaApp) or save this model, its exports and the studio setup as one")]
#if BIMJA_HIDE
    [AddInPlugin(AddInLocation.AddIn, LoadForCanExecute = true, CallCanExecute = CallCanExecute.Always)]
#else
    [AddInPlugin(AddInLocation.AddIn)]
#endif
    public sealed class ProjectCommand : AddInPlugin
    {
#if BIMJA_HIDE
        public override CommandState CanExecute() => RibbonState.FallbackState();
#endif
        public override int Execute(params string[] parameters) => Commands.Run(Commands.Project);
    }
}

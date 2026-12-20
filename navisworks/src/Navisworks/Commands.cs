// What the four BIMja buttons do (Connect, Export BIMja, Send / Update, Project). The buttons themselves are in Ribbon.cs
// (the BIMja tab) and Plugins.cs (the same four on the Tool add-ins tab, shown only when the BIMja tab is not there).
// Everything runs on Navisworks' main thread. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    static class Commands
    {
        internal const string Title = "BIMja";

        internal static int Run(Action a)
        {
            try { a(); return 0; }
            catch (Exception e) { MessageBox.Show(e.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Warning); return 1; }
        }

        internal static string DefaultExportFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "BIMja", "navisworks-exports");

        // ------------------------------------------------------------------ the studio on this PC

        static int Tabs(LocalReply r)
        {
            try { return r.Ok && Json.Parse(r.Body) is IDictionary<string, object> o ? (int)Json.GetNumber(o, "tabs", 0) : 0; }
            catch (FormatException) { return 0; }
        }

        /// <summary>
        /// Show files (and a saved studio project) in the rendering studio: the open studio page is updated in place; with no
        /// page open, one is opened in the browser; with no studio running, it is started from the folder the add-in was
        /// installed from. Returns one line that says what happened.
        /// </summary>
        internal static string ShowInStudio(string project, IList<string> files, string action)
        {
            files = files ?? new List<string>();
            var s = StudioLink.Running();
            if (s == null)
            {
                var root = StudioLink.InstallRoot();
                if (root == null)
                    return "The rendering studio is not running, and the BIMja folder it starts from was not found. Double-click START-RENDERING-STUDIO.cmd in the BIMja folder, then press the button again.";
                var psi = new ProcessStartInfo("cmd.exe", "/c \"\"" + StudioLink.StartScript(root) + "\"\"") { UseShellExecute = false, WorkingDirectory = root };
                foreach (var kv in StudioLink.StartEnvironment(project, files, Environment.GetEnvironmentVariable("BIMJA_FILES"))) psi.EnvironmentVariables[kv.Key] = kv.Value;
                Process.Start(psi);
                return "Starting the rendering studio: a window named \"BIMja Rendering Studio\" opens (keep it open) and the studio opens in your browser.";
            }
            int tabs;
            if (files.Count > 0 || project != null || action == "save") tabs = Tabs(StudioLink.Notify(s, action, files, project));
            else tabs = Tabs(LocalHttp.Get(s.Base, "/api/render-studio/live", s.Token));
            if (tabs > 0) return action == "save" ? "The open studio page saved its setup under that name." : files.Count > 0 ? "The open studio page was updated." : "The studio is open in your browser.";
            if (action == "save") return "No studio page is open, so the studio's setup was not saved. Open the studio and press Save project there.";
            Process.Start(new ProcessStartInfo(StudioLink.PageUrl(s, project, files)) { UseShellExecute = true });
            return "Opened the rendering studio in your browser.";
        }

        // ------------------------------------------------------------------ Connect

        internal static void Connect()
        {
            Bridge.Start();
            var studio = ShowInStudio(null, null, "open");
            var doc = NwApp.ActiveDocument;
            MessageBox.Show(
                "Navisworks: " + (Bridge.Running ? "connected (this PC only)" : Bridge.Status) + "\n" +
                "Model: " + (doc == null ? "none open" : string.IsNullOrEmpty(doc.FileName) ? doc.Title : Path.GetFileName(doc.FileName)) + "\n" +
                "Studio: " + studio + "\n\n" +
                "Next:\n" +
                "  Export BIMja: writes the selection (or the whole model) as .bimja files.\n" +
                "  Send / Update: exports again and updates the open studio page.\n" +
                "  In the studio, Materials > Sync from Navisworks reads this model's materials as they are now.",
                Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        // ------------------------------------------------------------------ Export BIMja and Send / Update

        static string Summary(Dictionary<string, object> r)
        {
            var files = (List<object>)r["files"]; var warnings = (List<object>)r["warnings"];
            var list = string.Join("\n", files.Cast<Dictionary<string, object>>().Take(12).Select(f => $"  {Path.GetFileName((string)f["file"])}: {f["items"]:N0} items, {f["triangles"]:N0} triangles"));
            return $"{files.Count} .bimja file(s) in\n{r["dir"]}\n\n{list}" + (files.Count > 12 ? $"\n  and {files.Count - 12} more" : "") +
                   (warnings.Count > 0 ? "\n\nCheck:\n" + string.Join("\n", warnings.Take(8).Select(w => "  " + w)) : "");
        }

        static Dictionary<string, object> ExportNow(string batches, string outDir, string tag)
        {
            var (job, _) = ExportJobs.Shared.Begin("ribbon-" + tag + "-" + DateTime.UtcNow.ToString("yyyyMMddHHmmss"), DateTime.UtcNow); // API callers see it and get a 409, not a hang
            var r = (Dictionary<string, object>)ExportJobs.Shared.Run(job, () => Exporter.Export(new ExportOptions { Format = "bimja", Batches = batches, OutDir = outDir, Simplify = "auto", Job = job, WholeWhenNothingSelected = true }));
            var files = ((List<object>)r["files"]).Cast<Dictionary<string, object>>().Select(f => (string)f["file"]).ToList();
            try { AppState.SetLastExport(AppState.DefaultPath, Bridge.DocumentKey(), (string)r["dir"], files, batches); } catch (Exception) { /* remembering the export must never fail it */ }
            return r;
        }

        static List<string> Files(Dictionary<string, object> r) => ((List<object>)r["files"]).Cast<Dictionary<string, object>>().Select(f => (string)f["file"]).ToList();

        internal static void ExportBimja()
        {
            var doc = NwApp.ActiveDocument ?? throw new BridgeException(409, "Open a model in Navisworks first.");
            var what = doc.CurrentSelection.SelectedItems.Count == 0 ? "Nothing is selected, so the whole model is exported (hidden items are left out)." : "The selected items are exported.";
            var ask = MessageBox.Show(what + "\n\nYes: one .bimja file per loaded model (add them to the studio one by one)\nNo: one .bimja file for everything\nCancel: stop",
                "Export BIMja", MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
            if (ask == DialogResult.Cancel) return;
            string outDir;
            using (var pick = new FolderBrowserDialog { Description = "Folder for the .bimja files (a new dated folder is made inside it)", ShowNewFolderButton = true, SelectedPath = DefaultExportFolder })
            {
                Directory.CreateDirectory(pick.SelectedPath);
                if (pick.ShowDialog() != DialogResult.OK) return;
                outDir = pick.SelectedPath;
            }
            var r = ExportNow(ask == DialogResult.Yes ? "models" : "whole", outDir, "bimja");
            var open = MessageBox.Show("Exported " + Summary(r) + "\n\nShow them in the rendering studio now?\n(Yes: models with the same name are replaced, the others are added. No: add them later with Library or Add model.)",
                "Export BIMja", MessageBoxButtons.YesNo, MessageBoxIcon.Information);
            if (open == DialogResult.Yes) MessageBox.Show(ShowInStudio(null, Files(r), "update"), Title);
            else { try { Process.Start("explorer.exe", "\"" + r["dir"] + "\""); } catch (Exception) { } }
        }

        internal static void Send()
        {
            Bridge.Start();
            var last = AppState.LastExport(AppState.DefaultPath, Bridge.DocumentKey());
            string parent = DefaultExportFolder;
            try { if (last?.dir != null && Directory.Exists(Path.GetDirectoryName(last.Value.dir))) parent = Path.GetDirectoryName(last.Value.dir); } catch (ArgumentException) { }
            Directory.CreateDirectory(parent);
            var r = ExportNow(last?.batches ?? "models", parent, "send");
            var studio = ShowInStudio(null, Files(r), "update");
            MessageBox.Show("Sent " + Summary(r) + "\n\n" + studio + "\nMaterials, light, views and videos set in the studio are kept.", Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        // ------------------------------------------------------------------ Project

        internal static void Project()
        {
            Bridge.Start();
            using (var d = new ProjectDialog()) d.ShowDialog();
        }

        /// <summary>The project as it is now: the open Navisworks file, its last .bimja export and the linked folder.</summary>
        internal static AppProject CurrentProject(string name)
        {
            var doc = NwApp.ActiveDocument ?? throw new BridgeException(409, "Open a model in Navisworks first.");
            var key = Bridge.DocumentKey(); var last = AppState.LastExport(AppState.DefaultPath, key);
            return new AppProject
            {
                Name = name, StudioProject = AppProject.SafeName(name), NavisworksFile = string.IsNullOrEmpty(doc.FileName) ? null : Path.GetFullPath(doc.FileName),
                ProjectFolder = ProjectLinks.Get(ProjectLinks.DefaultPath, key), Batches = last?.batches ?? "models", Exports = last?.files ?? new List<string>(), Saved = DateTime.UtcNow.ToString("o"),
            };
        }

        /// <summary>Save the current setup as a .BIMjaApp file and have the open studio page save its side under the same name.</summary>
        internal static string SaveProject(string file)
        {
            var p = CurrentProject(Path.GetFileNameWithoutExtension(file));
            p.Write(file); AppState.AddRecent(AppState.DefaultPath, file);
            var studio = StudioLink.Running() != null ? ShowInStudio(p.StudioProject, new List<string>(), "save") : "The studio is not running: open it and press Save project there to keep materials, light, views and videos.";
            return $"Saved {Path.GetFileName(file)}\n\nNavisworks file: {(p.NavisworksFile ?? "not saved yet (save the Navisworks file, then save the project again)")}\n.bimja files: {p.Exports.Count}" +
                   (p.Exports.Count == 0 ? " (press Export BIMja first, then save the project again)" : "") + $"\nStudio: {studio}";
        }

        /// <summary>Open a file in the document window (Document.OpenFile, or TryOpenFile), found by name so that the add-in
        /// still compiles and loads on a Navisworks release whose API names it differently.</summary>
        static bool OpenInNavisworks(object doc, string file)
        {
            foreach (var name in new[] { "OpenFile", "TryOpenFile" })
            {
                var m = doc.GetType().GetMethod(name, new[] { typeof(string) }); if (m == null) continue;
                try { var r = m.Invoke(doc, new object[] { file }); return !(r is bool ok) || ok; }
                catch (System.Reflection.TargetInvocationException e) { throw new BridgeException(500, "Navisworks could not open " + file + ": " + (e.InnerException ?? e).Message); }
            }
            return false;
        }

        /// <summary>Open a .BIMjaApp file: its Navisworks file (when another one is open) and the studio on its project.</summary>
        internal static string OpenProject(string file)
        {
            var p = AppProject.Read(file); var notes = new List<string>();
            var doc = NwApp.ActiveDocument;
            var open = doc == null || string.IsNullOrEmpty(doc.FileName) ? null : Path.GetFullPath(doc.FileName);
            if (!string.IsNullOrEmpty(p.NavisworksFile) && !string.Equals(open, p.NavisworksFile, StringComparison.OrdinalIgnoreCase))
            {
                if (!File.Exists(p.NavisworksFile)) notes.Add("The Navisworks file was not found: " + p.NavisworksFile);
                else if (doc == null) notes.Add("No document window is open in Navisworks, so the model was not opened: " + p.NavisworksFile);
                else if (MessageBox.Show("Open this model in Navisworks?\n" + p.NavisworksFile + "\n\nThe model open now is closed. Save it first if you changed it.", Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) == DialogResult.OK)
                { if (!OpenInNavisworks(doc, p.NavisworksFile)) notes.Add("Navisworks could not open the model from here: open it with Navisworks' own Open, then open the project again.\n" + p.NavisworksFile); }
                else notes.Add("The Navisworks model was left as it is.");
            }
            var files = p.Exports.Where(File.Exists).ToList();
            if (files.Count < p.Exports.Count) notes.Add($"{p.Exports.Count - files.Count} .bimja file(s) of this project were not found (moved or deleted): export again.");
            try
            {
                var key = Bridge.DocumentKey();
                if (files.Count > 0) AppState.SetLastExport(AppState.DefaultPath, key, Path.GetDirectoryName(files[0]), files, p.Batches);
                if (!string.IsNullOrEmpty(p.ProjectFolder) && Directory.Exists(p.ProjectFolder)) ProjectLinks.Set(ProjectLinks.DefaultPath, key, p.ProjectFolder);
            }
            catch (BridgeException) { /* no document open: nothing to link */ }
            AppState.AddRecent(AppState.DefaultPath, file);
            notes.Insert(0, ShowInStudio(p.StudioProject, files, "open"));
            return $"Project {p.Name}\n\n" + string.Join("\n", notes);
        }
    }
}

// Renders with Navisworks' own renderers through its image and animation exporters (the same ones as Output > Image and
// Output > Animation), so agents can make stills and walkthrough frames from Navisworks itself:
//  - stills:    saved viewpoints or cameras -> one PNG/JPEG each, through the image exporter ("lcodpimage")
//  - frames:    a camera per frame (BIMja Render expands walkthrough paths) -> frame_00000.png ...; BIMja Render makes the MP4
//  - animation: a saved viewpoint animation -> AVI or an image sequence, through the animation exporter ("lcodpanim")
// Renderer: "autodesk" (ray trace with the render style and materials set in Navisworks), "viewport" (fast), or "dialog".
// What the API cannot do: set Autodesk Rendering materials, lights, environment, sun or the ray-trace quality preset.
// Those are set by a person in Navisworks' Autodesk Rendering window (and saved in the NWF/NWD); every render uses them.
// Long jobs run one frame per main-thread message, so Navisworks stays usable between frames and a job can be cancelled.
// Everything that touches Navisworks runs on its main thread. MIT licence, see LICENSE.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.ComApi;
using Autodesk.Navisworks.Api.Interop.ComApi;
using Autodesk.Navisworks.Api.Plugins;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    static class Renderer
    {
        internal const string ImagePlugin = "lcodpimage", AnimationPlugin = "lcodpanim";
        internal static readonly RenderJobs Jobs = new RenderJobs();

        static Document Doc => NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");

        /// <summary>The bridge's /api/render endpoints. `onMain` runs work on Navisworks' main thread.</summary>
        internal static object Handle(BridgeRequest r, Func<Func<object>, object> onMain)
        {
            switch (r.Method + " " + r.Path)
            {
                case "GET /api/render/options": return onMain(Options);
                case "POST /api/render/learn": return onMain(Learn);
                case "POST /api/render": { var req = RenderRequest.Parse(r.JsonBody()); return onMain(() => Start(req)); }
                case "GET /api/render/jobs": return new Dictionary<string, object> { ["jobs"] = Jobs.All() };
                case "GET /api/render/job": return Jobs.Get(QueryValue(r.Query, "id")).Public();
                case "POST /api/render/cancel": { var j = Jobs.Get(Json.GetString(r.JsonBody(), "id")); j.Cancel(); return j.Public(); }
                default: throw new BridgeException(404, $"no such endpoint: {r.Method} {r.Path} (GET /api/render/options, /api/render/jobs, /api/render/job?id=; POST /api/render, /api/render/learn, /api/render/cancel)");
            }
        }

        static string QueryValue(string query, string key)
        {
            foreach (var part in (query ?? "").Split('&'))
            {
                var eq = part.IndexOf('='); if (eq <= 0) continue;
                if (Uri.UnescapeDataString(part.Substring(0, eq)) == key) return Uri.UnescapeDataString(part.Substring(eq + 1).Replace('+', ' '));
            }
            return null;
        }

        // ------------------------------------------------------------------ exporter options (read, learn, set)
        /// <summary>The image and animation exporters' options and dialog stores, so a person or agent can see the ids this Navisworks uses.</summary>
        internal static object Options()
        {
            var o = new Dictionary<string, object>
            {
                ["navisworks"] = Exporter.NavisworksVersion, ["learned_autodesk_renderer_id"] = Renderers.LearnedAutodesk(Renderers.DefaultPath), ["viewport_renderer_id"] = Renderers.Viewport,
                ["note"] = "options = what a call starts from (GetIOPluginOptions); dialog = what the Output > Image / Animation dialogs last used (PluginOptions).",
            };
            foreach (var plugin in new[] { ImagePlugin, AnimationPlugin })
            {
                var p = new Dictionary<string, object>();
                try { p["options"] = Describe(ComApiBridge.State.GetIOPluginOptions(plugin), 0); } catch (Exception e) { p["options_error"] = e.Message; }
                try { p["dialog"] = Describe(ComApiBridge.State.get_PluginOptions(plugin), 0); } catch (Exception e) { p["dialog_error"] = e.Message; }
                o[plugin] = p;
            }
            return o;
        }

        static List<object> Describe(InwOaPropertyVec vec, int depth)
        {
            var list = new List<object>(); if (vec == null) return list;
            object props = null;
            try
            {
                props = vec.Properties();
                foreach (InwOaProperty p in (IEnumerable)props)
                {
                    object value = null;
                    try
                    {
                        value = p.value; var nested = value as InwOaPropertyVec;
                        var d = new Dictionary<string, object> { ["name"] = p.name, ["label"] = SafeText(p.UserName) };
                        if (nested != null) { d["options"] = depth < 2 ? Describe(nested, depth + 1) : null; }
                        else { d["value"] = value is string || value is bool || value is int || value is double || value is float ? value : SafeText(value?.ToString()); d["type"] = value?.GetType().Name; }
                        list.Add(d);
                        if (list.Count >= 200) break;
                    }
                    finally { Release(value); Release(p); }
                }
            }
            finally { Release(props); Release(vec); }
            return list;
        }

        static string SafeText(string s) => s == null ? null : s.Length > 200 ? s.Substring(0, 200) : s;

        /// <summary>Read the Image Export dialog's renderer and keep it as the Autodesk renderer id when it is not the viewport one.</summary>
        internal static object Learn()
        {
            var dialog = StoredValue(ImagePlugin, "renderer"); string io = null;
            var vec = ComApiBridge.State.GetIOPluginOptions(ImagePlugin);
            try { io = Find(vec, "export.image.renderer")?.ToString(); } finally { Release(vec); }
            var candidate = new[] { dialog, io }.FirstOrDefault(v => !string.IsNullOrEmpty(v) && !Renderers.IsViewport(v));
            var learned = Renderers.Learn(Renderers.DefaultPath, candidate, Exporter.NavisworksVersion);
            return new Dictionary<string, object>
            {
                ["learned"] = learned, ["dialog_renderer"] = dialog, ["export_renderer"] = io, ["file"] = learned != null ? Renderers.DefaultPath : null,
                ["next"] = learned != null ? "Render with renderer \"autodesk\" now." :
                    "The Image Export dialog still holds the viewport renderer. In Navisworks: Output > Image, set Renderer to Autodesk, press OK and save one picture, then learn again.",
            };
        }

        static string StoredValue(string plugin, string key)
        {
            var vec = ComApiBridge.State.get_PluginOptions(plugin);
            try { return Find(vec, key)?.ToString(); } finally { Release(vec); }
        }

        static object Find(InwOaPropertyVec vec, string name)
        {
            if (vec == null) return null; object props = null;
            try
            {
                props = vec.Properties();
                foreach (InwOaProperty p in (IEnumerable)props) { try { if (p.name == name) return p.value; } finally { Release(p); } }
                return null;
            }
            finally { Release(props); }
        }

        /// <summary>Set (or add) one option in a vector that a call will use.</summary>
        static void Set(InwOaPropertyVec vec, string name, object value)
        {
            var props = vec.Properties();
            try
            {
                foreach (InwOaProperty p in (IEnumerable)props)
                {
                    try { if (p.name == name) { p.value = value; return; } } finally { Release(p); }
                }
                var added = (InwOaProperty)ComApiBridge.State.ObjectFactory(nwEObjectType.eObjectType_nwOaProperty, null, null);
                try { added.name = name; added.value = value; props.Add(added); } finally { Release(added); }
            }
            finally { Release(props); }
        }

        static Dictionary<string, object> Snapshot(string plugin)
        {
            var d = new Dictionary<string, object>(StringComparer.Ordinal); InwOaPropertyVec vec = null; object props = null;
            try
            {
                vec = ComApiBridge.State.get_PluginOptions(plugin); if (vec == null) return null;
                props = vec.Properties();
                foreach (InwOaProperty p in (IEnumerable)props) { try { var v = p.value; if (v == null || !Marshal.IsComObject(v)) d[p.name] = v; else Release(v); } finally { Release(p); } }
                return d;
            }
            catch (Exception) { return null; }
            finally { Release(props); Release(vec); }
        }

        /// <summary>Put the dialog's stored options back as they were before a job (exports can change them).</summary>
        static void Restore(string plugin, Dictionary<string, object> before, RenderJob job)
        {
            if (before == null) return;
            var now = Snapshot(plugin); if (now == null) return;
            foreach (var kv in before.Where(kv => !now.TryGetValue(kv.Key, out var v) || !Equals(v, kv.Value)))
            {
                InwOaPropertyVec vec = null;
                try { vec = ComApiBridge.State.get_PluginOptions(plugin); Set(vec, kv.Key, kv.Value); ComApiBridge.State.set_PluginOptions(plugin, vec); }
                catch (Exception e) { job.Warn($"could not put the {plugin} dialog's '{kv.Key}' back: {e.Message}"); }
                finally { Release(vec); }
            }
        }

        static void Release(object o)
        {
            try { if (o != null && Marshal.IsComObject(o)) Marshal.ReleaseComObject(o); } catch (Exception) { }
        }

        // ------------------------------------------------------------------ saved viewpoints and animations
        /// <summary>A saved item by "Folder/Name" path, or by name when only one item has it. Also returns the child index at each level.</summary>
        internal static (SavedItem item, List<int> indices, List<string> names) FindSaved(Document doc, string spec, Func<SavedItem, bool> want, string what)
        {
            var parts = spec.Split('/').Select(s => s.Trim()).Where(s => s.Length > 0).ToArray();
            var hits = new List<(SavedItem, List<int>, List<string>)>();
            void Walk(GroupItem g, List<int> idx, List<string> names)
            {
                int i = 0;
                foreach (SavedItem c in g.Children)
                {
                    var ci = new List<int>(idx) { i }; var cn = new List<string>(names) { c.DisplayName }; i++;
                    if (want(c) && (parts.Length == 1 ? c.DisplayName == parts[0] : cn.SequenceEqual(parts))) hits.Add((c, ci, cn));
                    if (c is GroupItem sub && !(c is SavedViewpointAnimation && want(c))) Walk(sub, ci, cn);
                }
            }
            Walk(doc.SavedViewpoints.RootItem, new List<int>(), new List<string>());
            if (hits.Count == 0) throw new BridgeException(404, $"no saved {what} named \"{spec}\" (see navisworks_viewpoints)");
            if (hits.Count > 1) throw new BridgeException(409, $"{hits.Count} saved {what}s are named \"{spec}\"; give the folder path, e.g. Folder/{parts.Last()}");
            return hits[0];
        }

        /// <summary>The COM saved view at the same place in the tree (the COM and .NET trees list children in the same order).</summary>
        static InwOpAnimView FindComAnimation(object views, List<int> indices, List<string> names, int depth)
        {
            int i = 0;
            foreach (InwOpSavedView v in (IEnumerable)views)
            {
                if (i++ != indices[depth]) { Release(v); continue; }
                if (v.name != names[depth]) { Release(v); return null; }
                if (depth == indices.Count - 1) return v.Type == nwESavedViewType.eSavedViewType_Anim ? (InwOpAnimView)v : null;
                if (v.Type != nwESavedViewType.eSavedViewType_Folder) { Release(v); return null; }
                object children = null;
                try { children = ((InwOpFolderView)v).SavedViews(); return FindComAnimation(children, indices, names, depth + 1); }
                finally { Release(children); Release(v); }
            }
            return null;
        }

        static void Apply(Document doc, RenderShot s, double toMetres)
        {
            if (s.Current) return;
            if (s.Viewpoint != null)
            {
                var (item, _, _) = FindSaved(doc, s.Viewpoint, x => x is SavedViewpoint, "viewpoint");
                doc.SavedViewpoints.CurrentSavedViewpoint = item; return;
            }
            var p = RenderCamera.ToModelUnits(s.Position, toMetres);
            var vp = doc.CurrentViewpoint.CreateCopy();
            vp.Projection = ViewpointProjection.Perspective;
            vp.Position = new Point3D(p[0], p[1], p[2]);
            vp.Rotation = new Rotation3D(s.Rotation[0], s.Rotation[1], s.Rotation[2], s.Rotation[3]);
            vp.HeightField = RenderCamera.FovRadians(s.FovDeg);
            doc.CurrentViewpoint.CopyFrom(vp);
        }

        // ------------------------------------------------------------------ jobs
        internal static object Start(RenderRequest req)
        {
            var doc = Doc; var key = Bridge.DocumentKey();
            var parent = req.OutDir ?? Path.Combine(Bridge.Project().folder, "renders", "navisworks");
            var rendererId = Renderers.Resolve(req, Renderers.LearnedAutodesk(Renderers.DefaultPath));
            (SavedItem item, List<int> indices, List<string> names) anim = default;
            if (req.Kind == "animation") anim = FindSaved(doc, req.Animation, x => x is SavedViewpointAnimation, "viewpoint animation");
            else foreach (var s in req.Shots.Where(s => s.Viewpoint != null)) FindSaved(doc, s.Viewpoint, x => x is SavedViewpoint, "viewpoint"); // fail before anything starts
            var dir = RenderFolders.ForJob(parent, req.Name, DateTime.Now);
            var job = Jobs.Add(req, dir); job.Start(rendererId);
            if (rendererId == null) job.Warn("renderer \"dialog\": the renderer last chosen in Output > Image / Animation is used");
            if (!Renderers.IsViewport(rendererId)) job.Warn("Autodesk renders use the materials, lights, environment and render style set in Navisworks' Autodesk Rendering window");
            WriteJobFile(job);
            var ui = Bridge.Ui ?? throw new BridgeException(503, "the bridge is not running");
            if (req.Kind == "animation") ui.BeginInvoke(new Action(() => RunAnimation(job, key, anim.item, anim.indices, anim.names)));
            else
            {
                var original = doc.CurrentViewpoint.CreateCopy(); var store = Snapshot(ImagePlugin); var toMetres = UnitConversion.ScaleFactor(doc.Units, Units.Meters);
                ui.BeginInvoke(new Action(() => Step(job, key, 0, toMetres, original, store)));
            }
            return job.Public();
        }

        static void Step(RenderJob job, string key, int i, double toMetres, Viewpoint original, Dictionary<string, object> store)
        {
            var r = job.Request;
            if (job.CancelRequested || i >= r.Shots.Count) { End(job, original, store, null); return; }
            try
            {
                if (Bridge.DocumentKey() != key) throw new BridgeException(409, "the open Navisworks file changed during the render");
                var doc = Doc; var shot = r.Shots[i];
                Apply(doc, shot, toMetres);
                var file = Path.Combine(job.Dir, shot.Name + "." + r.Format); var sw = Stopwatch.StartNew();
                ExportImage(file, r, job.RendererId);
                job.Frame(file, sw.Elapsed.TotalSeconds, new FileInfo(file).Length);
            }
            catch (Exception e) { End(job, original, store, e.Message); return; }
            var ui = Bridge.Ui; if (ui == null || ui.IsDisposed) { job.Finish("Navisworks is closing"); return; }
            ui.BeginInvoke(new Action(() => Step(job, key, i + 1, toMetres, original, store))); // next frame after Navisworks handles its own messages
        }

        static void End(RenderJob job, Viewpoint original, Dictionary<string, object> store, string error)
        {
            try { NwApp.ActiveDocument?.CurrentViewpoint.CopyFrom(original); } catch (Exception e) { job.Warn("could not go back to the view before the render: " + e.Message); }
            try { Restore(ImagePlugin, store, job); } catch (Exception e) { job.Warn(e.Message); }
            job.Finish(error); WriteJobFile(job);
        }

        static void ExportImage(string file, RenderRequest r, string rendererId)
        {
            var state = ComApiBridge.State; var vec = state.GetIOPluginOptions(ImagePlugin);
            try
            {
                Set(vec, "export.image.format", RenderRequest.ImageFormatId(r.Format));
                Set(vec, "export.image.width", r.Width); Set(vec, "export.image.height", r.Height);
                if (rendererId != null) Set(vec, "export.image.renderer", rendererId);
                if (Renderers.IsViewport(rendererId)) Set(vec, "export.image.anti-alias.level", r.AntiAlias);
                var status = state.DriveIOPlugin(ImagePlugin, file, vec);
                if (status != nwEExportStatus.eExport_OK) throw new BridgeException(500, "Navisworks' image exporter returned " + status);
                if (!File.Exists(file)) throw new BridgeException(500, "Navisworks' image exporter finished but wrote no file");
            }
            finally { Release(vec); }
        }

        static void RunAnimation(RenderJob job, string key, SavedItem item, List<int> indices, List<string> names)
        {
            var r = job.Request; var state = ComApiBridge.State; InwOpAnimView view = null, previous = null; object views = null; InwOaPropertyVec vec = null;
            var store = Snapshot(AnimationPlugin); string error = null;
            try
            {
                if (Bridge.DocumentKey() != key) throw new BridgeException(409, "the open Navisworks file changed before the render started");
                views = state.SavedViews();
                view = FindComAnimation(views, indices, names, 0) ?? throw new BridgeException(409, "the animation was found in the Saved Viewpoints window but not through Navisworks' COM API");
                previous = state.CurrentAnimation; state.CurrentAnimation = view;
                vec = state.GetIOPluginOptions(AnimationPlugin);
                Set(vec, "export.image.format", RenderRequest.AnimationFormatId(r.Format));
                Set(vec, "export.image.width", r.Width); Set(vec, "export.image.height", r.Height); Set(vec, "export.anim.fps", (int)Math.Round(r.Fps));
                if (job.RendererId != null) Set(vec, "export.image.renderer", job.RendererId);
                if (Renderers.IsViewport(job.RendererId)) Set(vec, "export.image.anti-alias.level", r.AntiAlias);
                var stem = BridgeFile.SafeName(item.DisplayName);
                var file = Path.Combine(job.Dir, r.Format == "avi" ? stem + ".avi" : stem + "_." + r.Format); // Navisworks numbers image frames after the underscore
                var sw = Stopwatch.StartNew();
                var status = state.DriveIOPlugin(AnimationPlugin, file, vec); // blocks Navisworks until the whole animation is written
                var written = Directory.GetFiles(job.Dir).Where(f => Path.GetFileName(f).StartsWith(stem, StringComparison.OrdinalIgnoreCase)).OrderBy(f => f, StringComparer.Ordinal).ToList();
                foreach (var f in written) job.Frame(f, sw.Elapsed.TotalSeconds / Math.Max(1, written.Count), new FileInfo(f).Length);
                if (status != nwEExportStatus.eExport_OK) error = "Navisworks' animation exporter returned " + status + (written.Count > 0 ? $" after writing {written.Count} file(s)" : "");
                else if (written.Count == 0) error = "Navisworks' animation exporter finished but wrote no files";
            }
            catch (Exception e) { error = e.Message; }
            finally
            {
                try { if (previous != null) state.CurrentAnimation = previous; } catch (Exception e) { job.Warn("could not reselect the animation that was current before: " + e.Message); }
                Release(vec); Release(previous); Release(view); Release(views);
                try { Restore(AnimationPlugin, store, job); } catch (Exception e) { job.Warn(e.Message); }
            }
            job.Finish(error); WriteJobFile(job);
        }

        static void WriteJobFile(RenderJob job)
        {
            try { File.WriteAllText(Path.Combine(job.Dir, "render-job.json"), Json.Write(job.Public(), indent: true), new UTF8Encoding(false)); }
            catch (Exception e) { job.Warn("could not write render-job.json: " + e.Message); }
        }

        // ------------------------------------------------------------------ ribbon
        internal static string Describe(RenderJob j) => $"{j.Request.Kind} job {j.Id}: {j.State}, {j.Done} of {j.Total}";
    }

    [Plugin("BIMjaRender", "BMJR", DisplayName = "BIMja: Render view", ToolTip = "Render the current view with Navisworks' Autodesk renderer (1920 x 1080 PNG) into the linked BIMja project")]
    [AddInPlugin(AddInLocation.AddIn)]
    public sealed class RenderViewCommand : AddInPlugin
    {
        public override int Execute(params string[] parameters)
        {
            try
            {
                Bridge.Start();
                var running = Renderer.Jobs.Running();
                if (running != null)
                {
                    if (MessageBox.Show(Renderer.Describe(running) + "\n\nCancel it?", "BIMja Render", MessageBoxButtons.YesNo) == DialogResult.Yes) running.Cancel();
                    return 0;
                }
                var learned = Renderers.LearnedAutodesk(Renderers.DefaultPath);
                if (learned == null) { try { Renderer.Learn(); learned = Renderers.LearnedAutodesk(Renderers.DefaultPath); } catch (Exception) { } }
                var req = new RenderRequest { Kind = "stills", Name = "view", Renderer = learned != null ? "autodesk" : "dialog" };
                req.Shots.Add(new RenderShot { Name = "view-" + DateTime.Now.ToString("HHmmss"), Current = true });
                var job = (Dictionary<string, object>)Renderer.Start(req);
                MessageBox.Show($"Rendering the current view into\n{job["dir"]}\n\n" + (learned != null ? "Renderer: Autodesk (ray trace)." :
                    "Renderer: the one last chosen in Output > Image. To always use Autodesk: Output > Image, Renderer Autodesk, save one picture once.") +
                    "\nMaterials, lights and quality come from the Autodesk Rendering window. Press this button again to see progress or cancel.", "BIMja Render");
                return 0;
            }
            catch (Exception e) { MessageBox.Show(e.Message, "BIMja Render"); return 1; }
        }
    }
}

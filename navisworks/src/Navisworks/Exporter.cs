// Exports the current selection to a folder (model.glb, manifest.json, viewpoints.json), and answers the bridge's
// read-only questions (selection, saved viewpoints). Everything here runs on Navisworks' main thread.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Autodesk.Navisworks.Api;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    public sealed class ExportOptions
    {
        public string Name;              // folder name prefix (default: the document's title)
        public string OutDir;            // parent folder (default Documents\BIMja\navisworks-exports); a new dated folder is made in it
        public string ExactDir;          // or: write straight into this folder (a BIMja project's source folder), replacing the last send
        public bool IncludeHidden;       // export hidden items too
        public string Properties = "basic"; // none | basic | all
        public long MaxTriangles = 150000000; // triangles the GLB stores (an instance stores none of its own); a GLB still stops at 4 GB
        public string Simplify = "none";      // none | auto | light | strong (see Core/Simplifier.cs); the Send button uses auto
        public double? MinSizeM;              // leave out items smaller than this (metres); overrides the preset
        public double? DetailM;               // merge corners closer than this (metres); overrides the preset
        public bool Instances = true;         // repeated parts become instances (lossless)
        public string Format = "glb";         // glb (model.glb, for Send scene) | bimja (.bimja files for the local rendering studio, see docs/BIMJA-FORMAT.md)
        public string Batches = "whole";      // .bimja only: whole (one file) | models (one file per loaded model / NWC) | items (one file per batch_max_items items)
        public int BatchMaxItems = 200000;
        public ExportJob Job;                 // the bridge's job for this export (request id, cancel); null for the ribbon buttons
        public bool WholeWhenNothingSelected; // the ribbon buttons: with nothing selected, export the whole model
        public List<ModelItem> Roots;         // export these items (and everything under them) instead of the selection: what Send / Update remembered
        public IDictionary<string, KnownPart> Known; // .bimja only: batches as they were exported last time; one with the same signature is not exported again
        internal MaterialFinder Finder;       // set by the export: material names, also from the branch a material was assigned to
    }

    public static class Exporter
    {
        public static string NavisworksVersion => typeof(NwApp).Assembly.GetName().Version.ToString();

        static Document Doc => NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");

        /// <summary>Metres per model unit.</summary>
        static double Scale(Document doc) => UnitConversion.ScaleFactor(doc.Units, Units.Meters);

        /// <summary>Items with geometry in the selection (each selected item and everything under it).</summary>
        internal static List<ModelItem> GeometryItems(Document doc, bool includeHidden, bool wholeWhenNothingSelected = false)
        {
            var seen = new HashSet<ModelItem>(); var list = new List<ModelItem>();
            foreach (ModelItem sel in Roots(doc, wholeWhenNothingSelected))
                foreach (ModelItem it in sel.DescendantsAndSelf)
                {
                    if (!it.HasGeometry || !seen.Add(it)) continue;
                    if (!includeHidden && it.AncestorsAndSelf.Any(a => a.IsHidden)) continue;
                    list.Add(it);
                }
            return list;
        }

        /// <summary>Items with geometry under these roots, hidden ones left out unless asked for.</summary>
        internal static List<ModelItem> GeometryItems(IEnumerable<ModelItem> roots, bool includeHidden)
        {
            var seen = new HashSet<ModelItem>(); var list = new List<ModelItem>();
            foreach (ModelItem sel in roots)
                foreach (ModelItem it in sel.DescendantsAndSelf)
                {
                    if (!it.HasGeometry || !seen.Add(it)) continue;
                    if (!includeHidden && it.AncestorsAndSelf.Any(a => a.IsHidden)) continue;
                    list.Add(it);
                }
            return list;
        }

        /// <summary>What this export starts from: the roots it was given, else the selection (or the loaded models).</summary>
        static List<ModelItem> RootsOf(Document doc, ExportOptions o) => o.Roots != null && o.Roots.Count > 0 ? o.Roots : Roots(doc, o.WholeWhenNothingSelected).ToList();

        /// <summary>The box around roots, in model units (null when none has a box).</summary>
        static double[] BoxOf(IEnumerable<ModelItem> roots)
        {
            double[] all = null;
            foreach (ModelItem root in roots)
            {
                var b = Geometry.Box(root.BoundingBox()); if (b == null) continue;
                if (all == null) { all = (double[])b.Clone(); continue; }
                for (int k = 0; k < 3; k++) { all[k] = Math.Min(all[k], b[k]); all[k + 3] = Math.Max(all[k + 3], b[k + 3]); }
            }
            return all;
        }

        /// <summary>What an export starts from: the selected items, or (ribbon buttons, nothing selected) the loaded models.</summary>
        static IEnumerable<ModelItem> Roots(Document doc, bool wholeWhenNothingSelected)
        {
            if (wholeWhenNothingSelected && doc.CurrentSelection.SelectedItems.Count == 0) return doc.Models.RootItems;
            return doc.CurrentSelection.SelectedItems;
        }

        /// <summary>The box around those items, in model units (null when none has a box).</summary>
        static double[] RootsBox(Document doc, bool wholeWhenNothingSelected)
        {
            if (!(wholeWhenNothingSelected && doc.CurrentSelection.SelectedItems.Count == 0)) return Geometry.Box(doc.CurrentSelection.SelectedItems.BoundingBox());
            double[] all = null;
            foreach (ModelItem root in doc.Models.RootItems)
            {
                var b = Geometry.Box(root.BoundingBox()); if (b == null) continue;
                if (all == null) { all = (double[])b.Clone(); continue; }
                for (int k = 0; k < 3; k++) { all[k] = Math.Min(all[k], b[k]); all[k + 3] = Math.Max(all[k + 3], b[k + 3]); }
            }
            return all;
        }

        /// <summary>
        /// GET /api/materials: the materials of the open model as they are now, for the studio's "Sync from Navisworks".
        /// scope: selection (the selected items) | export (what was exported to the studio in this session) | all (every loaded
        /// model). Default: the selection when something is selected, else what was exported, else all.
        /// Answers: materials (name, colour, opacity, items, and what Navisworks says about an Autodesk material) and assignments
        /// (which branch of the selection tree, or which item, carries which Autodesk material now).
        /// Stops after max_seconds (default 25) and says so (partial).
        /// </summary>
        public static Dictionary<string, object> Materials(string scope, double maxSeconds)
        {
            var doc = Doc; var key = Bridge.DocumentKey(); int selected = doc.CurrentSelection.SelectedItems.Count; var remembered = ExportMemory.Roots(key);
            if (scope == "selection" && selected == 0) throw new BridgeException(409, "Nothing is selected in Navisworks. Select items, or ask for scope export or all.");
            string used; IEnumerable<ModelItem> roots;
            if (scope == "all") { used = "all"; roots = doc.Models.RootItems; }
            else if (scope == "selection" || (scope != "export" && selected > 0)) { used = "selection"; roots = doc.CurrentSelection.SelectedItems; }
            else if (remembered.Count > 0) { used = "export"; roots = remembered; }
            else if (selected > 0) { used = "selection"; roots = doc.CurrentSelection.SelectedItems; }
            else { used = "all"; roots = doc.Models.RootItems; }
            var finder = new MaterialFinder(doc, key); var list = new MaterialList(); var assigned = new MaterialAssignments();
            // what this read covers, as tree paths ("File / Layer / Node"): the studio forgets an assignment under one of them that is no longer reported
            var covered = new List<object>(); bool coveredAll = true;
            if (used != "all") foreach (ModelItem root in roots) { if (covered.Count >= 400) { coveredAll = false; break; } covered.Add(string.Join(" / ", root.AncestorsAndSelf.Take(33).Select(a => a.DisplayName ?? "").Reverse())); }
            var places = new Dictionary<ModelItem, KeyValuePair<List<string>, string>>(); // node with a material -> (tree path, item name when it is one item)
            var seen = new HashSet<ModelItem>(); var started = DateTime.UtcNow; bool partial = false; long read = 0;
            try
            {
                foreach (ModelItem root in roots)
                {
                    foreach (ModelItem it in root.DescendantsAndSelf)
                    {
                        if (!it.HasGeometry || !seen.Add(it)) continue;
                        var col = it.Geometry.ActiveColor; string name;
                        var node = finder.AssignedNode(it, out name);
                        if (node != null)
                        {
                            if (!list.Described(name)) list.Describe(name, finder.Info(node, name));
                            if (!places.TryGetValue(node, out var at))
                            {
                                var path = node.Ancestors.Take(32).Select(a => a.DisplayName ?? "").Reverse().ToList(); // from the loaded file down to the node's parent
                                if (node.HasGeometry) at = new KeyValuePair<List<string>, string>(path, node.DisplayName ?? "");
                                else { path.Add(node.DisplayName ?? ""); at = new KeyValuePair<List<string>, string>(path, null); }
                                places[node] = at;
                            }
                            assigned.Add(at.Key, at.Value, name);
                        }
                        else name = MaterialFinder.OwnName(it);
                        list.Add(name, col.R, col.G, col.B, 1 - it.Geometry.ActiveTransparency);
                        if ((++read & 63) == 0 && (DateTime.UtcNow - started).TotalSeconds > maxSeconds) { partial = true; break; }
                    }
                    if (partial) break;
                }
            }
            catch (Exception e) when (used == "export" && !(e is BridgeException))
            {
                ExportMemory.Forget(); // the model was reloaded: what was remembered no longer exists
                throw new BridgeException(409, "The model changed since the last export (it was reloaded). Press Export BIMja or Send / Update in Navisworks, then sync again.");
            }
            var rows = assigned.ToJson(4000, out var truncated);
            return new Dictionary<string, object>
            {
                ["document"] = string.IsNullOrEmpty(doc.FileName) ? doc.Title : Path.GetFileName(doc.FileName), ["scope"] = used,
                ["scope_note"] = used == "selection" ? "the items selected in Navisworks" : used == "export" ? "what was exported to the studio from this model" : "the whole model",
                ["items"] = list.Items, ["unnamed_items"] = list.Unnamed, ["partial"] = partial, ["seconds"] = Math.Round((DateTime.UtcNow - started).TotalSeconds, 1),
                ["materials"] = list.ToJson(), ["assignments"] = rows, ["assignments_truncated"] = truncated, ["autodesk_material_nodes"] = finder.AssignedNodes,
                ["covered"] = used == "all" ? null : covered, ["covered_complete"] = coveredAll && !partial,
                ["note"] = partial ? $"Navisworks read {list.Items:N0} items in {maxSeconds:0} s and stopped there. To read the rest fast: select the part you changed in Navisworks, then press Sync again (it then reads only the selection)." : null,
            };
        }

        public static Dictionary<string, object> Health()
        {
            var doc = NwApp.ActiveDocument;
            return new Dictionary<string, object>
            {
                ["ok"] = true, ["name"] = "bimja-navisworks-bridge", ["version"] = typeof(Exporter).Assembly.GetName().Version.ToString(),
                ["navisworks"] = NavisworksVersion, ["document"] = doc == null || string.IsNullOrEmpty(doc.FileName) ? null : Path.GetFileName(doc.FileName),
                ["units"] = doc?.Units.ToString(), ["selected"] = doc?.CurrentSelection.SelectedItems.Count ?? 0,
            };
        }

        public static Dictionary<string, object> Selection()
        {
            var doc = Doc; var s = Scale(doc); var items = GeometryItems(doc, false);
            var box = Geometry.Box(doc.CurrentSelection.SelectedItems.BoundingBox());
            return new Dictionary<string, object>
            {
                ["selected"] = doc.CurrentSelection.SelectedItems.Count, ["items_with_geometry"] = items.Count,
                ["bbox_m"] = box?.Select(v => Math.Round(v * s, 3)).ToArray(), ["units"] = doc.Units.ToString(), ["to_metres"] = s,
                ["first_items"] = items.Take(50).Select(it => (object)new Dictionary<string, object> { ["name"] = it.DisplayName, ["class_name"] = it.ClassDisplayName, ["category"] = Prop(it, "Element", "Category") }).ToList(),
                ["note"] = items.Count == 0 ? "Nothing with geometry is selected. Select items in Navisworks (Selection Tree or the scene) first." : null,
            };
        }

        static string Prop(ModelItem it, string category, string property)
        {
            try { var p = it.PropertyCategories.FindPropertyByDisplayName(category, property); return p?.Value?.ToDisplayString(); }
            catch (Exception) { return null; }
        }

        static Dictionary<string, object> Extras(ModelItem it, string id, string mode)
        {
            var x = new Dictionary<string, object> { ["id"] = id, ["name"] = it.DisplayName, ["class_name"] = it.ClassDisplayName };
            if (mode == "none") return x;
            x["category"] = Prop(it, "Element", "Category") ?? Prop(it, "Item", "Type");
            x["type"] = Prop(it, "Item", "Type"); x["layer"] = Prop(it, "Item", "Layer"); x["material"] = Prop(it, "Item", "Material");
            x["source_file"] = Prop(it, "Item", "Source File");
            x["parents"] = it.Ancestors.Take(32).Select(a => (object)a.DisplayName).ToList(); // nearest first, up to the loaded file: the studio's model tree
            if (mode == "all")
            {
                var all = new Dictionary<string, object>();
                foreach (PropertyCategory c in it.PropertyCategories)
                {
                    var props = new Dictionary<string, object>();
                    foreach (DataProperty p in c.Properties) { try { props[p.DisplayName] = p.Value?.ToDisplayString(); } catch (Exception) { } }
                    all[c.DisplayName] = props;
                }
                x["properties"] = all;
            }
            return x;
        }

        /// <summary>
        /// Read one item's geometry and hand it to the simplifier (which writes it to the GLB or the .bimja file).
        /// Returns null when the item was left out before its geometry was read (too small) or had no triangles or failed.
        /// </summary>
        static SimplifyResult AddItem(ModelItem it, int n, double s, double[] offset, Simplifier simp, ExportOptions o, ref MatrixConvention? convention, ref int mismatched, ref int failed, List<object> warnings)
        {
            try
            {
                var expected = Geometry.Box(it.BoundingBox());
                // Small items are left out by Navisworks' own box, before their geometry is read (the slow part).
                if (expected != null && simp.TooSmall(expected.Select(v => v * s).ToArray())) { simp.CountSmall(); return null; }
                var mb = new MeshBuilder(); Geometry.Collect(it, mb);
                if (mb.Triangles == 0) return null;
                if (convention == null && expected != null) { convention = mb.BestConvention(expected, out var err); if (err > 0.02) warnings.Add($"first item's geometry is {err:P0} off its Navisworks bounding box; check the result"); }
                var c = convention ?? MatrixConvention.RowVector;
                if (expected != null && MeshBuilder.BoxError(mb.WorldBox(c), expected) > 0.05) mismatched++;
                mb.Build(c, s, offset, out var pos, out var idx);
                var id = it.InstanceGuid != Guid.Empty ? it.InstanceGuid.ToString() : "nw" + n;
                var col = it.Geometry.ActiveColor; var extras = Extras(it, id, o.Properties);
                // the material by name: the nearest Autodesk material on the item or above it (assigned in Navisworks, or from Revit), else the item's own
                string own = extras.TryGetValue("material", out var named) ? named as string : null; string material = null;
                ModelItem node = o.Finder == null ? null : o.Finder.AssignedNode(it, out material);
                if (node != null) o.Finder.Info(node, material); else material = MaterialFinder.OwnName(it, own);
                if (material != null && o.Properties != "none") extras["material"] = material;
                return simp.Add(new ItemMesh { Name = it.DisplayName, Positions = pos, Indices = idx, Color = new[] { col.R, col.G, col.B }, Opacity = 1 - it.Geometry.ActiveTransparency, MaterialName = material, Extras = extras });
            }
            catch (BridgeException) { throw; }
            catch (Exception e) { failed++; if (failed <= 5) warnings.Add($"{it.DisplayName}: {e.Message}"); return null; }
        }

        /// <summary>Keep coordinates small: when the selection is more than 1 km from the origin, move it there (every batch by the same offset, so batches line up).</summary>
        static double[] OriginOffset(Document doc, double s, bool wholeWhenNothingSelected = false)
        {
            var selBox = RootsBox(doc, wholeWhenNothingSelected) ?? new double[6];
            double cx = (selBox[0] + selBox[3]) / 2 * s, cy = (selBox[1] + selBox[4]) / 2 * s;
            return Math.Abs(cx) > 1000 || Math.Abs(cy) > 1000 ? new[] { Math.Round(cx), Math.Round(cy), 0.0 } : new[] { 0.0, 0, 0 };
        }

        static double[] OriginOffset(IEnumerable<ModelItem> roots, double s)
        {
            var box = BoxOf(roots) ?? new double[6];
            double cx = (box[0] + box[3]) / 2 * s, cy = (box[1] + box[4]) / 2 * s;
            return Math.Abs(cx) > 1000 || Math.Abs(cy) > 1000 ? new[] { Math.Round(cx), Math.Round(cy), 0.0 } : new[] { 0.0, 0, 0 };
        }

        public static Dictionary<string, object> Export(ExportOptions o)
        {
            if (string.Equals(o.Format, "bimja", StringComparison.OrdinalIgnoreCase)) return ExportBimja(o);
            if (!string.Equals(o.Format ?? "glb", "glb", StringComparison.OrdinalIgnoreCase)) throw new BridgeException(400, "format must be glb or bimja");
            var doc = Doc; var s = Scale(doc); var items = GeometryItems(doc, o.IncludeHidden, o.WholeWhenNothingSelected);
            o.Finder = new MaterialFinder(doc, Bridge.DocumentKey());
            if (items.Count == 0) throw new BridgeException(409, "Nothing with geometry is selected in Navisworks. Select items first.");
            var dir = o.ExactDir != null ? BridgeFile.SourceFolder(o.ExactDir) : BridgeFile.NewExportFolder(o.OutDir, o.Name ?? doc.Title ?? "navisworks", DateTime.Now);
            var warnings = new List<object>();

            var offset = OriginOffset(doc, s, o.WholeWhenNothingSelected);

            MatrixConvention? convention = null; int mismatched = 0, failed = 0; long triangles = 0; int exported = 0;
            SimplifyOptions so;
            try { so = SimplifyOptions.From(o.Simplify, o.MinSizeM, o.DetailM, o.Instances, items.Count); }
            catch (ArgumentException e) { throw new BridgeException(400, e.Message); }
            Simplifier simp = null;
            var progress = NwApp.BeginProgress("BIMja: exporting the selection");
            try
            {
                using (var glb = new GlbWriter(dir))
                {
                    simp = new Simplifier(glb, so);
                    for (int n = 0; n < items.Count; n++)
                    {
                        ExportJobs.ThrowIfCancelled(o.Job); if (!progress.Update((double)n / items.Count)) throw new ExportCancelledException("export cancelled in Navisworks");
                        var r = AddItem(items[n], n, s, offset, simp, o, ref convention, ref mismatched, ref failed, warnings);
                        if (r == null || r.Drop) continue;
                        triangles += r.Triangles; exported++;
                        if (simp.TrianglesWritten > o.MaxTriangles) throw new BridgeException(409, $"the export would store more than {o.MaxTriangles:N0} triangles after simplifying ({triangles:N0} placed so far); select less, use simplify light or strong, or raise max_triangles");
                    }
                    if (failed > 5) warnings.Add($"{failed} items could not be read in total");
                    if (mismatched > 0) warnings.Add($"{mismatched} items do not line up with their Navisworks bounding box; check them in the viewer");
                    if (simp.ItemsSmall > 0) warnings.Add($"{simp.ItemsSmall:N0} items smaller than {so.MinSizeM * 100:0.#} cm were left out (simplify {so.Preset})");
                    glb.Save(Path.Combine(dir, "model.glb"));
                }
            }
            finally { NwApp.EndProgress(); }

            var vps = Viewpoints(doc, s, offset);
            var manifest = new Dictionary<string, object>
            {
                ["format"] = "bimja-navisworks-export", ["version"] = 1, ["exported"] = DateTime.UtcNow.ToString("o"),
                ["source"] = new Dictionary<string, object> { ["file"] = string.IsNullOrEmpty(doc.FileName) ? null : Path.GetFileName(doc.FileName), ["navisworks"] = NavisworksVersion, ["add_in"] = typeof(Exporter).Assembly.GetName().Version.ToString() },
                ["document"] = new Dictionary<string, object> { ["title"] = doc.Title },
                ["units"] = new Dictionary<string, object> { ["source"] = doc.Units.ToString(), ["to_metres"] = s },
                ["frame"] = "model.glb is glTF (+Y up, metres). viewpoints.json and origin_offset_m use the model frame (+Z up, metres). model = glTF (x, -z, y) + origin_offset_m.",
                ["origin_offset_m"] = offset, ["matrix_convention"] = (convention ?? MatrixConvention.RowVector).ToString(),
                ["items"] = exported, ["triangles"] = triangles, ["simplify"] = simp.Report(), ["include_hidden"] = o.IncludeHidden, ["properties"] = o.Properties, ["warnings"] = warnings,
                ["note"] = "Presentation geometry for visualisation. Not a survey or engineering output.",
            };
            File.WriteAllText(Path.Combine(dir, "manifest.json"), Json.Write(manifest, indent: true), new UTF8Encoding(false));
            File.WriteAllText(Path.Combine(dir, "viewpoints.json"), Json.Write(vps, indent: true), new UTF8Encoding(false));
            return new Dictionary<string, object> { ["dir"] = dir, ["items"] = exported, ["triangles"] = triangles, ["triangles_stored"] = simp.TrianglesWritten, ["instanced"] = simp.ItemsInstanced, ["left_out_small"] = simp.ItemsSmall, ["simplify"] = so.Preset, ["viewpoints"] = ((List<object>)vps["viewpoints"]).Count, ["warnings"] = warnings };
        }

        /// <summary>The top of an item's tree: the loaded model (NWC, NWD, DWG ...) it belongs to.</summary>
        static ModelItem ModelRoot(ModelItem it) => it.AncestorsAndSelf.LastOrDefault() ?? it;

        static readonly System.Text.RegularExpressions.Regex FileName = new System.Text.RegularExpressions.Regex(
            @"\.(nwc|nwd|nwf|rvt|rfa|dwg|dxf|dgn|ifc|ifczip|fbx|skp|3ds|dwf|dwfx|stp|step|igs|iges|sat|ipt|iam|sldprt|sldasm|prt|catpart|catproduct|pln|3dm|obj|stl|rcp|rcs|las|e57|pts|vue|jt|man|cv7|dri|rvm|wrl)$",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

        /// <summary>Is this node of the selection tree a file (an appended model, or a file inside an NWD or NWF)?</summary>
        static bool IsFile(ModelItem a) => string.Equals(a.ClassDisplayName, "File", StringComparison.OrdinalIgnoreCase) || FileName.IsMatch((a.DisplayName ?? "").Trim());

        /// <summary>
        /// The model file an item belongs to, for "one .bimja file per model": the loaded file, or, when that file holds other
        /// files (an NWD or NWF with its NWC files inside), the file inside it. So a federated NWD still gives one .bimja per NWC.
        /// </summary>
        static ModelItem BatchRoot(ModelItem it)
        {
            var chain = it.AncestorsAndSelf.ToList(); if (chain.Count == 0) return it; // the item first, the loaded file last
            var pick = chain[chain.Count - 1];
            for (int k = chain.Count - 2; k >= 1; k--) { if (IsFile(chain[k])) pick = chain[k]; else break; }
            return pick;
        }

        /// <summary>
        /// The model files (loaded files, and files inside an NWD or NWF) with these names: what "one .bimja per model file"
        /// exported under those names before. For Send / Update in a new Navisworks session, where nothing is remembered.
        /// Children are read through reflection, so an API without that member finds only the loaded files themselves.
        /// </summary>
        internal static List<ModelItem> FileNodes(Document doc, ICollection<string> names)
        {
            var found = new List<ModelItem>(); if (names == null || names.Count == 0) return found;
            var want = new HashSet<string>(names.Select(n => (n ?? "").Trim()), StringComparer.OrdinalIgnoreCase);
            void Walk(ModelItem node, int depth)
            {
                if (want.Contains((node.DisplayName ?? "").Trim())) { found.Add(node); return; }
                if (depth >= 6) return;
                try
                {
                    if (!(node.GetType().GetProperty("Children")?.GetValue(node, null) is System.Collections.IEnumerable kids)) return;
                    foreach (object k in kids) if (k is ModelItem child && IsFile(child)) Walk(child, depth + 1);
                }
                catch (Exception) { }
            }
            foreach (ModelItem root in doc.Models.RootItems) Walk(root, 0);
            return found;
        }

        /// <summary>The source file of a loaded model with its date and size ("" when Navisworks does not say): a refreshed NWC changes it.</summary>
        static string FileStamp(Document doc, ModelItem top)
        {
            try
            {
                foreach (object m in (System.Collections.IEnumerable)(object)doc.Models)
                {
                    var t = m.GetType(); if (!(t.GetProperty("RootItem")?.GetValue(m, null) is ModelItem root) || !root.Equals(top)) continue;
                    foreach (var name in new[] { "SourceFileName", "FileName" })
                    {
                        var f = t.GetProperty(name)?.GetValue(m, null) as string;
                        if (!string.IsNullOrEmpty(f) && File.Exists(f)) return Path.GetFileName(f) + "|" + File.GetLastWriteTimeUtc(f).Ticks + "|" + new FileInfo(f).Length;
                    }
                }
            }
            catch (Exception) { }
            return "";
        }

        static string SafeName(string s) { var t = new string((s ?? "model").Select(ch => char.IsLetterOrDigit(ch) || ch == '-' || ch == '_' ? ch : '-').ToArray()).Trim('-'); return t.Length == 0 ? "model" : (t.Length > 60 ? t.Substring(0, 60) : t); }

        sealed class Batch { public string Name; public ModelItem Node; public List<ModelItem> Items = new List<ModelItem>(); public string Signature; }

        /// <summary>What a batch is now, to tell whether it changed since it was last exported (see Core/ExportSignature.cs).</summary>
        static string Signature(Document doc, Batch b, ExportOptions o, SimplifyOptions so, string mode)
        {
            var sig = new ExportSignature().Add("bimja").Add(typeof(Exporter).Assembly.GetName().Version.ToString()).Add(mode).Add(b.Name)
                .Add(so.Preset).Add(so.MinSizeM).Add(so.DetailM).Add(so.Instances ? 1L : 0L).Add(o.Properties).Add(o.IncludeHidden ? 1L : 0L).Add(doc.Units.ToString());
            if (b.Node != null)
            {
                sig.Add(FileStamp(doc, ModelRoot(b.Node)));
                var box = Geometry.Box(b.Node.BoundingBox()); if (box != null) foreach (var v in box) sig.Add(v);
            }
            var stamped = new HashSet<ModelItem>();
            foreach (var it in b.Items)
            {
                var col = it.Geometry.ActiveColor; string mat = null;
                if (o.Finder != null) o.Finder.AssignedNode(it, out mat); // another Autodesk material on the item or on a branch above it is a change too
                sig.AddItem((it.InstanceGuid != Guid.Empty ? it.InstanceGuid.ToString() : it.DisplayName) + "\u0001" + (mat ?? ""), col.R, col.G, col.B, it.Geometry.ActiveTransparency);
                var ib = Geometry.Box(it.BoundingBox()); if (ib != null) foreach (var v in ib) sig.Add(v); else sig.Add(-1L); // an item that moved or got other geometry has another box
                if (b.Node == null) { var top = ModelRoot(it); if (stamped.Add(top)) sig.Add(FileStamp(doc, top)); } // one file for everything, or parts by item count: the source files of the items
            }
            return sig.Value;
        }

        /// <summary>
        /// Export the selection as .bimja for the local rendering studio: one file for the whole selection, or batches (one file per
        /// model file, or per batch_max_items items). Every batch shares one origin offset and one batch set id, so the studio
        /// federates them in place. Files go to a new dated folder under out_dir (default Documents\BIMja\navisworks-exports).
        /// With o.Known (Send / Update), a batch whose signature is the same as last time is not exported again: it is listed
        /// under "unchanged" with the file written then.
        /// </summary>
        public static Dictionary<string, object> ExportBimja(ExportOptions o)
        {
            var doc = Doc; var s = Scale(doc); var roots = RootsOf(doc, o); var items = GeometryItems(roots, o.IncludeHidden);
            if (items.Count == 0) throw new BridgeException(409, o.WholeWhenNothingSelected || o.Roots != null ? "There is nothing with geometry to export (hidden items are left out)." : "Nothing with geometry is selected in Navisworks. Select items first.");
            var mode = (o.Batches ?? "whole").Trim().ToLowerInvariant(); if (mode != "whole" && mode != "models" && mode != "items") throw new BridgeException(400, "batches must be whole, models or items");
            var title = o.Name ?? doc.Title ?? "navisworks";
            var offset = OriginOffset(roots, s);
            var batches = new List<Batch>();
            if (mode == "models")
            {
                var by = new Dictionary<ModelItem, Batch>(); var names = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                foreach (var it in items)
                {
                    var node = BatchRoot(it);
                    if (!by.TryGetValue(node, out var b))
                    {
                        var name = string.IsNullOrWhiteSpace(node.DisplayName) ? title : node.DisplayName.Trim();
                        names[name] = names.TryGetValue(name, out var n) ? n + 1 : 1; if (names[name] > 1) name += $" ({names[name]})"; // two files with one name stay two batches
                        by[node] = b = new Batch { Name = name, Node = node }; batches.Add(b);
                    }
                    b.Items.Add(it);
                }
            }
            else if (mode == "items") { int per = Math.Max(1000, o.BatchMaxItems); for (int k = 0; k < items.Count; k += per) batches.Add(new Batch { Name = $"{title} part {k / per + 1}", Items = items.Skip(k).Take(per).ToList() }); }
            else batches.Add(new Batch { Name = title, Items = items });
            SimplifyOptions so;
            try { so = SimplifyOptions.From(o.Simplify, o.MinSizeM, o.DetailM, o.Instances, items.Count); }
            catch (ArgumentException e) { throw new BridgeException(400, e.Message); }

            // what changed since last time: a batch with the signature it had then keeps the file written then
            var unchanged = new List<object>(); var parts = new List<object>(); var todo = new List<Batch>();
            o.Finder = new MaterialFinder(doc, Bridge.DocumentKey());
            foreach (var b in batches)
            {
                b.Signature = Signature(doc, b, o, so, mode);
                if (o.Known != null && o.Known.TryGetValue(b.Name, out var k) && k.Signature == b.Signature && File.Exists(k.File))
                {
                    unchanged.Add(new Dictionary<string, object> { ["name"] = b.Name, ["file"] = k.File, ["items"] = b.Items.Count });
                    parts.Add(new Dictionary<string, object> { ["name"] = b.Name, ["signature"] = b.Signature, ["file"] = k.File });
                }
                else todo.Add(b);
            }
            var files = new List<object>(); var warnings = new List<object>(); long allTriangles = 0; int allItems = 0;
            var result = new Dictionary<string, object> { ["dir"] = null, ["format"] = "bimja", ["batches"] = mode, ["files"] = files, ["unchanged"] = unchanged, ["parts"] = parts, ["items"] = 0, ["triangles"] = 0L, ["simplify"] = so.Preset, ["viewpoints"] = 0, ["warnings"] = warnings };
            if (todo.Count == 0) return result; // nothing changed: no folder, no files

            var dir = o.ExactDir != null ? Directory.CreateDirectory(o.ExactDir).FullName : BridgeFile.NewExportFolder(o.OutDir, title, DateTime.Now);
            var vps = Viewpoints(doc, s, offset);
            var set = Guid.NewGuid().ToString(); int total = todo.Sum(b => b.Items.Count);
            MatrixConvention? convention = null; int mismatched = 0, failed = 0; int done = 0;
            var progress = NwApp.BeginProgress("BIMja: exporting .bimja");
            try
            {
                for (int bi = 0; bi < todo.Count; bi++)
                {
                    var name = todo[bi].Name; var list = todo[bi].Items; var batchWarnings = new List<object>(); long triangles = 0; int exported = 0;
                    var file = Path.Combine(dir, batches.Count == 1 ? SafeName(name) + ".bimja" : $"{batches.IndexOf(todo[bi]) + 1:00}-{SafeName(name)}.bimja");
                    Simplifier simp; Dictionary<string, object> stats;
                    using (var w = new BimjaWriter(dir))
                    {
                        simp = new Simplifier(w, so);
                        for (int n = 0; n < list.Count; n++)
                        {
                            ExportJobs.ThrowIfCancelled(o.Job); if (!progress.Update((double)(done + n) / total)) throw new ExportCancelledException("export cancelled in Navisworks");
                            var r = AddItem(list[n], done + n, s, offset, simp, o, ref convention, ref mismatched, ref failed, batchWarnings);
                            if (r == null || r.Drop) continue;
                            triangles += r.Triangles; exported++;
                            if (simp.TrianglesWritten > o.MaxTriangles) throw new BridgeException(409, $"batch {name} would store more than {o.MaxTriangles:N0} triangles after simplifying; use batches, simplify light or strong, or raise max_triangles");
                        }
                        done += list.Count;
                        if (simp.ItemsSmall > 0) batchWarnings.Add($"{simp.ItemsSmall:N0} items smaller than {so.MinSizeM * 100:0.#} cm were left out (simplify {so.Preset})");
                        if (exported == 0) { warnings.Add($"{name}: nothing with triangles, no file written"); continue; }
                        var manifest = new Dictionary<string, object>
                        {
                            ["source"] = new Dictionary<string, object> { ["from"] = "navisworks", ["file"] = string.IsNullOrEmpty(doc.FileName) ? null : Path.GetFileName(doc.FileName), ["navisworks"] = NavisworksVersion, ["add_in"] = typeof(Exporter).Assembly.GetName().Version.ToString(), ["units"] = doc.Units.ToString(), ["to_metres"] = s },
                            ["document"] = new Dictionary<string, object> { ["title"] = doc.Title },
                            ["origin_offset_m"] = offset.Cast<object>().ToList(),
                            ["batch"] = new Dictionary<string, object> { ["set"] = set, ["index"] = batches.IndexOf(todo[bi]) + 1, ["count"] = batches.Count, ["name"] = name, ["key"] = mode },
                            ["viewpoints"] = vps["viewpoints"], ["simplify"] = simp.Report(), ["warnings"] = batchWarnings, ["properties"] = o.Properties,
                        };
                        var info = o.Finder.AllInfo(); if (info.Count > 0) manifest["material_info"] = info; // what Navisworks says about its Autodesk materials (category, colour, image...)
                        stats = w.Save(file, manifest);
                    }
                    allTriangles += triangles; allItems += exported; warnings.AddRange(batchWarnings.Select(x => (object)$"{name}: {x}"));
                    files.Add(new Dictionary<string, object> { ["file"] = file, ["name"] = name, ["items"] = exported, ["triangles"] = triangles, ["stats"] = stats });
                    parts.Add(new Dictionary<string, object> { ["name"] = name, ["signature"] = todo[bi].Signature, ["file"] = file });
                }
            }
            finally { NwApp.EndProgress(); }
            if (failed > 5) warnings.Add($"{failed} items could not be read in total");
            if (mismatched > 0) warnings.Add($"{mismatched} items do not line up with their Navisworks bounding box; check them in the studio");
            result["dir"] = dir; result["set"] = set; result["items"] = allItems; result["triangles"] = allTriangles; result["viewpoints"] = ((List<object>)vps["viewpoints"]).Count;
            return result;
        }

        public static Dictionary<string, object> Viewpoints() { var doc = Doc; return Viewpoints(doc, Scale(doc), new[] { 0.0, 0, 0 }); }

        /// <summary>Saved viewpoints, depth first, with their folder path. Positions in metres minus offset; rotation as Navisworks gives it.</summary>
        static Dictionary<string, object> Viewpoints(Document doc, double s, double[] offset)
        {
            var list = new List<object>();
            void Walk(SavedItem item, List<string> path)
            {
                if (item is SavedViewpoint sv) list.Add(Camera(sv.Viewpoint, sv.DisplayName, path, s, offset));
                else if (item is GroupItem g)
                {
                    var p = item == doc.SavedViewpoints.RootItem ? path : new List<string>(path) { item.DisplayName };
                    foreach (SavedItem c in g.Children) Walk(c, p);
                }
            }
            Walk(doc.SavedViewpoints.RootItem, new List<string>());
            return new Dictionary<string, object>
            {
                ["frame"] = "model frame: metres, +Z up, origin_offset_m removed. rotation = [A, B, C, D] quaternion (D scalar) turning a camera that looks down -Z with +Y up.",
                ["origin_offset_m"] = offset, ["current"] = Camera(doc.CurrentViewpoint.Value, "Current view", new List<string>(), s, offset), ["viewpoints"] = list,
            };
        }

        static Dictionary<string, object> Camera(Viewpoint v, string name, List<string> path, double s, double[] offset)
        {
            var persp = v.Projection == ViewpointProjection.Perspective;
            var d = new Dictionary<string, object>
            {
                ["name"] = name, ["path"] = path.Cast<object>().ToList(),
                ["position"] = new[] { v.Position.X * s - offset[0], v.Position.Y * s - offset[1], v.Position.Z * s - offset[2] },
                ["rotation"] = new[] { v.Rotation.A, v.Rotation.B, v.Rotation.C, v.Rotation.D },
                ["projection"] = persp ? "perspective" : "orthographic",
            };
            if (persp) d["fov_v_deg"] = v.HeightField * 180 / Math.PI;
            if (v.HasFocalDistance) d["focal_m"] = v.FocalDistance * s;
            return d;
        }
    }
}

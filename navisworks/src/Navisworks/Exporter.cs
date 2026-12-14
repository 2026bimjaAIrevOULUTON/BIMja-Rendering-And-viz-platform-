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
        public long MaxTriangles = 30000000;
    }

    public static class Exporter
    {
        public static string NavisworksVersion => typeof(NwApp).Assembly.GetName().Version.ToString();

        static Document Doc => NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");

        /// <summary>Metres per model unit.</summary>
        static double Scale(Document doc) => UnitConversion.ScaleFactor(doc.Units, Units.Meters);

        /// <summary>Items with geometry in the selection (each selected item and everything under it).</summary>
        static List<ModelItem> GeometryItems(Document doc, bool includeHidden)
        {
            var seen = new HashSet<ModelItem>(); var list = new List<ModelItem>();
            foreach (ModelItem sel in doc.CurrentSelection.SelectedItems)
                foreach (ModelItem it in sel.DescendantsAndSelf)
                {
                    if (!it.HasGeometry || !seen.Add(it)) continue;
                    if (!includeHidden && it.AncestorsAndSelf.Any(a => a.IsHidden)) continue;
                    list.Add(it);
                }
            return list;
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
            x["parents"] = it.Ancestors.Take(4).Select(a => (object)a.DisplayName).ToList();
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

        public static Dictionary<string, object> Export(ExportOptions o)
        {
            var doc = Doc; var s = Scale(doc); var items = GeometryItems(doc, o.IncludeHidden);
            if (items.Count == 0) throw new BridgeException(409, "Nothing with geometry is selected in Navisworks. Select items first.");
            var dir = o.ExactDir != null ? BridgeFile.SourceFolder(o.ExactDir) : BridgeFile.NewExportFolder(o.OutDir, o.Name ?? doc.Title ?? "navisworks", DateTime.Now);
            var warnings = new List<object>();

            // Keep coordinates small: when the selection is more than 1 km from the origin, move it there and record the offset.
            var selBox = Geometry.Box(doc.CurrentSelection.SelectedItems.BoundingBox()) ?? new double[6];
            double cx = (selBox[0] + selBox[3]) / 2 * s, cy = (selBox[1] + selBox[4]) / 2 * s;
            var offset = Math.Abs(cx) > 1000 || Math.Abs(cy) > 1000 ? new[] { Math.Round(cx), Math.Round(cy), 0.0 } : new[] { 0.0, 0, 0 };

            MatrixConvention? convention = null; int mismatched = 0, failed = 0; long triangles = 0, lines = 0, points = 0; int exported = 0;
            long droppedTriangles = 0, droppedLines = 0, snapPoints = 0;
            // Every item is accounted for: exported (by what it holds) or omitted (with a reason). Nothing is skipped quietly (issue #10).
            var kinds = new Dictionary<string, object> { ["triangles_only"] = 0, ["lines_only"] = 0, ["points_only"] = 0, ["mixed"] = 0 };
            var omissions = new OmissionList();
            var progress = NwApp.BeginProgress("BIMja: exporting the selection");
            try
            {
                using (var glb = new GlbWriter(dir))
                {
                    for (int n = 0; n < items.Count; n++)
                    {
                        if (!progress.Update((double)n / items.Count)) throw new BridgeException(409, "export cancelled in Navisworks");
                        var it = items[n];
                        var id = it.InstanceGuid != Guid.Empty ? it.InstanceGuid.ToString() : "nw" + n;
                        try
                        {
                            var mb = new MeshBuilder(); Geometry.Collect(it, mb);
                            snapPoints += mb.SnapPoints;
                            if (mb.IsEmpty) { omissions.Add(id, it.DisplayName, mb.SnapPoints > 0 ? "only snap points (no visible geometry)" : "Navisworks returned no triangles, lines or points"); continue; }
                            var expected = Geometry.Box(it.BoundingBox());
                            if (convention == null && expected != null) { convention = mb.BestConvention(expected, out var err); if (err > 0.02) warnings.Add($"first item's geometry is {err:P0} off its Navisworks bounding box; check the result"); }
                            var c = convention ?? MatrixConvention.RowVector;
                            if (expected != null && MeshBuilder.BoxError(mb.WorldBox(c), expected) > 0.05) mismatched++;
                            var built = mb.Build(c, s, offset);
                            droppedTriangles += built.DroppedTriangles; droppedLines += built.DroppedLines;
                            if (built.IsEmpty) { omissions.Add(id, it.DisplayName, "all its geometry was smaller than 0.01 mm after welding"); continue; }
                            triangles += built.Triangles.Length / 3; lines += built.Lines.Length / 2; points += built.Points.Length;
                            if (triangles > o.MaxTriangles) throw new BridgeException(409, $"the selection has more than {o.MaxTriangles:N0} triangles; select less, or raise max_triangles");
                            var col = it.Geometry.ActiveColor;
                            var extras = Extras(it, id, o.Properties);
                            extras["geometry"] = built.Kind;
                            var added = glb.Add(new ItemMesh { Name = it.DisplayName, Positions = built.Positions, Indices = built.Triangles, LineIndices = built.Lines, PointIndices = built.Points, Color = new[] { col.R, col.G, col.B }, Opacity = 1 - it.Geometry.ActiveTransparency, Extras = extras });
                            if (!added) { omissions.Add(id, it.DisplayName, "the GLB writer refused it (no usable vertices)"); continue; }
                            var key = built.Kind == "mixed" ? "mixed" : built.Kind + "_only";
                            kinds[key] = (int)kinds[key] + 1;
                            exported++;
                        }
                        catch (BridgeException) { throw; }
                        catch (Exception e) { failed++; omissions.Add(id, it.DisplayName, "could not be read: " + e.Message); if (failed <= 5) warnings.Add($"{it.DisplayName}: {e.Message}"); }
                    }
                    if (failed > 5) warnings.Add($"{failed} items could not be read in total");
                    if (mismatched > 0) warnings.Add($"{mismatched} items do not line up with their Navisworks bounding box; check them in the viewer");
                    if (omissions.Count > 0) warnings.Add($"{omissions.Count} of {items.Count} items with geometry were left out; see omitted in manifest.json");
                    glb.Save(Path.Combine(dir, "model.glb"));
                }
            }
            finally { NwApp.EndProgress(); }

            var vps = Viewpoints(doc, s, offset);
            var manifest = new Dictionary<string, object>
            {
                ["format"] = "bimja-navisworks-export", ["version"] = 2, ["exported"] = DateTime.UtcNow.ToString("o"),
                ["source"] = new Dictionary<string, object> { ["file"] = string.IsNullOrEmpty(doc.FileName) ? null : Path.GetFileName(doc.FileName), ["navisworks"] = NavisworksVersion, ["add_in"] = typeof(Exporter).Assembly.GetName().Version.ToString() },
                ["document"] = new Dictionary<string, object> { ["title"] = doc.Title },
                ["units"] = new Dictionary<string, object> { ["source"] = doc.Units.ToString(), ["to_metres"] = s },
                ["frame"] = "model.glb is glTF (+Y up, metres). viewpoints.json and origin_offset_m use the model frame (+Z up, metres). model = glTF (x, -z, y) + origin_offset_m.",
                ["origin_offset_m"] = offset, ["matrix_convention"] = (convention ?? MatrixConvention.RowVector).ToString(),
                ["items"] = exported, ["triangles"] = triangles, ["include_hidden"] = o.IncludeHidden, ["properties"] = o.Properties, ["warnings"] = warnings,
                // Completeness (issue #10): what was selected, what went in, what was left out and why. BIMja refuses an
                // incomplete export unless someone accepts it (accepted_incomplete), so missing geometry is never silent.
                ["selected_items"] = items.Count, ["complete"] = omissions.Count == 0, ["omitted_count"] = omissions.Count, ["omitted"] = omissions.List,
                ["primitives"] = new Dictionary<string, object> { ["triangles"] = triangles, ["lines"] = lines, ["points"] = points, ["snap_points_ignored"] = snapPoints, ["degenerate_triangles_dropped"] = droppedTriangles, ["zero_length_lines_dropped"] = droppedLines },
                ["item_kinds"] = kinds,
                ["note"] = "Presentation geometry for visualisation. Not a survey or engineering output.",
            };
            File.WriteAllText(Path.Combine(dir, "manifest.json"), Json.Write(manifest, indent: true), new UTF8Encoding(false));
            File.WriteAllText(Path.Combine(dir, "viewpoints.json"), Json.Write(vps, indent: true), new UTF8Encoding(false));
            return new Dictionary<string, object> { ["dir"] = dir, ["items"] = exported, ["selected_items"] = items.Count, ["complete"] = omissions.Count == 0, ["omitted_count"] = omissions.Count, ["triangles"] = triangles, ["lines"] = lines, ["points"] = points, ["viewpoints"] = ((List<object>)vps["viewpoints"]).Count, ["warnings"] = warnings };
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

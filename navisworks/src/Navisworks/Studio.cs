// The studio endpoints: what an agent needs to read a heavy federated model inside Navisworks and dress it, without export.
//   POST /api/selection/footprint  triangles of the selected items only (a road, a path), capped by count and time
//   GET  /api/redlines             the current view's redlines (undocumented API, read by reflection) with the camera
//   POST /api/components           a capped walk of the selection tree: one signature per kind of element, with counts
//   POST /api/sets/save            search sets and selection sets in a folder of the Sets window (dry run, then confirm)
//   POST /api/appearance/colours   colour and transparency overrides, or a reset (dry run, then confirm)
//   POST /api/selection/set        select a saved set, or the items that match search conditions
// All run on Navisworks' main thread (Bridge.OnMain). Metres, z up, absolute model coordinates. MIT licence, see LICENSE.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Reflection;
using Autodesk.Navisworks.Api;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    public static class StudioApi
    {
        static Document Doc => NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");
        static double Scale(Document doc) => UnitConversion.ScaleFactor(doc.Units, Units.Meters);
        static double R(double v, int d = 3) => Math.Round(v, d);

        // ------------------------------------------------------------------ footprint
        /// <summary>Triangles of the selected items, in metres, as a flat list (9 numbers a triangle). Upward faces only by default.</summary>
        public static Dictionary<string, object> Footprint(IDictionary<string, object> b)
        {
            var doc = Doc; var s = Scale(doc);
            long maxTri = (long)Studio.Clamp(b, "max_triangles", 400000, 1000, 5000000); var maxSec = Studio.Clamp(b, "max_seconds", 60, 1, 600);
            var upOnly = Json.GetBool(b, "up_only", true);
            var items = Exporter.GeometryItems(doc, false);
            if (items.Count == 0) throw new BridgeException(409, "Nothing with geometry is selected in Navisworks. Select the road, path or floor to follow first (it can be one item of a heavy model).");
            var clock = Stopwatch.StartNew(); var flat = new List<double>(); long tri = 0; bool truncated = false; int used = 0, failed = 0;
            MatrixConvention? convention = null; var zero = new[] { 0.0, 0, 0 };
            foreach (var it in items)
            {
                if (clock.Elapsed.TotalSeconds > maxSec || tri >= maxTri) { truncated = true; break; }
                try
                {
                    var mb = new MeshBuilder(); Geometry.Collect(it, mb); if (mb.Triangles == 0) continue;
                    var expected = Geometry.Box(it.BoundingBox());
                    if (convention == null && expected != null) convention = mb.BestConvention(expected, out _);
                    mb.Build(convention ?? MatrixConvention.RowVector, s, zero, out var pos, out var idx);
                    for (int k = 0; k + 2 < idx.Length; k += 3)
                    {
                        int a = (int)idx[k] * 3, c = (int)idx[k + 1] * 3, d = (int)idx[k + 2] * 3;
                        if (upOnly)
                        {
                            double ux = pos[c] - pos[a], uy = pos[c + 1] - pos[a + 1], uz = pos[c + 2] - pos[a + 2], vx = pos[d] - pos[a], vy = pos[d + 1] - pos[a + 1], vz = pos[d + 2] - pos[a + 2];
                            double nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.Sqrt(nx * nx + ny * ny + nz * nz);
                            if (nl < 1e-12 || Math.Abs(nz / nl) < 0.3) continue;
                        }
                        foreach (var p in new[] { a, c, d }) { flat.Add(R(pos[p])); flat.Add(R(pos[p + 1])); flat.Add(R(pos[p + 2])); }
                        if (++tri >= maxTri) { truncated = true; break; }
                    }
                    used++;
                }
                catch (BridgeException) { throw; }
                catch (Exception) { failed++; }
            }
            return new Dictionary<string, object>
            {
                ["frame"] = "metres, z up, absolute model coordinates; 9 numbers a triangle", ["name"] = items[0].DisplayName, ["items"] = used, ["failed"] = failed,
                ["triangles"] = flat, ["triangle_count"] = tri, ["up_only"] = upOnly, ["truncated"] = truncated, ["seconds"] = R(clock.Elapsed.TotalSeconds, 1),
            };
        }

        // ------------------------------------------------------------------ redlines
        /// <summary>The current view's redlines through View.GetRedlines (undocumented), with the camera and the view size.</summary>
        public static Dictionary<string, object> Redlines()
        {
            var doc = Doc; var s = Scale(doc); var r = new Dictionary<string, object> { ["camera"] = CameraJson(doc.CurrentViewpoint.Value, s) };
            var view = doc.GetType().GetProperty("ActiveView")?.GetValue(doc, null);
            if (view == null) { r["error_redlines"] = "this Navisworks version does not give the active view to add-ins"; return r; }
            int w = ToInt(Prop(view, "Width")), h = ToInt(Prop(view, "Height"));
            r["view"] = new Dictionary<string, object> { ["width"] = w, ["height"] = h };
            try
            {
                var m = view.GetType().GetMethod("GetRedlines", Type.EmptyTypes);
                if (m == null) { r["error_redlines"] = "this Navisworks version has no View.GetRedlines; save a plan image (navisworks_plan_image) and draw on it instead"; return r; }
                var raw = m.Invoke(view, null);
                if (raw is string text) { try { r["redlines"] = Json.Parse(text); } catch (FormatException) { r["redlines"] = text; } }
                else r["redlines"] = Plain(raw, 0);
            }
            catch (Exception e) { r["error_redlines"] = $"reading redlines failed ({(e.InnerException ?? e).GetType().Name}: {(e.InnerException ?? e).Message}); use navisworks_path_from_image with a plan image instead"; }
            r["corners_note"] = "Redline points come in Navisworks' own screen units. Without corners they are read as pixels; draw on a top view and check the result (navisworks_path_from_redline returns the ground points).";
            return r;
        }

        static object Prop(object o, string name) { try { return o.GetType().GetProperty(name)?.GetValue(o, null); } catch (Exception) { return null; } }
        static int ToInt(object o) { try { return o == null ? 0 : Convert.ToInt32(o); } catch (Exception) { return 0; } }

        /// <summary>A plain copy of an unknown object (numbers, strings, lists, public properties), depth-limited.</summary>
        static object Plain(object o, int depth)
        {
            if (o == null || depth > 8) return null;
            if (o is string || o is bool) return o;
            if (o is IConvertible c && o.GetType().IsPrimitive) return Convert.ToDouble(c);
            if (o is double || o is float || o is decimal) return Convert.ToDouble(o);
            if (o is IEnumerable e) { var l = new List<object>(); foreach (var x in e) { l.Add(Plain(x, depth + 1)); if (l.Count > 20000) break; } return l; }
            var d = new Dictionary<string, object>();
            foreach (var p in o.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance).Where(p => p.GetIndexParameters().Length == 0).Take(40))
            { try { d[p.Name] = Plain(p.GetValue(o, null), depth + 1); } catch (Exception) { /* skip */ } }
            foreach (var f in o.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance).Take(40)) { try { d[f.Name] = Plain(f.GetValue(o), depth + 1); } catch (Exception) { } }
            return d;
        }

        internal static Dictionary<string, object> CameraJson(Viewpoint v, double s)
        {
            var persp = v.Projection == ViewpointProjection.Perspective;
            var d = new Dictionary<string, object>
            {
                ["position"] = new[] { v.Position.X * s, v.Position.Y * s, v.Position.Z * s }, ["rotation"] = new[] { v.Rotation.A, v.Rotation.B, v.Rotation.C, v.Rotation.D },
                ["projection"] = persp ? "perspective" : "orthographic",
            };
            if (persp) d["fov_v_deg"] = v.HeightField * 180 / Math.PI; else d["ortho_height_m"] = v.HeightField * s;
            return d;
        }

        // ------------------------------------------------------------------ components
        sealed class Sig { public string ClassName, Name; public Dictionary<string, string> Props; public int Count; public double[] Box; public int Boxed; }

        /// <summary>A capped walk of the selection tree. It stops descending at the first item that carries an element prop
        /// (Revit Element > Category and the like, or an IFC type), so a heavy model costs one visit per element, not per
        /// triangle-holding child. Item props (Layer, Material) are recorded but do not stop the walk.</summary>
        public static Dictionary<string, object> Components(IDictionary<string, object> b)
        {
            var doc = Doc; var s = Scale(doc); var props = Studio.ParseProps(b);
            int maxItems = (int)Studio.Clamp(b, "max_items", 300000, 100, 5000000), maxDepth = (int)Studio.Clamp(b, "max_depth", 12, 1, 60); var maxSec = Studio.Clamp(b, "max_seconds", 90, 1, 900);
            var sigs = new Dictionary<string, Sig>(); var clock = Stopwatch.StartNew(); int scanned = 0; bool truncated = false;
            var stack = new Stack<(ModelItem item, int depth)>();
            foreach (ModelItem root in doc.Models.RootItems) stack.Push((root, 0));
            while (stack.Count > 0)
            {
                if (scanned >= maxItems || clock.Elapsed.TotalSeconds > maxSec) { truncated = true; break; }
                var (it, depth) = stack.Pop(); scanned++;
                var found = new Dictionary<string, string>();
                foreach (var (cat, prop) in props)
                {
                    string v = null; try { v = it.PropertyCategories.FindPropertyByDisplayName(cat, prop)?.Value?.ToDisplayString(); } catch (Exception) { }
                    if (!string.IsNullOrWhiteSpace(v)) found[cat + "/" + prop] = v.Trim();
                }
                // Item/Type is "Geometry", "Layer", "File"... on every item: keep it only when it names an IFC type.
                if (found.TryGetValue("Item/Type", out var itemType) && !itemType.StartsWith("Ifc", StringComparison.OrdinalIgnoreCase)) found.Remove("Item/Type");
                bool spatial = itemType != null && Studio.IfcSpatial.Contains(itemType);
                bool strong = !spatial && found.Keys.Any(k => !k.StartsWith("Item/") || k == "Item/Type");
                bool element = strong || (it.HasGeometry && depth > 0);
                if (spatial) found.Clear();
                if (element)
                {
                    var key = Studio.SignatureKey(it.ClassDisplayName ?? "", found) + (strong ? "" : "|" + it.DisplayName);
                    if (!sigs.TryGetValue(key, out var sg))
                    {
                        if (sigs.Count >= 20000) { truncated = true; continue; }
                        sigs[key] = sg = new Sig { ClassName = it.ClassDisplayName, Name = it.DisplayName, Props = found };
                    }
                    sg.Count++;
                    if (sg.Boxed < 25)
                    {
                        var bb = Geometry.Box(it.BoundingBox());
                        if (bb != null) { sg.Boxed++; var m = bb.Select(x => x * s).ToArray(); sg.Box = sg.Box == null ? m : new[] { Math.Min(sg.Box[0], m[0]), Math.Min(sg.Box[1], m[1]), Math.Min(sg.Box[2], m[2]), Math.Max(sg.Box[3], m[3]), Math.Max(sg.Box[4], m[4]), Math.Max(sg.Box[5], m[5]) }; }
                    }
                    if (strong) continue; // element level reached: its children carry the same props
                }
                if (depth < maxDepth) foreach (ModelItem c in it.Children) stack.Push((c, depth + 1));
            }
            return new Dictionary<string, object>
            {
                ["frame"] = "bbox in metres, z up, absolute model coordinates (from up to 25 items a signature)", ["props"] = props.Select(p => p.category + "/" + p.property).ToList(),
                ["signatures"] = sigs.Values.OrderByDescending(x => x.Count).Select(x => (object)new Dictionary<string, object>
                {
                    ["class_name"] = x.ClassName, ["name"] = x.Name, ["props"] = x.Props.ToDictionary(kv => kv.Key, kv => (object)kv.Value), ["count"] = x.Count, ["bbox"] = x.Box?.Select(v => R(v, 2)).ToArray(),
                }).ToList(),
                ["sets"] = SetNames(doc, 500), ["scanned"] = scanned, ["truncated"] = truncated, ["seconds"] = R(clock.Elapsed.TotalSeconds, 1),
            };
        }

        static List<object> SetNames(Document doc, int max)
        {
            var list = new List<object>();
            void Walk(SavedItem item, string path)
            {
                if (list.Count >= max) return;
                if (item is GroupItem g && !(item is SelectionSet)) { foreach (SavedItem c in g.Children) Walk(c, item == doc.SelectionSets.RootItem ? "" : path + item.DisplayName + "/"); }
                else if (item is SelectionSet ss) list.Add(new Dictionary<string, object> { ["path"] = path + ss.DisplayName, ["kind"] = ss.HasSearch ? "search" : "selection" });
            }
            try { Walk(doc.SelectionSets.RootItem, ""); } catch (Exception) { }
            return list;
        }

        // ------------------------------------------------------------------ search
        static SearchCondition Condition(StudioCondition c)
        {
            var sc = SearchCondition.HasPropertyByDisplayName(c.Category, c.Property);
            return c.Op == "equals" ? sc.EqualValue(VariantData.FromDisplayString(c.Value)) : c.Op == "contains" ? sc.DisplayStringContains(c.Value) : sc;
        }

        /// <summary>A Search over the whole model: the first group AND-ed, further groups OR-ed through AddGroup where Navisworks offers it.
        /// Returns null when the groups need OR and this Navisworks version cannot express it.</summary>
        static Search BuildSearch(List<List<StudioCondition>> groups)
        {
            var search = new Search(); search.Selection.SelectAll(); search.Locations = SearchLocations.DescendantsAndSelf;
            TrySetBool(search, "PruneBelowMatch", true);
            foreach (var c in groups[0]) search.SearchConditions.Add(Condition(c));
            if (groups.Count == 1) return search;
            var add = search.SearchConditions.GetType().GetMethods().FirstOrDefault(m => m.Name == "AddGroup" && m.GetParameters().Length == 1);
            if (add == null) return null;
            foreach (var g in groups.Skip(1))
            {
                var conds = g.Select(Condition).ToList(); var pt = add.GetParameters()[0].ParameterType;
                object arg = pt.IsAssignableFrom(conds.GetType()) ? conds : pt.IsArray ? conds.ToArray() : null;
                if (arg == null) return null;
                add.Invoke(search.SearchConditions, new[] { arg });
            }
            return search;
        }

        static bool TrySetBool(object o, string name, bool v)
        {
            var p = o.GetType().GetProperty(name); if (p == null || !p.CanWrite || p.PropertyType != typeof(bool)) return false;
            try { p.SetValue(o, v, null); return true; } catch (Exception) { return false; }
        }

        /// <summary>Items matching OR-ed groups: one search per group, joined (used to count, to select and as a fallback).</summary>
        static ModelItemCollection FindAll(Document doc, List<List<StudioCondition>> groups)
        {
            var all = new ModelItemCollection(); var seen = new HashSet<ModelItem>();
            foreach (var g in groups)
            {
                var one = BuildSearch(new List<List<StudioCondition>> { g });
                foreach (ModelItem it in one.FindAll(doc, false)) if (seen.Add(it)) all.Add(it);
            }
            return all;
        }

        static SelectionSet FindSet(Document doc, string path)
        {
            var parts = Studio.SetPath(path); GroupItem at = doc.SelectionSets.RootItem;
            for (int i = 0; i < parts.Length; i++)
            {
                var hit = at.Children.Cast<SavedItem>().FirstOrDefault(c => string.Equals(c.DisplayName, parts[i], StringComparison.OrdinalIgnoreCase));
                if (hit == null) break;
                if (i == parts.Length - 1 && hit is SelectionSet ss) return ss;
                if (hit is GroupItem g && !(hit is SelectionSet)) at = g; else break;
            }
            if (parts.Length == 1) // a bare name: search the whole Sets window
            {
                SelectionSet found = null;
                void Walk(SavedItem item) { if (found != null) return; if (item is SelectionSet s2 && string.Equals(s2.DisplayName, parts[0], StringComparison.OrdinalIgnoreCase)) found = s2; else if (item is GroupItem g2) foreach (SavedItem c in g2.Children) Walk(c); }
                Walk(doc.SelectionSets.RootItem); if (found != null) return found;
            }
            throw new BridgeException(404, $"no set \"{path}\" in the Sets window (navisworks_components lists the sets there)");
        }

        // ------------------------------------------------------------------ sets
        public static Dictionary<string, object> SaveSets(SetsRequest q, IDictionary<string, object> body, string documentKey)
        {
            var doc = Doc; var code = ViewpointWriteRequest.ConfirmCode(documentKey, body); var summary = q.Summary();
            var root = doc.SelectionSets.RootItem;
            var folder = root.Children.Cast<SavedItem>().OfType<GroupItem>().FirstOrDefault(c => !(c is SelectionSet) && c.DisplayName == q.Folder);
            var clashes = folder == null ? new List<string>() : folder.Children.Cast<SavedItem>().Where(c => q.Sets.Any(x => x.Name == c.DisplayName)).Select(c => c.DisplayName).ToList();
            var counts = new List<object>(); var warnings = new List<string>();
            foreach (var s in q.Sets)
            {
                int n = s.FromSelection ? doc.CurrentSelection.SelectedItems.Count : FindAll(doc, s.Groups).Count;
                counts.Add(new Dictionary<string, object> { ["name"] = s.Name, ["items"] = n });
                if (n == 0) warnings.Add($"\"{s.Name}\" matches nothing in the open model now");
            }
            summary["matches"] = counts; summary["warnings"] = warnings;
            if (q.DryRun)
            {
                summary["dry_run"] = true; summary["confirm"] = code; summary["clashes"] = clashes;
                summary["next"] = clashes.Count > 0 && q.Replace == "none"
                    ? $"{clashes.Count} set name(s) already exist in that folder. Ask the person whether to replace them (replace: sets) or use another folder, then dry-run again."
                    : "Show the person what this creates. If they agree, send the same request with dry_run: false and this confirm code.";
                return summary;
            }
            if (q.Confirm != code) throw new BridgeException(409, "the request or the open document changed since the dry run; dry-run again and ask the person");
            if (clashes.Count > 0 && q.Replace == "none") throw new BridgeException(409, $"already in the Sets window there: {string.Join(", ", clashes.Take(10))}. Pass replace: sets, or use another folder.");
            var notes = new List<string>();
            using (var t = StudioUndo.Begin(doc, "BIMja: create sets"))
            {
                if (q.Replace == "folder" && folder != null) { doc.SelectionSets.Remove(root, folder); folder = null; }
                if (folder == null)
                {
                    doc.SelectionSets.AddCopy(root, new FolderItem { DisplayName = q.Folder });
                    folder = root.Children.Cast<SavedItem>().OfType<GroupItem>().LastOrDefault(c => !(c is SelectionSet) && c.DisplayName == q.Folder) ?? throw new BridgeException(500, "Navisworks did not keep the folder in the Sets window");
                }
                foreach (var s in q.Sets)
                {
                    SelectionSet set;
                    if (s.FromSelection) set = new SelectionSet(doc.CurrentSelection.SelectedItems) { DisplayName = s.Name };
                    else if (s.Kind == "search")
                    {
                        var search = BuildSearch(s.Groups);
                        if (search != null) set = new SelectionSet(search) { DisplayName = s.Name };
                        else { set = new SelectionSet(FindAll(doc, s.Groups)) { DisplayName = s.Name }; notes.Add($"\"{s.Name}\" was saved as a selection set (fixed items): this Navisworks version cannot join search rules with OR."); }
                    }
                    else set = new SelectionSet(FindAll(doc, s.Groups)) { DisplayName = s.Name };
                    var old = folder.Children.Cast<SavedItem>().Select((c, i) => (c, i)).Where(x => x.c.DisplayName == s.Name).Select(x => x.i).DefaultIfEmpty(-1).First();
                    if (old >= 0) doc.SelectionSets.ReplaceWithCopy(folder, old, set); else doc.SelectionSets.AddCopy(folder, set);
                }
                t.Commit();
                if (!t.IsUndoable) notes.Add("This Navisworks version did not group the change into one Undo step; delete the folder in the Sets window to take it back.");
            }
            summary["written"] = true; summary["notes"] = notes;
            return summary;
        }

        // ------------------------------------------------------------------ colours
        public static Dictionary<string, object> Colours(ColoursRequest q, IDictionary<string, object> body, string documentKey)
        {
            var doc = Doc; var code = ViewpointWriteRequest.ConfirmCode(documentKey, body);
            var resolved = new List<(ColourSpec spec, ModelItemCollection items)>(); var lines = new List<object>();
            foreach (var c in q.Items)
            {
                ModelItemCollection items = c.Set != null ? FindSet(doc, c.Set).GetSelectedItems(doc) : c.Groups.Count > 0 ? FindAll(doc, c.Groups) : null;
                resolved.Add((c, items));
                lines.Add(new Dictionary<string, object> { ["label"] = c.Label, ["items"] = items?.Count ?? -1, ["reset"] = c.Reset, ["colour"] = c.Colour, ["transparency"] = c.Transparency >= 0 ? (object)c.Transparency : null });
            }
            var summary = new Dictionary<string, object>
            {
                ["items"] = lines,
                ["in_words"] = $"{q.Items.Count(c => !c.Reset)} colour override{(q.Items.Count(c => !c.Reset) == 1 ? "" : "s")} and {q.Items.Count(c => c.Reset)} reset{(q.Items.Count(c => c.Reset) == 1 ? "" : "s")} in the open model's appearance. Geometry and properties do not change; Reset All in Navisworks (or reset: true here) takes the colours back.",
            };
            if (q.DryRun) { summary["dry_run"] = true; summary["confirm"] = code; summary["next"] = "Show the person what this colours. If they agree, send the same request with dry_run: false and this confirm code."; return summary; }
            if (q.Confirm != code) throw new BridgeException(409, "the request or the open document changed since the dry run; dry-run again and ask the person");
            using (var t = StudioUndo.Begin(doc, "BIMja: preview colours"))
            {
                foreach (var (c, items) in resolved)
                {
                    if (c.Reset) { if (items == null) doc.Models.ResetAllPermanentMaterials(); else doc.Models.ResetPermanentMaterials(items); continue; }
                    if (items == null || items.Count == 0) continue;
                    if (c.Colour != null) doc.Models.OverridePermanentColor(items, new Color(c.Colour[0], c.Colour[1], c.Colour[2]));
                    if (c.Transparency >= 0) doc.Models.OverridePermanentTransparency(items, c.Transparency);
                }
                t.Commit();
            }
            summary["written"] = true; return summary;
        }

        // ------------------------------------------------------------------ selection
        public static Dictionary<string, object> SelectItems(IDictionary<string, object> b)
        {
            var doc = Doc; var set = Json.GetString(b, "set"); var groups = Studio.ParseGroups(b, "body");
            if (set == null && groups.Count == 0) { if (Json.GetBool(b, "clear")) { doc.CurrentSelection.Clear(); return new Dictionary<string, object> { ["selected"] = 0 }; } throw new BridgeException(400, "give set (\"Folder/Name\" in the Sets window), groups (search conditions) or clear: true"); }
            var items = set != null ? FindSet(doc, set).GetSelectedItems(doc) : FindAll(doc, groups);
            doc.CurrentSelection.Clear(); doc.CurrentSelection.CopyFrom(items);
            return new Dictionary<string, object> { ["selected"] = items.Count, ["from"] = set ?? "search conditions" };
        }
    }

    /// <summary>One Undo step around a change, through Document.BeginTransaction where this Navisworks version has it.</summary>
    sealed class StudioUndo : IDisposable
    {
        readonly IDisposable _t; public bool IsUndoable => _t != null;
        StudioUndo(IDisposable t) { _t = t; }
        public static StudioUndo Begin(Document doc, string name)
        {
            try { return new StudioUndo(doc.GetType().GetMethod("BeginTransaction", new[] { typeof(string) })?.Invoke(doc, new object[] { name }) as IDisposable); }
            catch (Exception) { return new StudioUndo(null); }
        }
        public void Commit() { _t?.GetType().GetMethod("Commit", Type.EmptyTypes)?.Invoke(_t, null); }
        public void Dispose() => _t?.Dispose();
    }
}

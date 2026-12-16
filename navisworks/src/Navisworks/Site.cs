// GET /api/site: what BIMja Render needs to plan a walkthrough of the open model (read only). Runs on Navisworks' main thread.
// Answers the model's box, the grid levels, and boxes of floors, doors, stairs, ramps, terrain and roofs, found by their
// Revit category (Element > Category) or IFC type, in metres, z up, absolute model coordinates. src/navisworks-walkthrough.js
// turns these into levels, the ground level, entrances and a route. MIT licence, see LICENSE.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Navisworks.Api;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    public static class Site
    {
        public static Dictionary<string, object> Facts()
        {
            var doc = NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");
            var s = UnitConversion.ScaleFactor(doc.Units, Units.Meters);
            double[] Box(BoundingBox3D b) => b == null || b.IsEmpty ? null : SiteFacts.Box(b.Min.X, b.Min.Y, b.Min.Z, b.Max.X, b.Max.Y, b.Max.Z, s);

            var models = new List<object>(); double[] all = null;
            foreach (ModelItem root in doc.Models.RootItems)
            {
                var b = Box(root.BoundingBox()); if (b == null) continue;
                models.Add(new Dictionary<string, object> { ["name"] = root.DisplayName, ["bbox"] = b });
                all = all == null ? b : new[] { Math.Min(all[0], b[0]), Math.Min(all[1], b[1]), Math.Min(all[2], b[2]), Math.Max(all[3], b[3]), Math.Max(all[4], b[4]), Math.Max(all[5], b[5]) };
            }

            var elements = new Dictionary<string, object>(); var truncated = new Dictionary<string, object>(); var found = new Dictionary<string, object>();
            foreach (var role in SiteFacts.RevitCategories.Keys)
            {
                var items = new List<ModelItem>(); var how = new List<string>();
                foreach (var cat in SiteFacts.RevitCategories[role]) { var n = Find(doc, SearchCondition.HasPropertyByDisplayName("Element", "Category").EqualValue(VariantData.FromDisplayString(cat)), items); if (n > 0) how.Add($"Revit {cat}: {n}"); }
                foreach (var t in SiteFacts.IfcTypes[role]) { var n = Find(doc, SearchCondition.HasPropertyByDisplayName("Item", "Type").DisplayStringContains(t), items); if (n > 0) how.Add($"IFC {t}: {n}"); }
                // keep the top-most items only (a Revit element and its geometry children both carry the category)
                var set = new HashSet<ModelItem>(items); var top = items.Where(i => !i.Ancestors.Any(set.Contains)).Distinct().ToList();
                var list = new List<object>();
                foreach (var it in top)
                {
                    if (list.Count >= SiteFacts.MaxPerRole) { truncated[role] = top.Count; break; }
                    var b = Box(it.BoundingBox()); if (b == null) continue;
                    list.Add(new Dictionary<string, object> { ["name"] = it.DisplayName, ["bbox"] = b });
                }
                elements[role] = list; found[role] = how;
            }

            return new Dictionary<string, object>
            {
                ["frame"] = "metres, z up, absolute model coordinates (no origin offset removed); bbox = [minx, miny, minz, maxx, maxy, maxz]",
                ["units"] = doc.Units.ToString(), ["document"] = new Dictionary<string, object> { ["title"] = doc.Title, ["file"] = doc.FileName },
                ["model_bbox"] = all, ["models"] = models, ["grid_levels"] = GridLevels(doc, s), ["elements"] = elements, ["found_by"] = found, ["truncated"] = truncated,
            };
        }

        /// <summary>Adds the items matching one condition to items; returns how many it found.</summary>
        static int Find(Document doc, SearchCondition condition, List<ModelItem> items)
        {
            try
            {
                var search = new Search(); search.Selection.SelectAll(); search.Locations = SearchLocations.DescendantsAndSelf;
                search.SearchConditions.Add(condition);
                var r = search.FindAll(doc, false); int n = 0; foreach (ModelItem i in r) { items.Add(i); n++; }
                return n;
            }
            catch (Exception) { return 0; } // a model without that property: nothing found
        }

        /// <summary>Grid levels (Navisworks 2016+ reads them from Revit and IFC files), by reflection so a version without grids still works.</summary>
        static List<object> GridLevels(Document doc, double s)
        {
            var list = new List<object>();
            try
            {
                var grids = doc.GetType().GetProperty("Grids")?.GetValue(doc, null); if (grids == null) return list;
                var systems = grids.GetType().GetProperty("Systems")?.GetValue(grids, null) as IEnumerable; if (systems == null) return list;
                var seen = new HashSet<string>();
                foreach (var sys in systems)
                {
                    var levels = sys?.GetType().GetProperty("Levels")?.GetValue(sys, null) as IEnumerable; if (levels == null) continue;
                    foreach (var l in levels)
                    {
                        var name = l.GetType().GetProperty("DisplayName")?.GetValue(l, null) as string ?? l.GetType().GetProperty("Name")?.GetValue(l, null) as string ?? "";
                        var ev = l.GetType().GetProperty("Elevation")?.GetValue(l, null); if (!(ev is double e)) continue;
                        var m = Math.Round(e * s, 3); if (seen.Add(name + "|" + m)) list.Add(new Dictionary<string, object> { ["name"] = name, ["elevation_m"] = m });
                    }
                }
            }
            catch (Exception) { }
            return list;
        }
    }
}

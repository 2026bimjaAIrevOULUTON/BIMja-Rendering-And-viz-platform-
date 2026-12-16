// Writing saved viewpoints into the open Navisworks file: the parts that need no Navisworks, so they are tested on any OS.
//  - ViewpointWriteRequest.Parse checks POST /api/viewpoints/save: a folder, viewpoints (name, position in metres, rotation
//    quaternion, vertical field of view) and an optional viewpoint animation (keys and cuts).
//  - Dry run first: the add-in answers what it would write and a confirm code. The code is a hash of the open document and
//    of the request, so a write goes through only with the same request on the same document, after the person agreed.
// The Navisworks side is in Navisworks/ViewpointWriter.cs. The exact format is in AGENTS.md. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class ViewpointSpec
    {
        public string Name;
        public double[] Position;     // metres, absolute model coordinates (z up)
        public double[] Rotation;     // Navisworks Rotation3D [A, B, C, D] (D scalar), normalised
        public double FovDeg;         // vertical field of view, degrees
    }

    public sealed class AnimationCut { public int After; public double DelaySeconds; }

    public sealed class AnimationSpec
    {
        public string Name;
        public List<ViewpointSpec> Keys = new List<ViewpointSpec>();
        public List<AnimationCut> Cuts = new List<AnimationCut>();
        public double DurationSeconds;  // 0 = leave Navisworks' default
    }

    public sealed class ViewpointWriteRequest
    {
        public string Folder;          // null = top level of Saved Viewpoints
        public string Replace = "none"; // none | viewpoints (same-named viewpoints in the folder) | folder (the whole folder)
        public List<ViewpointSpec> Viewpoints = new List<ViewpointSpec>();
        public AnimationSpec Animation;
        public bool DryRun = true;
        public string Confirm;

        public const int MaxViewpoints = 2000, MaxAnimationKeys = 5000, MaxName = 120;

        public static ViewpointWriteRequest Parse(IDictionary<string, object> b)
        {
            if (b == null) throw new BridgeException(400, "send a JSON body: {folder, viewpoints: [{name, position, rotation, fov_v_deg}], animation, dry_run, confirm} (see AGENTS.md)");
            var r = new ViewpointWriteRequest { Folder = Json.GetString(b, "folder"), DryRun = !b.ContainsKey("dry_run") || Json.GetBool(b, "dry_run", true), Confirm = Json.GetString(b, "confirm") };
            if (b.TryGetValue("replace", out var rep)) r.Replace = rep is bool rb ? (rb ? "viewpoints" : "none") : rep as string ?? "none";
            if (!new[] { "none", "viewpoints", "folder" }.Contains(r.Replace)) throw new BridgeException(400, "replace must be false, true (same-named viewpoints), \"viewpoints\" or \"folder\" (the whole folder)");
            if (r.Folder != null) r.Folder = CheckName(r.Folder, "folder");
            if (r.Replace == "folder" && r.Folder == null) throw new BridgeException(400, "replace \"folder\" needs a folder name");
            if (!r.DryRun && string.IsNullOrEmpty(r.Confirm)) throw new BridgeException(400, "to write, first send the same request with dry_run: true, show the person what it will write, then send it with dry_run: false and the confirm code it returned");

            var vps = b.TryGetValue("viewpoints", out var v) ? v as List<object> : null;
            if (vps == null || vps.Count == 0) throw new BridgeException(400, "viewpoints must be a list of {name, position [x, y, z] metres, rotation [A, B, C, D], fov_v_deg}");
            if (vps.Count > MaxViewpoints) throw new BridgeException(400, $"at most {MaxViewpoints} viewpoints per request");
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < vps.Count; i++)
            {
                var s = Viewpoint(vps[i], $"viewpoints[{i}]", true);
                if (!names.Add(s.Name)) throw new BridgeException(400, $"viewpoints[{i}]: the name \"{s.Name}\" is used twice");
                r.Viewpoints.Add(s);
            }

            if (b.TryGetValue("animation", out var a) && a != null)
            {
                if (!(a is IDictionary<string, object> ao)) throw new BridgeException(400, "animation must be {name, keys: [{position, rotation, fov_v_deg}], cuts: [{after, delay_s}], duration_s}");
                var an = new AnimationSpec { Name = CheckName(Json.GetString(ao, "name") ?? (r.Folder ?? "BIMja") + " (animation)", "animation name"), DurationSeconds = Json.GetNumber(ao, "duration_s", 0) };
                if (an.DurationSeconds < 0 || an.DurationSeconds > 36000) throw new BridgeException(400, "animation duration_s must be 0 to 36000 seconds");
                var keys = ao.TryGetValue("keys", out var k) ? k as List<object> : null;
                if (keys == null || keys.Count < 2) throw new BridgeException(400, "animation keys must be a list of two or more {position, rotation, fov_v_deg}");
                if (keys.Count > MaxAnimationKeys) throw new BridgeException(400, $"at most {MaxAnimationKeys} animation keys");
                for (int i = 0; i < keys.Count; i++) an.Keys.Add(Viewpoint(keys[i], $"animation.keys[{i}]", false));
                var cuts = ao.TryGetValue("cuts", out var c) ? c as List<object> : null;
                if (cuts != null)
                    for (int i = 0; i < cuts.Count; i++)
                    {
                        if (!(cuts[i] is IDictionary<string, object> co)) throw new BridgeException(400, $"animation.cuts[{i}] must be {{after, delay_s}}");
                        var cut = new AnimationCut { After = (int)Json.GetNumber(co, "after", -1), DelaySeconds = Json.GetNumber(co, "delay_s", 0) };
                        if (cut.After < 0 || cut.After >= an.Keys.Count) throw new BridgeException(400, $"animation.cuts[{i}].after must be a key index 0 to {an.Keys.Count - 1}");
                        if (cut.DelaySeconds < 0 || cut.DelaySeconds > 600) throw new BridgeException(400, $"animation.cuts[{i}].delay_s must be 0 to 600 seconds");
                        an.Cuts.Add(cut);
                    }
                r.Animation = an;
            }
            return r;
        }

        static string CheckName(string s, string what)
        {
            s = (s ?? "").Trim();
            if (s.Length == 0 || s.Length > MaxName) throw new BridgeException(400, $"{what} must be 1 to {MaxName} characters");
            if (s.IndexOfAny(new[] { '/', '\\' }) >= 0 || s.Any(char.IsControl)) throw new BridgeException(400, $"{what} \"{s}\" may not hold / or \\ (they would read as folders)");
            return s;
        }

        static ViewpointSpec Viewpoint(object o, string at, bool named)
        {
            if (!(o is IDictionary<string, object> d)) throw new BridgeException(400, $"{at} must be an object");
            var s = new ViewpointSpec { Name = named ? CheckName(Json.GetString(d, "name"), $"{at}.name") : null, Position = Vector(d, "position", 3, at), Rotation = Vector(d, "rotation", 4, at), FovDeg = Json.GetNumber(d, "fov_v_deg", 60) };
            if (s.Position.Any(x => Math.Abs(x) > 1e8)) throw new BridgeException(400, $"{at}.position is more than 100,000 km from the origin: give metres");
            var n = Math.Sqrt(s.Rotation.Sum(x => x * x)); if (n < 1e-9) throw new BridgeException(400, $"{at}.rotation is zero");
            for (int i = 0; i < 4; i++) s.Rotation[i] /= n;
            if (s.FovDeg < 5 || s.FovDeg > 150) throw new BridgeException(400, $"{at}.fov_v_deg must be 5 to 150 (vertical degrees)");
            return s;
        }

        static double[] Vector(IDictionary<string, object> o, string key, int n, string at)
        {
            if (!(o.TryGetValue(key, out var v) && v is List<object> l && l.Count == n && l.All(x => x is double d && !double.IsNaN(d) && !double.IsInfinity(d))))
                throw new BridgeException(400, $"{at}.{key} must be {n} numbers");
            return l.Select(x => (double)x).ToArray();
        }

        /// <summary>The confirm code: 12 hex digits of SHA-256 over the document and the request (dry_run and confirm left out, keys sorted).</summary>
        public static string ConfirmCode(string documentKey, IDictionary<string, object> body)
        {
            var canon = Canonical(body.Where(kv => kv.Key != "dry_run" && kv.Key != "confirm").ToDictionary(kv => kv.Key, kv => kv.Value));
            using (var sha = SHA256.Create())
            {
                var h = sha.ComputeHash(Encoding.UTF8.GetBytes((documentKey ?? "") + "\n" + Json.Write(canon)));
                return string.Concat(h.Take(6).Select(x => x.ToString("x2")));
            }
        }

        static object Canonical(object v)
        {
            if (v is IDictionary<string, object> d) { var s = new SortedDictionary<string, object>(StringComparer.Ordinal); foreach (var kv in d) s[kv.Key] = Canonical(kv.Value); return s; }
            if (v is List<object> l) return l.Select(Canonical).ToList();
            return v;
        }

        /// <summary>What the request writes, in words an agent can show the person.</summary>
        public Dictionary<string, object> Summary()
        {
            var where = Folder == null ? "the top level of Saved Viewpoints" : $"the folder \"{Folder}\" in Saved Viewpoints";
            var lines = new List<string> { $"{Viewpoints.Count} saved viewpoint{(Viewpoints.Count == 1 ? "" : "s")} in {where}" };
            if (Animation != null) lines.Add($"a viewpoint animation \"{Animation.Name}\" with {Animation.Keys.Count} keys and {Animation.Cuts.Count} pauses" + (Animation.DurationSeconds > 0 ? $", about {Math.Round(Animation.DurationSeconds)} s long" : ""));
            if (Replace == "folder") lines.Add($"an existing folder \"{Folder}\" is replaced as a whole");
            else if (Replace == "viewpoints") lines.Add("existing viewpoints with the same names there are replaced");
            return new Dictionary<string, object>
            {
                ["folder"] = Folder, ["replace"] = Replace, ["viewpoints"] = Viewpoints.Select(s => s.Name).ToList(),
                ["animation"] = Animation == null ? null : new Dictionary<string, object> { ["name"] = Animation.Name, ["keys"] = Animation.Keys.Count, ["cuts"] = Animation.Cuts.Count, ["duration_s"] = Animation.DurationSeconds },
                ["in_words"] = string.Join("; ", lines) + ". One Undo step in Navisworks takes it back.",
            };
        }
    }

    /// <summary>Helpers for GET /api/site that need no Navisworks: boxes in metres and level clustering.</summary>
    public static class SiteFacts
    {
        /// <summary>A model-unit box [minx, miny, minz, maxx, maxy, maxz] in metres (rounded to the millimetre), or null if empty or not finite.</summary>
        public static double[] Box(double minX, double minY, double minZ, double maxX, double maxY, double maxZ, double toMetres)
        {
            var b = new[] { minX, minY, minZ, maxX, maxY, maxZ }.Select(x => Math.Round(x * toMetres, 3)).ToArray();
            if (b.Any(x => double.IsNaN(x) || double.IsInfinity(x)) || b[3] < b[0] || b[4] < b[1] || b[5] < b[2]) return null;
            return b;
        }

        /// <summary>Which roles an item's category or IFC type gives it: floors, doors, stairs, ramps, topography, roofs.</summary>
        public static readonly Dictionary<string, string[]> RevitCategories = new Dictionary<string, string[]>
        {
            ["floors"] = new[] { "Floors" }, ["doors"] = new[] { "Doors" }, ["stairs"] = new[] { "Stairs" }, ["ramps"] = new[] { "Ramps" },
            ["topography"] = new[] { "Topography", "Toposolid" }, ["roofs"] = new[] { "Roofs" },
        };
        public static readonly Dictionary<string, string[]> IfcTypes = new Dictionary<string, string[]>
        {
            ["floors"] = new[] { "IfcSlab" }, ["doors"] = new[] { "IfcDoor" }, ["stairs"] = new[] { "IfcStair" }, ["ramps"] = new[] { "IfcRamp" },
            ["topography"] = new[] { "IfcGeographicElement" }, ["roofs"] = new[] { "IfcRoof" },
        };
        public const int MaxPerRole = 4000;
    }
}

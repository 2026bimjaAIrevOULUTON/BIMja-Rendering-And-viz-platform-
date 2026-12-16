// POST /api/viewpoints/save: writes saved viewpoints (and a viewpoint animation) into the open Navisworks file.
// Always two calls: dry_run: true answers what would be written, any name clashes and a confirm code; dry_run: false with that
// code writes it, as one Undo step where Navisworks allows it. The request format and checks are in Core/ViewpointWrite.cs;
// AGENTS.md shows an example. Runs on Navisworks' main thread. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Navisworks.Api;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    public static class ViewpointWriter
    {
        public static Dictionary<string, object> Save(ViewpointWriteRequest q, IDictionary<string, object> body, string documentKey)
        {
            var doc = NwApp.ActiveDocument ?? throw new BridgeException(409, "no document is open in Navisworks");
            var code = ViewpointWriteRequest.ConfirmCode(documentKey, body);
            var root = doc.SavedViewpoints.RootItem;
            var folder = q.Folder == null ? root : root.Children.Cast<SavedItem>().OfType<GroupItem>().FirstOrDefault(g => !(g is SavedViewpointAnimation) && g.DisplayName == q.Folder);
            var existing = folder == null ? new List<string>() : folder.Children.Cast<SavedItem>().Select(c => c.DisplayName).ToList();
            var clashes = q.Replace == "folder" ? new List<string>() : q.Viewpoints.Select(v => v.Name).Concat(q.Animation == null ? new string[0] : new[] { q.Animation.Name }).Where(existing.Contains).ToList();
            var summary = q.Summary();
            summary["folder_exists"] = q.Folder == null || folder != null; summary["name_clashes"] = clashes;

            if (q.DryRun)
            {
                summary["dry_run"] = true; summary["confirm"] = code;
                summary["next"] = clashes.Count > 0 && q.Replace == "none"
                    ? $"{clashes.Count} name(s) already exist there. Ask the person whether to replace them (replace: true) or use another folder, then dry-run again."
                    : "Show the person what this writes. If they agree, send the same request with dry_run: false and this confirm code.";
                return summary;
            }
            if (q.Confirm != code) throw new BridgeException(409, "the request or the open document changed since the dry run; dry-run again and ask the person");
            if (clashes.Count > 0 && q.Replace == "none") throw new BridgeException(409, $"already in Saved Viewpoints there: {string.Join(", ", clashes.Take(10))}. Pass replace: true, or use another folder.");

            var s = UnitConversion.ScaleFactor(doc.Units, Units.Meters); var notes = new List<string>();
            using (var t = Undo.Begin(doc, "BIMja: save viewpoints"))
            {
                if (q.Replace == "folder" && folder != null && folder != root) { doc.SavedViewpoints.Remove(root, folder); folder = null; }
                if (folder == null) { var f = new FolderItem { DisplayName = q.Folder }; doc.SavedViewpoints.AddCopy(root, f); folder = LastNamed<GroupItem>(root, q.Folder); }
                foreach (var v in q.Viewpoints)
                {
                    var sv = new SavedViewpoint(Camera(doc, v, s)) { DisplayName = v.Name };
                    var old = folder.Children.Cast<SavedItem>().Select((c, i) => (c, i)).Where(x => x.c is SavedViewpoint && x.c.DisplayName == v.Name).Select(x => x.i).DefaultIfEmpty(-1).First();
                    if (old >= 0) doc.SavedViewpoints.ReplaceWithCopy(folder, old, sv); else doc.SavedViewpoints.AddCopy(folder, sv);
                }
                if (q.Animation != null) notes.AddRange(WriteAnimation(doc, folder, q.Animation, s, q.Replace != "none"));
                t.Commit();
                if (!t.IsUndoable) notes.Add("This Navisworks version did not group the change into one Undo step; delete the folder by hand to take it back.");
            }
            summary["written"] = true; summary["notes"] = notes;
            return summary;
        }

        /// <summary>A Navisworks viewpoint from metres: position and rotation as given, vertical field of view, perspective.</summary>
        static Viewpoint Camera(Document doc, ViewpointSpec v, double toMetres)
        {
            var vp = doc.CurrentViewpoint.CreateCopy(); var p = RenderCamera.ToModelUnits(v.Position, toMetres);
            vp.Position = new Point3D(p[0], p[1], p[2]); vp.Rotation = new Rotation3D(v.Rotation[0], v.Rotation[1], v.Rotation[2], v.Rotation[3]);
            vp.Projection = ViewpointProjection.Perspective; vp.HeightField = RenderCamera.FovRadians(v.FovDeg);
            return vp;
        }

        static T LastNamed<T>(GroupItem parent, string name) where T : SavedItem =>
            parent.Children.Cast<SavedItem>().OfType<T>().LastOrDefault(c => c.DisplayName == name) ?? throw new BridgeException(500, $"Navisworks did not keep \"{name}\" in Saved Viewpoints");

        /// <summary>A viewpoint animation inside the folder: keys, with cuts (pauses) after the given keys. Parts this Navisworks version
        /// does not offer through its API are reported, not fatal: the key viewpoints are written either way.</summary>
        static List<string> WriteAnimation(Document doc, GroupItem folder, AnimationSpec a, double s, bool replace)
        {
            var notes = new List<string>();
            try
            {
                var old = folder.Children.Cast<SavedItem>().Select((c, i) => (c, i)).Where(x => x.c is SavedViewpointAnimation && x.c.DisplayName == a.Name).Select(x => x.c).FirstOrDefault();
                if (old != null) { if (!replace) throw new BridgeException(409, $"an animation named \"{a.Name}\" is already there"); doc.SavedViewpoints.Remove(folder, old); }
                var anim = (SavedViewpointAnimation)Activator.CreateInstance(typeof(SavedViewpointAnimation)); anim.DisplayName = a.Name;
                if (a.DurationSeconds > 0 && !TrySet(anim, "Duration", a.DurationSeconds)) notes.Add("Set the animation's duration by hand (right-click it > Edit) to about " + Math.Round(a.DurationSeconds) + " s.");
                // Even key spacing with no smoothing keeps the timing the plan gave (each key = one time step); no loop for review.
                if (!TrySetEnum(anim, "Smoothing", "None")) notes.Add("Set the animation's Smoothing to None by hand (right-click it > Edit) so the timing matches the plan.");
                TrySetBool(anim, "Loop", false);
                doc.SavedViewpoints.AddCopy(folder, anim);
                var inDoc = LastNamed<SavedViewpointAnimation>(folder, a.Name);
                var cuts = a.Cuts.GroupBy(c => c.After).ToDictionary(g => g.Key, g => g.Sum(c => c.DelaySeconds)); var cutType = typeof(SavedViewpointAnimation).Assembly.GetType("Autodesk.Navisworks.Api.SavedViewpointAnimationCut");
                for (int i = 0; i < a.Keys.Count; i++)
                {
                    doc.SavedViewpoints.AddCopy(inDoc, new SavedViewpoint(Camera(doc, a.Keys[i], s)) { DisplayName = "key " + (i + 1).ToString("D4") });
                    if (!cuts.TryGetValue(i, out var delay)) continue;
                    if (cutType == null) { notes.Add("This Navisworks version offers no animation cuts in its API, so the animation does not pause at the stops."); cuts.Clear(); continue; }
                    var cut = (SavedItem)Activator.CreateInstance(cutType); cut.DisplayName = "pause " + (i + 1).ToString("D4"); TrySet(cut, "Delay", delay);
                    doc.SavedViewpoints.AddCopy(inDoc, cut);
                }
            }
            catch (BridgeException) { throw; }
            catch (Exception e) { notes.Add($"The viewpoint animation could not be made through Navisworks' API ({e.GetType().Name}: {e.Message}). The key viewpoints are saved; navisworks_render_video with the plan file renders the walkthrough without it."); }
            return notes;
        }

        static bool TrySetEnum(object o, string property, string name)
        {
            var p = o.GetType().GetProperty(property); if (p == null || !p.CanWrite || !p.PropertyType.IsEnum) return false;
            var hit = Enum.GetNames(p.PropertyType).FirstOrDefault(n => string.Equals(n, name, StringComparison.OrdinalIgnoreCase)); if (hit == null) return false;
            try { p.SetValue(o, Enum.Parse(p.PropertyType, hit), null); return true; } catch (Exception) { return false; }
        }

        static bool TrySetBool(object o, string property, bool value)
        {
            var p = o.GetType().GetProperty(property); if (p == null || !p.CanWrite || p.PropertyType != typeof(bool)) return false;
            try { p.SetValue(o, value, null); return true; } catch (Exception) { return false; }
        }

        static bool TrySet(object o, string property, double value)
        {
            var p = o.GetType().GetProperty(property); if (p == null || !p.CanWrite) return false;
            try { p.SetValue(o, Convert.ChangeType(value, p.PropertyType), null); return true; } catch (Exception) { return false; }
        }

        /// <summary>One Undo step around a change, through Document.BeginTransaction where this Navisworks version has it.</summary>
        sealed class Undo : IDisposable
        {
            readonly IDisposable _t; public bool IsUndoable => _t != null;
            Undo(IDisposable t) { _t = t; }
            public static Undo Begin(Document doc, string name)
            {
                try { return new Undo(doc.GetType().GetMethod("BeginTransaction", new[] { typeof(string) })?.Invoke(doc, new object[] { name }) as IDisposable); }
                catch (Exception) { return new Undo(null); }
            }
            public void Commit() { _t?.GetType().GetMethod("Commit", Type.EmptyTypes)?.Invoke(_t, null); }
            public void Dispose() => _t?.Dispose();
        }
    }
}

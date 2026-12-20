// BIMja projects (.BIMjaApp): one small file that names the Navisworks file, the .bimja exports made from it and the
// studio project (materials, light, views, videos), so "Project > Open" brings back the Navisworks file and the studio
// together. Also what the add-in remembers between sessions (the last export of each document, recent projects).
// Everything stays on this PC. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class AppProject
    {
        public const string Extension = ".BIMjaApp";
        public const string Format = "bimja-app";

        public string Name;                 // shown in the dialog; the studio project has the same name
        public string NavisworksFile;       // full path of the NWD / NWF this project belongs to (may be null: not saved yet)
        public string StudioProject;        // the studio's saved project (projects/_studio/<name>.json), opened with ?project=
        public string ProjectFolder;        // the linked viz project folder, when one was linked (Send scene for the agents)
        public string Batches = "models";   // how the last export was split: whole | models
        public List<string> Exports = new List<string>(); // full paths of the .bimja files of the last export
        public string Saved;                // ISO time

        /// <summary>A name the studio accepts for a saved project: letters, digits, spaces and . ( ) - _ (up to 80).</summary>
        public static string SafeName(string s)
        {
            var t = new string((s ?? "").Select(ch => char.IsLetterOrDigit(ch) || ch == ' ' || ch == '.' || ch == '(' || ch == ')' || ch == '-' || ch == '_' ? ch : '-').ToArray()).Trim(' ', '-', '.');
            while (t.Length > 0 && !(char.IsLetterOrDigit(t[0]) || t[0] == '_')) t = t.Substring(1);
            if (t.Length > 80) t = t.Substring(0, 80).TrimEnd();
            return t.Length == 0 ? "Project" : t;
        }

        public Dictionary<string, object> ToJson() => new Dictionary<string, object>
        {
            ["format"] = Format, ["version"] = 1, ["name"] = Name, ["saved"] = Saved ?? DateTime.UtcNow.ToString("o"),
            ["navisworks_file"] = NavisworksFile, ["studio_project"] = StudioProject ?? SafeName(Name), ["project_folder"] = ProjectFolder,
            ["batches"] = Batches, ["exports"] = Exports.Cast<object>().ToList(),
            ["note"] = "A BIMja project: open it with the Project button on the BIMja tab in Navisworks. Paths are on this PC.",
        };

        public void Write(string path)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path)));
            File.WriteAllText(path, Json.Write(ToJson(), indent: true), new UTF8Encoding(false));
        }

        /// <summary>Read a .BIMjaApp file. Throws FormatException with a plain message when it is not one.</summary>
        public static AppProject Read(string path)
        {
            if (!File.Exists(path)) throw new FormatException("The project file was not found: " + path);
            if (new FileInfo(path).Length > 4 * 1024 * 1024) throw new FormatException("That file is too large to be a BIMja project.");
            IDictionary<string, object> o;
            try { o = Json.Parse(File.ReadAllText(path)) as IDictionary<string, object>; } catch (FormatException) { o = null; }
            if (o == null || Json.GetString(o, "format") != Format) throw new FormatException("That file is not a BIMja project (" + Extension + ").");
            if (Json.GetNumber(o, "version", 1) > 1) throw new FormatException("That project was saved by a newer BIMja add-in. Install the current add-in and open it again.");
            var p = new AppProject
            {
                Name = Json.GetString(o, "name") ?? Path.GetFileNameWithoutExtension(path), NavisworksFile = Json.GetString(o, "navisworks_file"),
                StudioProject = Json.GetString(o, "studio_project"), ProjectFolder = Json.GetString(o, "project_folder"), Batches = Json.GetString(o, "batches", "models"), Saved = Json.GetString(o, "saved"),
            };
            if (o.TryGetValue("exports", out var ex) && ex is List<object> list) p.Exports = list.OfType<string>().Where(s => s.Length > 0).ToList();
            p.StudioProject = SafeName(p.StudioProject ?? p.Name);
            return p;
        }
    }

    /// <summary>What the add-in remembers on this PC: the last .bimja export of each document and the recent projects.</summary>
    public static class AppState
    {
        static readonly object Gate = new object();

        public static string DefaultPath =>
            Environment.GetEnvironmentVariable("BIMJA_NAVISWORKS_STATE") is string f && f.Length > 0 ? f :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BIMja", "navisworks-app.json");

        static Dictionary<string, object> Load(string path)
        {
            try { if (File.Exists(path) && Json.Parse(File.ReadAllText(path)) is Dictionary<string, object> o) return o; }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is FormatException) { }
            return new Dictionary<string, object>();
        }

        static void Save(string path, Dictionary<string, object> o)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path)));
            var tmp = path + ".tmp"; File.WriteAllText(tmp, Json.Write(o, indent: true), new UTF8Encoding(false));
            if (File.Exists(path)) File.Delete(path); File.Move(tmp, path);
        }

        static Dictionary<string, object> Section(Dictionary<string, object> o, string name)
        {
            if (!(o.TryGetValue(name, out var v) && v is Dictionary<string, object> d)) { d = new Dictionary<string, object>(); o[name] = d; }
            return d;
        }

        /// <summary>Remember the .bimja files just exported from a document (key: its full path, or "untitled:&lt;title&gt;").</summary>
        public static void SetLastExport(string path, string documentKey, string dir, IEnumerable<string> files, string batches)
        {
            lock (Gate)
            {
                var o = Load(path); var all = Section(o, "exports");
                all[documentKey] = new Dictionary<string, object> { ["dir"] = dir, ["files"] = files.Cast<object>().ToList(), ["batches"] = batches, ["at"] = DateTime.UtcNow.ToString("o") };
                if (all.Count > 60) foreach (var k in all.OrderBy(kv => Json.GetString(kv.Value as IDictionary<string, object>, "at") ?? "").Take(all.Count - 60).Select(kv => kv.Key).ToList()) all.Remove(k);
                Save(path, o);
            }
        }

        /// <summary>The last export of a document: (folder, files that still exist, batches) or null.</summary>
        public static (string dir, List<string> files, string batches)? LastExport(string path, string documentKey)
        {
            lock (Gate)
            {
                var all = Section(Load(path), "exports");
                if (!(all.TryGetValue(documentKey, out var v) && v is IDictionary<string, object> e)) return null;
                var files = e.TryGetValue("files", out var f) && f is List<object> l ? l.OfType<string>().Where(File.Exists).ToList() : new List<string>();
                return (Json.GetString(e, "dir"), files, Json.GetString(e, "batches", "models"));
            }
        }

        /// <summary>Remember each exported batch of a document (its name, signature and file), so "Send / Update" can leave
        /// out the ones that did not change. Parts with the same name are replaced; the others stay.</summary>
        public static void SetParts(string path, string documentKey, IEnumerable<KnownPart> parts)
        {
            lock (Gate)
            {
                var o = Load(path); var all = Section(o, "parts"); var mine = Section(all, documentKey);
                foreach (var p in parts) if (!string.IsNullOrEmpty(p?.Name)) mine[p.Name] = new Dictionary<string, object> { ["signature"] = p.Signature, ["file"] = p.File, ["at"] = DateTime.UtcNow.ToString("o") };
                if (all.Count > 60) foreach (var k in all.Keys.Where(k => k != documentKey).Take(all.Count - 60).ToList()) all.Remove(k);
                Save(path, o);
            }
        }

        /// <summary>The batches exported from a document whose .bimja file still exists, by name.</summary>
        public static Dictionary<string, KnownPart> Parts(string path, string documentKey)
        {
            lock (Gate)
            {
                var r = new Dictionary<string, KnownPart>(StringComparer.Ordinal); var all = Section(Load(path), "parts");
                if (!(all.TryGetValue(documentKey, out var v) && v is IDictionary<string, object> mine)) return r;
                foreach (var kv in mine)
                {
                    if (!(kv.Value is IDictionary<string, object> e)) continue;
                    var file = Json.GetString(e, "file"); var sig = Json.GetString(e, "signature");
                    if (!string.IsNullOrEmpty(file) && !string.IsNullOrEmpty(sig) && File.Exists(file)) r[kv.Key] = new KnownPart { Name = kv.Key, Signature = sig, File = file };
                }
                return r;
            }
        }

        public static void AddRecent(string path, string projectFile)
        {
            lock (Gate)
            {
                var o = Load(path); var full = Path.GetFullPath(projectFile);
                var list = Recent(o).Where(p => !string.Equals(p, full, StringComparison.OrdinalIgnoreCase)).ToList(); list.Insert(0, full);
                o["recent"] = list.Take(12).Cast<object>().ToList(); Save(path, o);
            }
        }

        static List<string> Recent(Dictionary<string, object> o) => o.TryGetValue("recent", out var v) && v is List<object> l ? l.OfType<string>().ToList() : new List<string>();

        /// <summary>Recent project files that still exist, newest first.</summary>
        public static List<string> Recent(string path) { lock (Gate) return Recent(Load(path)).Where(File.Exists).ToList(); }
    }
}

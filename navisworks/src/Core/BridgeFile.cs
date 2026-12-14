// Where the add-in tells BIMja Render how to reach it: %LOCALAPPDATA%\BIMja\navisworks-bridge.json
// ({url, token, pid, navisworks, started}). LOCALAPPDATA is private to this Windows user. Deleted when Navisworks closes.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public static class BridgeFile
    {
        public static string DefaultPath =>
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BIMja", "navisworks-bridge.json");

        public static void Write(string path, string url, string token, string navisworksVersion)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var o = new Dictionary<string, object>
            {
                ["url"] = url, ["token"] = token, ["pid"] = System.Diagnostics.Process.GetCurrentProcess().Id,
                ["navisworks"] = navisworksVersion ?? "", ["started"] = DateTime.UtcNow.ToString("o"),
                ["note"] = "Written by the BIMja add-in in Navisworks. BIMja Render reads it to connect. Keep the token private.",
            };
            File.WriteAllText(path, Json.Write(o, indent: true), new UTF8Encoding(false));
        }

        /// <summary>Delete the file if it still points at this process (a second Navisworks may have replaced it).</summary>
        public static void Remove(string path, string token)
        {
            try { if (File.Exists(path) && File.ReadAllText(path).Contains(token)) File.Delete(path); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        /// <summary>A safe folder name: letters, digits, dot, dash and underscore, at most 60 characters.</summary>
        public static string SafeName(string s)
        {
            var sb = new StringBuilder();
            foreach (var c in s ?? "") sb.Append(char.IsLetterOrDigit(c) || c == '.' || c == '-' || c == '_' ? c : '-');
            var r = sb.ToString().Trim('-', '.');
            while (r.Contains("--")) r = r.Replace("--", "-");
            if (r.Length > 60) r = r.Substring(0, 60);
            return r.Length == 0 ? "navisworks" : r;
        }

        /// <summary>A new, empty export folder under parent (default Documents\BIMja\navisworks-exports): name-yyyyMMdd-HHmmss.</summary>
        public static string NewExportFolder(string parent, string name, DateTime now)
        {
            if (string.IsNullOrEmpty(parent)) parent = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "BIMja", "navisworks-exports");
            if (!Path.IsPathRooted(parent)) throw new BridgeException(400, "out_dir must be an absolute folder");
            var dir = Path.Combine(Path.GetFullPath(parent), SafeName(name) + "-" + now.ToString("yyyyMMdd-HHmmss"));
            for (int i = 2; Directory.Exists(dir); i++) dir = Path.Combine(Path.GetFullPath(parent), SafeName(name) + "-" + now.ToString("yyyyMMdd-HHmmss") + "-" + i);
            Directory.CreateDirectory(dir);
            return dir;
        }

        /// <summary>
        /// The folder a "send" writes into, replacing the last send. Refused when it already holds other files, so a
        /// mistyped path can never overwrite someone's work: it must be new, empty, an earlier send (has model.glb) or the
        /// source folder of a BIMja project (its parent has bimja-project.json).
        /// </summary>
        public static string SourceFolder(string dir)
        {
            if (string.IsNullOrEmpty(dir) || !Path.IsPathRooted(dir)) throw new BridgeException(400, "dir must be an absolute folder");
            dir = Path.GetFullPath(dir);
            var parent = Path.GetDirectoryName(dir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)) ?? dir;
            if (Directory.Exists(dir) && Directory.EnumerateFileSystemEntries(dir).GetEnumerator().MoveNext()
                && !File.Exists(Path.Combine(dir, "model.glb")) && !File.Exists(Path.Combine(parent, "bimja-project.json")))
                throw new BridgeException(409, $"{dir} already has other files in it; use an empty folder or a BIMja project's source folder");
            Directory.CreateDirectory(dir);
            return dir;
        }

        /// <summary>Default BIMja project folder for a Navisworks document: Documents\BIMja\projects\&lt;title&gt;.</summary>
        public static string DefaultProjectFolder(string title) =>
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "BIMja", "projects", SafeName(title));
    }
}
// Which BIMja project folder each Navisworks file sends to, and how the add-in finds and runs BIMja Render's converter.
// MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>Navisworks file (or document title) -> BIMja project folder, kept in %LOCALAPPDATA%\BIMja\navisworks-projects.json.</summary>
    public static class ProjectLinks
    {
        public static string DefaultPath =>
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BIMja", "navisworks-projects.json");

        static Dictionary<string, object> Load(string path)
        {
            try { return File.Exists(path) ? (Json.Parse(File.ReadAllText(path)) as Dictionary<string, object>) ?? new Dictionary<string, object>() : new Dictionary<string, object>(); }
            catch (FormatException) { return new Dictionary<string, object>(); }
        }

        public static string Get(string path, string documentKey) =>
            Load(path).TryGetValue(documentKey ?? "", out var v) ? v as string : null;

        public static void Set(string path, string documentKey, string projectFolder)
        {
            if (string.IsNullOrEmpty(projectFolder) || !Path.IsPathRooted(projectFolder)) throw new BridgeException(400, "project folder must be absolute");
            var all = Load(path); all[documentKey ?? ""] = Path.GetFullPath(projectFolder);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(path, Json.Write(all, true));
        }
    }

    /// <summary>Runs BIMja Render's CLI (Node) to turn a send into scene.json + model.frag in the project folder.</summary>
    public static class Converter
    {
        /// <summary>
        /// The command to run: BIMJA_RENDER_CLI (path to bin/bimja-render.mjs, or to a bimja-render.cmd) or bimja-render on
        /// PATH (after `npm link` in the repo). Null when neither is found.
        /// </summary>
        public static (string file, string prefix) Find(Func<string, string> env = null, Func<string, bool> exists = null)
        {
            env = env ?? Environment.GetEnvironmentVariable; exists = exists ?? File.Exists;
            var cli = env("BIMJA_RENDER_CLI");
            if (!string.IsNullOrEmpty(cli) && exists(cli))
                return cli.EndsWith(".mjs", StringComparison.OrdinalIgnoreCase) || cli.EndsWith(".js", StringComparison.OrdinalIgnoreCase) ? ("node", Quote(cli) + " ") : (cli, "");
            foreach (var dir in (env("PATH") ?? "").Split(Path.PathSeparator).Where(d => d.Length > 0))
                foreach (var name in new[] { "bimja-render.cmd", "bimja-render" })
                {
                    string f;
                    try { f = Path.Combine(dir.Trim('"'), name); } catch (ArgumentException) { break; } // a PATH entry with characters Windows paths can't hold
                    if (exists(f)) return (f, "");
                }
            return (null, null);
        }

        /// <summary>One command-line argument in quotes, as Windows programs read it back: backslashes before a quote, or at
        /// the end (a drive root like D:\), are doubled so they are not taken as escaping the closing quote.</summary>
        public static string Quote(string s)
        {
            var sb = new StringBuilder("\""); var slashes = 0;
            foreach (var ch in s ?? "")
            {
                if (ch == '\\') { slashes++; continue; }
                if (ch == '"') { sb.Append('\\', slashes * 2 + 1).Append('"'); slashes = 0; continue; }
                sb.Append('\\', slashes).Append(ch); slashes = 0;
            }
            return sb.Append('\\', slashes * 2).Append('"').ToString();
        }

        /// <summary>The arguments for `viz update`: project folder, the send's source folder, Fragments on.</summary>
        public static string UpdateArguments(string prefix, string project, string source, string materials = "model") =>
            prefix + "viz update " + Quote(project) + " --from " + Quote(source) + " --fragments --materials " + (materials == "presentation" ? "presentation" : "model");

        /// <summary>Run it and return (exit code, stdout, stderr). Waits up to `timeout`.</summary>
        public static (int code, string output, string error) Run(string file, string arguments, TimeSpan timeout)
        {
            var psi = new ProcessStartInfo(file, arguments) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
            using (var p = Process.Start(psi))
            {
                var o = p.StandardOutput.ReadToEndAsync(); var e = p.StandardError.ReadToEndAsync();
                if (!p.WaitForExit((int)timeout.TotalMilliseconds)) { try { p.Kill(); } catch (InvalidOperationException) { } return (-1, o.Result, "timed out after " + timeout); }
                p.WaitForExit();
                return (p.ExitCode, o.Result, e.Result);
            }
        }
    }
}

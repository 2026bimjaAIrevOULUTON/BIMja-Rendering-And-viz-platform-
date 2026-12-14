// Finds a running BIMja Render studio (`bimja-render serve`) from the file it writes, %LOCALAPPDATA%\BIMja\render-agent.json,
// or works out how to start one, for the add-in's "Launch studio" and "Export & open studio" buttons (issue #11).
// MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class StudioInfo { public string Url, Token, Version; public int Pid; }

    public static class StudioAgent
    {
        public const int DefaultPort = 7788;

        public static string DefaultPath =>
            Environment.GetEnvironmentVariable("BIMJA_RENDER_AGENT_FILE") is string f && f.Length > 0 ? f :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BIMja", "render-agent.json");

        /// <summary>The studio named in the file, or null (no file, unreadable, not on this PC, or its process has ended).</summary>
        public static StudioInfo Read(string path, Func<int, bool> processAlive = null)
        {
            try
            {
                if (!File.Exists(path)) return null;
                var o = Json.Parse(File.ReadAllText(path)) as IDictionary<string, object>; if (o == null) return null;
                var info = new StudioInfo { Url = Json.GetString(o, "url"), Token = Json.GetString(o, "token"), Version = Json.GetString(o, "version"), Pid = (int)Json.GetNumber(o, "pid", 0) };
                if (string.IsNullOrEmpty(info.Url) || string.IsNullOrEmpty(info.Token)) return null;
                var u = new Uri(info.Url); if (u.Scheme != "http" || (u.Host != "127.0.0.1" && u.Host != "localhost")) return null;
                return (processAlive ?? ProcessAlive)(info.Pid) ? info : null;
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is FormatException || e is UriFormatException || e is InvalidCastException) { return null; }
        }

        public static bool ProcessAlive(int pid)
        {
            if (pid <= 0) return false;
            try { using (var p = System.Diagnostics.Process.GetProcessById(pid)) return !p.HasExited; }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        /// <summary>The address that opens the studio already connected: the token goes after #, so it is never sent to a server or kept in logs.</summary>
        public static string OpenUrl(string url, string token, string page = null)
        {
            var b = url.EndsWith("/") ? url : url + "/";
            return b + (page ?? "") + "#token=" + Uri.EscapeDataString(token);
        }

        /// <summary>The arguments that start the studio: `serve --port N` (the token comes from BIMJA_RENDER_TOKEN, never the command line).</summary>
        public static string ServeArguments(string prefix, int port = DefaultPort) => (prefix ?? "") + "serve --port " + port;
    }
}

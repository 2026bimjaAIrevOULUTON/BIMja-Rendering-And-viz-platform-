// How the add-in reaches the BIMja rendering studio on this PC: finds a running one from the file the studio writes
// (%USERPROFILE%\.bimja-render\studio.json), builds the link that opens it (the token goes after #, so it is never sent to
// a server or kept in logs), works out how to start one from the folder the add-in was installed from, and talks to it over
// 127.0.0.1 only. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Sockets;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class StudioInfo { public string Base, Token; public int Pid; }

    public sealed class LocalReply { public bool Ok; public int Status; public string Body = "", Error; public long Milliseconds; }

    /// <summary>A minimal HTTP client for servers on this PC (127.0.0.1 only, no proxy).</summary>
    public static class LocalHttp
    {
        public static bool IsLocal(string baseUrl)
        {
            try { var u = new Uri(baseUrl); return u.Scheme == "http" && (u.Host == "127.0.0.1" || u.Host == "localhost"); }
            catch (UriFormatException) { return false; }
        }

        public static LocalReply Get(string baseUrl, string path, string token = null, int timeoutMs = 2000) => Send("GET", baseUrl, path, token, null, timeoutMs);
        public static LocalReply PostJson(string baseUrl, string path, string token, object body, int timeoutMs = 5000) => Send("POST", baseUrl, path, token, Json.Write(body), timeoutMs);

        public static LocalReply Send(string method, string baseUrl, string path, string token, string jsonBody, int timeoutMs)
        {
            var sw = Stopwatch.StartNew(); var r = new LocalReply();
            try
            {
                if (!IsLocal(baseUrl)) throw new ArgumentException("only http://127.0.0.1 is allowed");
                var u = new Uri(baseUrl);
                using (var c = new TcpClient())
                {
                    var connect = c.ConnectAsync("127.0.0.1", u.Port);
                    if (!connect.Wait(timeoutMs)) throw new TimeoutException("no answer within " + timeoutMs + " ms");
                    c.ReceiveTimeout = timeoutMs; c.SendTimeout = timeoutMs;
                    var s = c.GetStream();
                    var payload = jsonBody == null ? new byte[0] : Encoding.UTF8.GetBytes(jsonBody);
                    var head = new StringBuilder().Append(method).Append(' ').Append(path).Append(" HTTP/1.1\r\nHost: 127.0.0.1:").Append(u.Port).Append("\r\n");
                    if (token != null) head.Append("Authorization: Bearer ").Append(token).Append("\r\n");
                    if (jsonBody != null) head.Append("Content-Type: application/json\r\nContent-Length: ").Append(payload.Length).Append("\r\n");
                    head.Append("Connection: close\r\n\r\n");
                    var hb = Encoding.ASCII.GetBytes(head.ToString()); s.Write(hb, 0, hb.Length); if (payload.Length > 0) s.Write(payload, 0, payload.Length);
                    var ms = new MemoryStream(); var buf = new byte[8192]; int n;
                    while ((n = s.Read(buf, 0, buf.Length)) > 0) { ms.Write(buf, 0, n); if (ms.Length > 4 * 1024 * 1024) break; }
                    var text = Encoding.UTF8.GetString(ms.ToArray());
                    var split = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                    var first = text.Split(new[] { "\r\n" }, 2, StringSplitOptions.None)[0].Split(' ');
                    if (first.Length < 2 || !int.TryParse(first[1], out r.Status)) throw new IOException("not an HTTP reply");
                    var headers = split < 0 ? "" : text.Substring(0, split); var body = split < 0 ? "" : text.Substring(split + 4);
                    if (headers.IndexOf("transfer-encoding: chunked", StringComparison.OrdinalIgnoreCase) >= 0) body = Dechunk(body);
                    r.Body = body; r.Ok = r.Status >= 200 && r.Status < 300;
                }
            }
            catch (Exception e) { r.Error = (e is AggregateException a && a.InnerException != null ? a.InnerException : e).Message; }
            r.Milliseconds = sw.ElapsedMilliseconds;
            return r;
        }

        static string Dechunk(string s)
        {
            var sb = new StringBuilder(); int i = 0;
            while (i < s.Length)
            {
                int eol = s.IndexOf("\r\n", i, StringComparison.Ordinal); if (eol < 0) break;
                if (!int.TryParse(s.Substring(i, eol - i).Split(';')[0].Trim(), System.Globalization.NumberStyles.HexNumber, null, out var len) || len == 0) break;
                if (eol + 2 + len > s.Length) break;
                sb.Append(s, eol + 2, len); i = eol + 2 + len + 2;
            }
            return sb.ToString();
        }
    }

    public static class StudioLink
    {
        /// <summary>The file the running studio writes (src/studio.js: stateFile): its address, token and process id.</summary>
        public static string StatePath =>
            Environment.GetEnvironmentVariable("BIMJA_RENDER_STATE") is string f && f.Length > 0 ? f :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".bimja-render", "studio.json");

        /// <summary>Where the installer notes the folder the add-in was installed from (the extracted zip, which holds the studio).</summary>
        public static string InstallFile => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BIMja", "install.json");

        /// <summary>The studio named in the state file, or null (no file, unreadable, not on this PC, or its process has ended).</summary>
        public static StudioInfo Read(string path, Func<int, bool> processAlive = null)
        {
            try
            {
                if (!File.Exists(path)) return null;
                var o = Json.Parse(File.ReadAllText(path)) as IDictionary<string, object>; if (o == null) return null;
                var info = new StudioInfo { Base = Json.GetString(o, "base"), Token = Json.GetString(o, "token"), Pid = (int)Json.GetNumber(o, "pid", 0) };
                if (string.IsNullOrEmpty(info.Base) || string.IsNullOrEmpty(info.Token) || !LocalHttp.IsLocal(info.Base)) return null;
                return (processAlive ?? ProcessAlive)(info.Pid) ? info : null;
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is FormatException || e is InvalidCastException) { return null; }
        }

        public static bool ProcessAlive(int pid)
        {
            if (pid <= 0) return false;
            try { using (var p = Process.GetProcessById(pid)) return !p.HasExited; }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        /// <summary>A running studio that answers, or null.</summary>
        public static StudioInfo Running(string path = null)
        {
            var s = Read(path ?? StatePath); if (s == null) return null;
            var r = LocalHttp.Get(s.Base, "/api/health", null, 1500);
            return r.Ok && r.Body.Contains("bimja-render-agent") ? s : null;
        }

        static string Query(string project, IEnumerable<string> open, string mode)
        {
            var q = new List<string>();
            if (!string.IsNullOrEmpty(project)) q.Add("project=" + Uri.EscapeDataString(project));
            var names = (open ?? new string[0]).Where(n => !string.IsNullOrEmpty(n)).Select(Path.GetFileName).Distinct().ToList();
            if (names.Count > 0) q.Add("open=" + string.Join(",", names.Select(Uri.EscapeDataString)));
            if (!string.IsNullOrEmpty(mode)) q.Add("mode=" + Uri.EscapeDataString(mode));
            return q.Count == 0 ? "" : "?" + string.Join("&", q);
        }

        /// <summary>The address that opens the rendering studio already connected: render.html?project=..&amp;open=a.bimja,b.bimja#token=...</summary>
        public static string PageUrl(StudioInfo s, string project = null, IEnumerable<string> open = null, string mode = null) =>
            s.Base.TrimEnd('/') + "/render.html" + Query(project, open, mode) + "#token=" + Uri.EscapeDataString(s.Token);

        /// <summary>The folder the add-in was installed from, when it still holds the studio's start file; else null.</summary>
        public static string InstallRoot(string installFile = null, Func<string, string> env = null)
        {
            var given = (env ?? Environment.GetEnvironmentVariable)("BIMJA_RENDER_HOME");
            if (!string.IsNullOrEmpty(given) && File.Exists(StartScript(given))) return given;
            try
            {
                var f = installFile ?? InstallFile; if (!File.Exists(f)) return null;
                var root = Json.GetString(Json.Parse(File.ReadAllText(f)) as IDictionary<string, object>, "root");
                return !string.IsNullOrEmpty(root) && File.Exists(StartScript(root)) ? root : null;
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException || e is FormatException) { return null; }
        }

        public static string StartScript(string root) => Path.Combine(root, "START-RENDERING-STUDIO.cmd");

        /// <summary>
        /// Environment for starting the studio so it opens on a project and files: BIMJA_STUDIO_PROJECT, BIMJA_STUDIO_OPEN (file
        /// names) and BIMJA_FILES (the folders of those files, added to what is already set, so the studio's Library lists them).
        /// </summary>
        public static Dictionary<string, string> StartEnvironment(string project, IEnumerable<string> files, string existingFolders = null)
        {
            var list = (files ?? new string[0]).Where(f => !string.IsNullOrEmpty(f)).ToList(); var env = new Dictionary<string, string>();
            if (!string.IsNullOrEmpty(project)) env["BIMJA_STUDIO_PROJECT"] = project;
            if (list.Count > 0) env["BIMJA_STUDIO_OPEN"] = string.Join(",", list.Select(Path.GetFileName).Distinct());
            var folders = list.Select(f => Path.GetDirectoryName(Path.GetFullPath(f))).Concat((existingFolders ?? "").Split(';').Where(s => s.Length > 0)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            if (folders.Count > 0) env["BIMJA_FILES"] = string.Join(";", folders);
            return env;
        }

        /// <summary>
        /// Tell the running studio about .bimja files written just now: their folders join its Library and the open studio pages
        /// open, add or replace them. action: open (replace what is open) | add | update (replace same-named models, add the rest).
        /// </summary>
        public static LocalReply Notify(StudioInfo s, string action, IEnumerable<string> files, string project = null) =>
            LocalHttp.PostJson(s.Base, "/api/render-studio/live", s.Token, new Dictionary<string, object> { ["action"] = action, ["files"] = files.Cast<object>().ToList(), ["project"] = project });
    }
}

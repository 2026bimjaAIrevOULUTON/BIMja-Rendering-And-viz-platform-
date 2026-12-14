// A minimal HTTP GET to a server on this PC (127.0.0.1 only, no proxy), used for the connector heartbeat and to check
// that BIMja Render's studio is up before opening it (issue #11). MIT licence, see LICENSE.
using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class LocalReply
    {
        public bool Ok; public int Status; public string Body = "", Error; public long Milliseconds;
    }

    public static class LocalHttp
    {
        /// <summary>GET baseUrl + path. Only http://127.0.0.1 or http://localhost addresses are allowed.</summary>
        public static LocalReply Get(string baseUrl, string path, string token = null, int timeoutMs = 2000)
        {
            var sw = Stopwatch.StartNew(); var r = new LocalReply();
            try
            {
                var u = new Uri(baseUrl);
                if (u.Scheme != "http" || (u.Host != "127.0.0.1" && u.Host != "localhost")) throw new ArgumentException("only http://127.0.0.1 is allowed");
                using (var c = new TcpClient())
                {
                    var connect = c.ConnectAsync("127.0.0.1", u.Port);
                    if (!connect.Wait(timeoutMs)) throw new TimeoutException("no answer within " + timeoutMs + " ms");
                    c.ReceiveTimeout = timeoutMs; c.SendTimeout = timeoutMs;
                    var s = c.GetStream();
                    var req = $"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{u.Port}\r\n" + (token != null ? $"Authorization: Bearer {token}\r\n" : "") + "Connection: close\r\n\r\n";
                    var b = Encoding.ASCII.GetBytes(req); s.Write(b, 0, b.Length);
                    var ms = new MemoryStream(); var buf = new byte[8192]; int n;
                    while ((n = s.Read(buf, 0, buf.Length)) > 0) { ms.Write(buf, 0, n); if (ms.Length > 1024 * 1024) break; }
                    var text = Encoding.UTF8.GetString(ms.ToArray());
                    var head = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                    var first = text.Split(new[] { "\r\n" }, 2, StringSplitOptions.None)[0].Split(' ');
                    if (first.Length < 2 || !int.TryParse(first[1], out r.Status)) throw new IOException("not an HTTP reply");
                    var headers = head < 0 ? "" : text.Substring(0, head); var body = head < 0 ? "" : text.Substring(head + 4);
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

    /// <summary>What the status window shows for the connector: alive, or how long since it last answered.</summary>
    public sealed class Heartbeat
    {
        public DateTime? LastOk { get; private set; }
        public int Failures { get; private set; }
        public string LastError { get; private set; }
        public long LastMilliseconds { get; private set; }

        public void Record(LocalReply r, DateTime now)
        {
            if (r.Ok) { LastOk = now; Failures = 0; LastError = null; LastMilliseconds = r.Milliseconds; }
            else { Failures++; LastError = r.Error ?? ("HTTP " + r.Status); }
        }

        public bool Alive => LastOk != null && Failures == 0;

        public string Describe(DateTime now)
        {
            if (Alive) return $"Alive: answered in {LastMilliseconds} ms at {LastOk.Value.ToLocalTime():HH:mm:ss}";
            if (LastOk == null) return Failures == 0 ? "Checking..." : "No answer yet" + (LastError != null ? " (" + LastError + ")" : "");
            return $"No answer for {(int)(now - LastOk.Value).TotalSeconds} s" + (LastError != null ? " (" + LastError + ")" : "");
        }
    }
}

// The add-in's local API: a tiny HTTP/1.1 server on 127.0.0.1 only, protected by a random token.
// A TcpListener on the loopback address needs no URL reservation or admin rights, and nothing outside this PC can reach it.
// Requests from web pages are refused (no CORS, any Origin header is rejected, Host must be 127.0.0.1 or localhost),
// so a website open in a browser cannot drive Navisworks. The token is written to a file only this Windows user can read.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class BridgeRequest
    {
        public string Method, Path, Query, Body;
        public IDictionary<string, object> JsonBody()
        {
            if (string.IsNullOrWhiteSpace(Body)) return new Dictionary<string, object>();
            return Json.Parse(Body) as IDictionary<string, object> ?? throw new BridgeException(400, "the request body must be a JSON object");
        }
    }

    public sealed class BridgeException : Exception
    {
        public int Status { get; }
        public BridgeException(int status, string message) : base(message) { Status = status; }
    }

    public sealed class BridgeServer : IDisposable
    {
        public const int DefaultPort = 7790;
        const int MaxHeader = 32 * 1024, MaxBody = 1024 * 1024;
        readonly Func<BridgeRequest, object> _handler;
        readonly byte[] _token;
        TcpListener _listener;
        Thread _thread;
        volatile bool _stopping;
        public int Port { get; private set; }
        public string Token { get; }
        public string Url => $"http://127.0.0.1:{Port}/";

        /// <param name="handler">Called on a worker thread for authorised requests; returns an object for Json.Write or throws BridgeException.</param>
        public BridgeServer(Func<BridgeRequest, object> handler, string token = null)
        {
            _handler = handler ?? throw new ArgumentNullException(nameof(handler));
            Token = token ?? NewToken();
            _token = Encoding.UTF8.GetBytes(Token);
        }

        public static string NewToken()
        {
            var b = new byte[24];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(b);
            return Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }

        /// <summary>Listen on 127.0.0.1, on `port` or the next free one of the 10 after it. Returns the port.</summary>
        public int Start(int port = DefaultPort)
        {
            Exception last = null;
            for (int p = port; p < port + 10; p++)
            {
                try { _listener = new TcpListener(IPAddress.Loopback, p); _listener.Start(); Port = ((IPEndPoint)_listener.LocalEndpoint).Port; break; }
                catch (SocketException e) { last = e; _listener = null; if (port == 0) break; }
            }
            if (_listener == null) throw new InvalidOperationException($"No free port from {port} to {port + 9} on 127.0.0.1", last);
            _thread = new Thread(AcceptLoop) { IsBackground = true, Name = "BIMja bridge" };
            _thread.Start();
            return Port;
        }

        void AcceptLoop()
        {
            while (!_stopping)
            {
                TcpClient c;
                try { c = _listener.AcceptTcpClient(); }
                catch (SocketException) { if (_stopping) return; continue; }
                catch (ObjectDisposedException) { return; }
                ThreadPool.QueueUserWorkItem(_ => Handle(c));
            }
        }

        void Handle(TcpClient client)
        {
            using (client)
            {
                client.ReceiveTimeout = 30000; client.SendTimeout = 30000;
                var stream = client.GetStream();
                int status = 200; object body;
                try
                {
                    var req = Read(stream, out var headers);
                    headers.TryGetValue("host", out var host);
                    if (host != $"127.0.0.1:{Port}" && host != $"localhost:{Port}") throw new BridgeException(403, "Host must be 127.0.0.1 or localhost");
                    if (headers.ContainsKey("origin")) throw new BridgeException(403, "requests from web pages are not accepted; use the BIMja Render CLI or MCP server");
                    if (req.Path == "/api/ping") body = new Dictionary<string, object> { ["ok"] = true, ["name"] = "bimja-navisworks-bridge" };
                    else
                    {
                        headers.TryGetValue("authorization", out var auth);
                        if (!TokenMatches(auth)) throw new BridgeException(401, "token required (Authorization: Bearer <token> from navisworks-bridge.json)");
                        body = _handler(req) ?? new Dictionary<string, object> { ["ok"] = true };
                    }
                }
                catch (BridgeException e) { status = e.Status; body = new Dictionary<string, object> { ["error"] = e.Message }; }
                catch (FormatException e) { status = 400; body = new Dictionary<string, object> { ["error"] = e.Message }; }
                catch (IOException) { return; }
                catch (Exception e) { status = 500; body = new Dictionary<string, object> { ["error"] = e.GetType().Name + ": " + e.Message }; }
                try { Write(stream, status, Json.Write(body)); } catch (IOException) { }
            }
        }

        bool TokenMatches(string header)
        {
            if (header == null || !header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)) return false;
            var got = Encoding.UTF8.GetBytes(header.Substring(7).Trim());
            if (got.Length != _token.Length) return false;
            int diff = 0; for (int i = 0; i < got.Length; i++) diff |= got[i] ^ _token[i];
            return diff == 0;
        }

        static BridgeRequest Read(Stream s, out Dictionary<string, string> headers)
        {
            var head = new MemoryStream(); int matched = 0;
            while (matched < 4)
            {
                int b = s.ReadByte(); if (b < 0) throw new IOException("connection closed");
                head.WriteByte((byte)b);
                if (head.Length > MaxHeader) throw new BridgeException(431, "headers too large");
                matched = (b == "\r\n\r\n"[matched]) ? matched + 1 : (b == '\r' ? 1 : 0);
            }
            var lines = Encoding.ASCII.GetString(head.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
            var first = lines[0].Split(' ');
            if (first.Length != 3 || !first[2].StartsWith("HTTP/1.")) throw new BridgeException(400, "bad request line");
            headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < lines.Length; i++) { int c = lines[i].IndexOf(':'); if (c > 0) headers[lines[i].Substring(0, c).Trim().ToLowerInvariant()] = lines[i].Substring(c + 1).Trim(); }
            int length = 0;
            if (headers.TryGetValue("content-length", out var cl) && (!int.TryParse(cl, out length) || length < 0)) throw new BridgeException(400, "bad Content-Length");
            if (length > MaxBody) throw new BridgeException(413, "body too large");
            var buf = new byte[length]; int got = 0;
            while (got < length) { int n = s.Read(buf, got, length - got); if (n <= 0) throw new IOException("connection closed"); got += n; }
            var target = first[1]; int q = target.IndexOf('?');
            return new BridgeRequest { Method = first[0].ToUpperInvariant(), Path = q < 0 ? target : target.Substring(0, q), Query = q < 0 ? "" : target.Substring(q + 1), Body = Encoding.UTF8.GetString(buf) };
        }

        static void Write(Stream s, int status, string json)
        {
            var body = Encoding.UTF8.GetBytes(json);
            string reason = status == 200 ? "OK" : status == 400 ? "Bad Request" : status == 401 ? "Unauthorized" : status == 403 ? "Forbidden" : status == 404 ? "Not Found" : status == 409 ? "Conflict" : "Error";
            var head = Encoding.ASCII.GetBytes($"HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {body.Length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
            s.Write(head, 0, head.Length); s.Write(body, 0, body.Length); s.Flush();
        }

        public void Dispose()
        {
            _stopping = true;
            try { _listener?.Stop(); } catch (SocketException) { }
        }
    }
}

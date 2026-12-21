// The Connect button's window (issue #11): the heartbeat against a real local API, and diagnostics with nothing private
// in them. The window itself needs Windows and Navisworks; what it shows comes from these. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using BIMja.NavisworksBridge.Core;

static class ConnectionTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL connection: " + what); } }

    public static int Run()
    {
        HeartbeatAgainstServer(); Redaction();
        return failures;
    }

    static void HeartbeatAgainstServer()
    {
        var t0 = new DateTime(2026, 12, 21, 10, 0, 0, DateTimeKind.Utc);
        var beat = new Heartbeat(t0);
        Check(beat.Text(t0) == "Checking..." && !beat.Alive(t0), "before the first answer");
        string url; const string token = "heartbeat-test-token-123";
        // the server answers /api/ping itself, on its own thread: the handler (Navisworks' main thread) is never asked
        bool handlerAsked = false;
        var srv = new BridgeServer(req => { handlerAsked = true; throw new BridgeException(404, "no such route"); }, token);
        srv.Start(0); url = srv.Url.TrimEnd('/');
        var r = LocalHttp.Get(url, "/api/ping", token, 2000);
        beat.Record(r, t0.AddSeconds(2));
        Check(beat.Alive(t0.AddSeconds(2)) && beat.Text(t0.AddSeconds(2)).StartsWith("Alive: answered in "), $"alive while the API answers ({beat.Text(t0.AddSeconds(2))})");
        Check(!handlerAsked, "the heartbeat never waits for Navisworks' main thread");
        srv.Dispose();
        beat.Record(LocalHttp.Get(url, "/api/ping", token, 1000), t0.AddSeconds(4));
        Check(beat.Alive(t0.AddSeconds(4)), "one missed beat inside the patience still counts as alive");
        beat.Record(LocalHttp.Get(url, "/api/ping", token, 1000), t0.AddSeconds(10));
        var text = beat.Text(t0.AddSeconds(10));
        Check(!beat.Alive(t0.AddSeconds(10)) && text.StartsWith("No answer for 8 s"), $"after the API stops: no answer, counted from the last answer ({text})");
        Check(beat.Answers == 1 && beat.Misses == 2, "answers and misses counted");
    }

    static void Redaction()
    {
        var names = new Dictionary<string, string> { ["<model>"] = "Riverside Tower B", ["<project>"] = @"C:\Users\pat\Documents\BIMja\projects\riverside" };
        var text = Diagnostics.Report(new[]
        {
            new KeyValuePair<string, string>("Model", "Riverside Tower B.nwd"),
            new KeyValuePair<string, string>("Project folder", @"C:\Users\pat\Documents\BIMja\projects\riverside"),
            new KeyValuePair<string, string>("Bridge file", @"C:\Users\pat\AppData\Local\BIMja\navisworks-bridge.json"),
            new KeyValuePair<string, string>("Studio", "running at http://127.0.0.1:8765/#token=abcdefgh12345678"),
            new KeyValuePair<string, string>("Note", "Authorization: Bearer s3cr3t-token-value and the add-in token heartbeat-test-token-123"),
        }, new[] { "heartbeat-test-token-123", null, "short" }, names, @"C:\Users\pat");
        Check(!text.Contains("Riverside") && text.Contains("<model>.nwd"), "the model's name is replaced");
        Check(text.Contains("Project folder: <project>") && !text.Contains(@"\pat\"), $"the project folder and the user folder are replaced: {text}");
        Check(text.Contains(@"%USERPROFILE%\AppData\Local\BIMja\navisworks-bridge.json"), "the bridge file keeps its place without the user's name");
        Check(!text.Contains("abcdefgh12345678") && !text.Contains("s3cr3t") && !text.Contains("heartbeat-test-token-123") && text.Contains("#token=<token>"), "tokens are removed");
        Check(Diagnostics.Redact(null) == "" && Diagnostics.Redact("plain") == "plain", "nothing to redact");
    }
}

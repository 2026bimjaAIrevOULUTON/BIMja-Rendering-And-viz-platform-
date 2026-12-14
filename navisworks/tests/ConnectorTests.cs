// Issues #11 and #12: export request ids and the single-export lock, the connector heartbeat, finding the studio, and
// diagnostics that are safe to post. Invented names and paths only. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using BIMja.NavisworksBridge.Core;

static partial class Program
{
    static void ConnectorTests(string dir)
    {
        // Export jobs: idempotent by request id, one at a time, cancel, kept after they finish
        var jobs = new ExportJobs(); var t = new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);
        var (a, isNew) = jobs.Begin("req-1", t);
        Check(isNew && a.State == "running" && jobs.Running == a, "export job starts");
        Check(!jobs.Begin("req-1", t).isNew, "same request id while running: no second export");
        try { jobs.Begin("req-2", t); Check(false, "second export while one runs is refused"); } catch (BridgeException e) { Check(e.Status == 409 && e.Message.Contains("req-1"), "second export refused with 409 naming the running one"); }
        try { jobs.Begin("bad id!", t); Check(false, "odd request id refused"); } catch (BridgeException e) { Check(e.Status == 400, "odd request id refused (400)"); }
        Check(!jobs.Cancel("nope") && jobs.Cancel("req-1") && a.CancelRequested, "cancel reaches the running export only");
        jobs.Fail(a, "export cancelled", t); Check(a.State == "cancelled" && jobs.Running == null, "cancelled export is recorded as cancelled");
        var (b, _) = jobs.Begin("req-2", t); jobs.Finish(b, new Dictionary<string, object> { ["items"] = 3 }, t.AddSeconds(4));
        var again = jobs.Begin("req-2", t.AddSeconds(9));
        Check(!again.isNew && again.job.State == "done" && ((Dictionary<string, object>)again.job.Result)["items"].Equals(3), "repeating a finished request returns its result, no re-export");
        Check((string)jobs.Get("req-2").ToJson()["state"] == "done" && jobs.Get("missing") == null, "status by request id");
        for (int i = 0; i < 30; i++) { var (j, _) = jobs.Begin("bulk-" + i, t); jobs.Finish(j, null, t); }
        Check(jobs.Get("req-1") == null && jobs.Get("bulk-29") != null, "only recent jobs are kept");
        var (auto, _) = jobs.Begin(null, t); Check(auto.Id.Length == 32, "request id made when none is given"); jobs.Finish(auto, null, t);
        Check(ExportJobs.DocumentId(@"C:\Models\Invented.nwd") == ExportJobs.DocumentId(@"c:\models\INVENTED.nwd") && ExportJobs.DocumentId("a") != ExportJobs.DocumentId("b") && ExportJobs.DocumentId("a").Length == 12, "document id: short, stable, case-insensitive");

        // Heartbeat against a real bridge server: alive, then no answer after it stops
        var hb = new Heartbeat(); Check(hb.Describe(t) == "Checking...", "heartbeat starts as checking");
        var server = new BridgeServer(_ => null, "heartbeat-token-0001"); server.Start(0);
        var r = LocalHttp.Get(server.Url, "/api/ping"); hb.Record(r, t);
        Check(r.Ok && r.Body.Contains("bimja-navisworks-bridge") && hb.Alive && hb.Describe(t).StartsWith("Alive"), "heartbeat: bridge answers /api/ping (" + (r.Error ?? r.Status.ToString()) + ")");
        var authed = LocalHttp.Get(server.Url, "/api/health", "heartbeat-token-0001"); var unauthed = LocalHttp.Get(server.Url, "/api/health");
        Check(authed.Ok && unauthed.Status == 401, "token needed beyond ping");
        server.Dispose();
        var gone = LocalHttp.Get(server.Url, "/api/ping", null, 500); hb.Record(gone, t.AddSeconds(7));
        Check(!gone.Ok && !hb.Alive && hb.Describe(t.AddSeconds(7)).StartsWith("No answer for 7 s"), "heartbeat: stopped bridge shows how long since it answered");
        Check(!LocalHttp.Get("http://example.com/", "/").Ok, "local HTTP refuses other hosts");

        // Studio discovery file
        var f = Path.Combine(dir, "render-agent.json");
        Check(StudioAgent.Read(f) == null, "no studio file, no studio");
        File.WriteAllText(f, "{\"url\":\"http://127.0.0.1:7788/\",\"token\":\"studio-token\",\"pid\":4242,\"version\":\"0.1.0\"}");
        var s = StudioAgent.Read(f, pid => pid == 4242);
        Check(s != null && s.Token == "studio-token" && s.Url == "http://127.0.0.1:7788/", "studio file read");
        Check(StudioAgent.Read(f, pid => false) == null, "studio file from an ended process is ignored");
        File.WriteAllText(f, "{\"url\":\"http://10.0.0.5:7788/\",\"token\":\"x\",\"pid\":1}"); Check(StudioAgent.Read(f, _ => true) == null, "studio on another PC is ignored");
        File.WriteAllText(f, "{broken"); Check(StudioAgent.Read(f, _ => true) == null, "broken studio file is ignored");
        Check(StudioAgent.OpenUrl("http://127.0.0.1:7788", "a b") == "http://127.0.0.1:7788/#token=a%20b", "studio link keeps the token after #");
        Check(StudioAgent.ServeArguments("\"C:\\x\\bimja-render.mjs\" ") == "\"C:\\x\\bimja-render.mjs\" serve --port 7788", "serve arguments carry no token");

        // Diagnostics: no token, no model or project names, user folder hidden
        var text = Diagnostics.Report(new[]
        {
            new KeyValuePair<string, string>("Bridge file", @"C:\Users\Invented.Person\AppData\Local\BIMja\navisworks-bridge.json"),
            new KeyValuePair<string, string>("Document", "Invented Tower East.nwd"),
            new KeyValuePair<string, string>("Project", @"C:\Users\Invented.Person\Documents\BIMja\projects\Invented-Tower"),
            new KeyValuePair<string, string>("Token check", "Bearer secret-token-123456"),
        }, @"C:\Users\Invented.Person", new[] { "secret-token-123456" }, new Dictionary<string, string> { ["Invented Tower East.nwd"] = "<model>", ["Invented-Tower"] = "<project>" });
        Check(!text.Contains("secret-token") && !text.Contains("Invented") && text.Contains("<token>") && text.Contains("<model>") && text.Contains("<project>") && text.Contains(@"%USERPROFILE%\AppData\Local\BIMja"), "diagnostics redacted:\n" + text);
    }
}

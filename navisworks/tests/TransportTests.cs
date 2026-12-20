// Issue #12, transport: export request ids, one export at a time, cancel, status and health that answer while an export
// holds Navisworks' main thread. Invented names only. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using BIMja.NavisworksBridge.Core;

static class TransportTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL transport: " + what); } }

    public static int Run()
    {
        failures = 0;
        Jobs(); Server();
        return failures;
    }

    static void Jobs()
    {
        var jobs = new ExportJobs(); var t = new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc);
        var (a, isNew) = jobs.Begin("req-1", t);
        Check(isNew && a.State == "running" && jobs.Running == a, "export job starts");
        Check(!jobs.Begin("req-1", t).isNew, "same request id while running: no second export");
        try { jobs.Begin("req-2", t); Check(false, "second export while one runs is refused"); } catch (BridgeException e) { Check(e.Status == 409 && e.Message.Contains("req-1"), "second export refused with 409 naming the running one"); }
        try { jobs.Begin("bad id!", t); Check(false, "odd request id refused"); } catch (BridgeException e) { Check(e.Status == 400, "odd request id refused (400)"); }
        Check(!jobs.Cancel("nope") && jobs.Cancel("req-1") && a.CancelRequested, "cancel reaches the running export only");
        Check(jobs.Get("req-1").ToJson().ContainsKey("cancel_requested"), "status shows a cancel was asked for");
        try { ExportJobs.ThrowIfCancelled(a); Check(false, "cancelled job stops at the next item"); } catch (ExportCancelledException e) { Check(e.Status == 409 && e.Message.Contains("req-1"), "cancel stops the export with its request id"); }
        jobs.Fail(a, "export cancelled", t); Check(a.State == "cancelled" && jobs.Running == null, "cancelled export is recorded as cancelled");

        var (b, _) = jobs.Begin("req-2", t); jobs.Finish(b, new Dictionary<string, object> { ["items"] = 3 }, t.AddSeconds(4));
        var again = jobs.Begin("req-2", t.AddSeconds(9));
        Check(!again.isNew && again.job.State == "done" && ((Dictionary<string, object>)again.job.Result)["items"].Equals(3), "repeating a finished request returns its result, no re-export");
        Check((string)jobs.Get("req-2").ToJson()["state"] == "done" && jobs.Get("missing") == null, "status by request id");

        // Run: records done, failed, and cancelled (Navisworks' own Cancel button too) and rethrows
        var (c, _) = jobs.Begin("req-3", t); Check(Equals(jobs.Run(c, () => "ok", () => t), "ok") && c.State == "done", "run records done");
        var (d, _) = jobs.Begin("req-4", t);
        try { jobs.Run(d, () => throw new BridgeException(409, "Nothing with geometry is selected"), () => t); } catch (BridgeException) { }
        Check(d.State == "failed" && d.Error.Contains("Nothing"), "run records failed with the message");
        var (e2, _) = jobs.Begin("req-5", t);
        try { jobs.Run(e2, () => throw new ExportCancelledException("export cancelled in Navisworks"), () => t); } catch (BridgeException) { }
        Check(e2.State == "cancelled", "cancel from Navisworks' progress bar is recorded as cancelled");
        Check(jobs.Running == null, "nothing left running after failures");

        for (int i = 0; i < 30; i++) { var (j, _) = jobs.Begin("bulk-" + i, t); jobs.Finish(j, null, t); }
        Check(jobs.Get("req-1") == null && jobs.Get("bulk-29") != null, "only recent jobs are kept");
        var (auto, _) = jobs.Begin(null, t); Check(auto.Id.Length == 32, "request id made when none is given"); jobs.Finish(auto, null, t);
        Check(ExportJobs.DocumentId(@"C:\Models\Invented.nwd") == ExportJobs.DocumentId(@"c:\models\INVENTED.nwd") && ExportJobs.DocumentId("a") != ExportJobs.DocumentId("b") && ExportJobs.DocumentId("a").Length == 12, "document id: short, stable, case-insensitive");

        // Health while busy: no Navisworks call, the last answer marked busy, with the running export
        var h0 = jobs.BusyHealth(t); Check(Equals(h0["busy"], false) && h0["export_running"] == null, "health before any export: not busy");
        jobs.RememberHealth(new Dictionary<string, object> { ["ok"] = true, ["document_id"] = "abc123abc123", ["selected"] = 4 });
        var (run, _) = jobs.Begin("req-busy", t);
        var h = jobs.BusyHealth(t.AddSeconds(42));
        Check(Equals(h["busy"], true) && (string)h["export_running"] == "req-busy" && Equals(h["export_seconds"], 42.0) && (string)h["document_id"] == "abc123abc123", "busy health names the running export and keeps the last document id");
        jobs.Finish(run, null, t);
    }

    // A bridge whose export holds its thread (as the real one holds Navisworks' main thread) still answers status, health and cancel.
    static void Server()
    {
        var jobs = new ExportJobs(); var gate = new ManualResetEventSlim(false); var started = new ManualResetEventSlim(false);
        using (var srv = new BridgeServer(req =>
        {
            switch (req.Method + " " + req.Path)
            {
                case "GET /api/health": return jobs.BusyHealth(DateTime.UtcNow);
                case "GET /api/export/status": { var id = req.Query.Replace("request_id=", ""); var j = jobs.Get(id) ?? throw new BridgeException(404, "no export with request_id " + id); return j.ToJson(); }
                case "POST /api/export/cancel": { var id = Json.GetString(req.JsonBody(), "request_id"); return new Dictionary<string, object> { ["cancel_requested"] = jobs.Cancel(id) }; }
                case "POST /api/export":
                    {
                        var (job, isNew) = jobs.Begin(Json.GetString(req.JsonBody(), "request_id"), DateTime.UtcNow);
                        if (!isNew) { var o = job.ToJson(); o["repeated"] = true; return o; }
                        return jobs.Run(job, () => { started.Set(); for (int i = 0; i < 200; i++) { ExportJobs.ThrowIfCancelled(job); if (gate.Wait(25)) break; } return new Dictionary<string, object> { ["items"] = 2 }; });
                    }
            }
            throw new BridgeException(404, "no such route");
        }, "transport-token"))
        {
            var port = srv.Start(0);
            var first = Task.Run(() => Http(port, "POST", "/api/export", "{\"request_id\":\"slow-1\"}"));
            Check(started.Wait(5000), "export started");
            var busy = Http(port, "GET", "/api/health"); Check(busy.status == 200 && busy.body.Contains("\"busy\":true") && busy.body.Contains("slow-1"), "health answers during an export: " + busy.body);
            var st = Http(port, "GET", "/api/export/status?request_id=slow-1"); Check(st.status == 200 && st.body.Contains("\"state\":\"running\""), "status answers during an export: " + st.body);
            var dup = Http(port, "POST", "/api/export", "{\"request_id\":\"slow-1\"}"); Check(dup.status == 200 && dup.body.Contains("\"repeated\":true") && dup.body.Contains("running"), "a retried request gets the running job, not a second export: " + dup.body);
            var other = Http(port, "POST", "/api/export", "{\"request_id\":\"other-2\"}"); Check(other.status == 409 && other.body.Contains("slow-1"), "another export while one runs: 409 naming it");
            Check(Http(port, "GET", "/api/export/status?request_id=nope").status == 404, "unknown request id: 404");
            gate.Set(); var done = first.Result; Check(done.status == 200 && done.body.Contains("\"items\":2"), "the slow export finishes: " + done.body);
            var after = Http(port, "GET", "/api/export/status?request_id=slow-1"); Check(after.body.Contains("\"state\":\"done\"") && after.body.Contains("\"items\":2"), "status after it finished carries the result");

            gate.Reset(); started.Reset();
            var second = Task.Run(() => Http(port, "POST", "/api/export", "{\"request_id\":\"cancel-3\"}"));
            Check(started.Wait(5000), "second export started");
            var c = Http(port, "POST", "/api/export/cancel", "{\"request_id\":\"cancel-3\"}"); Check(c.body.Contains("\"cancel_requested\":true"), "cancel accepted while running");
            var stopped = second.Result; Check(stopped.status == 409 && stopped.body.Contains("cancelled"), "cancelled export answers 409: " + stopped.body);
            Check(Http(port, "GET", "/api/export/status?request_id=cancel-3").body.Contains("\"state\":\"cancelled\""), "status says cancelled");
        }
    }

    static (int status, string body) Http(int port, string method, string path, string body = null)
    {
        using (var c = new TcpClient("127.0.0.1", port))
        {
            var s = c.GetStream(); var b = Encoding.UTF8.GetBytes(body ?? "");
            var head = $"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer transport-token\r\nContent-Length: {b.Length}\r\n\r\n";
            var h = Encoding.ASCII.GetBytes(head); s.Write(h, 0, h.Length); s.Write(b, 0, b.Length);
            var text = new StreamReader(s, Encoding.UTF8).ReadToEnd();
            var status = int.Parse(text.Split(' ')[1]); var i = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            return (status, i < 0 ? "" : text.Substring(i + 4));
        }
    }
}

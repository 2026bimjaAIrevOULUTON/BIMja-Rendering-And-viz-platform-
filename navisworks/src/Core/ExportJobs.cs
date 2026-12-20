// One export at a time, with a request id so a caller that lost the reply (timeout, dropped connection) can ask what
// happened instead of exporting again (issue #12, transport). MIT licence, see LICENSE.
//  - Begin(id): starts a job; the same id again returns the earlier job (idempotent); another id while one runs is a 409.
//  - Get(id): running | done | failed | cancelled, with the result or the error. The last 20 jobs are kept.
//  - Cancel(id): asks a running export to stop at its next item.
//  - Run(job, export): runs the export as that job and records how it ended (done, failed, cancelled).
// Everything here is safe to call from the bridge's worker threads while the export holds Navisworks' main thread, so
// GET /api/export/status, POST /api/export/cancel and GET /api/health answer during a long export.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>The export stopped because someone asked it to (the Cancel button in Navisworks, or POST /api/export/cancel).</summary>
    public sealed class ExportCancelledException : BridgeException
    {
        public ExportCancelledException(string message) : base(409, message) { }
    }

    public sealed class ExportJob
    {
        public string Id, State = "running", Error; public object Result; public DateTime Started, Finished;
        public volatile bool CancelRequested;
        public Dictionary<string, object> ToJson()
        {
            var o = new Dictionary<string, object> { ["request_id"] = Id, ["state"] = State, ["started"] = Started.ToString("o") };
            if (Finished != default) o["finished"] = Finished.ToString("o");
            if (Error != null) o["error"] = Error;
            if (State == "running" && CancelRequested) o["cancel_requested"] = true;
            if (Result != null) o["result"] = Result;
            return o;
        }
    }

    public sealed class ExportJobs
    {
        const int Keep = 20;
        readonly object _lock = new object();
        readonly List<ExportJob> _jobs = new List<ExportJob>();
        public static readonly ExportJobs Shared = new ExportJobs();

        /// <summary>Returns (job, isNew). isNew is false when this request id was seen before: do not export again.</summary>
        public (ExportJob job, bool isNew) Begin(string id, DateTime now)
        {
            if (string.IsNullOrEmpty(id)) id = Guid.NewGuid().ToString("N");
            if (id.Length > 100 || id.Any(c => !(char.IsLetterOrDigit(c) || c == '-' || c == '_' || c == '.'))) throw new BridgeException(400, "request_id: letters, digits, - _ . and at most 100 characters");
            lock (_lock)
            {
                var seen = _jobs.FirstOrDefault(j => j.Id == id);
                if (seen != null) return (seen, false);
                var running = _jobs.FirstOrDefault(j => j.State == "running");
                if (running != null) throw new BridgeException(409, $"an export is already running (request_id {running.Id}); wait for it, or cancel it, and try again");
                var job = new ExportJob { Id = id, Started = now };
                _jobs.Add(job);
                while (_jobs.Count > Keep) { var old = _jobs.FirstOrDefault(j => j.State != "running"); if (old == null) break; _jobs.Remove(old); }
                return (job, true);
            }
        }

        public void Finish(ExportJob job, object result, DateTime now) { lock (_lock) { job.Result = result; job.State = "done"; job.Finished = now; } }
        public void Fail(ExportJob job, string error, DateTime now, bool cancelled = false) { lock (_lock) { job.Error = error; job.State = cancelled || job.CancelRequested ? "cancelled" : "failed"; job.Finished = now; } }

        /// <summary>Runs `export` as this job: done with its result, cancelled, or failed with its message. Errors are rethrown.</summary>
        public object Run(ExportJob job, Func<object> export, Func<DateTime> now = null)
        {
            now = now ?? (() => DateTime.UtcNow);
            try { var r = export(); Finish(job, r, now()); return r; }
            catch (Exception e) { Fail(job, e.Message, now(), e is ExportCancelledException); throw; }
        }

        /// <summary>Throws ExportCancelledException when this job was asked to stop. The export loop calls it once per item.</summary>
        public static void ThrowIfCancelled(ExportJob job)
        {
            if (job != null && job.CancelRequested) throw new ExportCancelledException($"export cancelled (request_id {job.Id})");
        }
        public ExportJob Get(string id) { lock (_lock) return _jobs.FirstOrDefault(j => j.Id == id); }
        public ExportJob Running { get { lock (_lock) return _jobs.FirstOrDefault(j => j.State == "running"); } }
        public ExportJob Last { get { lock (_lock) return _jobs.LastOrDefault(); } }

        /// <summary>Asks a running export to stop. False when no such job is running.</summary>
        public bool Cancel(string id)
        {
            lock (_lock) { var j = _jobs.FirstOrDefault(x => x.Id == id && x.State == "running"); if (j == null) return false; j.CancelRequested = true; return true; }
        }

        // The last /api/health answer, so health can be answered from a worker thread while an export holds the main thread.
        Dictionary<string, object> _health;
        public void RememberHealth(Dictionary<string, object> health) { lock (_lock) _health = health; }

        /// <summary>Health without touching Navisworks: the last answer, marked busy, with the running export. Null when none was seen yet.</summary>
        public Dictionary<string, object> BusyHealth(DateTime now)
        {
            lock (_lock)
            {
                var running = _jobs.FirstOrDefault(j => j.State == "running");
                var o = _health != null ? new Dictionary<string, object>(_health) : new Dictionary<string, object> { ["ok"] = true, ["name"] = "bimja-navisworks-bridge" };
                o["busy"] = running != null; o["export_running"] = running?.Id;
                if (running != null) { o["export_seconds"] = Math.Round((now - running.Started).TotalSeconds); o["note"] = "An export is running on Navisworks' main thread; document and selection are from before it started."; }
                return o;
            }
        }

        /// <summary>A short id for the open document (from its full path or title), so a caller can check it is still the one it expects.</summary>
        public static string DocumentId(string documentKey)
        {
            using (var sha = SHA256.Create())
                return string.Concat(sha.ComputeHash(Encoding.UTF8.GetBytes((documentKey ?? "").ToLowerInvariant())).Take(6).Select(b => b.ToString("x2")));
        }
    }
}

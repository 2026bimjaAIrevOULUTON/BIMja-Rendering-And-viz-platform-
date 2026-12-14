// One export at a time, with a request id so a caller that lost the reply (timeout, dropped connection) can ask what
// happened instead of exporting again (issue #12, transport). MIT licence, see LICENSE.
//  - Begin(id): starts a job; the same id again returns the earlier job (idempotent); another id while one runs is a 409.
//  - Get(id): running | done | failed | cancelled, with the result or the error. The last 20 jobs are kept.
//  - Cancel(id): asks a running export to stop at its next item.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class ExportJob
    {
        public string Id, State = "running", Error; public object Result; public DateTime Started, Finished;
        public volatile bool CancelRequested;
        public Dictionary<string, object> ToJson()
        {
            var o = new Dictionary<string, object> { ["request_id"] = Id, ["state"] = State, ["started"] = Started.ToString("o") };
            if (Finished != default) o["finished"] = Finished.ToString("o");
            if (Error != null) o["error"] = Error;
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
        public void Fail(ExportJob job, string error, DateTime now) { lock (_lock) { job.Error = error; job.State = job.CancelRequested ? "cancelled" : "failed"; job.Finished = now; } }
        public ExportJob Get(string id) { lock (_lock) return _jobs.FirstOrDefault(j => j.Id == id); }
        public ExportJob Running { get { lock (_lock) return _jobs.FirstOrDefault(j => j.State == "running"); } }
        public ExportJob Last { get { lock (_lock) return _jobs.LastOrDefault(); } }

        /// <summary>Asks a running export to stop. False when no such job is running.</summary>
        public bool Cancel(string id)
        {
            lock (_lock) { var j = _jobs.FirstOrDefault(x => x.Id == id && x.State == "running"); if (j == null) return false; j.CancelRequested = true; return true; }
        }

        /// <summary>A short id for the open document (from its full path or title), so a caller can check it is still the one it expects.</summary>
        public static string DocumentId(string documentKey)
        {
            using (var sha = SHA256.Create())
                return string.Concat(sha.ComputeHash(Encoding.UTF8.GetBytes((documentKey ?? "").ToLowerInvariant())).Take(6).Select(b => b.ToString("x2")));
        }
    }
}

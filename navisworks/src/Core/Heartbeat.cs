// The connection window's live heartbeat (issue #11): the add-in asks its own local API every two seconds, off Navisworks'
// main thread, and shows "Alive: answered in N ms" or "No answer for N s". The same check an agent's navisworks_status
// makes, so what the window says is what the agent sees. Pure C#: tested by navisworks/tests. MIT licence, see LICENSE.
using System;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class Heartbeat
    {
        /// <summary>After this long without an answer the connection counts as down.</summary>
        public static readonly TimeSpan Patience = TimeSpan.FromSeconds(5);
        readonly DateTime _started;
        public DateTime? LastAnswer { get; private set; }
        public long LastMilliseconds { get; private set; }
        public string LastError { get; private set; }
        public int Answers { get; private set; }
        public int Misses { get; private set; }

        public Heartbeat(DateTime started) { _started = started; }

        public void Record(LocalReply r, DateTime now)
        {
            if (r != null && r.Ok) { LastAnswer = now; LastMilliseconds = r.Milliseconds; LastError = null; Answers++; }
            else { Misses++; LastError = r == null ? "no reply" : r.Error ?? ("HTTP " + r.Status); }
        }

        public bool Alive(DateTime now) => LastAnswer != null && now - LastAnswer.Value <= Patience;

        /// <summary>One line for the window and for diagnostics.</summary>
        public string Text(DateTime now)
        {
            if (Alive(now)) return $"Alive: answered in {LastMilliseconds} ms";
            var since = now - (LastAnswer ?? _started);
            string why = LastError == null ? "" : $" ({LastError})";
            if (LastAnswer == null && Misses == 0) return "Checking...";
            return $"No answer for {Math.Max(0, (int)since.TotalSeconds)} s{why}";
        }
    }
}

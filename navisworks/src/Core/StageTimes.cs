// Where an export's time went, so that the next speed-up is aimed at what is slow on a real model.
// Stages are named in plain words and reported in seconds. Safe to add to from two threads. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class StageTimes
    {
        /// <summary>The stages, in the order they are shown.</summary>
        public static readonly string[] Order =
        {
            "selection tree", "what changed", "properties", "geometry from Navisworks", "waiting for the writer",
            "welding", "instances and simplifying", "writing the file",
        };
        readonly Dictionary<string, long> _ticks = new Dictionary<string, long>();
        readonly Stopwatch _all = Stopwatch.StartNew();

        public static long Now => Stopwatch.GetTimestamp();

        /// <summary>Add the time since `since` (a value of Now) to a stage; returns Now, for the next stage.</summary>
        public long Add(string stage, long since)
        {
            long now = Stopwatch.GetTimestamp();
            lock (_ticks) { _ticks.TryGetValue(stage, out var t); _ticks[stage] = t + (now - since); }
            return now;
        }

        public double Seconds(string stage) { lock (_ticks) return _ticks.TryGetValue(stage, out var t) ? (double)t / Stopwatch.Frequency : 0; }
        public double Total => _all.Elapsed.TotalSeconds;

        /// <summary>Seconds per stage (two decimals), then the total: for the export's result and the file's manifest.</summary>
        public Dictionary<string, object> Report()
        {
            var o = new Dictionary<string, object>();
            foreach (var s in Order) o[s] = Math.Round(Seconds(s), 2);
            lock (_ticks) foreach (var k in _ticks.Keys.Where(k => !Order.Contains(k)).OrderBy(k => k)) o[k] = Math.Round((double)_ticks[k] / Stopwatch.Frequency, 2);
            o["total"] = Math.Round(Total, 2);
            o["note"] = "Seconds. Welding, instances and writing run on a second thread while Navisworks is read, so the stages add up to more than the total.";
            return o;
        }

        /// <summary>One line for the person: the total and the stages that took a noticeable share, slowest first.</summary>
        public static string Line(IDictionary<string, object> report)
        {
            if (report == null) return "";
            double Num(object v) => v is double d ? d : v is IConvertible c ? Convert.ToDouble(c) : 0;
            double total = report.TryGetValue("total", out var t) ? Num(t) : 0;
            var parts = report.Where(kv => kv.Key != "total" && kv.Key != "note").Select(kv => new KeyValuePair<string, double>(kv.Key, Num(kv.Value)))
                .Where(kv => kv.Value >= Math.Max(0.1, total * 0.03)).OrderByDescending(kv => kv.Value).Take(5)
                .Select(kv => $"{kv.Key} {Show(kv.Value)}");
            return $"Time: {Show(total)} ({string.Join(", ", parts)})";
        }

        static string Show(double s) => s >= 90 ? $"{Math.Floor(s / 60):0} min {s % 60:0} s" : s >= 10 ? $"{s:0} s" : $"{s:0.0} s";
    }
}

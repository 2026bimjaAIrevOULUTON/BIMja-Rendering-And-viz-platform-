// The second half of an export, on its own thread.
//
// Navisworks can only be read from its main thread, and reading it is the slow part. Everything after the read needs no
// Navisworks at all: welding the corners, finding instances, simplifying, compressing and writing the file. So the main
// thread only reads (ExportPipeline.Add hands each item over) and this thread does the rest, one item after another in
// the order they were read, so the files are the same as when everything ran on one thread.
//
// The queue is limited (items and triangles), so a writer that falls behind slows the reader down instead of filling the
// memory. What goes wrong on this thread is thrown again on the main thread at its next call.
// BIMJA_EXPORT_SINGLE=1 runs everything on the calling thread, as before. Pure C#: tested by navisworks/tests.
// MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Runtime.ExceptionServices;
using System.Threading;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>One item as it was read from Navisworks, before welding.</summary>
    public sealed class RawItem
    {
        public MeshBuilder Mesh;               // null: nothing to place (see Small and Failure)
        public MatrixConvention Convention;    // how the matrices are applied (decided by the reader on the first item)
        public double[] ExpectedBox;           // Navisworks' own box for the item, model units (null: not known)
        public double? BoxError;               // already measured by the reader (a repeated part placed from memory)
        public string Name; public double[] Color; public double Opacity = 1; public string MaterialName;
        public Dictionary<string, object> Extras;
        public bool Small;                     // left out by its box before its geometry was read
        public string Failure;                 // the item could not be read: the message
        public string Omitted;                 // the item has nothing to export: why (listed in the manifest, never left out silently)
    }

    public sealed class ExportPipeline : IDisposable
    {
        readonly Queue<object> _queue = new Queue<object>(); // RawItem or Action, in order
        readonly object _lock = new object();
        readonly Thread _thread; readonly StageTimes _times;
        readonly double _scale; readonly double[] _offset; readonly long _maxTriangles; readonly string _tooMany;
        long _queuedTriangles; bool _closed, _stop; ExceptionDispatchInfo _error;

        // the batch being written: touched by the writer thread only (or by the caller when there is no thread)
        Simplifier _simp; List<object> _warnings;
        public long Triangles { get; private set; } public int Exported { get; private set; }
        public int Mismatched { get; private set; } public int Failed { get; private set; }

        // lines and points (issue #10), and items with nothing to export: counted for the manifest, per file
        public long Lines { get; private set; } public long Points { get; private set; } public long SnapPoints { get; private set; }
        public long LinesZeroLength { get; private set; } public long LineworkTriangles { get; private set; }
        public int ItemsWithLines { get; private set; } public int ItemsWithPoints { get; private set; } public int ItemsMixed { get; private set; }
        public int OmittedCount { get; private set; }
        public readonly List<object> Omitted = new List<object>(); // the first MaxOmittedListed: {name, reason}
        public const int MaxOmittedListed = 200;
        /// <summary>Rod width and point size for lines and points, in metres (Core/Linework.cs).</summary>
        public double LineWidthM = Linework.DefaultWidthM;

        /// <summary>Items waiting at most, and triangles waiting at most (an item larger than that still goes in alone).</summary>
        public int MaxQueuedItems = 4096; public long MaxQueuedTriangles = 2000000;

        /// <param name="scale">metres per model unit</param>
        /// <param name="offset">metres taken off every point (the export's origin offset)</param>
        /// <param name="maxTriangles">the most triangles one file may store</param>
        /// <param name="tooMany">the message when a file would store more ({0} = the limit)</param>
        public ExportPipeline(double scale, double[] offset, long maxTriangles, string tooMany, StageTimes times, bool? background = null)
        {
            _scale = scale; _offset = offset; _maxTriangles = maxTriangles; _tooMany = tooMany; _times = times ?? new StageTimes();
            bool thread = background ?? Environment.GetEnvironmentVariable("BIMJA_EXPORT_SINGLE") != "1";
            if (thread) { _thread = new Thread(Run) { IsBackground = true, Name = "BIMja export writer" }; _thread.Start(); }
        }

        public bool Background => _thread != null;

        /// <summary>Start a file: from here on items go to this simplifier, warnings to this list. Counts start at zero.</summary>
        public void Begin(Simplifier simp, List<object> warnings) => Post(() => Use(simp, warnings));

        /// <summary>The same, for a caller that is already on the writer thread (inside Post).</summary>
        public void Use(Simplifier simp, List<object> warnings)
        {
            _simp = simp; _warnings = warnings; Triangles = 0; Exported = 0;
            Lines = 0; Points = 0; SnapPoints = 0; LinesZeroLength = 0; LineworkTriangles = 0; ItemsWithLines = 0; ItemsWithPoints = 0; ItemsMixed = 0;
            OmittedCount = 0; Omitted.Clear();
        }

        /// <summary>What the file being written holds besides triangles, and what was left out: the manifest's "primitives" block.</summary>
        public Dictionary<string, object> Primitives() => new Dictionary<string, object>
        {
            ["lines"] = Lines, ["points"] = Points, ["snap_points_ignored"] = SnapPoints, ["lines_zero_length_dropped"] = LinesZeroLength,
            ["items_with_lines"] = ItemsWithLines, ["items_with_points"] = ItemsWithPoints, ["items_mixed"] = ItemsMixed,
            ["linework_triangles"] = LineworkTriangles, ["line_width_m"] = LineWidthM,
            ["note"] = "Lines are written as square rods of line_width_m and points as small octahedra, so the studio, IFC, Fragments and Blender show them. Snap points are never exported.",
        };

        /// <summary>
        /// The manifest keys that say whether the file holds everything selected: complete (nothing omitted and nothing
        /// failed to read), omitted_count, failed_count and the first omitted items with the reason. Items left out by
        /// simplify are reported in its own block: they were left out on purpose.
        /// </summary>
        public void Completeness(Dictionary<string, object> manifest)
        {
            manifest["complete"] = OmittedCount == 0 && Failed == 0;
            manifest["omitted_count"] = OmittedCount; manifest["failed_count"] = Failed;
            manifest["omitted"] = new List<object>(Omitted);
            manifest["primitives"] = Primitives();
        }

        void Omit(string name, string reason)
        {
            OmittedCount++;
            if (Omitted.Count < MaxOmittedListed) Omitted.Add(new Dictionary<string, object> { ["name"] = name ?? "", ["reason"] = reason });
        }

        /// <summary>A warning for the file being written, in order with the items.</summary>
        public void Warn(string message) => Post(() => _warnings.Add(message));

        /// <summary>Hand over one item. Waits while the writer is behind. Throws what the writer thread threw.</summary>
        public void Add(RawItem item)
        {
            if (_thread == null) { Throw(); Handle(item); return; }
            long tris = item.Mesh?.Triangles ?? 0;
            lock (_lock)
            {
                long t0 = StageTimes.Now; bool waited = false;
                while (_error == null && _queue.Count > 0 && (_queue.Count >= MaxQueuedItems || _queuedTriangles + tris > MaxQueuedTriangles)) { waited = true; Monitor.Wait(_lock, 200); }
                if (waited) _times.Add("waiting for the writer", t0);
                if (_error == null) { _queue.Enqueue(item); _queuedTriangles += tris; Monitor.PulseAll(_lock); }
            }
            Throw();
        }

        /// <summary>Run something on the writer thread, after everything handed over so far (the end of a file: save it).</summary>
        public void Post(Action a)
        {
            if (_thread == null) { Throw(); a(); return; }
            lock (_lock) { if (_error == null) { _queue.Enqueue(a); Monitor.PulseAll(_lock); } }
            Throw();
        }

        /// <summary>Wait until everything handed over is written. Throws what the writer thread threw.</summary>
        public void Finish()
        {
            if (_thread != null)
            {
                long t0 = StageTimes.Now;
                lock (_lock) { _closed = true; Monitor.PulseAll(_lock); }
                _thread.Join();
                _times.Add("waiting for the writer", t0);
            }
            Throw();
        }

        /// <summary>Stop without writing what is still waiting (the export was cancelled or failed).</summary>
        public void Dispose()
        {
            if (_thread == null || !_thread.IsAlive) return;
            lock (_lock) { _stop = true; _closed = true; _queue.Clear(); Monitor.PulseAll(_lock); }
            _thread.Join();
        }

        void Throw() { var e = _error; if (e != null) e.Throw(); }

        void Run()
        {
            while (true)
            {
                object next;
                lock (_lock)
                {
                    while (_queue.Count == 0 && !_closed) Monitor.Wait(_lock);
                    if (_stop || _queue.Count == 0) return;
                    next = _queue.Dequeue();
                    if (next is RawItem r) _queuedTriangles -= r.Mesh?.Triangles ?? 0;
                    Monitor.PulseAll(_lock);
                }
                try { if (next is RawItem item) Handle(item); else ((Action)next)(); }
                catch (Exception e)
                {
                    lock (_lock) { _error = ExceptionDispatchInfo.Capture(e); _queue.Clear(); _queuedTriangles = 0; Monitor.PulseAll(_lock); }
                    return;
                }
            }
        }

        /// <summary>Weld one item, find its instance or simplify it, and give it to the file being written.</summary>
        void Handle(RawItem m)
        {
            if (m.Small) { _simp.CountSmall(); return; }
            if (m.Failure != null) { Failed++; if (Failed <= 5) _warnings.Add(m.Failure); return; }
            if (m.Omitted != null) { Omit(m.Name, m.Omitted); return; }
            if (m.Mesh == null) return;
            SnapPoints += m.Mesh.SnapPoints;
            if (m.Mesh.IsEmpty) { Omit(m.Name, m.Mesh.SnapPoints > 0 ? "only snap points" : "no triangles, lines or points"); return; }
            try
            {
                long t = StageTimes.Now;
                var c = m.Convention;
                double err = m.BoxError ?? (m.ExpectedBox != null ? MeshBuilder.BoxError(m.Mesh.WorldBox(c), m.ExpectedBox) : 0);
                if (err > 0.05) Mismatched++;
                m.Mesh.Build(c, _scale, _offset, out var pos, out var idx);
                bool linework = m.Mesh.HasLinework;
                if (linework)
                {
                    // lines become rods and points small octahedra (Core/Linework.cs), in the same item
                    int lines = m.Mesh.Lines, points = m.Mesh.Points, tris = idx.Length / 3;
                    m.Mesh.BuildLinework(c, _scale, _offset, out var lp, out var li, out var pi);
                    Linework.Append(ref pos, ref idx, lp, li, pi, LineWidthM, out var zero);
                    Lines += lines; Points += points; LinesZeroLength += zero; LineworkTriangles += idx.Length / 3 - tris;
                    if (lines > 0) ItemsWithLines++; if (points > 0) ItemsWithPoints++;
                    string kind = Linework.Kind(tris, lines, points); if (kind == "mixed") ItemsMixed++;
                    if (m.Extras == null) m.Extras = new Dictionary<string, object>();
                    m.Extras["geometry"] = kind;
                    m.Extras["linework"] = new Dictionary<string, object> { ["lines"] = lines - zero, ["points"] = points, ["width_m"] = LineWidthM };
                }
                m.Mesh = null; // the raw geometry is not needed any more
                t = _times.Add("welding", t);
                if (idx.Length < 3) { Omit(m.Name, "every triangle and line was smaller than the welding distance"); return; }
                var r = _simp.Add(new ItemMesh { Name = m.Name, Positions = pos, Indices = idx, Color = m.Color, Opacity = m.Opacity, MaterialName = m.MaterialName, Extras = m.Extras, KeepDetail = linework });
                _times.Add("instances and simplifying", t);
                if (r == null || r.Drop) return;
                Triangles += r.Triangles; Exported++;
            }
            catch (BridgeException) { throw; }
            catch (Exception e) { Failed++; if (Failed <= 5) _warnings.Add($"{m.Name}: {e.Message}"); return; }
            if (_simp.TrianglesWritten > _maxTriangles) throw new BridgeException(409, string.Format(_tooMany, _maxTriangles.ToString("N0")));
        }
    }
}

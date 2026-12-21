// Makes a very heavy selection (hundreds of millions of triangles) small enough to export and render:
//   1. Repeated parts become instances: an item whose welded mesh matches one already exported (same shape, size and
//      material, moved and/or turned by a multiple of 90 degrees about the vertical) is written as a reference to that
//      mesh with a placement, not as new triangles. Lossless.
//   2. Small parts are left out: items whose largest dimension is under min_size_m (bolts, nuts, clips, small fittings).
//   3. Detail is reduced: corners closer than detail_m are merged (vertex clustering), which removes fine tessellation
//      (bolt threads, many-sided small pipes) and keeps the overall shape.
// Every decision is counted, so the export's manifest can say what was left out. Pure C#: tested by navisworks/tests.
using System;
using System.Collections.Generic;
using System.Globalization;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class SimplifyOptions
    {
        public bool Instances = true;   // repeated parts become instances (lossless)
        public double MinSizeM;         // leave out items smaller than this (largest dimension, metres); 0 = keep all
        public double DetailM;          // merge corners closer than this (metres); 0 = full detail
        public string Preset = "none";

        /// <summary>
        /// Presets: none (instances only), light (leave out under 5 cm, merge corners within 5 mm), strong (15 cm, 2 cm).
        /// auto picks light for selections of more than autoItems items with geometry, else none.
        /// min_size_m and detail_m given explicitly win over the preset.
        /// </summary>
        public static SimplifyOptions From(string preset, double? minSizeM, double? detailM, bool instances, int items, int autoItems = 50000)
        {
            preset = (preset ?? "none").Trim().ToLowerInvariant();
            if (preset == "auto") preset = items > autoItems ? "light" : "none";
            var o = new SimplifyOptions { Instances = instances, Preset = preset };
            switch (preset)
            {
                case "none": break;
                case "light": o.MinSizeM = 0.05; o.DetailM = 0.005; break;
                case "strong": o.MinSizeM = 0.15; o.DetailM = 0.02; break;
                default: throw new ArgumentException("simplify must be none, auto, light or strong");
            }
            if (minSizeM.HasValue) { if (minSizeM.Value < 0 || minSizeM.Value > 10) throw new ArgumentException("min_size_m must be 0 to 10"); o.MinSizeM = minSizeM.Value; }
            if (detailM.HasValue) { if (detailM.Value < 0 || detailM.Value > 1) throw new ArgumentException("detail_m must be 0 to 1"); o.DetailM = detailM.Value; }
            return o;
        }

        /// <summary>Is an item of this box (model frame, metres) too small to keep? Needs no geometry, so it is asked before reading it.</summary>
        public bool TooSmall(double[] boxM) => MinSizeM > 0 && boxM != null && Simplifier.Size(boxM) < MinSizeM;

        public Dictionary<string, object> Describe() => new Dictionary<string, object>
        {
            ["preset"] = Preset, ["instances"] = Instances, ["min_size_m"] = MinSizeM, ["detail_m"] = DetailM,
        };
    }

    /// <summary>What to do with one item.</summary>
    public sealed class SimplifyResult
    {
        public bool Drop;
        public int Mesh = -1;          // the GLB mesh to place (new or existing)
        public double[] Matrix;        // model frame (metres, z up), row-major 3x4: rotation | translation
        public bool Instance;          // true when Mesh was exported before for another item
        public long Triangles;         // triangles this item places
    }

    public sealed class Simplifier
    {
        const double Quantum = 0.001; // 1 mm: two meshes match when every corner agrees to the millimetre
        readonly SimplifyOptions _o;
        readonly ISceneSink _glb; // the GLB writer or the .bimja writer
        readonly Dictionary<string, int> _protos = new Dictionary<string, int>();
        readonly Dictionary<int, long> _protoTris = new Dictionary<int, long>();

        public long ItemsIn, ItemsOut, ItemsSmall, ItemsInstanced, MeshesWritten;
        public long TrianglesIn, TrianglesSmall, TrianglesPlaced, TrianglesWritten, TrianglesBeforeDetail;

        public Simplifier(ISceneSink glb, SimplifyOptions o) { _glb = glb; _o = o ?? new SimplifyOptions(); }
        public SimplifyOptions Options => _o;

        /// <summary>Is an item of this box (model frame, metres: minX, minY, minZ, maxX, maxY, maxZ) too small to keep? Cheap test before reading geometry.</summary>
        public bool TooSmall(double[] boxM) => _o.TooSmall(boxM);
        public static double Size(double[] b) => Math.Max(b[3] - b[0], Math.Max(b[4] - b[1], b[5] - b[2]));

        /// <summary>Count an item left out before its geometry was read.</summary>
        public void CountSmall() { ItemsIn++; ItemsSmall++; }

        /// <summary>
        /// Add one item's welded mesh (model frame, metres, z up). Writes a new GLB mesh or reuses one, then a node.
        /// </summary>
        public SimplifyResult Add(ItemMesh m)
        {
            var r = new SimplifyResult();
            ItemsIn++; long tris = m.Triangles; TrianglesIn += tris;
            if (tris == 0) { r.Drop = true; return r; }
            var box = Box(m.Positions);
            if (TooSmall(box)) { ItemsSmall++; TrianglesSmall += tris; r.Drop = true; return r; }

            string matKey = GlbWriter.Hex(m.Color) + "|" + Math.Round(m.Opacity, 3).ToString(CultureInfo.InvariantCulture) + "|" + (m.MaterialName ?? "");
            if (_o.Instances)
            {
                for (int rot = 0; rot < 4; rot++)
                {
                    var key = Key(m.Positions, m.Indices, rot, out var min) + "|" + matKey;
                    if (rot == 0)
                    {
                        if (_protos.TryGetValue(key, out var mesh0)) return Place(m, mesh0, Translation(min), true, r);
                        continue;
                    }
                    if (_protos.TryGetValue(key, out var mesh))
                    {
                        // Rot(item) - min = proto, so item = Rot^-1 (proto + min) = Rot^-1 proto + Rot^-1 min.
                        var back = (4 - rot) % 4; Turn(back, min[0], min[1], out var tx, out var ty);
                        return Place(m, mesh, RotZ(back, tx, ty, min[2]), true, r);
                    }
                }
            }
            // A new mesh, stored relative to its box corner so instances can reuse it.
            var local = new float[m.Positions.Length];
            for (int i = 0; i < local.Length; i += 3) { local[i] = (float)(m.Positions[i] - box[0]); local[i + 1] = (float)(m.Positions[i + 1] - box[1]); local[i + 2] = (float)(m.Positions[i + 2] - box[2]); }
            var idx = m.Indices; TrianglesBeforeDetail += tris;
            if (_o.DetailM > 0 && !m.KeepDetail && Size(box) > 3 * _o.DetailM)
            {
                Cluster(local, idx, _o.DetailM, out var cp, out var ci);
                if (ci.Length >= 3) { local = cp; idx = ci; }
            }
            var stored = new ItemMesh { Name = m.Name, Positions = local, Indices = idx, Color = m.Color, Opacity = m.Opacity, MaterialName = m.MaterialName };
            int added = _glb.AddMesh(stored);
            MeshesWritten++; TrianglesWritten += stored.Triangles; _protoTris[added] = stored.Triangles;
            if (_o.Instances) _protos[Key(m.Positions, m.Indices, 0, out _) + "|" + matKey] = added;
            return Place(m, added, Translation(new[] { box[0], box[1], box[2] }), false, r);
        }

        SimplifyResult Place(ItemMesh m, int mesh, double[] matrix, bool instance, SimplifyResult r)
        {
            _glb.AddNode(mesh, matrix, m.Name, m.Extras, _protoTris[mesh]);
            r.Mesh = mesh; r.Matrix = matrix; r.Instance = instance; r.Triangles = _protoTris[mesh];
            ItemsOut++; TrianglesPlaced += r.Triangles; if (instance) ItemsInstanced++;
            return r;
        }

        public Dictionary<string, object> Report() => new Dictionary<string, object>
        {
            ["options"] = _o.Describe(),
            ["items_in"] = ItemsIn, ["items_out"] = ItemsOut, ["items_left_out_small"] = ItemsSmall, ["items_instanced"] = ItemsInstanced,
            ["triangles_in"] = TrianglesIn, ["triangles_left_out_small"] = TrianglesSmall,
            ["triangles_placed"] = TrianglesPlaced, ["triangles_stored"] = TrianglesWritten, ["meshes_stored"] = MeshesWritten,
            ["note"] = "triangles_in counts the items whose geometry was read; items left out by their Navisworks bounding box were not read. triangles_placed counts every instance; triangles_stored is what model.glb holds.",
        };

        // ---------------------------------------------------------------- helpers
        public static double[] Box(float[] p)
        {
            var b = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
            for (int i = 0; i < p.Length; i += 3)
                for (int c = 0; c < 3; c++) { double v = p[i + c]; if (v < b[c]) b[c] = v; if (v > b[c + 3]) b[c + 3] = v; }
            return b;
        }

        /// <summary>(x, y) turned by rot quarter turns anticlockwise about z.</summary>
        static void Turn(int rot, double x, double y, out double ox, out double oy)
        {
            switch (rot & 3) { case 1: ox = -y; oy = x; return; case 2: ox = -x; oy = -y; return; case 3: ox = y; oy = -x; return; default: ox = x; oy = y; return; }
        }
        static double[] Translation(double[] t) => new[] { 1, 0, 0, t[0], 0, 1, 0, t[1], 0, 0, 1, t[2] };
        static double[] RotZ(int rot, double tx, double ty, double tz)
        {
            double c = new[] { 1, 0, -1, 0 }[rot & 3], s = new[] { 0, 1, 0, -1 }[rot & 3];
            return new[] { c, -s, 0, tx, s, c, 0, ty, 0, 0, 1, tz };
        }

        /// <summary>A key for the mesh turned by rot quarter turns, moved to its box corner, at 1 mm: two 64-bit hashes plus counts.</summary>
        static string Key(float[] p, uint[] idx, int rot, out double[] min)
        {
            int n = p.Length / 3; var q = new long[p.Length];
            long mx = long.MaxValue, my = long.MaxValue, mz = long.MaxValue;
            for (int i = 0; i < n; i++)
            {
                Turn(rot, p[i * 3], p[i * 3 + 1], out var x, out var y);
                long qx = (long)Math.Round(x / Quantum), qy = (long)Math.Round(y / Quantum), qz = (long)Math.Round(p[i * 3 + 2] / Quantum);
                q[i * 3] = qx; q[i * 3 + 1] = qy; q[i * 3 + 2] = qz;
                if (qx < mx) mx = qx; if (qy < my) my = qy; if (qz < mz) mz = qz;
            }
            ulong h1 = 1469598103934665603UL, h2 = 0x9E3779B97F4A7C15UL;
            void Mix(long v) { unchecked { h1 = (h1 ^ (ulong)v) * 1099511628211UL; h2 = (h2 + (ulong)v + 0x632BE59BD9B4E019UL) * 0xBF58476D1CE4E5B9UL; h2 ^= h2 >> 31; } }
            for (int i = 0; i < n; i++) { Mix(q[i * 3] - mx); Mix(q[i * 3 + 1] - my); Mix(q[i * 3 + 2] - mz); }
            foreach (var v in idx) Mix(v);
            min = new[] { mx * Quantum, my * Quantum, mz * Quantum };
            return h1.ToString("x16") + h2.ToString("x16") + ":" + n + ":" + idx.Length;
        }

        /// <summary>Vertex clustering: corners in the same cell of size `cell` become one, at their average. Degenerate and repeated triangles are dropped.</summary>
        public static void Cluster(float[] p, uint[] idx, double cell, out float[] pos, out uint[] outIdx)
        {
            var map = new Dictionary<(long, long, long), int>(); var sum = new List<double>(); var cnt = new List<int>();
            var remap = new int[p.Length / 3];
            for (int i = 0; i < remap.Length; i++)
            {
                var k = ((long)Math.Floor(p[i * 3] / cell), (long)Math.Floor(p[i * 3 + 1] / cell), (long)Math.Floor(p[i * 3 + 2] / cell));
                if (!map.TryGetValue(k, out var v)) { v = cnt.Count; map[k] = v; sum.Add(0); sum.Add(0); sum.Add(0); cnt.Add(0); }
                sum[v * 3] += p[i * 3]; sum[v * 3 + 1] += p[i * 3 + 1]; sum[v * 3 + 2] += p[i * 3 + 2]; cnt[v]++;
                remap[i] = v;
            }
            pos = new float[cnt.Count * 3];
            for (int v = 0; v < cnt.Count; v++) for (int c = 0; c < 3; c++) pos[v * 3 + c] = (float)(sum[v * 3 + c] / cnt[v]);
            var seen = new HashSet<(int, int, int)>(); var list = new List<uint>(idx.Length);
            for (int t = 0; t + 2 < idx.Length; t += 3)
            {
                int a = remap[idx[t]], b = remap[idx[t + 1]], c = remap[idx[t + 2]];
                if (a == b || b == c || a == c) continue;
                // the same triangle either way round counts once (both sides of a thin plate stay: their corners differ)
                int lo = Math.Min(a, Math.Min(b, c)), hi = Math.Max(a, Math.Max(b, c)), mid = a + b + c - lo - hi;
                if (!seen.Add((lo, mid, hi))) continue;
                list.Add((uint)a); list.Add((uint)b); list.Add((uint)c);
            }
            outIdx = list.ToArray();
        }
    }
}

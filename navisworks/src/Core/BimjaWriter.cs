// .bimja writer for the add-in (spec: docs/BIMJA-FORMAT.md). MIT licence, see LICENSE.
// Same format as src/bimja.js writes and studio/lib/bimja-decode.js reads: header, chunks, JSON manifest, trailer.
// Simplifier hands it meshes (AddMesh: a mesh stored once, relative to its box corner) and places (AddNode: one Navisworks
// item placing a mesh). Meshes stream to a temporary file as they come, so a heavy selection does not have to fit in memory;
// at Save the writer splits the places into spatial cells, packs the meshes into pages in the order the cells use them,
// builds the light overview the studio shows first (large items simplified, small ones as blocks), and writes the file.
// Pure C#: tested by navisworks/tests (BimjaTests.cs), and the file it writes is read back by tests/bimja.mjs in CI.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>What Simplifier writes to: the GLB writer or the .bimja writer.</summary>
    public interface ISceneSink
    {
        int AddMesh(ItemMesh m);
        void AddNode(int mesh, double[] matrix, string name, Dictionary<string, object> extras, long triangles);
    }

    public sealed class BimjaOptions
    {
        public long CellTriangles = 1000000;   // placed triangles per cell (the studio loads detail cell by cell)
        public int CellInstances = 65536;
        public long PageBytes = 4 << 20;       // prototypes per page, by size
        public long OverviewTriangles = 2000000; // the whole overview, every cell together
        public double QuantizeMaxExtentM = 32; // meshes up to this size store 16-bit positions (within 0.5 mm)
    }

    public sealed class BimjaWriter : ISceneSink, IDisposable
    {
        sealed class Proto { public long Offset; public int Vertices, Indices, Material; public double[] Box; public long Triangles => Indices / 3; }
        readonly BimjaOptions _o;
        readonly string _tmpPath;
        readonly FileStream _tmp;
        readonly BinaryWriter _tw;
        readonly List<Proto> _protos = new List<Proto>();
        readonly List<Dictionary<string, object>> _materials = new List<Dictionary<string, object>>();
        readonly Dictionary<string, int> _materialIndex = new Dictionary<string, int>();
        readonly List<Dictionary<string, object>> _elements = new List<Dictionary<string, object>>();
        readonly List<object> _properties = new List<object>();
        // places, as parallel lists (a heavy selection has millions)
        readonly List<int> _iElement = new List<int>(), _iProto = new List<int>();
        readonly List<float> _iMatrix = new List<float>();
        public long TrianglesPlaced { get; private set; }

        public BimjaWriter(string tempFolder, BimjaOptions o = null)
        {
            _o = o ?? new BimjaOptions();
            _tmpPath = Path.Combine(tempFolder, "model.bimja.tmp");
            _tmp = new FileStream(_tmpPath, FileMode.Create, FileAccess.ReadWrite, FileShare.None, 1 << 20);
            _tw = new BinaryWriter(_tmp);
        }

        public int Instances => _iElement.Count;
        public int Elements => _elements.Count;

        int Material(ItemMesh m)
        {
            double op = Math.Round(Math.Max(0, Math.Min(1, m.Opacity)), 3);
            string key = GlbWriter.Hex(m.Color) + "|" + op.ToString(CultureInfo.InvariantCulture) + "|" + (m.MaterialName ?? "");
            if (_materialIndex.TryGetValue(key, out var k)) return k;
            _materials.Add(new Dictionary<string, object> { ["name"] = m.MaterialName ?? ("colour " + GlbWriter.Hex(m.Color)), ["color"] = GlbWriter.Hex(m.Color), ["opacity"] = op, ["roughness"] = 0.8, ["metalness"] = 0.0 });
            _materialIndex[key] = _materials.Count - 1;
            return _materials.Count - 1;
        }

        /// <summary>Store a mesh (model frame, metres, z up; Simplifier gives it relative to its box corner). Returns its id.</summary>
        public int AddMesh(ItemMesh m)
        {
            if (m.Positions == null || m.Indices == null || m.Positions.Length < 9 || m.Indices.Length < 3) throw new ArgumentException($"{m.Name}: empty mesh");
            int vc = m.Positions.Length / 3;
            var p = new Proto { Offset = _tmp.Position, Vertices = vc, Indices = m.Indices.Length, Material = Material(m), Box = Simplifier.Box(m.Positions) };
            foreach (var v in m.Positions) _tw.Write(v);
            foreach (var i in m.Indices) { if (i >= vc) throw new ArgumentException($"{m.Name}: index {i} out of range"); _tw.Write(i); }
            _protos.Add(p);
            return _protos.Count - 1;
        }

        /// <summary>One item placing a mesh: matrix is the model frame row-major 3x4 (rotation | translation), or null for none.</summary>
        public void AddNode(int mesh, double[] matrix, string name, Dictionary<string, object> extras, long triangles)
        {
            if (mesh < 0 || mesh >= _protos.Count) throw new ArgumentException("no such mesh");
            var x = extras ?? new Dictionary<string, object>();
            object Get(string k) => x.TryGetValue(k, out var v) ? v : null;
            var e = new Dictionary<string, object> { ["id"] = Get("id") ?? ("item" + _elements.Count), ["name"] = Get("name") ?? name ?? "", ["class"] = Get("class_name") };
            foreach (var k in new[] { "category", "type", "layer", "material" }) if (Get(k) != null) e[k] = Get(k);
            if (Get("source_file") != null) e["source"] = Get("source_file");
            e["path"] = Get("parents") ?? new List<object>();
            _elements.Add(e);
            _properties.Add(Get("properties"));
            _iElement.Add(_elements.Count - 1); _iProto.Add(mesh);
            var M = matrix ?? new double[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0 };
            for (int k = 0; k < 12; k++) _iMatrix.Add((float)M[k]);
            TrianglesPlaced += _protos[mesh].Triangles;
        }

        (float[] pos, uint[] idx) ReadProto(Proto p)
        {
            _tw.Flush(); var keep = _tmp.Position; _tmp.Position = p.Offset;
            var buf = new byte[p.Vertices * 12 + p.Indices * 4]; int got = 0; while (got < buf.Length) { int n = _tmp.Read(buf, got, buf.Length - got); if (n == 0) throw new IOException("temporary mesh file cut short"); got += n; }
            _tmp.Position = keep;
            var pos = new float[p.Vertices * 3]; Buffer.BlockCopy(buf, 0, pos, 0, p.Vertices * 12);
            var idx = new uint[p.Indices]; Buffer.BlockCopy(buf, p.Vertices * 12, idx, 0, p.Indices * 4);
            return (pos, idx);
        }

        static double[] WorldBox(double[] b, float[] M, int o)
        {
            var w = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
            for (int k = 0; k < 8; k++)
            {
                double x = (k & 1) != 0 ? b[3] : b[0], y = (k & 2) != 0 ? b[4] : b[1], z = (k & 4) != 0 ? b[5] : b[2];
                double[] v = { M[o] * x + M[o + 1] * y + M[o + 2] * z + M[o + 3], M[o + 4] * x + M[o + 5] * y + M[o + 6] * z + M[o + 7], M[o + 8] * x + M[o + 9] * y + M[o + 10] * z + M[o + 11] };
                for (int c = 0; c < 3; c++) { if (v[c] < w[c]) w[c] = v[c]; if (v[c] > w[c + 3]) w[c + 3] = v[c]; }
            }
            return w;
        }

        /// <summary>Split places into cells: longest axis of their centres, cut at the triangle median, until small enough.</summary>
        public static List<int[]> SplitCells(int n, double[] box, double[] tris, long maxTris, int maxInst)
        {
            var output = new List<int[]>(); var stack = new Stack<int[]>(); stack.Push(Enumerable.Range(0, n).ToArray());
            while (stack.Count > 0)
            {
                var list = stack.Pop(); double total = 0; foreach (var i in list) total += tris[i];
                if ((total <= maxTris && list.Length <= maxInst) || list.Length < 2) { output.Add(list); continue; }
                var lo = new[] { double.MaxValue, double.MaxValue, double.MaxValue }; var hi = new[] { double.MinValue, double.MinValue, double.MinValue };
                foreach (var i in list) for (int c = 0; c < 3; c++) { var m = (box[i * 6 + c] + box[i * 6 + c + 3]) / 2; if (m < lo[c]) lo[c] = m; if (m > hi[c]) hi[c] = m; }
                int ax = 0; for (int c = 1; c < 3; c++) if (hi[c] - lo[c] > hi[ax] - lo[ax]) ax = c;
                var keys = list.Select(i => box[i * 6 + ax] + box[i * 6 + ax + 3]).ToArray(); var sorted = (int[])list.Clone(); Array.Sort(keys, sorted);
                double acc = 0; int cut = 1; for (int k = 0; k < sorted.Length - 1; k++) { acc += tris[sorted[k]]; cut = k + 1; if (acc >= total / 2) break; }
                stack.Push(sorted.Skip(cut).ToArray()); stack.Push(sorted.Take(cut).ToArray());
            }
            output.Reverse();
            return output;
        }

        sealed class Out
        {
            readonly FileStream _f; public long Pos => _f.Position; public readonly List<object> Chunks = new List<object>();
            public Out(string path) { _f = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20); }
            public void Put(byte[] b) => _f.Write(b, 0, b.Length);
            public void Pad8() { while (_f.Position % 8 != 0) _f.WriteByte(0); }
            public void Chunk(string name, byte[] raw)
            {
                Pad8(); long at = _f.Position; byte[] data;
                using (var ms = new MemoryStream()) { using (var gz = new GZipStream(ms, CompressionLevel.Optimal, true)) gz.Write(raw, 0, raw.Length); data = ms.ToArray(); }
                Put(data);
                Chunks.Add(new Dictionary<string, object> { ["name"] = name, ["offset"] = at, ["length"] = (long)data.Length, ["codec"] = "gzip", ["size"] = (long)raw.Length });
            }
            public void Close() => _f.Dispose();
        }

        static double R3(double v) => Math.Round(v, 3);
        static List<object> Box6(double[] b) => b.Select(v => (object)R3(v)).ToList();

        /// <summary>Write the .bimja file. manifest: extra top-level manifest entries (source, document, origin_offset_m, batch, simplify, viewpoints, warnings). Returns the stats.</summary>
        public Dictionary<string, object> Save(string path, Dictionary<string, object> manifest)
        {
            int N = _iElement.Count; if (N == 0) throw new InvalidOperationException("nothing to write: no items were placed");
            _tw.Flush();
            var M = _iMatrix.ToArray(); var ibox = new double[N * 6]; var itri = new double[N];
            var model = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
            var ebox = new double[_elements.Count][];
            for (int i = 0; i < N; i++)
            {
                var w = WorldBox(_protos[_iProto[i]].Box, M, i * 12); Array.Copy(w, 0, ibox, i * 6, 6); itri[i] = _protos[_iProto[i]].Triangles;
                var e = ebox[_iElement[i]] ?? (ebox[_iElement[i]] = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue });
                for (int c = 0; c < 3; c++) { model[c] = Math.Min(model[c], w[c]); model[c + 3] = Math.Max(model[c + 3], w[c + 3]); e[c] = Math.Min(e[c], w[c]); e[c + 3] = Math.Max(e[c + 3], w[c + 3]); }
            }
            var cells = SplitCells(N, ibox, itri, _o.CellTriangles, _o.CellInstances);
            // prototypes renumbered by first use, packed into pages
            var newId = Enumerable.Repeat(-1, _protos.Count).ToArray(); var order = new List<int>();
            foreach (var list in cells) foreach (var i in list) if (newId[_iProto[i]] < 0) { newId[_iProto[i]] = order.Count; order.Add(_iProto[i]); }
            var pages = new List<(int first, List<int> ids)>(); long pageBytes = 0;
            for (int k = 0; k < order.Count; k++)
            {
                var p = _protos[order[k]]; long bytes = 40 + p.Vertices * 12L + p.Indices * 4L;
                if (pages.Count == 0 || (pageBytes + bytes > _o.PageBytes && pages[pages.Count - 1].ids.Count > 0)) { pages.Add((k, new List<int>())); pageBytes = 4; }
                pages[pages.Count - 1].ids.Add(order[k]); pageBytes += bytes;
            }
            var pageOf = new int[order.Count]; for (int pi = 0; pi < pages.Count; pi++) for (int k = 0; k < pages[pi].ids.Count; k++) pageOf[pages[pi].first + k] = pi;

            var o = new Out(path);
            try
            {
                var head = new byte[16]; Encoding.ASCII.GetBytes("BIMJA").CopyTo(head, 0); head[6] = 1; o.Put(head);
                var pageList = new List<object>();
                for (int pi = 0; pi < pages.Count; pi++)
                {
                    using (var ms = new MemoryStream()) using (var bw = new BinaryWriter(ms))
                    {
                        bw.Write((uint)pages[pi].ids.Count);
                        for (int k = 0; k < pages[pi].ids.Count; k++) WriteProto(bw, pages[pi].first + k, _protos[pages[pi].ids[k]]);
                        bw.Flush(); o.Chunk("page-" + pi, ms.ToArray());
                    }
                    pageList.Add(new Dictionary<string, object> { ["chunk"] = "page-" + pi, ["first"] = pages[pi].first, ["count"] = pages[pi].ids.Count });
                }
                var cellList = new List<Dictionary<string, object>>(); var cellBoxes = new List<double[]>();
                for (int ci = 0; ci < cells.Count; ci++)
                {
                    var list = cells[ci]; var b = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue }; double tris = 0; var pg = new SortedSet<int>();
                    using (var ms = new MemoryStream()) using (var bw = new BinaryWriter(ms))
                    {
                        bw.Write((uint)list.Length);
                        foreach (var i in list) bw.Write((uint)_iElement[i]);
                        foreach (var i in list) bw.Write((uint)newId[_iProto[i]]);
                        foreach (var i in list) bw.Write((uint)_protos[_iProto[i]].Material);
                        foreach (var i in list) for (int c = 0; c < 12; c++) bw.Write(M[i * 12 + c]);
                        foreach (var i in list) { tris += itri[i]; pg.Add(pageOf[newId[_iProto[i]]]); for (int c = 0; c < 3; c++) { b[c] = Math.Min(b[c], ibox[i * 6 + c]); b[c + 3] = Math.Max(b[c + 3], ibox[i * 6 + c + 3]); } }
                        bw.Flush(); o.Chunk("cell-" + ci, ms.ToArray());
                    }
                    cellBoxes.Add(b);
                    cellList.Add(new Dictionary<string, object> { ["id"] = ci, ["chunk"] = "cell-" + ci, ["bbox"] = Box6(b), ["instances"] = list.Length, ["triangles"] = (long)tris, ["pages"] = pg.Cast<object>().ToList() });
                }
                var ov = Overview(cells, cellBoxes, cellList, ibox, M, model);
                o.Chunk("overview", ov.bytes);
                var els = new List<object>(); for (int k = 0; k < _elements.Count; k++) { var e = new Dictionary<string, object>(_elements[k]); e["bbox"] = ebox[k] == null ? null : Box6(ebox[k]); els.Add(e); }
                o.Chunk("elements", new UTF8Encoding(false).GetBytes(Json.Write(els)));
                o.Chunk("properties", new UTF8Encoding(false).GetBytes(Json.Write(_properties)));
                long stored = order.Sum(id => _protos[id].Triangles);
                var stats = new Dictionary<string, object>
                {
                    ["elements"] = _elements.Count, ["instances"] = N, ["prototypes"] = order.Count, ["triangles_placed"] = TrianglesPlaced, ["triangles_stored"] = stored,
                    ["cells"] = cells.Count, ["pages"] = pages.Count, ["overview_triangles"] = ov.triangles, ["overview_grid_m"] = R3(ov.grid),
                };
                var man = new Dictionary<string, object>
                {
                    ["format"] = "bimja", ["version"] = 1, ["generator"] = "BIMja Navisworks add-in", ["created"] = DateTime.UtcNow.ToString("o"), ["units"] = "m", ["up"] = "+Z",
                    ["origin_offset_m"] = new object[] { 0.0, 0.0, 0.0 }, ["document"] = null, ["source"] = null,
                    ["batch"] = new Dictionary<string, object> { ["set"] = Guid.NewGuid().ToString(), ["index"] = 1, ["count"] = 1, ["name"] = "model", ["key"] = null },
                    ["viewpoints"] = new List<object>(), ["simplify"] = null, ["warnings"] = new List<object>(),
                };
                if (manifest != null) foreach (var kv in manifest) man[kv.Key] = kv.Value;
                man["bbox"] = Box6(model); man["stats"] = stats; man["materials"] = _materials.Cast<object>().ToList(); man["pages"] = pageList; man["cells"] = cellList.Cast<object>().ToList();
                man["overview"] = new Dictionary<string, object> { ["chunk"] = "overview", ["triangles"] = ov.triangles, ["grid_m"] = R3(ov.grid) };
                man["chunks"] = o.Chunks; man["note"] = "Presentation geometry for visualisation. Not a survey or engineering output.";
                o.Pad8(); long mOff = o.Pos; var mBytes = new UTF8Encoding(false).GetBytes(Json.Write(man)); o.Put(mBytes);
                var tr = new byte[16]; BitConverter.GetBytes((uint)(mOff & 0xffffffff)).CopyTo(tr, 0); BitConverter.GetBytes((uint)(mOff >> 32)).CopyTo(tr, 4); BitConverter.GetBytes((uint)mBytes.Length).CopyTo(tr, 8); Encoding.ASCII.GetBytes("BJA!").CopyTo(tr, 12); o.Put(tr);
                stats["bytes"] = o.Pos;
                return stats;
            }
            finally { o.Close(); }
        }

        void WriteProto(BinaryWriter bw, int id, Proto p)
        {
            var (pos, idx) = ReadProto(p); var b = p.Box;
            double ext = Math.Max(b[3] - b[0], Math.Max(b[4] - b[1], b[5] - b[2])); bool q = ext <= _o.QuantizeMaxExtentM; bool i16 = p.Vertices <= 65535;
            var st = new double[3]; for (int c = 0; c < 3; c++) { st[c] = (b[c + 3] - b[c]) / 65535; if (st[c] <= 0) st[c] = 1e-9; }
            bw.Write((uint)id); bw.Write((uint)p.Vertices); bw.Write((uint)p.Indices); bw.Write((byte)(q ? 1 : 0)); bw.Write((byte)(i16 ? 1 : 0)); bw.Write((ushort)0);
            for (int c = 0; c < 3; c++) bw.Write(q ? (float)b[c] : 0f); for (int c = 0; c < 3; c++) bw.Write(q ? (float)st[c] : 0f);
            if (q) { for (int k = 0; k < pos.Length; k++) bw.Write((ushort)Math.Max(0, Math.Min(65535, Math.Round((pos[k] - b[k % 3]) / st[k % 3])))); if ((pos.Length * 2) % 4 != 0) bw.Write((ushort)0); }
            else foreach (var v in pos) bw.Write(v);
            if (i16) { foreach (var i in idx) bw.Write((ushort)i); if ((idx.Length * 2) % 4 != 0) bw.Write((ushort)0); }
            else foreach (var i in idx) bw.Write(i);
        }

        static readonly int[] BoxTris = { 0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5 };

        /// <summary>The overview (see src/bimja.js buildOverview): large items clustered at the grid, small ones as one block per grid cell; the grid grows until it fits.</summary>
        (byte[] bytes, long triangles, double grid) Overview(List<int[]> cells, List<double[]> cellBoxes, List<Dictionary<string, object>> cellList, double[] ibox, float[] M, double[] model)
        {
            double diag = Math.Sqrt(Math.Pow(model[3] - model[0], 2) + Math.Pow(model[4] - model[1], 2) + Math.Pow(model[5] - model[2], 2)); if (diag <= 0) diag = 1;
            double g = Math.Min(10, Math.Max(0.05, diag / 400));
            var cache = new Dictionary<int, (float[] p, uint[] i)>();
            double Size(int i) => Math.Max(ibox[i * 6 + 3] - ibox[i * 6], Math.Max(ibox[i * 6 + 4] - ibox[i * 6 + 1], ibox[i * 6 + 5] - ibox[i * 6 + 2]));
            (long, long, long) Vox(int i, double grid) => ((long)Math.Floor((ibox[i * 6] + ibox[i * 6 + 3]) / 2 / grid), (long)Math.Floor((ibox[i * 6 + 1] + ibox[i * 6 + 4]) / 2 / grid), (long)Math.Floor((ibox[i * 6 + 2] + ibox[i * 6 + 5]) / 2 / grid));
            (float[] p, uint[] i) Coarse(int proto, double grid)
            {
                if (cache.TryGetValue(proto, out var c)) return c;
                var (pos, idx) = ReadProto(_protos[proto]); Simplifier.Cluster(pos, idx, grid, out var cp, out var ci); c = (cp, ci); cache[proto] = c; return c;
            }
            for (int pass = 0; pass < 12; pass++)
            {
                long tris = 0; var vox = new HashSet<(long, long, long)>();
                foreach (var list in cells) foreach (var i in list) { var s = Size(i); if (s >= 2 * g) tris += Coarse(_iProto[i], g).i.Length / 3; else if (s >= g / 4) vox.Add(Vox(i, g)); }
                tris += vox.Count * 12L; if (tris <= _o.OverviewTriangles || pass == 11) break; g *= 1.5; cache.Clear();
            }
            long total = 0;
            using (var ms = new MemoryStream()) using (var bw = new BinaryWriter(ms))
            {
                bw.Write((uint)cells.Count);
                for (int ci = 0; ci < cells.Count; ci++)
                {
                    var P = new List<double>(); var C = new List<byte>(); var I = new List<uint>(); var vox = new Dictionary<(long, long, long), (double[] box, double[] col, int n)>();
                    foreach (var i in cells[ci])
                    {
                        var mat = _materials[_protos[_iProto[i]].Material]; var col = Rgba((string)mat["color"], (double)mat["opacity"]); var s = Size(i);
                        if (s >= 2 * g)
                        {
                            var c = Coarse(_iProto[i], g); uint b0 = (uint)(P.Count / 3); int o = i * 12;
                            for (int v = 0; v < c.p.Length; v += 3) { double x = c.p[v], y = c.p[v + 1], z = c.p[v + 2]; P.Add(M[o] * x + M[o + 1] * y + M[o + 2] * z + M[o + 3]); P.Add(M[o + 4] * x + M[o + 5] * y + M[o + 6] * z + M[o + 7]); P.Add(M[o + 8] * x + M[o + 9] * y + M[o + 10] * z + M[o + 11]); C.AddRange(col); }
                            foreach (var k in c.i) I.Add(b0 + k);
                        }
                        else if (s >= g / 4)
                        {
                            var key = Vox(i, g); if (!vox.TryGetValue(key, out var vb)) vb = (new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue }, new double[4], 0);
                            var cellLo = new[] { key.Item1 * g, key.Item2 * g, key.Item3 * g };
                            for (int c = 0; c < 3; c++) { vb.box[c] = Math.Min(vb.box[c], Math.Max(cellLo[c], ibox[i * 6 + c])); vb.box[c + 3] = Math.Max(vb.box[c + 3], Math.Min(cellLo[c] + g, ibox[i * 6 + c + 3])); }
                            for (int c = 0; c < 4; c++) vb.col[c] += col[c]; vb.n++; vox[key] = vb;
                        }
                    }
                    foreach (var vb in vox.Values)
                    {
                        uint b0 = (uint)(P.Count / 3); var col = vb.col.Select(x => (byte)Math.Round(x / vb.n)).ToArray();
                        for (int k = 0; k < 8; k++) { P.Add((k & 1) != 0 ? vb.box[3] : vb.box[0]); P.Add((k & 2) != 0 ? vb.box[4] : vb.box[1]); P.Add((k & 4) != 0 ? vb.box[5] : vb.box[2]); C.AddRange(col); }
                        foreach (var t in BoxTris) I.Add(b0 + (uint)t);
                    }
                    int vc = P.Count / 3, ic = I.Count; total += ic / 3; var bb = cellBoxes[ci];
                    var org = new double[3]; var st = new double[3]; for (int c = 0; c < 3; c++) { org[c] = bb[c] - 0.001; st[c] = (bb[c + 3] - bb[c] + 0.002) / 65535; if (st[c] <= 0) st[c] = 1e-9; }
                    bw.Write((uint)ci); bw.Write((uint)vc); bw.Write((uint)ic); bw.Write((uint)(vc <= 65535 ? 1 : 0));
                    for (int c = 0; c < 3; c++) bw.Write((float)org[c]); for (int c = 0; c < 3; c++) bw.Write((float)st[c]);
                    for (int k = 0; k < P.Count; k++) bw.Write((ushort)Math.Max(0, Math.Min(65535, Math.Round((P[k] - org[k % 3]) / st[k % 3])))); if ((vc * 6) % 4 != 0) bw.Write((ushort)0);
                    bw.Write(C.ToArray());
                    if (vc <= 65535) { foreach (var k in I) bw.Write((ushort)k); if ((ic * 2) % 4 != 0) bw.Write((ushort)0); } else foreach (var k in I) bw.Write(k);
                    cellList[ci]["overview"] = new Dictionary<string, object> { ["vertices"] = vc, ["triangles"] = ic / 3 };
                }
                bw.Flush();
                return (ms.ToArray(), total, g);
            }
        }

        static byte[] Rgba(string hex, double opacity)
        {
            var s = (hex ?? "#bfbfbf").TrimStart('#'); byte H(int i) { try { return byte.Parse(s.Substring(i, 2), NumberStyles.HexNumber); } catch (Exception) { return 191; } }
            return new[] { H(0), H(2), H(4), (byte)Math.Round(Math.Max(0, Math.Min(1, opacity)) * 255) };
        }

        public void Dispose()
        {
            _tw.Dispose();
            try { File.Delete(_tmpPath); } catch (IOException) { }
        }
    }
}

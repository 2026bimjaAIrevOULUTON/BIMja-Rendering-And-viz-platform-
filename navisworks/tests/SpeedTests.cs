// Tests for the faster export: quick reads of COM arrays, parts that repeat read once, the writer thread, and the
// .bimja writer packing pages on several threads. No Navisworks needed. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using BIMja.NavisworksBridge.Core;

static class SpeedTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL speed: " + what); } }

    /// <summary>An array as COM hands it over: it starts at 1.</summary>
    static Array From1<T>(params T[] v) { var a = Array.CreateInstance(typeof(T), new[] { v.Length }, new[] { 1 }); for (int k = 0; k < v.Length; k++) a.SetValue(v[k], k + 1); return a; }

    public static int Run(string dir)
    {
        Numbers(); Meshes(); Shared(); Pipeline(dir); Pages(dir); Times();
        return failures;
    }

    static void Numbers()
    {
        var f = new float[9];
        Check(ComNumbers.Floats(From1(1.5f, -2f, 3.25f), f, 3, 3) && f[3] == 1.5f && f[4] == -2f && f[5] == 3.25f && f[0] == 0, "floats from an array that starts at 1");
        Check(ComNumbers.Floats(new[] { 4f, 5f, 6f }, f, 0, 3) && f[0] == 4f && f[2] == 6f, "floats from a plain array");
        Check(ComNumbers.Floats(From1(0.5, 0.25, 8.0), f, 6, 3) && f[6] == 0.5f && f[8] == 8f, "floats from doubles");
        Check(ComNumbers.Floats(From1<object>(1, 2.5, 3f), f, 0, 3) && f[0] == 1f && f[1] == 2.5f && f[2] == 3f, "floats from another kind of array (slow way)");
        Check(!ComNumbers.Floats(From1(1f, 2f), f, 0, 3) && !ComNumbers.Floats(null, f, 0, 3), "an array that is too short is refused");
        var d = new double[16];
        Check(ComNumbers.Doubles(From1(Enumerable.Range(1, 16).Select(i => (double)i).ToArray()), d, 0, 16) && d[0] == 1 && d[15] == 16, "matrix of doubles");
        Check(ComNumbers.Doubles(From1(Enumerable.Range(1, 16).Select(i => (float)i / 2).ToArray()), d, 0, 16) && d[0] == 0.5 && d[15] == 8, "matrix of floats");
        Check(ComNumbers.Doubles(From1<object>(1, 2L, 3.5), d, 0, 3) && d[2] == 3.5, "doubles the slow way");
        var k1 = ComNumbers.Key(From1(1, 5, 3, 22)); var k2 = ComNumbers.Key(new[] { 1, 5, 3, 22 }); var k3 = ComNumbers.Key(From1(1, 5, 3, 23)); var k4 = ComNumbers.Key(From1(1, 5, 3)); var k5 = ComNumbers.Key(From1<object>(1, 5, 3, 22));
        Check(k1.Equals(k2) && k1.Equals(k5) && k1.GetHashCode() == k2.GetHashCode(), "the same path gives the same key, whatever kind of array");
        Check(!k1.Equals(k3) && !k1.Equals(k4) && k1.Length == 4, "another path gives another key");
        var set = new HashSet<PathKey>(); for (int i = 0; i < 20000; i++) set.Add(ComNumbers.Key(new[] { 1, i / 100, i % 100, 7 }));
        Check(set.Count == 20000, "20,000 paths give 20,000 keys");
    }

    static readonly double[] Identity = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };
    static double[] Move(double x, double y, double z) => new[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 }; // row vector: translation in 13-15

    /// <summary>A box of 12 triangles from (0,0,0) to (x,y,z), as local triangles.</summary>
    static float[] BoxTris(float x, float y, float z)
    {
        float[][] c = { new[] { 0f, 0, 0 }, new[] { x, 0, 0 }, new[] { x, y, 0 }, new[] { 0, y, 0 }, new[] { 0f, 0, z }, new[] { x, 0, z }, new[] { x, y, z }, new[] { 0, y, z } };
        int[] t = { 0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7 };
        return t.SelectMany(i => c[i]).ToArray();
    }

    static void Fill(MeshBuilder mb, double[] matrix, float[] tris)
    {
        mb.BeginFragment(matrix); var nine = new float[9];
        for (int i = 0; i < tris.Length; i += 9) { Array.Copy(tris, i, nine, 0, 9); mb.Triangle(nine); }
    }

    static void Meshes()
    {
        var a = new MeshBuilder(); Fill(a, Move(10, 0, 0), BoxTris(1, 2, 3)); Fill(a, Move(10, 0, 3), BoxTris(1, 1, 1));
        Check(a.Triangles == 24 && a.Fragments == 2, "two fragments, 24 triangles");
        var f0 = a.FragmentTriangles(0); var f1 = a.FragmentTriangles(1);
        Check(f0.Length == 108 && f1.Length == 108 && f0.Max() == 3 && f1.Max() == 1 && a.FragmentTriangles(5).Length == 0, "the triangles of each fragment");
        var b = new MeshBuilder(); b.AddFragment(Move(10, 0, 0), f0.Select(v => (float)v).ToArray()); b.AddFragment(Move(10, 0, 3), f1);
        a.Build(MatrixConvention.RowVector, 1, new double[3], out var pa, out var ia); b.Build(MatrixConvention.RowVector, 1, new double[3], out var pb, out var ib);
        Check(pa.SequenceEqual(pb) && ia.SequenceEqual(ib), "a mesh filled fragment by fragment is the same mesh");
        b.Clear(); Check(b.Triangles == 0 && b.Fragments == 0, "clear");
        bool threw = false; try { b.AddFragment(Identity, new int[9]); } catch (ArgumentException) { threw = true; } Check(threw, "only float or double triangles");
    }

    static void Shared()
    {
        var store = new SharedGeometry(); var first = new MeshBuilder(); var tris = BoxTris(0.4f, 0.4f, 2f);
        Fill(first, Move(0, 0, 0), tris);
        var k = Enumerable.Range(0, 5).Select(i => ComNumbers.Key(new[] { 1, 2, i })).ToArray();
        // three copies with one fragment, and one that Navisworks lists with two (left out)
        int kept = store.Keep(k[0], first, new[]
        {
            new KeyValuePair<PathKey, double[][]>(k[1], new[] { Move(5, 0, 0) }), new KeyValuePair<PathKey, double[][]>(k[2], new[] { Move(0, 7, 0) }),
            new KeyValuePair<PathKey, double[][]>(k[3], new[] { Move(1, 1, 1) }), new KeyValuePair<PathKey, double[][]>(k[4], new[] { Move(9, 9, 9), Move(9, 9, 9) }),
        });
        Check(kept == 3 && store.Waiting == 3 && store.Shapes == 1, $"three copies kept ({kept})");
        var placed = new MeshBuilder(); Check(store.TryPlace(k[1], placed) && placed.Triangles == 12, "a copy is placed from memory");
        var direct = new MeshBuilder(); Fill(direct, Move(5, 0, 0), tris);
        placed.Build(MatrixConvention.RowVector, 0.001, new double[3], out var pp, out var pi); direct.Build(MatrixConvention.RowVector, 0.001, new double[3], out var dp, out var di);
        Check(pp.SequenceEqual(dp) && pi.SequenceEqual(di), "placed from memory is the same mesh as read from Navisworks");
        var box = placed.WorldBox(MatrixConvention.RowVector); Check(MeshBuilder.BoxError(box, new[] { 5, 0, 0, 5.4, 0.4, 2 }) < 1e-6, "and it is where its matrix puts it");
        Check(!store.TryPlace(k[1], new MeshBuilder()) && !store.TryPlace(k[4], new MeshBuilder()) && !store.TryPlace(k[0], new MeshBuilder()), "a copy is placed once; unknown paths are not placed");
        var wrong = new MeshBuilder(); store.TryPlace(k[2], wrong); store.Reject();
        Check(store.Reused == 1 && store.Rejected == 1 && store.TrianglesReused == 12, $"a rejected copy is not counted as reused ({store.Reused}, {store.TrianglesReused})");
        Check(store.Waiting == 1 && store.Room(100), "one copy still waiting");
        store.TryPlace(k[3], new MeshBuilder());
        // a copy that is read itself after all (its box did not match) does not bring the placed copies back
        Check(store.Seen(k[2]) && store.Seen(k[0]) && !store.Seen(ComNumbers.Key(new[] { 9, 9 })), "copies of a kept part are remembered");
        Check(store.Keep(k[2], first, new[] { new KeyValuePair<PathKey, double[][]>(k[1], new[] { Move(5, 0, 0) }) }) == 0 && store.Waiting == 0, "a part is kept once");
        // the limit: a part that does not fit is not kept
        var small = new SharedGeometry { MaxTriangles = 20 }; var m1 = new MeshBuilder(); Fill(m1, Identity, tris); var m2 = new MeshBuilder(); Fill(m2, Identity, tris);
        Check(small.Keep(k[0], m1, new[] { new KeyValuePair<PathKey, double[][]>(k[1], new[] { Identity }) }) == 1, "kept within the limit");
        Check(!small.Room(12) && small.Keep(k[3], m2, new[] { new KeyValuePair<PathKey, double[][]>(k[2], new[] { Identity }) }) == 0, "not kept past the limit");
        small.TryPlace(k[1], new MeshBuilder()); Check(small.Room(12), "room again after the last copy was placed");
        // double precision numbers that single precision cannot hold are kept as they are
        var fine = new MeshBuilder(); fine.BeginFragment(Identity); fine.Triangle(0.1, 0, 0, 1, 0, 0, 0, 1.000000001, 0);
        var s2 = new SharedGeometry(); s2.Keep(k[0], fine, new[] { new KeyValuePair<PathKey, double[][]>(k[1], new[] { Identity }) }); var back = new MeshBuilder(); s2.TryPlace(k[1], back);
        Check(back.FragmentTriangles(0)[7] == 1.000000001, "double precision survives");
        Check((long)store.Report()["copies_not_read_again"] == 2, "report");
    }

    /// <summary>Everything in a .bimja file before its manifest (the manifest holds the time it was written).</summary>
    static byte[] Body(string file)
    {
        var b = File.ReadAllBytes(file); long off = BitConverter.ToUInt32(b, b.Length - 16) | ((long)BitConverter.ToUInt32(b, b.Length - 12) << 32);
        return b.Take((int)off).ToArray();
    }

    static List<RawItem> Items(int n)
    {
        var list = new List<RawItem>(); var rnd = new Random(11);
        for (int i = 0; i < n; i++)
        {
            if (i % 50 == 7) { list.Add(new RawItem { Small = true }); continue; }
            if (i % 50 == 9) { list.Add(new RawItem { Failure = "item " + i + ": could not be read" }); continue; }
            var mb = new MeshBuilder(); bool repeat = i % 3 == 0; // every third item is the same part somewhere else
            float x = repeat ? 0.3f : 0.2f + (float)rnd.NextDouble(), y = repeat ? 0.3f : 0.2f + (float)rnd.NextDouble(), z = repeat ? 1.2f : 0.2f + (float)rnd.NextDouble() * 3;
            double ox = rnd.Next(0, 200), oy = rnd.Next(0, 200), oz = rnd.Next(0, 30);
            Fill(mb, Move(ox * 1000, oy * 1000, oz * 1000), BoxTris(x * 1000, y * 1000, z * 1000)); // model units: millimetres
            list.Add(new RawItem
            {
                Mesh = mb, Convention = MatrixConvention.RowVector, ExpectedBox = new[] { ox * 1000, oy * 1000, oz * 1000, (ox + x) * 1000, (oy + y) * 1000, (oz + z) * 1000 },
                Name = "part " + i, Color = new[] { 0.5, 0.5, i % 2 == 0 ? 0.5 : 0.8 }, MaterialName = i % 2 == 0 ? "Steel" : null,
                Extras = new Dictionary<string, object> { ["id"] = "p" + i, ["name"] = "part " + i, ["class_name"] = "Part", ["parents"] = new List<object> { "Rack", "Hall", "file.nwc" } },
            });
        }
        return list;
    }

    static (string file, int exported, long triangles, int failed, long small, List<object> warnings) Write(string dir, string name, bool? background, int queue, int n)
    {
        var folder = Path.Combine(dir, "speed-" + name); Directory.CreateDirectory(folder); var file = Path.Combine(folder, name + ".bimja");
        var times = new StageTimes(); var warnings = new List<object>(); int exported = 0; long triangles = 0; long small = 0;
        using (var pipe = new ExportPipeline(0.001, new double[] { 0, 0, 0 }, 1000000, "more than {0} triangles", times, background) { MaxQueuedItems = queue })
        {
            BimjaWriter w = null; Simplifier simp = null;
            pipe.Post(() => { w = new BimjaWriter(folder); simp = new Simplifier(w, SimplifyOptions.From("none", null, null, true, n)); pipe.Use(simp, warnings); });
            foreach (var item in Items(n)) pipe.Add(item);
            pipe.Warn("checked");
            pipe.Post(() => { try { w.Save(file, new Dictionary<string, object>()); exported = pipe.Exported; triangles = pipe.Triangles; small = simp.ItemsSmall; } finally { w.Dispose(); } });
            pipe.Finish();
            return (file, exported, triangles, pipe.Failed, small, warnings);
        }
    }

    static void Pipeline(string dir)
    {
        var one = Write(dir, "one-thread", false, 4096, 600); var two = Write(dir, "writer-thread", true, 4096, 600); var tight = Write(dir, "small-queue", true, 2, 600);
        Check(one.exported == 576 && one.triangles == 576 * 12 && one.failed == 12 && one.small == 12, $"items written ({one.exported}, {one.triangles}, {one.failed}, {one.small})");
        Check(two.exported == one.exported && two.triangles == one.triangles && two.failed == one.failed && two.small == one.small, "the writer thread counts the same");
        Check(Body(one.file).SequenceEqual(Body(two.file)), "the file written on the writer thread is the same file");
        Check(Body(one.file).SequenceEqual(Body(tight.file)), "and with a queue of two items");
        Check(one.warnings.Count == 6 && (string)one.warnings[5] == "checked" && two.warnings.SequenceEqual(one.warnings), $"the first five failures and the warning, in order ({one.warnings.Count})");
        Check(!File.Exists(Path.Combine(dir, "speed-writer-thread", "model.bimja.tmp")), "temporary file removed");

        // what goes wrong on the writer thread is thrown on the calling thread
        foreach (bool background in new[] { false, true })
        {
            string message = null; var folder = Path.Combine(dir, "speed-limit-" + background); Directory.CreateDirectory(folder);
            using (var w = new BimjaWriter(folder))
            using (var pipe = new ExportPipeline(0.001, new double[] { 0, 0, 0 }, 100, "more than {0} triangles", null, background))
            {
                pipe.Begin(new Simplifier(w, SimplifyOptions.From("none", null, null, false, 10)), new List<object>());
                try { foreach (var item in Items(40)) pipe.Add(item); pipe.Finish(); }
                catch (BridgeException e) { message = e.Status + " " + e.Message; }
            }
            Check(message == "409 more than 100 triangles", $"too many triangles stops the export (thread {background}): {message}");
        }
        // stopping early does not hang and does not write
        using (var w = new BimjaWriter(Path.Combine(dir, "speed-limit-True")))
        {
            var pipe = new ExportPipeline(0.001, new double[] { 0, 0, 0 }, 1000000, "x", null, true) { MaxQueuedItems = 3 };
            pipe.Begin(new Simplifier(w, SimplifyOptions.From("none", null, null, true, 10)), new List<object>());
            foreach (var item in Items(30)) pipe.Add(item);
            pipe.Dispose(); pipe.Dispose();
            Check(pipe.Exported <= 30, "stopped");
        }
        Check(new ExportPipeline(1, new double[3], 1, "x", null, false).Background == false, "one thread when asked");
    }

    static void Pages(string dir)
    {
        byte[] Save(int threads)
        {
            var folder = Path.Combine(dir, "speed-pages-" + threads); Directory.CreateDirectory(folder); var file = Path.Combine(folder, "p.bimja");
            using (var w = new BimjaWriter(folder, new BimjaOptions { Threads = threads, PageBytes = 4096 }))
            {
                var rnd = new Random(5);
                for (int i = 0; i < 400; i++)
                {
                    var mb = new MeshBuilder(); Fill(mb, Identity, BoxTris(0.2f + (float)rnd.NextDouble(), 0.2f + (float)rnd.NextDouble(), 0.2f + (float)rnd.NextDouble() * (i % 7 == 0 ? 60 : 3)));
                    mb.Build(MatrixConvention.RowVector, 1, new double[3], out var pos, out var idx);
                    int mesh = w.AddMesh(new ItemMesh { Name = "m" + i, Positions = pos, Indices = idx });
                    w.AddNode(mesh, new double[] { 1, 0, 0, i % 20 * 4, 0, 1, 0, i / 20 * 4, 0, 0, 1, 0 }, "m" + i, new Dictionary<string, object> { ["id"] = "m" + i }, 12);
                }
                var stats = w.Save(file, new Dictionary<string, object>());
                Check((int)stats["pages"] > 8 && w.SaveSeconds.ContainsKey("overview"), $"several pages ({stats["pages"]})");
            }
            return Body(file);
        }
        var a = Save(1); var b = Save(4); var c = Save(8);
        Check(a.SequenceEqual(b) && a.SequenceEqual(c), "pages packed on 1, 4 and 8 threads give the same file");
    }

    static void Times()
    {
        var t = new StageTimes(); long s = StageTimes.Now; System.Threading.Thread.Sleep(30); s = t.Add("geometry from Navisworks", s); t.Add("properties", s); t.Add("finding materials", s);
        var r = t.Report(); Check((double)r["geometry from Navisworks"] >= 0.02 && r.ContainsKey("total") && r.ContainsKey("finding materials") && r.ContainsKey("welding"), "stages reported");
        var line = StageTimes.Line(new Dictionary<string, object> { ["total"] = 125.0, ["geometry from Navisworks"] = 80.0, ["properties"] = 30.2, ["welding"] = 1.0, ["selection tree"] = 9.0, ["note"] = "x" });
        Check(line == "Time: 2 min 5 s (geometry from Navisworks 80 s, properties 30 s, selection tree 9.0 s)", "one line: " + line);
        Check(StageTimes.Line(null) == "", "no report, no line");
    }
}

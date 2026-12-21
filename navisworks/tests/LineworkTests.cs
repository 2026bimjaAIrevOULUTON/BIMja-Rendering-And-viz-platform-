// Lines and points end to end in the add-in (issue #10): Navisworks' callback, the mesh builder, the rods and markers,
// the writer thread, the GLB and the manifest's completeness. Invented geometry only. MIT licence, see LICENSE.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.ComApi;
using Autodesk.Navisworks.Api.Interop.ComApi;
using BIMja.NavisworksBridge.Core;
using BIMja.NavisworksBridge.Navisworks;

static class LineworkTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL linework: " + what); } }
    public static string Summary = "";

    public static int Run(string dir)
    {
        Rods(); Builder(); Callback(); Pipeline(dir);
        return failures;
    }

    static void Rods()
    {
        float[] pos = null; uint[] idx = null;
        Linework.Append(ref pos, ref idx, new float[] { 0, 0, 0, 10, 0, 0, 5, 5, 5 }, new uint[] { 0, 1, 2, 2 }, new uint[] { 2 }, 0.02, out var zero);
        Check(zero == 1, $"a segment from a point to itself is counted and left out ({zero})");
        Check(pos.Length / 3 == 8 + 6 && idx.Length / 3 == 12 + 8, $"one rod (8 corners, 12 triangles) and one marker (6, 8) ({pos.Length / 3}, {idx.Length / 3})");
        var box = Simplifier.Box(pos);
        Check(Math.Abs(box[0]) < 1e-6 && Math.Abs(box[3] - 10) < 1e-6 && Math.Abs(box[4] - 5.0125) < 1e-4 && Math.Abs(box[1] + 0.01) < 1e-6, $"the rod runs end to end, 2 cm wide; the marker is 2.5 cm ({string.Join(", ", box)})");
        // added to an existing mesh: its triangles stay first, the new ones index after its corners
        var tri = new float[] { 0, 0, 0, 1, 0, 0, 0, 1, 0 }; var ti = new uint[] { 0, 1, 2 };
        Linework.Append(ref tri, ref ti, new float[] { 0, 0, 0, 0, 0, 3 }, new uint[] { 0, 1 }, null, 0.05, out _);
        Check(ti[0] == 0 && ti[1] == 1 && ti[2] == 2 && ti.Skip(3).All(i => i >= 3 && i < 11), "linework is added after the item's own triangles");
        bool threw = false; try { Linework.Append(ref tri, ref ti, new float[] { 0, 0, 0 }, new uint[] { 0 }, null, 0.02, out _); } catch (ArgumentException) { threw = true; }
        Check(threw, "line indices that do not come in pairs are refused");
        threw = false; try { Linework.Append(ref tri, ref ti, new float[] { 0, 0, 0 }, new uint[] { 0, 4 }, null, 0.02, out _); } catch (ArgumentException) { threw = true; }
        Check(threw, "an index past the corners is refused");
        threw = false; try { Linework.Append(ref tri, ref ti, new float[0], null, null, 0, out _); } catch (ArgumentException) { threw = true; }
        Check(threw, "a width of zero is refused");
        Check(Linework.Kind(0, 3, 0) == "lines" && Linework.Kind(2, 3, 0) == "mixed" && Linework.Kind(0, 0, 1) == "points" && Linework.Kind(0, 0, 0) == "empty" && Linework.Kind(5, 0, 0) == "triangles", "kinds");
    }

    static readonly double[] RowM = { 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1 };

    static void Builder()
    {
        var snap = new MeshBuilder(); snap.BeginFragment(null); snap.SnapPoint(); snap.SnapPoint();
        Check(snap.IsEmpty && snap.SnapPoints == 2, "an item with only snap points has nothing to export");

        // a line-only item: not empty, and its matrix convention is found from the lines
        var mb = new MeshBuilder(); mb.BeginFragment(RowM); mb.Line(0, 0, 0, 1, 1, 1);
        Check(!mb.IsEmpty && mb.Triangles == 0 && mb.Lines == 1 && mb.HasLinework, "a line-only item is not empty");
        var c = mb.BestConvention(new double[] { 10, 20, 30, 12, 21, 31 }, out var err);
        Check(c == MatrixConvention.RowVector && err < 1e-9, $"the convention is found from lines alone ({c}, {err})");

        // far from the origin (5 km, in millimetres): the offset is taken off in doubles, ends that meet are welded
        var far = new MeshBuilder(); far.BeginFragment(null);
        far.Line(5000000, 2000000, 0, 5001000, 2000000, 0); far.Line(5001000, 2000000, 0, 5001000, 2001000, 0); far.Point(5000500, 2000500, 0);
        far.Build(MatrixConvention.None, 0.001, new double[] { 5000, 2000, 0 }, out var tp, out var ti);
        far.BuildLinework(MatrixConvention.None, 0.001, new double[] { 5000, 2000, 0 }, out var lp, out var li, out var pi);
        Check(tp.Length == 0 && ti.Length == 0, "no triangles");
        Check(lp.Length / 3 == 4 && li.Length == 4 && pi.Length == 1 && li[1] == li[2], $"two segments sharing an end, and one point ({lp.Length / 3} corners)");
        Check(lp[0] == 0 && lp[3] == 1 && lp[li[3] * 3 + 1] == 1 && Math.Abs(lp[pi[0] * 3] - 0.5) < 1e-6, "metres, offset removed, millimetres kept 5 km out");
        far.Clear(); Check(far.IsEmpty && far.Lines == 0 && far.Points == 0, "clear forgets lines and points");
    }

    // A stand-in fragment that hands over lines, points and snap points the way Navisworks' callback does.
    sealed class Vertex : InwSimpleVertex { public Array At; public object coord => At; }
    sealed class Transform : InwLTransform3f3 { public Array M; public object Matrix => M; }
    sealed class LinePath : InwOaPath3 { public Array Data; public List<LineFragment> List; public object ArrayData => Data; public IEnumerable Fragments() => List; }
    sealed class LineFragment : InwOaFragment3
    {
        public LinePath On; public double[] Matrix; public float[] Tris = new float[0], Lines = new float[0], Points = new float[0]; public int Snaps;
        public InwOaPath path => On;
        public object GetLocalToWorldMatrix() { var m = Array.CreateInstance(typeof(double), new[] { 16 }, new[] { 1 }); for (int k = 0; k < 16; k++) m.SetValue(Matrix[k], k + 1); return new Transform { M = m }; }
        public void GenerateSimplePrimitives(nwEVertexProperty p, InwSimplePrimitivesCB cb)
        {
            Vertex V(float[] from, int at) { var a = Array.CreateInstance(typeof(float), new[] { 3 }, new[] { 1 }); for (int k = 0; k < 3; k++) a.SetValue(from[at + k], k + 1); return new Vertex { At = a }; }
            for (int t = 0; t < Tris.Length; t += 9) cb.Triangle(V(Tris, t), V(Tris, t + 3), V(Tris, t + 6));
            for (int l = 0; l < Lines.Length; l += 6) cb.Line(V(Lines, l), V(Lines, l + 3));
            for (int q = 0; q < Points.Length; q += 3) cb.Point(V(Points, q));
            for (int s = 0; s < Snaps; s++) cb.SnapPoint(V(new float[] { 0, 0, 0 }, 0));
        }
    }
    static Array Ints(params int[] v) { var a = Array.CreateInstance(typeof(int), new[] { v.Length }, new[] { 1 }); for (int k = 0; k < v.Length; k++) a.SetValue(v[k], k + 1); return a; }
    static double[] Move(double x, double y, double z) => new[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 };

    static void Callback()
    {
        var paths = new Dictionary<ModelItem, LinePath>();
        var before = ComApiBridge.StubPath; ComApiBridge.StubPath = it => paths[it];
        try
        {
            // a grid of two lines with a snap point, placed by its fragment's matrix
            var grid = new ModelItem { StubName = "Grid A", StubGeometry = true }; var gp = new LinePath { Data = Ints(5, 1) };
            gp.List = new List<LineFragment> { new LineFragment { On = gp, Matrix = Move(100, 0, 0), Lines = new float[] { 0, 0, 0, 0, 50, 0, 0, 50, 0, 30, 50, 0 }, Snaps = 1 } };
            paths[grid] = gp;
            var mb = new MeshBuilder(); Geometry.Collect(grid, mb);
            Check(mb.Lines == 2 && mb.Triangles == 0 && mb.SnapPoints == 1, $"Navisworks' Line and SnapPoint callbacks reach the builder ({mb.Lines}, {mb.SnapPoints})");
            var box = mb.WorldBox(MatrixConvention.RowVector);
            Check(box[0] == 100 && box[3] == 130 && box[4] == 50, "placed by the fragment's matrix");

            // two copies of a part with lines: never kept for the other copy (SharedGeometry keeps triangles only)
            var a = new ModelItem { StubName = "kerb 1", StubGeometry = true }; var b = new ModelItem { StubName = "kerb 2", StubGeometry = true };
            var pa = new LinePath { Data = Ints(6, 1) }; var pb = new LinePath { Data = Ints(6, 2) };
            var tri = new float[] { 0, 0, 0, 1, 0, 0, 0, 1, 0 }; var line = new float[] { 0, 0, 0, 0, 0, 1 };
            var all = new List<LineFragment> { new LineFragment { On = pa, Matrix = Move(0, 0, 0), Tris = tri, Lines = line }, new LineFragment { On = pb, Matrix = Move(5, 0, 0), Tris = tri, Lines = line } };
            pa.List = all; pb.List = all; paths[a] = pa; paths[b] = pb;
            var shared = new SharedGeometry(); var ma = new MeshBuilder(); var mbb = new MeshBuilder();
            Geometry.Collect(a, ma, shared, m => true); bool fromMemory = Geometry.Collect(b, mbb, shared, m => true);
            Check(shared.Shapes == 0 && !fromMemory && mbb.Lines == 1 && mbb.Triangles == 1, "a repeated part with lines is read for every copy, so no copy loses its lines");
        }
        finally { ComApiBridge.StubPath = before; }
    }

    static void Pipeline(string dir)
    {
        var folder = Path.Combine(dir, "linework"); Directory.CreateDirectory(folder);
        var warnings = new List<object>(); var manifest = new Dictionary<string, object>();
        long nodes;
        using (var glb = new GlbWriter(folder))
        using (var pipe = new ExportPipeline(0.001, new double[] { 0, 0, 0 }, 1000000, "more than {0} triangles", null, true))
        {
            // simplify strong: rods made from lines must keep their thickness (detail_m 2 cm would flatten them)
            var simp = new Simplifier(glb, SimplifyOptions.From("strong", 0.0, null, true, 10));
            pipe.Begin(simp, warnings);
            RawItem Item(string name, Action<MeshBuilder> fill)
            {
                var mb = new MeshBuilder(); mb.BeginFragment(null); fill(mb);
                return new RawItem { Mesh = mb, Convention = MatrixConvention.RowVector, Name = name, Color = new[] { 0.5, 0.5, 0.5 }, Extras = new Dictionary<string, object> { ["id"] = name, ["name"] = name } };
            }
            pipe.Add(Item("wall", m => { m.Triangle(0, 0, 0, 4000, 0, 0, 4000, 0, 3000); m.Triangle(0, 0, 0, 4000, 0, 3000, 0, 0, 3000); }));
            pipe.Add(Item("grid 1", m => { m.Line(0, -1000, 0, 0, 20000, 0); m.Line(0, 0, 0, 0, 0, 0); }));
            pipe.Add(Item("survey point", m => m.Point(1000, 1000, 0)));
            pipe.Add(Item("kerb", m => { m.Triangle(0, 0, 0, 1000, 0, 0, 0, 1000, 0); m.Line(0, 0, 0, 1000, 1000, 0); }));
            pipe.Add(Item("snap only", m => m.SnapPoint()));
            pipe.Add(new RawItem { Name = "hollow", Omitted = "no triangles, lines or points" });
            pipe.Post(() => glb.Save(Path.Combine(folder, "model.glb")));
            pipe.Finish();
            pipe.Completeness(manifest); nodes = glb.Nodes;
            Check(pipe.Exported == 4 && nodes == 4, $"the wall, the grid line, the survey point and the mixed kerb are written ({pipe.Exported}, {nodes})");
            Check(pipe.Lines == 3 && pipe.Points == 1 && pipe.LinesZeroLength == 1 && pipe.ItemsWithLines == 2 && pipe.ItemsWithPoints == 1 && pipe.ItemsMixed == 1 && pipe.SnapPoints == 1,
                $"lines, points and snap points counted ({pipe.Lines}, {pipe.Points}, {pipe.LinesZeroLength}, {pipe.ItemsWithLines}, {pipe.ItemsWithPoints}, {pipe.ItemsMixed}, {pipe.SnapPoints})");
            Check(pipe.LineworkTriangles == 12 + 8 + 12, $"rod and marker triangles ({pipe.LineworkTriangles})");
            Check(pipe.OmittedCount == 2, $"the snap-only and the empty item are omitted, not dropped silently ({pipe.OmittedCount})");
        }
        Check(Equals(manifest["complete"], false) && (int)manifest["omitted_count"] == 2, "the manifest says the export is not complete");
        var omitted = ((List<object>)manifest["omitted"]).Cast<Dictionary<string, object>>().ToList();
        Check(omitted.Any(o => (string)o["name"] == "snap only" && (string)o["reason"] == "only snap points") && omitted.Any(o => (string)o["name"] == "hollow"), "each omitted item with its reason");
        var prim = (Dictionary<string, object>)manifest["primitives"];
        Check((long)prim["lines"] == 3 && (long)prim["points"] == 1 && (double)prim["line_width_m"] == Linework.DefaultWidthM, "the primitives block");

        // read the GLB back: every node has a mesh with triangles, and the grid line keeps its kind and its length
        var bytes = File.ReadAllBytes(Path.Combine(folder, "model.glb"));
        int jsonLen = BitConverter.ToInt32(bytes, 12); var json = (IDictionary<string, object>)Json.Parse(System.Text.Encoding.UTF8.GetString(bytes, 20, jsonLen));
        var gnodes = ((List<object>)json["nodes"]).Cast<IDictionary<string, object>>().ToList();
        var grid = gnodes.First(n => (string)n["name"] == "grid 1"); var gx = (IDictionary<string, object>)grid["extras"];
        Check((string)gx["geometry"] == "lines" && Json.GetNumber((IDictionary<string, object>)gx["linework"], "lines", 0) == 1, "the grid line's node says it was a line");
        var kerb = (IDictionary<string, object>)gnodes.First(n => (string)n["name"] == "kerb")["extras"];
        Check((string)kerb["geometry"] == "mixed", "a mixed item says so");
        var mesh = ((List<object>)json["meshes"]).Cast<IDictionary<string, object>>().ToList()[Convert.ToInt32(grid["mesh"])];
        var prim0 = (IDictionary<string, object>)((List<object>)mesh["primitives"])[0];
        var acc = ((List<object>)json["accessors"]).Cast<IDictionary<string, object>>().ToList()[Convert.ToInt32(((IDictionary<string, object>)prim0["attributes"])["POSITION"])];
        var mn = ((List<object>)acc["min"]).Select(Convert.ToDouble).ToArray(); var mx = ((List<object>)acc["max"]).Select(Convert.ToDouble).ToArray();
        // glTF is y up: the model's y is -z there; the rod runs 21 m along the model's y and is 2 cm across
        Check(Math.Abs((mx[2] - mn[2]) - 21) < 0.001 && Math.Abs((mx[0] - mn[0]) - 0.02) < 1e-4, $"the grid line is 21 m long and 2 cm thick in the GLB ({mx[2] - mn[2]:0.###}, {mx[0] - mn[0]:0.####})");
        Check(warnings.Count == 0, "no item failed");
        Summary = $"{nodes} items with lines, points and triangles written, 2 omitted with reasons";
    }
}

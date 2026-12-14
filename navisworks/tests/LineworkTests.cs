// Issue #10: lines and points from Navisworks are collected, welded, written to the GLB and counted; nothing is dropped
// without a record. Invented geometry only. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using BIMja.NavisworksBridge.Core;

static partial class Program
{
    static void LineworkTests(string dir)
    {
        // A line-only item (two grid lines), the way PrimitiveCollector feeds it: one fragment moved by a row-vector matrix.
        var grid = new MeshBuilder(); grid.BeginFragment(RowM);
        grid.Line(0, 0, 0, 0, 10, 0); grid.Line(5, 0, 0, 5, 10, 0);
        grid.Line(1, 1, 1, 1, 1, 1);                 // zero length: dropped and counted
        grid.SnapPoint(); grid.SnapPoint();          // snapping aids: counted, never exported
        Check(grid.Lines == 3 && grid.Triangles == 0 && grid.SnapPoints == 2 && !grid.IsEmpty, "line-only item is not empty");
        var box = grid.WorldBox(MatrixConvention.RowVector);
        Check(box[0] == 10 && box[3] == 20 && box[1] == 20 && box[4] == 30 && box[2] == 30, "world box includes lines");
        Check(grid.BestConvention(box, out var err) == MatrixConvention.RowVector && err < 1e-9, "matrix convention found from lines alone");
        var g = grid.Build(MatrixConvention.RowVector, 1, new double[] { 0, 0, 0 });
        Check(g.Lines.Length == 4 && g.DroppedLines == 1 && g.Triangles.Length == 0 && g.Kind == "lines", $"lines built ({g.Lines.Length / 2} segments, kind {g.Kind})");
        Check(g.Positions.Length == 12, "line vertices welded (4 corners)");

        // Points, and a mixed item whose line and triangle share corners.
        var pts = new MeshBuilder(); pts.Point(1, 2, 3); pts.Point(1, 2, 3); pts.Point(4, 5, 6);
        var p = pts.Build(MatrixConvention.None, 1, new double[] { 0, 0, 0 });
        Check(p.Points.Length == 3 && p.Positions.Length == 6 && p.Kind == "points", "points kept, coincident points share a vertex");
        var mixed = new MeshBuilder(); mixed.Triangle(0, 0, 0, 1, 0, 0, 0, 1, 0); mixed.Line(0, 0, 0, 1, 0, 0);
        var m = mixed.Build(MatrixConvention.None, 1, new double[] { 0, 0, 0 });
        Check(m.Kind == "mixed" && m.Positions.Length == 9 && m.Lines.Length == 2 && m.Triangles.Length == 3, "mixed item shares corners");

        // Far from the origin with an offset, lines keep millimetres.
        var far = new MeshBuilder(); far.Line(500000.001, 0, 0, 500000.003, 0, 0);
        var f = far.Build(MatrixConvention.None, 1, new double[] { 500000, 0, 0 }, 1e-6);
        Check(f.Lines.Length == 2 && Near(f.Positions[3] - f.Positions[0], 0.002, 1e-6), "line precision far from origin");

        // Several fragments (instances) each keep their own matrix.
        var inst = new MeshBuilder();
        inst.BeginFragment(null); inst.Line(0, 0, 0, 1, 0, 0);
        inst.BeginFragment(RowM); inst.Line(0, 0, 0, 1, 0, 0);
        var i2 = inst.Build(MatrixConvention.RowVector, 1, new double[] { 0, 0, 0 });
        Check(i2.Lines.Length == 4 && i2.Positions.Max() == 30, "each fragment's matrix applied to its own lines");

        // Nothing at all: empty, so the exporter lists it under omitted instead of skipping it quietly.
        var none = new MeshBuilder(); none.SnapPoint();
        Check(none.IsEmpty && none.Build(MatrixConvention.None, 1, new double[3]).IsEmpty, "snap-point-only item is empty");

        // GLB: triangles, lines and points as primitives 4, 1, 0 sharing one position accessor; empty items are refused.
        var path = Path.Combine(dir, "test-linework.glb");
        using (var w = new GlbWriter(dir))
        {
            Check(w.Add(new ItemMesh { Name = "Grid", Positions = g.Positions, LineIndices = g.Lines, Extras = new Dictionary<string, object> { ["id"] = "grid" } }), "glb add lines");
            Check(w.Add(new ItemMesh { Name = "Points", Positions = p.Positions, PointIndices = p.Points, Extras = new Dictionary<string, object> { ["id"] = "pts" } }), "glb add points");
            Check(w.Add(new ItemMesh { Name = "Mixed", Positions = m.Positions, Indices = m.Triangles, LineIndices = m.Lines, Extras = new Dictionary<string, object> { ["id"] = "mixed" } }), "glb add mixed");
            Check(!w.Add(new ItemMesh { Name = "Empty", Positions = new float[0] }), "glb refuses an empty item (and says so)");
            Check(w.Triangles == 1 && w.Lines == 3 && w.Points == 3 && w.Nodes == 3, $"glb counts {w.Triangles}/{w.Lines}/{w.Points}/{w.Nodes}");
            bool threw = false; try { w.Add(new ItemMesh { Name = "Odd", Positions = new float[] { 0, 0, 0, 1, 1, 1 }, LineIndices = new uint[] { 0 } }); } catch (ArgumentException) { threw = true; }
            Check(threw, "odd line index count is an error");
            w.Save(path);
        }
        var bytes = File.ReadAllBytes(path);
        var gltf = (IDictionary<string, object>)Json.Parse(Encoding.UTF8.GetString(bytes, 20, BitConverter.ToInt32(bytes, 12)));
        var modes = ((List<object>)gltf["meshes"]).Select(x => string.Join(",", ((List<object>)((IDictionary<string, object>)x)["primitives"]).Select(pr => ((IDictionary<string, object>)pr)["mode"]))).ToList();
        Check(string.Join("|", modes) == "1|0|4,1", "glb primitive modes " + string.Join("|", modes));
        var mixedPrims = (List<object>)((IDictionary<string, object>)((List<object>)gltf["meshes"])[2])["primitives"];
        Check(Equals(((IDictionary<string, object>)((IDictionary<string, object>)mixedPrims[0])["attributes"])["POSITION"], ((IDictionary<string, object>)((IDictionary<string, object>)mixedPrims[1])["attributes"])["POSITION"]), "mixed primitives share positions");
    }

    static void CompletenessTests(string dir)
    {
        var o = new OmissionList();
        for (int i = 0; i < 250; i++) o.Add("id" + i, "Item " + i, "test");
        Check(o.Count == 250 && o.List.Count == OmissionList.Keep, "omissions counted in full, listed up to 200");
        var ex = Path.Combine(dir, "completeness"); Directory.CreateDirectory(ex);
        File.WriteAllText(Path.Combine(ex, "manifest.json"), Json.Write(new Dictionary<string, object> { ["format"] = "bimja-navisworks-export", ["version"] = 2, ["complete"] = false, ["omitted_count"] = 2, ["omitted"] = new List<object>() }));
        Check(!ExportCompleteness.IsComplete(ex, out var omitted, out var accepted) && omitted == 2 && !accepted, "incomplete export read");
        ExportCompleteness.Accept(ex, "tester", new DateTime(2026, 12, 14, 10, 0, 0, DateTimeKind.Utc));
        ExportCompleteness.IsComplete(ex, out omitted, out accepted);
        Check(accepted, "acceptance stamped into manifest.json");
        var back = (IDictionary<string, object>)Json.Parse(File.ReadAllText(Path.Combine(ex, "manifest.json")));
        Check(Json.GetString((IDictionary<string, object>)back["accepted_incomplete"], "by") == "tester" && Json.GetNumber(back, "omitted_count", 0) == 2, "acceptance keeps the rest of the manifest");
        File.WriteAllText(Path.Combine(ex, "manifest.json"), "{\"format\":\"bimja-navisworks-export\",\"version\":1}");
        Check(ExportCompleteness.IsComplete(ex, out _, out _), "version 1 manifests read as complete (no record)");
    }
}

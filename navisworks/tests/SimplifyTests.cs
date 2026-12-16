// Tests for Simplifier (instances, small parts, detail) and the GLB it writes. MIT licence, see LICENSE.
// Writes simplify.glb and simplify-expected.json for tests/navisworks.mjs to read back and compare.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using BIMja.NavisworksBridge.Core;

static class SimplifyTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL simplify: " + what); } }

    /// <summary>An L-shaped box mesh (not symmetric, so each quarter turn is a different shape) of w x d x h with a notch.</summary>
    public static (float[] pos, uint[] idx) Shape(double w, double d, double h, int detail = 0)
    {
        var mb = new MeshBuilder(); mb.BeginFragment(null);
        void Box(double x0, double y0, double z0, double x1, double y1, double z1)
        {
            var c = new double[8][];
            for (int i = 0; i < 8; i++) c[i] = new[] { (i & 1) == 0 ? x0 : x1, (i & 2) == 0 ? y0 : y1, (i & 4) == 0 ? z0 : z1 };
            int[][] q = { new[] { 0, 1, 3, 2 }, new[] { 4, 6, 7, 5 }, new[] { 0, 4, 5, 1 }, new[] { 2, 3, 7, 6 }, new[] { 0, 2, 6, 4 }, new[] { 1, 5, 7, 3 } };
            foreach (var f in q) { mb.Triangle(c[f[0]][0], c[f[0]][1], c[f[0]][2], c[f[1]][0], c[f[1]][1], c[f[1]][2], c[f[2]][0], c[f[2]][1], c[f[2]][2]); mb.Triangle(c[f[0]][0], c[f[0]][1], c[f[0]][2], c[f[2]][0], c[f[2]][1], c[f[2]][2], c[f[3]][0], c[f[3]][1], c[f[3]][2]); }
        }
        Box(0, 0, 0, w, d * 0.4, h); Box(0, d * 0.4, 0, w * 0.3, d, h);
        // fine detail: many tiny boxes (like bolt heads) on the top face, all within 3 mm
        for (int i = 0; i < detail; i++) Box(0.1 + i * 0.01, 0.05, h, 0.102 + i * 0.01, 0.052, h + 0.002);
        mb.Build(MatrixConvention.None, 1, new double[3], out var pos, out var idx);
        return (pos, idx);
    }

    /// <summary>Points turned by rot quarter turns about z, then moved.</summary>
    static float[] Place(float[] p, int rot, double tx, double ty, double tz)
    {
        var o = new float[p.Length];
        for (int i = 0; i < p.Length; i += 3)
        {
            double x = p[i], y = p[i + 1];
            for (int k = 0; k < rot; k++) { var t = x; x = -y; y = t; }
            o[i] = (float)(x + tx); o[i + 1] = (float)(y + ty); o[i + 2] = (float)(p[i + 2] + tz);
        }
        return o;
    }

    public static int Run(string dir)
    {
        // presets
        var auto = SimplifyOptions.From("auto", null, null, true, 60000);
        Check(auto.Preset == "light" && auto.MinSizeM == 0.05 && auto.DetailM == 0.005, "auto picks light for many items");
        Check(SimplifyOptions.From("auto", null, null, true, 100).Preset == "none", "auto picks none for few items");
        Check(SimplifyOptions.From("strong", 0.02, null, true, 0).MinSizeM == 0.02, "explicit min_size_m wins over the preset");
        bool threw = false; try { SimplifyOptions.From("extreme", null, null, true, 0); } catch (ArgumentException) { threw = true; } Check(threw, "unknown preset refused");

        var expected = new List<object>();
        var rack = Shape(0.6, 1.2, 2.2);
        string path = Path.Combine(dir, "simplify.glb");
        Simplifier s;
        using (var glb = new GlbWriter(dir))
        {
            s = new Simplifier(glb, SimplifyOptions.From("none", 0.05, 0.0, true, 0));
            int n = 0;
            void Item(float[] p, uint[] idx, string name, string colour = "grey")
            {
                var col = colour == "grey" ? new[] { 0.5, 0.5, 0.5 } : new[] { 0.1, 0.2, 0.8 };
                var r = s.Add(new ItemMesh { Name = name, Positions = p, Indices = idx, Color = col, Extras = new Dictionary<string, object> { ["id"] = "it" + (n++) } });
                if (!r.Drop) expected.Add(new Dictionary<string, object> { ["name"] = name, ["instance"] = r.Instance, ["positions"] = p.Select(v => (object)Math.Round((double)v, 4)).ToList() });
            }
            // 8 racks in a row: the first is stored, the others are instances
            for (int i = 0; i < 8; i++) Item(Place(rack.pos, 0, 1000.25 + i * 0.6, 200.5, 10), rack.idx, "Rack " + i);
            // turned racks: 90, 180, 270 degrees
            for (int rot = 1; rot < 4; rot++) Item(Place(rack.pos, rot, 1010 + rot * 3, 205, 10), rack.idx, "Turned rack " + rot);
            // same shape, other colour: its own mesh
            Item(Place(rack.pos, 0, 1020, 200, 10), rack.idx, "Blue rack", "blue");
            // a bolt (2 cm): left out
            var bolt = Shape(0.02, 0.02, 0.02); Item(Place(bolt.pos, 0, 1001, 201, 12), bolt.idx, "Bolt");
            glb.Save(path);
            Check(glb.Nodes == 12, $"12 nodes placed ({glb.Nodes})");
        }
        Check(s.ItemsSmall == 1 && s.TrianglesSmall == 24, $"bolt left out ({s.ItemsSmall}, {s.TrianglesSmall})");
        Check(s.MeshesWritten == 2, $"two meshes stored: grey rack and blue rack ({s.MeshesWritten})");
        Check(s.ItemsInstanced == 10, $"7 moved and 3 turned racks are instances ({s.ItemsInstanced})");
        Check(s.TrianglesPlaced == 12 * 24 && s.TrianglesWritten == 2 * 24, $"triangles placed {s.TrianglesPlaced}, stored {s.TrianglesWritten}");
        var rep = s.Report(); Check((long)rep["items_left_out_small"] == 1, "report counts");
        File.WriteAllText(Path.Combine(dir, "simplify-expected.json"), Json.Write(new Dictionary<string, object> { ["items"] = expected, ["report"] = rep }), new UTF8Encoding(false));

        // detail: the tiny bolt heads on a rack merge away, the rack's corners stay
        var detailed = Shape(0.6, 1.2, 2.2, 40);
        Simplifier.Cluster(detailed.pos, detailed.idx, 0.005, out var cp, out var ci);
        Check(detailed.idx.Length / 3 == 504 && ci.Length / 3 <= 30, $"detail 5 mm removes bolt heads ({detailed.idx.Length / 3} -> {ci.Length / 3} triangles)");
        var b0 = Simplifier.Box(detailed.pos); var b1 = Simplifier.Box(cp);
        Check(Enumerable.Range(0, 6).All(i => Math.Abs(b0[i] - b1[i]) < 0.006), "detail keeps the overall size");

        // a GLB matrix: a quarter turn about model z is a quarter turn about glTF y
        var g = GlbWriter.GltfMatrix(new double[] { 0, -1, 0, 5, 1, 0, 0, 6, 0, 0, 1, 7 });
        Check(g[12] == 5 && g[13] == 7 && g[14] == -6, "glTF translation is (x, z, -y)");
        return failures;
    }
}

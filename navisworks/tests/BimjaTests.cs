// Tests for BimjaWriter (the .bimja file the add-in writes). MIT licence, see LICENSE.
// Writes test.bimja for tests/bimja.mjs to read back in CI (BIMJA_CSHARP_BIMJA).
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using BIMja.NavisworksBridge.Core;

static class BimjaTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL bimja: " + what); } }

    public static int Run(string dir)
    {
        var path = Path.Combine(dir, "test.bimja");
        var rack = SimplifyTests.Shape(0.6, 1.2, 2.2);
        var slab = SimplifyTests.Shape(60, 40, 0.3);
        Dictionary<string, object> stats; Simplifier s;
        using (var w = new BimjaWriter(dir, new BimjaOptions { CellTriangles = 2000, OverviewTriangles = 5000 }))
        {
            s = new Simplifier(w, SimplifyOptions.From("none", 0.05, 0, true, 0));
            int n = 0;
            void Item(float[] p, uint[] idx, string name, string category)
            {
                s.Add(new ItemMesh { Name = name, Positions = p, Indices = idx, Color = new[] { 0.4, 0.4, 0.45 }, Extras = new Dictionary<string, object> { ["id"] = "guid-" + (n++), ["name"] = name, ["category"] = category, ["parents"] = new List<object> { "Hall A.nwc" },
                    ["properties"] = new Dictionary<string, object> { ["Item"] = new Dictionary<string, object> { ["Name"] = name } } } });
            }
            Item(slab.pos, slab.idx, "Slab", "Floors");
            for (int i = 0; i < 300; i++) Item(Shift(rack.pos, 2 + (i % 30) * 1.5, 2 + (i / 30) * 3.5, 0.3), rack.idx, "Rack " + i, "Mechanical Equipment");
            var bolt = SimplifyTests.Shape(0.02, 0.02, 0.02); Item(Shift(bolt.pos, 5, 5, 0.3), bolt.idx, "Bolt", "Fixings"); // left out (5 cm)
            Check(w.Instances == 301 && w.Elements == 301, $"301 places ({w.Instances})");
            stats = w.Save(path, new Dictionary<string, object>
            {
                ["source"] = new Dictionary<string, object> { ["from"] = "navisworks", ["file"] = "invented.nwd" },
                ["batch"] = new Dictionary<string, object> { ["set"] = "set-1", ["index"] = 1, ["count"] = 2, ["name"] = "Hall A", ["key"] = "models" },
                ["viewpoints"] = new List<object> { new Dictionary<string, object> { ["name"] = "Aisle", ["position"] = new object[] { 2.0, 1.0, 1.7 }, ["rotation"] = new object[] { 0.0, 0.0, 0.0, 1.0 }, ["fov_v_deg"] = 50.0 } },
                ["simplify"] = s.Report(),
            });
        }
        var bytes = File.ReadAllBytes(path);
        Check(Encoding.ASCII.GetString(bytes, 0, 5) == "BIMJA" && bytes[6] == 1, "header");
        Check(Encoding.ASCII.GetString(bytes, bytes.Length - 4, 4) == "BJA!", "trailer");
        long off = BitConverter.ToUInt32(bytes, bytes.Length - 16) + ((long)BitConverter.ToUInt32(bytes, bytes.Length - 12) << 32); int len = (int)BitConverter.ToUInt32(bytes, bytes.Length - 8);
        var man = (IDictionary<string, object>)Json.Parse(Encoding.UTF8.GetString(bytes, (int)off, len));
        Check((string)man["format"] == "bimja" && Json.GetNumber(man, "version", 0) == 1, "manifest format");
        var st = (IDictionary<string, object>)man["stats"];
        Check(Json.GetNumber(st, "instances", 0) == 301 && Json.GetNumber(st, "prototypes", 0) == 2, $"instances {st["instances"]}, prototypes {st["prototypes"]}");
        Check(Json.GetNumber(st, "cells", 0) > 1, $"split into cells ({st["cells"]})");
        Check(Json.GetNumber(st, "overview_triangles", 0) > 0 && Json.GetNumber(st, "overview_triangles", 0) <= 5000, $"overview within budget ({st["overview_triangles"]})");
        Check((long)stats["bytes"] == bytes.Length, "reported size");
        var batch = (IDictionary<string, object>)man["batch"]; Check((string)batch["name"] == "Hall A" && Json.GetNumber(batch, "count", 0) == 2, "batch kept");
        foreach (IDictionary<string, object> c in (List<object>)man["chunks"]) Check((long)Json.GetNumber(c, "offset", 0) % 8 == 0 && Json.GetNumber(c, "offset", 0) + Json.GetNumber(c, "length", 0) <= off, $"chunk {c["name"]} aligned and inside");
        // cells split along the long side: no cell holds more than its budget unless a single place
        foreach (IDictionary<string, object> c in (List<object>)man["cells"]) Check(Json.GetNumber(c, "triangles", 0) <= 2000 || Json.GetNumber(c, "instances", 0) == 1, $"cell {c["id"]} within budget");
        var cells = BimjaWriter.SplitCells(4, new double[] { 0, 0, 0, 1, 1, 1, 10, 0, 0, 11, 1, 1, 20, 0, 0, 21, 1, 1, 30, 0, 0, 31, 1, 1 }, new double[] { 10, 10, 10, 10 }, 20, 100);
        Check(cells.Count == 2 && cells[0].Length == 2 && cells.All(c => c.Max() - c.Min() == 1), "split at the triangle median along x");
        return failures;
    }

    static float[] Shift(float[] p, double x, double y, double z) { var o = (float[])p.Clone(); for (int i = 0; i < o.Length; i += 3) { o[i] += (float)x; o[i + 1] += (float)y; o[i + 2] += (float)z; } return o; }
}

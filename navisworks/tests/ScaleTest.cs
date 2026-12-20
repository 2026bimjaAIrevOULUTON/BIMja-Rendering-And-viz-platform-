// Scale test for the simplify step (MIT licence, see LICENSE). An invented data centre of about 300 million triangles,
// fed item by item through the same Simplifier and GlbWriter the add-in's export uses, the way Navisworks hands items
// over (world coordinates, metres, z up). No Navisworks and no real model involved.
// Run: dotnet run -c Release --project navisworks/tests -- --scale <folder> [--racks 16800] [--simplify auto|none|light|strong] [--format glb|bimja]
// --format bimja writes <folder>/model.bimja with the same BimjaWriter the "Export .bimja" button uses (cells, pages, overview).
// Writes <folder>/model.glb, manifest.json and viewpoints.json, an export folder Node can import (bimja-render navisworks import).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using BIMja.NavisworksBridge.Core;

static class ScaleTest
{
    sealed class Shape { public List<float> P = new List<float>(); public List<uint> I = new List<uint>();
        public void Box(double x0, double y0, double z0, double x1, double y1, double z1)
        {
            uint o = (uint)(P.Count / 3);
            foreach (var c in new[] { new[] { x0, y0, z0 }, new[] { x1, y0, z0 }, new[] { x1, y1, z0 }, new[] { x0, y1, z0 }, new[] { x0, y0, z1 }, new[] { x1, y0, z1 }, new[] { x1, y1, z1 }, new[] { x0, y1, z1 } })
                { P.Add((float)c[0]); P.Add((float)c[1]); P.Add((float)c[2]); }
            foreach (var f in new uint[] { 0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7 }) I.Add(o + f);
        }
        public int Triangles => I.Count / 3; }

    // A rack (0.6 x 1.2 x 2.2 m): cabinet, a perforated front door (slots), 40 servers with vent fins. variant changes the layout.
    static Shape Rack(int variant)
    {
        var s = new Shape(); s.Box(0, 0, 0, 0.6, 1.2, 2.2); s.Box(0.02, -0.03, 0.02, 0.58, -0.01, 2.18);
        for (int r = 0; r < 100; r++) for (int c = 0; c < 8 - variant; c++) s.Box(0.05 + c * 0.065, -0.035, 0.05 + r * 0.021, 0.08 + c * 0.065, -0.03, 0.062 + r * 0.021); // door slots
        int servers = 40 - variant * 4;
        for (int k = 0; k < servers; k++)
        {
            double z = 0.1 + k * 0.05; s.Box(0.04, 0.02, z, 0.56, 1.1, z + 0.043);
            for (int f = 0; f < 20; f++) s.Box(0.06 + f * 0.024, 0.0, z + 0.008, 0.07 + f * 0.024, 0.02, z + 0.035); // vent fins
        }
        return s;
    }
    static Shape Crah(int variant)
    {
        var s = new Shape(); s.Box(0, 0, 0, 2.5, 0.9, 2.4);
        for (int g = 0; g < 3 + variant; g++) for (int b = 0; b < 300; b++) s.Box(0.2 + g * 0.7, -0.03, 0.2 + b * 0.006, 0.8 + g * 0.7, 0, 0.203 + b * 0.006); // fan grille bars
        for (int k = 0; k < 600; k++) s.Box(0.1 + (k % 30) * 0.08, 0.9, 1.0 + (k / 30) * 0.06, 0.15 + (k % 30) * 0.08, 0.93, 1.04 + (k / 30) * 0.06);
        return s;
    }
    static Shape Genset()
    {
        var s = new Shape(); s.Box(0, 0, 0, 12, 2.8, 3.2);
        for (int k = 0; k < 4000; k++) s.Box(0.2 + (k % 200) * 0.058, -0.04, 0.3 + (k / 200) * 0.14, 0.24 + (k % 200) * 0.058, 0, 0.4 + (k / 200) * 0.14);
        return s;
    }
    static Shape Tray(double length) // a cable ladder along a row: two rails, a rung every 0.3 m; each row's length differs, so no instances
    {
        var s = new Shape(); s.Box(0, 0, 0, length, 0.05, 0.1); s.Box(0, 0.55, 0, length, 0.6, 0.1);
        for (double x = 0.1; x < length; x += 0.3) s.Box(x, 0.05, 0, x + 0.03, 0.55, 0.02);
        return s;
    }
    static Shape Bolt() { var s = new Shape(); s.Box(0, 0, 0, 0.018, 0.018, 0.01); return s; }

    // Place a local shape in the world: quarter turns about z, then translation; the add-in gets world coordinates from Navisworks.
    static float[] Placed(Shape s, int turns, double tx, double ty, double tz)
    {
        var p = new float[s.P.Count]; int c = turns == 0 ? 1 : turns == 2 ? -1 : 0, n = turns == 1 ? 1 : turns == 3 ? -1 : 0;
        for (int i = 0; i < p.Length; i += 3) { double x = s.P[i], y = s.P[i + 1]; p[i] = (float)(c * x - n * y + tx); p[i + 1] = (float)(n * x + c * y + ty); p[i + 2] = (float)(s.P[i + 2] + tz); }
        return p;
    }

    public static int Run(string[] args)
    {
        string dir = null, preset = "auto", format = "glb"; int racks = 16800;
        for (int i = 0; i < args.Length; i++) { if (args[i] == "--scale") dir = args[++i]; else if (args[i] == "--racks") racks = int.Parse(args[++i]); else if (args[i] == "--simplify") preset = args[++i]; else if (args[i] == "--format") format = args[++i]; }
        Directory.CreateDirectory(dir); var sw = Stopwatch.StartNew();
        var rackShapes = new[] { Rack(0), Rack(1), Rack(2) }; var crahs = new[] { Crah(0), Crah(1) }; var gen = Genset(); var bolt = Bolt();
        const int perRow = 100; int rows = (racks + perRow - 1) / perRow; const int rowsPerHall = 36;
        int items = racks * 29 + rows * 2 + rows / 3 + 24; // racks, 28 small fixings each, trays, cooling units, generators
        var so = SimplifyOptions.From(preset, null, null, true, items);
        long placedIn = 0, smallPre = 0; int done = 0;
        var bimja = format == "bimja";
        using (var sink = bimja ? (IDisposable)new BimjaWriter(dir) : new GlbWriter(dir))
        {
            var simp = new Simplifier((ISceneSink)sink, so);
            void Item(string name, string id, string cat, Shape s, int turns, double x, double y, double z, double[] col)
            {
                placedIn += s.Triangles; done++;
                // like the export: small items are left out from their bounding box before their geometry is read
                var p = Placed(s, turns, x, y, z); var b = Simplifier.Box(p);
                if (simp.TooSmall(b)) { simp.CountSmall(); smallPre++; return; }
                simp.Add(new ItemMesh { Name = name, Positions = p, Indices = s.I.ToArray(), Color = col, Extras = new Dictionary<string, object> { ["id"] = id, ["name"] = name, ["category"] = cat, ["layer"] = "Data Hall " + (1 + (int)(y / 120)), ["source_file"] = "datahall.nwc" } });
            }
            var dark = new[] { 0.17, 0.18, 0.21 }; var grey = new[] { 0.85, 0.86, 0.87 }; var steel = new[] { 0.6, 0.62, 0.65 }; var brass = new[] { 0.7, 0.6, 0.3 };
            int n = 0;
            for (int row = 0; row < rows; row++)
            {
                int hall = row / rowsPerHall, r = row % rowsPerHall; double y0 = hall * 120 + r * 3.0; bool back = r % 2 == 1;
                for (int k = 0; k < perRow && n < racks; k++, n++)
                {
                    double x = k * 0.6; int v = (k * 7 + row) % 3;
                    // turned racks face the aisle: the same rack type turned half way round is still one stored mesh
                    if (back) Item($"Server Rack {n + 1}", $"rack-{n + 1}", "Specialty Equipment", rackShapes[v], 2, x + 0.6, y0 + 1.2, 0.6, dark);
                    else Item($"Server Rack {n + 1}", $"rack-{n + 1}", "Specialty Equipment", rackShapes[v], 0, x, y0, 0.6, dark);
                    for (int f = 0; f < 28; f++) Item($"Cage Nut {n + 1}.{f + 1}", $"nut-{n + 1}-{f}", "Specialty Equipment", bolt, 0, x + 0.03 + (f % 2) * 0.52, y0 - 0.04, 0.7 + (f / 2) * 0.15, brass);
                }
                double len = perRow * 0.6 - 0.37 * (row % 17); // each tray run is cut to its own length
                Item($"Cable Ladder {row + 1}A", $"tray-{row + 1}a", "Cable Tray", Tray(len), 0, 0, y0 + 0.3, 3.2, steel);
                Item($"Cable Ladder {row + 1}B", $"tray-{row + 1}b", "Cable Tray", Tray(len - 0.11), 0, 0, y0 + 0.3, 3.5, steel);
                if (r % 3 == 0) Item($"CRAH Unit {row / 3 + 1}", $"crah-{row / 3 + 1}", "Mechanical Equipment", crahs[row % 2], 1, 64, y0, 0.6, grey);
            }
            for (int g = 0; g < 24; g++) Item($"Generator {g + 1}", $"gen-{g + 1}", "Electrical Equipment", gen, 0, 80 + (g % 2) * 16, g / 2 * 10.0, 0, grey);
            var report = simp.Report();
            Dictionary<string, object> bimjaStats = null;
            if (bimja) bimjaStats = ((BimjaWriter)sink).Save(Path.Combine(dir, "model.bimja"), new Dictionary<string, object> { ["source"] = new Dictionary<string, object> { ["from"] = "navisworks", ["file"] = "invented-data-centre.nwd" }, ["simplify"] = simp.Report(),
                ["viewpoints"] = new List<object> { new Dictionary<string, object> { ["name"] = "Hot Aisle", ["position"] = new object[] { -3.0, 1.5, 1.7 }, ["rotation"] = new object[] { 0.5, -0.5, -0.5, 0.5 }, ["fov_v_deg"] = 55.0 } } });
            else ((GlbWriter)sink).Save(Path.Combine(dir, "model.glb"));
            var t = sw.Elapsed.TotalSeconds; var bytes = new FileInfo(Path.Combine(dir, bimja ? "model.bimja" : "model.glb")).Length;
            var manifest = new Dictionary<string, object>
            {
                ["format"] = "bimja-navisworks-export", ["version"] = 1, ["source"] = new Dictionary<string, object> { ["file"] = "invented-data-centre.nwd" },
                ["units"] = new Dictionary<string, object> { ["source"] = "Meters", ["to_metres"] = 1 }, ["origin_offset_m"] = new[] { 0.0, 0, 0 },
                ["items"] = simp.ItemsOut, ["triangles"] = simp.TrianglesPlaced, ["simplify"] = report, ["warnings"] = new List<object>(),
                ["scale_test"] = new Dictionary<string, object> { ["racks"] = racks, ["items_in"] = done, ["triangles_in"] = placedIn, ["seconds"] = Math.Round(t, 1), ["glb_bytes"] = bytes,
                    ["peak_memory_mb"] = Process.GetCurrentProcess().PeakWorkingSet64 / 1048576, ["plain_glb_estimate_bytes"] = placedIn * 19, ["format"] = format, ["bimja"] = bimjaStats }
            };
            File.WriteAllText(Path.Combine(dir, "manifest.json"), Json.Write(manifest));
            // cameras: down the first aisle, across a hall, and from above
            File.WriteAllText(Path.Combine(dir, "viewpoints.json"), "{\"viewpoints\":[" +
                "{\"name\":\"Hot Aisle\",\"path\":[],\"position\":[-3,1.5,1.7],\"rotation\":[0.5,-0.5,-0.5,0.5],\"fov_v_deg\":55}," +
                "{\"name\":\"Hall Overview\",\"path\":[],\"position\":[-25,-25,30],\"rotation\":[0.85,-0.15,-0.35,0.36],\"fov_v_deg\":45}]}");
            Console.WriteLine(Json.Write(manifest["scale_test"])); Console.WriteLine(Json.Write(report));
        }
        return 0;
    }
}

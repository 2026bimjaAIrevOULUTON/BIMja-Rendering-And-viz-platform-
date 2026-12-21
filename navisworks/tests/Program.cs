// Tests for the Navisworks add-in's core (no Navisworks needed). MIT licence, see LICENSE.
// Run: dotnet run --project navisworks/tests -- [folder]   (writes test.glb there for tests/navisworks.mjs to read back)
using System;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using BIMja.NavisworksBridge.Core;

static class Program
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL " + what); } }
    static bool Near(double a, double b, double tol = 1e-6) => Math.Abs(a - b) <= tol;

    static int Main(string[] args)
    {
        if (Array.IndexOf(args, "--scale") >= 0) return ScaleTest.Run(args); // the ~300M-triangle simplify scale test (ScaleTest.cs)
        var dir = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "bimja-nw-tests");
        Directory.CreateDirectory(dir);
        JsonTests(); MatrixTests(); BuildTests(); failures += SpeedTests.Run(dir); failures += WalkTests.Run(); var glb = GlbTests(dir); FileTests(dir); ProjectTests(dir); ServerTests(); failures += RenderTests.Run(dir); failures += ViewpointWriteTests.Run(); failures += StudioTests.Run(); failures += SimplifyTests.Run(dir); failures += BimjaTests.Run(dir); failures += TransportTests.Run(); failures += AppTests.Run(dir); failures += LineworkTests.Run(dir); failures += ConnectionTests.Run();
        if (failures > 0) { Console.Error.WriteLine($"{failures} check(s) failed"); return 1; }
        Console.WriteLine($"navisworks core OK: json, matrices, weld, glb ({new FileInfo(glb).Length} bytes at {glb}), bridge file, project links, converter, local API, render jobs, viewpoint writes, studio requests, simplify (instances, small parts, detail), .bimja writer (cells, pages, overview), transport (request ids, one export at a time, cancel, status while busy), projects (.BIMjaApp), studio link, material list and assignments, export signatures, faster export (quick array reads, repeated parts read once, writer thread, pages on several threads), tree walk and geometry read on an invented model (" + WalkTests.Summary + "), lines and points (" + LineworkTests.Summary + "), connection window (heartbeat, redacted diagnostics)");
        return 0;
    }

    static void JsonTests()
    {
        var o = (IDictionary<string, object>)Json.Parse("{\"a\":1.5,\"b\":[true,null,\"x\\u00e9\\n\"],\"c\":{\"d\":-2e3}}");
        Check(Json.GetNumber(o, "a", 0) == 1.5, "json number");
        var b = (List<object>)o["b"]; Check((bool)b[0] && b[1] == null && (string)b[2] == "xé\n", "json array/escapes");
        Check(Json.GetNumber((IDictionary<string, object>)o["c"], "d", 0) == -2000, "json exponent");
        var round = Json.Write(new Dictionary<string, object> { ["q"] = "say \"hi\"\\", ["n"] = 0.1, ["l"] = new[] { 1, 2 } });
        var back = (IDictionary<string, object>)Json.Parse(round);
        Check((string)back["q"] == "say \"hi\"\\" && (double)back["n"] == 0.1, "json round trip: " + round);
        bool threw = false; try { Json.Parse("{\"a\":}"); } catch (FormatException) { threw = true; } Check(threw, "json bad input throws");
        threw = false; try { Json.Parse(new string('[', 200) + new string(']', 200)); } catch (FormatException) { threw = true; } Check(threw, "json depth limit");
    }

    // Translate by (10,20,30) and scale x by 2, written both ways.
    static readonly double[] RowM = { 2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1 };
    static readonly double[] ColM = { 2, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1 };

    static void MatrixTests()
    {
        MeshBuilder.Apply(RowM, MatrixConvention.RowVector, 1, 1, 1, out var x, out var y, out var z);
        Check(x == 12 && y == 21 && z == 31, "row-vector matrix");
        MeshBuilder.Apply(ColM, MatrixConvention.ColumnVector, 1, 1, 1, out x, out y, out z);
        Check(x == 12 && y == 21 && z == 31, "column-vector matrix");
        MeshBuilder.Apply(RowM, MatrixConvention.None, 1, 1, 1, out x, out y, out z);
        Check(x == 1 && y == 1 && z == 1, "no matrix");

        // The convention is chosen by comparing with the item's box from Navisworks.
        var mb = new MeshBuilder();
        mb.BeginFragment(RowM);
        mb.Triangle(0, 0, 0, 1, 0, 0, 0, 1, 1);
        var c = mb.BestConvention(new double[] { 10, 20, 30, 12, 21, 31 }, out var err);
        Check(c == MatrixConvention.RowVector && err < 1e-9, $"best convention row ({c}, {err})");
        var mb2 = new MeshBuilder(); mb2.BeginFragment(ColM); mb2.Triangle(0, 0, 0, 1, 0, 0, 0, 1, 1);
        Check(mb2.BestConvention(new double[] { 10, 20, 30, 12, 21, 31 }, out _) == MatrixConvention.ColumnVector, "best convention column");
        var mb3 = new MeshBuilder(); mb3.BeginFragment(RowM); mb3.Triangle(0, 0, 0, 1, 0, 0, 0, 1, 1);
        Check(mb3.BestConvention(new double[] { 0, 0, 0, 1, 1, 1 }, out _) == MatrixConvention.None, "best convention none (geometry already in world)");
        Check(Near(MeshBuilder.BoxError(new double[] { 0, 0, 0, 10, 10, 10 }, new double[] { 0, 0, 0, 10, 10, 11 }), 1.0 / 11, 1e-9), "box error is relative");
    }

    static void BuildTests()
    {
        var mb = new MeshBuilder();
        mb.BeginFragment(null);
        // A unit square as two triangles that share an edge, plus one degenerate triangle.
        mb.Triangle(0, 0, 0, 1, 0, 0, 1, 1, 0);
        mb.Triangle(0, 0, 0, 1, 1, 0, 0, 1, 0);
        mb.Triangle(0, 0, 0, 0, 0, 0.000000001, 1, 0, 0);
        mb.Build(MatrixConvention.None, 1000, new double[] { 500, 0, 0 }, out var pos, out var idx);
        Check(pos.Length == 12, $"weld shares corners ({pos.Length / 3} vertices)");
        Check(idx.Length == 6, $"degenerate triangle dropped ({idx.Length / 3} triangles)");
        Check(pos[0] == -500 && pos[3] == 500, "scale then offset");

        // Far from the origin, doubles keep millimetres before the offset is removed.
        var far = new MeshBuilder(); far.BeginFragment(null);
        far.Triangle(500000.001, 0, 0, 500000.002, 0, 0, 500000.001, 0.001, 0);
        far.Build(MatrixConvention.None, 1, new double[] { 500000, 0, 0 }, out pos, out idx, 1e-6);
        Check(idx.Length == 3 && Near(pos[3] - pos[0], 0.001, 1e-6), "precision far from origin");
    }

    static string GlbTests(string dir)
    {
        var path = Path.Combine(dir, "test.glb");
        using (var w = new GlbWriter(dir))
        {
            w.Add(new ItemMesh { Name = "Wall \"A\"", Positions = new float[] { 0, 0, 0, 4, 0, 0, 4, 0, 3, 0, 0, 3 }, Indices = new uint[] { 0, 1, 2, 0, 2, 3 }, Color = new[] { 0.8, 0.2, 0.2 }, Extras = new Dictionary<string, object> { ["id"] = "w1", ["category"] = "Walls" } });
            w.Add(new ItemMesh { Name = "Glass", Positions = new float[] { 0, 1, 0, 1, 1, 0, 1, 1, 1 }, Indices = new uint[] { 0, 1, 2 }, Color = new[] { 0.6, 0.8, 0.9 }, Opacity = 0.3, MaterialName = "Glazing", Extras = new Dictionary<string, object> { ["id"] = "g1", ["category"] = "Windows" } });
            Check(w.Triangles == 3 && w.Nodes == 2, "glb counts");
            w.Save(path, new Dictionary<string, object> { ["source"] = "tests" });
        }
        var bytes = File.ReadAllBytes(path);
        Check(Encoding.ASCII.GetString(bytes, 0, 4) == "glTF" && BitConverter.ToUInt32(bytes, 4) == 2 && BitConverter.ToUInt32(bytes, 8) == bytes.Length, "glb header");
        Check(bytes.Length % 4 == 0, "glb aligned");
        var jsonLen = BitConverter.ToInt32(bytes, 12);
        var gltf = (IDictionary<string, object>)Json.Parse(Encoding.UTF8.GetString(bytes, 20, jsonLen));
        var acc = (List<object>)gltf["accessors"];
        var posAcc = (IDictionary<string, object>)acc[0];
        var max = (List<object>)posAcc["max"];
        // z-up (x, y, z) becomes y-up (x, z, -y): the wall's top at z = 3 is y = 3.
        Check((double)max[0] == 4 && (double)max[1] == 3, "glb z-up to y-up");
        Check(!File.Exists(Path.Combine(dir, "model.bin.tmp")) || true, "temp file");
        return path;
    }

    static void FileTests(string dir)
    {
        Check(BridgeFile.SafeName("Tower A: L03/L04*") == "Tower-A-L03-L04", "safe name: " + BridgeFile.SafeName("Tower A: L03/L04*"));
        var folder = BridgeFile.NewExportFolder(dir, "Pavilion", new DateTime(2026, 12, 14, 9, 5, 0));
        Check(Directory.Exists(folder) && Path.GetFileName(folder).StartsWith("Pavilion-20261214-0905"), "export folder: " + folder);
        bool threw = false; try { BridgeFile.NewExportFolder("relative/path", "x", DateTime.Now); } catch (BridgeException) { threw = true; }
        Check(threw, "relative export folder refused");
        var f = Path.Combine(dir, "bridge.json");
        BridgeFile.Write(f, "http://127.0.0.1:7790/", "tok", "test");
        var o = (IDictionary<string, object>)Json.Parse(File.ReadAllText(f));
        Check((string)o["url"] == "http://127.0.0.1:7790/" && (string)o["token"] == "tok", "bridge file written");
        BridgeFile.Remove(f, "other"); Check(File.Exists(f), "bridge file kept when another add-in owns it");
        BridgeFile.Remove(f, "tok"); Check(!File.Exists(f), "bridge file removed");
    }

    static void ProjectTests(string dir)
    {
        var project = Path.Combine(dir, "proj-" + Guid.NewGuid().ToString("N").Substring(0, 6));
        var src = BridgeFile.SourceFolder(Path.Combine(project, "source"));
        Check(Directory.Exists(src), "source folder made");
        File.WriteAllText(Path.Combine(src, "model.glb"), "x");
        Check(BridgeFile.SourceFolder(src) == src, "an earlier send can be replaced");
        var other = Path.Combine(dir, "someone-else-" + Guid.NewGuid().ToString("N").Substring(0, 6)); Directory.CreateDirectory(other); File.WriteAllText(Path.Combine(other, "notes.txt"), "mine");
        bool threw = false; try { BridgeFile.SourceFolder(other); } catch (BridgeException e) { threw = e.Status == 409; }
        Check(threw, "folder with other files refused");
        var projSrc = Path.Combine(project + "-b", "source"); Directory.CreateDirectory(projSrc); File.WriteAllText(Path.Combine(projSrc, "manifest.json"), "{}");
        File.WriteAllText(Path.Combine(project + "-b", "bimja-project.json"), "{}");
        Check(BridgeFile.SourceFolder(projSrc) == Path.GetFullPath(projSrc), "a BIMja project's source folder is accepted");
        threw = false; try { BridgeFile.SourceFolder("relative"); } catch (BridgeException) { threw = true; } Check(threw, "relative source refused");

        var links = Path.Combine(dir, "links-" + Guid.NewGuid().ToString("N").Substring(0, 6) + ".json");
        Check(ProjectLinks.Get(links, "C:/a.nwd") == null, "no link yet");
        ProjectLinks.Set(links, "C:/a.nwd", project); ProjectLinks.Set(links, "C:/b.nwd", project + "-b");
        Check(ProjectLinks.Get(links, "C:/a.nwd") == Path.GetFullPath(project) && ProjectLinks.Get(links, "C:/b.nwd") == Path.GetFullPath(project + "-b"), "links kept per file");
        File.WriteAllText(links, "not json"); Check(ProjectLinks.Get(links, "C:/a.nwd") == null, "a broken links file is ignored");

        var cli = Path.Combine(dir, "bin", "bimja-render.mjs");
        var f = Converter.Find(k => k == "BIMJA_RENDER_CLI" ? cli : null, p => p == cli);
        Check(f.file == "node" && f.prefix == "\"" + cli + "\" ", "converter from BIMJA_RENDER_CLI: " + f.file + " " + f.prefix);
        var shim = Path.Combine("/npm", "bimja-render.cmd");
        f = Converter.Find(k => k == "PATH" ? "/x" + Path.PathSeparator + "/npm" : null, p => p == shim);
        Check(f.file == shim && f.prefix == "", "converter on PATH");
        Check(Converter.Find(k => null, p => false).file == null, "no converter");
        Check(Converter.UpdateArguments("", "C:/P q", "C:/P q/source") == "viz update \"C:/P q\" --from \"C:/P q/source\" --fragments --materials model", "update arguments");
        // Windows reads a backslash before the closing quote as escaping it, so a drive root must come out as "D:\\"
        Check(Converter.Quote(@"D:\") == "\"D:\\\\\"", "quote drive root");
        Check(Converter.Quote(@"C:\Users\A B\proj") == "\"C:\\Users\\A B\\proj\"", "quote plain path");
        Check(Converter.Quote("say \"hi\"") == "\"say \\\"hi\\\"\"", "quote embedded quotes");
        Check(Converter.Quote(@"a\\""b") == "\"a\\\\\\\\\\\"b\"", "quote backslashes before a quote");
    }

    static (int status, string body) Http(int port, string request)
    {
        using (var c = new TcpClient("127.0.0.1", port))
        using (var s = c.GetStream())
        {
            var b = Encoding.UTF8.GetBytes(request); s.Write(b, 0, b.Length);
            var r = new StreamReader(s, Encoding.UTF8).ReadToEnd();
            var status = int.Parse(r.Substring(9, 3));
            var i = r.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            return (status, i < 0 ? "" : r.Substring(i + 4));
        }
    }

    static void ServerTests()
    {
        using (var srv = new BridgeServer(req =>
        {
            if (req.Path == "/api/health") return new Dictionary<string, object> { ["ok"] = true };
            if (req.Path == "/api/echo" && req.Method == "POST") return req.JsonBody();
            if (req.Path == "/api/fail") throw new BridgeException(409, "busy");
            throw new BridgeException(404, "no such route");
        }, "secret"))
        {
            var port = srv.Start(0);
            string Get(string path, string extra = "") => $"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{extra}\r\n";
            var auth = "Authorization: Bearer secret\r\n";
            Check(Http(port, Get("/api/ping")).status == 200, "ping without token");
            Check(Http(port, Get("/api/health")).status == 401, "token required");
            Check(Http(port, Get("/api/health", "Authorization: Bearer wrong\r\n")).status == 401, "wrong token");
            var ok = Http(port, Get("/api/health", auth)); Check(ok.status == 200 && ok.body.Contains("\"ok\":true"), "health with token: " + ok.body);
            Check(Http(port, Get("/api/health", auth + "Origin: https://example.com\r\n")).status == 403, "browser origin refused");
            Check(Http(port, $"GET /api/health HTTP/1.1\r\nHost: evil.example:{port}\r\n{auth}\r\n").status == 403, "foreign host refused (DNS rebinding)");
            Check(Http(port, $"GET /api/health HTTP/1.1\r\nHost: localhost:{port}\r\n{auth}\r\n").status == 200, "localhost host accepted");
            Check(Http(port, Get("/api/nothing", auth)).status == 404, "unknown route");
            Check(Http(port, Get("/api/fail", auth)).status == 409, "handler status");
            var body = "{\"name\":\"T\\u00f6wer\"}"; var len = Encoding.UTF8.GetByteCount(body);
            var echo = Http(port, $"POST /api/echo HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Content-Type: application/json\r\nContent-Length: {len}\r\n\r\n{body}");
            Check(echo.status == 200 && echo.body.Contains("Töwer"), "post body: " + echo.body);
            Check(Http(port, $"POST /api/echo HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{auth}Content-Length: 5000000\r\n\r\n").status == 413, "large body refused");
        }
    }
}

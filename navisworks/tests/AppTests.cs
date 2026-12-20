// Tests for the parts behind the BIMja tab's buttons that need no Navisworks: .BIMjaApp project files, what the add-in
// remembers, finding and addressing the rendering studio on this PC, the local HTTP client and the material list for
// "Sync from Navisworks". MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using BIMja.NavisworksBridge.Core;

static class AppTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL " + what); } }

    public static int Run(string dir)
    {
        failures = 0;
        var root = Path.Combine(dir, "app-tests"); if (Directory.Exists(root)) Directory.Delete(root, true); Directory.CreateDirectory(root);

        // ---- project files
        Check(AppProject.SafeName("Tower: phase 2/ARC*") == "Tower- phase 2-ARC" && AppProject.SafeName("  ..") == "Project" && AppProject.SafeName("-(a)") == "a)" && AppProject.SafeName(new string('x', 200)).Length == 80, "safe project names: " + AppProject.SafeName("Tower: phase 2/ARC*") + " | " + AppProject.SafeName("-(a)"));
        var a = Path.Combine(root, "01-arc.bimja"); var b = Path.Combine(root, "02-str.bimja"); File.WriteAllText(a, "x"); File.WriteAllText(b, "x");
        var file = Path.Combine(root, "sub", "Tower" + AppProject.Extension);
        new AppProject { Name = "Tower", NavisworksFile = Path.Combine(root, "tower.nwd"), ProjectFolder = root, Batches = "models", Exports = new List<string> { a, b } }.Write(file);
        var p = AppProject.Read(file);
        Check(p.Name == "Tower" && p.StudioProject == "Tower" && p.NavisworksFile.EndsWith("tower.nwd") && p.Batches == "models" && p.Exports.SequenceEqual(new[] { a, b }) && p.ProjectFolder == root, "project file round trip");
        Check(File.ReadAllText(file).Contains("\"format\": \"bimja-app\"") || File.ReadAllText(file).Contains("\"format\":\"bimja-app\""), "project file says what it is");
        var bad = Path.Combine(root, "bad" + AppProject.Extension); File.WriteAllText(bad, "{\"format\":\"something else\"}");
        bool threw = false; try { AppProject.Read(bad); } catch (FormatException e) { threw = e.Message.Contains("not a BIMja project"); } Check(threw, "a file of another kind is refused");
        File.WriteAllText(bad, "not json"); threw = false; try { AppProject.Read(bad); } catch (FormatException) { threw = true; } Check(threw, "a broken file is refused");
        File.WriteAllText(bad, "{\"format\":\"bimja-app\",\"version\":2}"); threw = false; try { AppProject.Read(bad); } catch (FormatException e) { threw = e.Message.Contains("newer"); } Check(threw, "a newer project version is refused with the reason");
        threw = false; try { AppProject.Read(Path.Combine(root, "missing" + AppProject.Extension)); } catch (FormatException) { threw = true; } Check(threw, "a missing file is reported");

        // ---- what the add-in remembers
        var state = Path.Combine(root, "state", "navisworks-app.json");
        Check(AppState.LastExport(state, "C:\\m\\tower.nwd") == null && AppState.Recent(state).Count == 0, "nothing remembered at first");
        AppState.SetLastExport(state, "C:\\m\\tower.nwd", root, new[] { a, b, Path.Combine(root, "gone.bimja") }, "models");
        AppState.SetLastExport(state, "untitled:Other", root, new[] { b }, "whole");
        var last = AppState.LastExport(state, "C:\\m\\tower.nwd");
        Check(last != null && last.Value.dir == root && last.Value.batches == "models" && last.Value.files.SequenceEqual(new[] { a, b }), "last export per document, files that are gone left out");
        Check(AppState.LastExport(state, "untitled:Other").Value.batches == "whole", "a second document keeps its own export");
        AppState.AddRecent(state, file); AppState.AddRecent(state, bad); AppState.AddRecent(state, file);
        var recent = AppState.Recent(state);
        Check(recent.Count == 2 && recent[0] == Path.GetFullPath(file) && recent[1] == Path.GetFullPath(bad), "recent projects: newest first, no doubles");
        File.Delete(bad); Check(AppState.Recent(state).Count == 1, "a deleted project leaves the recent list");
        File.WriteAllText(state, "{ broken"); Check(AppState.LastExport(state, "x") == null, "a broken state file is ignored");

        // ---- Send / Update: what changed since the last export
        ExportSignature Sig(params string[] ids) { var g = new ExportSignature().Add("bimja").Add("0.3.1").Add("models").Add("light").Add(0.05); foreach (var id in ids) g.AddItem(id, 0.5, 0.5, 0.5, 0); return g; }
        var s1 = Sig("a", "b", "c").Value;
        Check(s1 == Sig("a", "b", "c").Value && s1.StartsWith("v1:3:"), "the same items give the same signature: " + s1);
        Check(s1 != Sig("a", "b").Value && s1 != Sig("a", "c", "b").Value && s1 != Sig("a", "b", "d").Value, "another item, order or count changes the signature");
        Check(new ExportSignature().AddItem("a", 0.5, 0.5, 0.5, 0).Value != new ExportSignature().AddItem("a", 0.5, 0.5, 0.6, 0).Value && new ExportSignature().AddItem("a", 0.5, 0.5, 0.5, 0).Value != new ExportSignature().AddItem("a", 0.5, 0.5, 0.5, 0.3).Value, "a colour or transparency change changes the signature");
        Check(new ExportSignature().Add("ab").Add("c").Value != new ExportSignature().Add("a").Add("bc").Value && new ExportSignature().Add((string)null).Value != new ExportSignature().Add("").Value, "values do not run into each other");
        Check(new ExportSignature().Add(1.0000001).Value == new ExportSignature().Add(1.0).Value && new ExportSignature().Add(1.001).Value != new ExportSignature().Add(1.0).Value, "noise below a micro-unit is ignored");
        var state2 = Path.Combine(root, "state2", "navisworks-app.json");
        Check(AppState.Parts(state2, "C:\\m\\tower.nwd").Count == 0, "no parts remembered at first");
        AppState.SetParts(state2, "C:\\m\\tower.nwd", new[] { new KnownPart { Name = "ARC.nwc", Signature = "v1:3:aa", File = a }, new KnownPart { Name = "STR.nwc", Signature = "v1:9:bb", File = b }, new KnownPart { Name = "MEP.nwc", Signature = "v1:1:cc", File = Path.Combine(root, "gone.bimja") } });
        AppState.SetParts(state2, "C:\\m\\tower.nwd", new[] { new KnownPart { Name = "STR.nwc", Signature = "v1:9:dd", File = b } });
        AppState.SetParts(state2, "untitled:Other", new[] { new KnownPart { Name = "ARC.nwc", Signature = "v1:1:zz", File = a } });
        var parts = AppState.Parts(state2, "C:\\m\\tower.nwd");
        Check(parts.Count == 2 && parts["ARC.nwc"].Signature == "v1:3:aa" && parts["STR.nwc"].Signature == "v1:9:dd" && parts["STR.nwc"].File == b, "parts per document: the newer one replaces, the others stay, a file that is gone is left out");
        Check(AppState.Parts(state2, "untitled:Other")["ARC.nwc"].Signature == "v1:1:zz", "a second document keeps its own parts");
        AppState.SetLastExport(state2, "C:\\m\\tower.nwd", root, new[] { a }, "models");
        Check(AppState.Parts(state2, "C:\\m\\tower.nwd").Count == 2 && AppState.LastExport(state2, "C:\\m\\tower.nwd").Value.files.Count == 1, "parts and the last export live side by side");

        // ---- material assignments for the studio's sync
        var asg = new MaterialAssignments();
        for (int k = 0; k < 5; k++) asg.Add(new[] { "Site.nwd", "Roads.nwc", "Carriageway" }, null, "Asphalt - Wet");
        asg.Add(new[] { "Site.nwd", "Roads.nwc" }, "Kerb 1", "Concrete - Cast"); asg.Add(new[] { "Site.nwd", "Roads.nwc" }, "Kerb 2", "Concrete - Cast"); asg.Add(new[] { "Site.nwd" }, null, " ");
        var rows = asg.ToJson(10, out var cut).Cast<Dictionary<string, object>>().ToList();
        Check(asg.Count == 3 && !cut && rows.Count == 3 && (string)rows[0]["tree"] == "Site.nwd / Roads.nwc / Carriageway" && (string)rows[0]["material"] == "Asphalt - Wet" && (long)rows[0]["items"] == 5 && !rows[0].ContainsKey("item"), "a branch with a material: " + Json.Write(rows[0]));
        Check((string)rows[1]["tree"] == "Site.nwd / Roads.nwc" && (string)rows[1]["item"] == "Kerb 1" && (string)rows[2]["item"] == "Kerb 2", "single items keep their name next to their branch");
        Check(asg.ToJson(2, out cut).Count == 2 && cut, "a long list is cut and says so");
        var named = new MaterialList(); named.Add("Asphalt - Wet", 0.2, 0.2, 0.2, 1);
        named.Describe("Asphalt - Wet", new Dictionary<string, object> { ["Category"] = "Sitework" }); named.Describe("Asphalt - Wet", new Dictionary<string, object> { ["Category"] = "Other" }); named.Describe("None", new Dictionary<string, object>());
        var first = (Dictionary<string, object>)named.ToJson()[0];
        Check(named.Described("Asphalt - Wet") && !named.Described("None") && first["info"] is Dictionary<string, object> inf && (string)inf["Category"] == "Sitework" && named.InfoJson().Count == 1, "what Navisworks says about a material travels with it (first one kept)");

        // ---- the studio on this PC
        var sf = Path.Combine(root, "studio.json");
        Check(StudioLink.Read(sf) == null, "no studio file, no studio");
        File.WriteAllText(sf, "{\"base\":\"http://127.0.0.1:7788\",\"token\":\"tok en/+\",\"pid\":4242}");
        var s = StudioLink.Read(sf, pid => pid == 4242);
        Check(s != null && s.Base == "http://127.0.0.1:7788" && s.Pid == 4242, "studio file read");
        Check(StudioLink.Read(sf, pid => false) == null, "a studio whose process ended is not used");
        File.WriteAllText(sf, "{\"base\":\"http://example.com:7788\",\"token\":\"t\",\"pid\":1}"); Check(StudioLink.Read(sf, pid => true) == null, "a studio address that is not this PC is refused");
        File.WriteAllText(sf, "{\"base\":\"https://127.0.0.1:7788\",\"token\":\"t\",\"pid\":1}"); Check(StudioLink.Read(sf, pid => true) == null, "only plain http on 127.0.0.1");
        File.WriteAllText(sf, "garbage"); Check(StudioLink.Read(sf, pid => true) == null, "a broken studio file is ignored");
        var url = StudioLink.PageUrl(s, "Tower A (rev 2)", new[] { a, b, a }, "video");
        Check(url == "http://127.0.0.1:7788/render.html?project=Tower%20A%20%28rev%202%29&open=01-arc.bimja,02-str.bimja&mode=video#token=tok%20en%2F%2B", "studio link: " + url);
        Check(StudioLink.PageUrl(s) == "http://127.0.0.1:7788/render.html#token=tok%20en%2F%2B" && !StudioLink.PageUrl(s).Split('#')[0].Contains("tok"), "the token is only after #");
        var env = StudioLink.StartEnvironment("Tower", new[] { a, b }, "D:\\more");
        Check(env["BIMJA_STUDIO_PROJECT"] == "Tower" && env["BIMJA_STUDIO_OPEN"] == "01-arc.bimja,02-str.bimja" && env["BIMJA_FILES"] == root + ";D:\\more", "start environment: " + string.Join(" | ", env.Select(kv => kv.Key + "=" + kv.Value)));
        Check(StudioLink.StartEnvironment(null, null).Count == 0, "nothing to pass, nothing set");
        var install = Path.Combine(root, "install.json"); var home = Path.Combine(root, "bimja-render"); Directory.CreateDirectory(home);
        File.WriteAllText(install, Json.Write(new Dictionary<string, object> { ["root"] = home }));
        Check(StudioLink.InstallRoot(install, k => null) == null, "an install folder without the start file is not used");
        File.WriteAllText(StudioLink.StartScript(home), "@echo off");
        Check(StudioLink.InstallRoot(install, k => null) == home, "install folder found from the installer's note");
        Check(StudioLink.InstallRoot(Path.Combine(root, "none.json"), k => k == "BIMJA_RENDER_HOME" ? home : null) == home, "BIMJA_RENDER_HOME wins");

        // ---- local HTTP (the add-in to the studio): this PC only
        Check(!LocalHttp.IsLocal("http://example.com:80") && !LocalHttp.IsLocal("https://127.0.0.1:1") && LocalHttp.IsLocal("http://127.0.0.1:7788") && LocalHttp.IsLocal("http://localhost:7788") && !LocalHttp.IsLocal("nonsense"), "only http://127.0.0.1 counts as local");
        var refused = LocalHttp.Get("http://example.com:80", "/"); Check(!refused.Ok && refused.Error != null && refused.Error.Contains("127.0.0.1"), "a call to another host is refused before anything is sent");
        using (var srv = new BridgeServer(req =>
        {
            if (req.Path == "/api/render-studio/live" && req.Method == "POST") { var j = req.JsonBody(); return new Dictionary<string, object> { ["tabs"] = 2, ["action"] = Json.GetString(j, "action"), ["n"] = ((List<object>)j["files"]).Count, ["project"] = Json.GetString(j, "project") }; }
            if (req.Path == "/api/health") return new Dictionary<string, object> { ["ok"] = true, ["name"] = "bimja-render-agent" };
            throw new BridgeException(404, "no such route");
        }, "secret"))
        {
            var port = srv.Start(0); var studio = new StudioInfo { Base = "http://127.0.0.1:" + port, Token = "secret", Pid = 1 };
            var h = LocalHttp.Get(studio.Base, "/api/health", "secret"); Check(h.Ok && h.Body.Contains("bimja-render-agent"), "GET with the token: " + h.Status + " " + h.Error);
            Check(LocalHttp.Get(studio.Base, "/api/health", "wrong").Status == 401, "a wrong token is refused by the server");
            var n = StudioLink.Notify(studio, "update", new[] { a, b }, "Tower");
            var o = n.Ok ? (IDictionary<string, object>)Json.Parse(n.Body) : null;
            Check(o != null && Json.GetNumber(o, "tabs", 0) == 2 && Json.GetString(o, "action") == "update" && Json.GetNumber(o, "n", 0) == 2 && Json.GetString(o, "project") == "Tower", "notify the studio: " + n.Status + " " + n.Body + n.Error);
        }
        var dead = LocalHttp.Get("http://127.0.0.1:9", "/api/health", null, 500); Check(!dead.Ok && dead.Error != null, "nothing listening is an error, not a crash");

        // ---- materials for "Sync from Navisworks"
        var m = new MaterialList();
        for (int i = 0; i < 5; i++) m.Add("Concrete", 0.6, 0.6, 0.6, 1);
        m.Add("Concrete", 1, 0, 0, 1); m.Add("Glass", 0.5, 0.7, 0.9, 0.3); m.Add("Glass", 0.5, 0.7, 0.9, 0.3); m.Add(null, 1, 1, 1, 1); m.Add("  ", 1, 1, 1, 1);
        var list = m.ToJson().Cast<Dictionary<string, object>>().ToList();
        Check(m.Items == 10 && m.Unnamed == 2 && m.Count == 2 && list.Count == 2, "materials counted by name");
        Check((string)list[0]["name"] == "Concrete" && (string)list[0]["color"] == "#999999" && (long)list[0]["items"] == 6 && ((List<object>)list[0]["colours"]).Count == 2, "the most common colour stands for the material: " + Json.Write(list[0]));
        Check((string)list[1]["name"] == "Glass" && (string)list[1]["color"] == GlbWriter.Hex(new[] { 0.5, 0.7, 0.9 }) && (double)list[1]["opacity"] == 0.3, "glass keeps its opacity: " + Json.Write(list[1]));
        return failures;
    }
}

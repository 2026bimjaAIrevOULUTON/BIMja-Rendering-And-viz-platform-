// Tests for render requests, renderer ids and render jobs (Core/RenderJobs.cs). No Navisworks needed. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using BIMja.NavisworksBridge.Core;

static class RenderTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL render: " + what); } }
    static IDictionary<string, object> J(string s) => (IDictionary<string, object>)Json.Parse(s);
    static string Refused(string json) { try { RenderRequest.Parse(J(json)); return null; } catch (BridgeException e) { return e.Message; } }

    /// <summary>Returns the number of failed checks.</summary>
    public static int Run(string dir)
    {
        // requests
        var r = RenderRequest.Parse(J("{\"kind\":\"stills\",\"name\":\"Lobby views!\",\"shots\":[{\"viewpoint\":\"Walk in/Entrance\"},{\"viewpoint\":\"Hero\",\"name\":\"hero\"},{\"name\":\"hero\",\"position\":[1,2,3],\"rotation\":[0,0,0,2],\"fov_v_deg\":40},{\"current\":true}]}"));
        Check(r.Name == "Lobby-views" && r.Width == 1920 && r.Height == 1080 && r.Format == "png" && r.Renderer == "autodesk", "defaults and safe name: " + r.Name);
        Check(r.Shots.Select(s => s.Name).SequenceEqual(new[] { "Walk-in-Entrance", "hero", "hero-2", "current-view" }), "shot names unique: " + string.Join(",", r.Shots.Select(s => s.Name)));
        Check(r.Shots[2].Rotation[3] == 1 && r.Shots[2].FovDeg == 40 && r.Shots[3].Current, "rotation normalised, fov, current view");
        var f = RenderRequest.Parse(J("{\"kind\":\"frames\",\"fps\":30,\"renderer\":\"viewport\",\"anti_alias\":8,\"format\":\"jpg\",\"shots\":[{\"position\":[0,0,1.7],\"rotation\":[0.7071,0,0,0.7071]},{\"position\":[0,1,1.7],\"rotation\":[0.7071,0,0,0.7071]}]}"));
        Check(f.Shots[0].Name == "frame_00000" && f.Shots[1].Name == "frame_00001" && f.Fps == 30 && f.AntiAlias == 8 && f.Format == "jpg", "frames numbered");
        var a = RenderRequest.Parse(J("{\"kind\":\"animation\",\"animation\":\"Flythrough\",\"format\":\"avi\"}"));
        Check(a.Kind == "animation" && a.Shots.Count == 0, "animation request");
        Check(RenderRequest.ImageFormatId("jpg") == "lcodpexjpg" && RenderRequest.ImageFormatId("png") == "lcodpexpng", "image format ids");
        Check(RenderRequest.AnimationFormatId("avi") == "lcodpavi" && RenderRequest.AnimationFormatId("png") == "image_anim_adapter_lcodpexpng", "animation format ids");
        foreach (var bad in new[] {
            "{\"kind\":\"movie\",\"shots\":[{\"current\":true}]}", "{\"shots\":[]}", "{\"width\":8,\"shots\":[{\"current\":true}]}", "{\"width\":9000,\"shots\":[{\"current\":true}]}",
            "{\"format\":\"avi\",\"shots\":[{\"current\":true}]}", "{\"renderer\":\"cycles\",\"shots\":[{\"current\":true}]}", "{\"renderer_id\":\"a b\",\"shots\":[{\"current\":true}]}",
            "{\"anti_alias\":3,\"shots\":[{\"current\":true}]}", "{\"fps\":120,\"shots\":[{\"current\":true}]}", "{\"out_dir\":\"renders\",\"shots\":[{\"current\":true}]}",
            "{\"shots\":[{\"position\":[1,2],\"rotation\":[0,0,0,1]}]}", "{\"shots\":[{\"position\":[1,2,3],\"rotation\":[0,0,0,0]}]}", "{\"shots\":[{\"position\":[1,2,3],\"rotation\":[0,0,0,1],\"fov_v_deg\":0}]}",
            "{\"shots\":[{\"current\":true,\"viewpoint\":\"A\"}]}", "{\"kind\":\"animation\"}", "{\"shots\":[\"Hero\"]}" })
            Check(Refused(bad) != null, "refused: " + bad);

        // renderer ids: viewport fixed, autodesk learned from the Image Export dialog, dialog leaves the setting alone
        var file = Path.Combine(dir, "render-settings", "navisworks-render.json"); if (File.Exists(file)) File.Delete(file);
        Check(Renderers.LearnedAutodesk(file) == null, "nothing learned yet");
        Check(Renderers.Resolve(f, null) == Renderers.Viewport, "viewport id");
        bool needLearn = false; try { Renderers.Resolve(r, null); } catch (BridgeException e) { needLearn = e.Status == 409 && e.Message.Contains("Output > Image"); }
        Check(needLearn, "autodesk without a learned id says how to learn it");
        Check(Renderers.Learn(file, "lcodpopengl", "v") == null && !File.Exists(file), "viewport id is not learned as Autodesk");
        Check(Renderers.Learn(file, "lcodpautodesk_test", "23.0") == "lcodpautodesk_test" && Renderers.LearnedAutodesk(file) == "lcodpautodesk_test", "learned id kept");
        Check(Renderers.Resolve(r, Renderers.LearnedAutodesk(file)) == "lcodpautodesk_test", "autodesk uses the learned id");
        Check(Renderers.Resolve(RenderRequest.Parse(J("{\"renderer\":\"dialog\",\"shots\":[{\"current\":true}]}")), "x") == null, "dialog leaves the renderer alone");
        Check(Renderers.Resolve(RenderRequest.Parse(J("{\"renderer_id\":\"lcodpother\",\"shots\":[{\"current\":true}]}")), null) == "lcodpother", "explicit id wins");
        Check(Renderers.IsViewport("LCODPOPENGL") && !Renderers.IsViewport(null), "viewport ids");
        File.WriteAllText(file, "{not json"); Check(Renderers.LearnedAutodesk(file) == null, "broken settings file ignored");

        // cameras: metres -> model units
        var mm = RenderCamera.ToModelUnits(new[] { 1.5, -2, 0.25 }, 0.001); Check(Math.Abs(mm[0] - 1500) < 1e-9 && Math.Abs(mm[1] + 2000) < 1e-9 && Math.Abs(mm[2] - 250) < 1e-9, "metres to millimetres");
        Check(Math.Abs(RenderCamera.FovRadians(180) - Math.PI) < 1e-12, "fov to radians");

        // jobs: one at a time, progress, cancel, outputs
        var renders = Path.Combine(dir, "renders"); if (Directory.Exists(renders)) Directory.Delete(renders, true);
        var jobs = new RenderJobs(); var out1 = RenderFolders.ForJob(renders, r.Name, new DateTime(2026, 12, 15, 10, 0, 0));
        Check(Directory.Exists(out1) && Path.GetFileName(out1) == "Lobby-views-20261215-100000", "job folder: " + out1);
        bool relRefused = false; try { RenderFolders.ForJob(null, "x", DateTime.Now); } catch (BridgeException) { relRefused = true; } Check(relRefused, "no folder refused");
        var j = jobs.Add(r, out1); j.Start("lcodpautodesk_test");
        bool busy = false; try { jobs.Add(f, out1); } catch (BridgeException e) { busy = e.Status == 409; } Check(busy, "one job at a time");
        j.Frame(Path.Combine(out1, "a.png"), 12.5, 1000); j.Frame(Path.Combine(out1, "b.png"), 7.5, 1000);
        var p = j.Public(); Check((int)p["done"] == 2 && (int)p["total"] == 4 && (double)p["seconds_per_frame"] == 10 && Convert.ToDouble(p["eta_seconds"]) == 20 && (string)p["state"] == "running", "progress and eta");
        j.Cancel(); Check(j.CancelRequested && (string)j.Public()["state"] == "running", "cancel waits for the current frame");
        j.Finish(); Check((string)j.Public()["state"] == "cancelled" && jobs.Running() == null, "cancelled");
        var j2 = jobs.Add(f, out1); j2.Start(Renderers.Viewport); j2.Finish("exporter said no"); Check((string)j2.Public()["state"] == "failed" && (string)j2.Public()["error"] == "exporter said no", "failed job");
        Check((string)j2.Public()["frame_pattern"] == "frame_%05d.jpg", "frame pattern");
        Check(jobs.All().Count == 2 && jobs.Get(j.Id) == j, "list and get");
        bool missing = false; try { jobs.Get("nope"); } catch (BridgeException e) { missing = e.Status == 404; } Check(missing, "unknown job 404");
        var queued = jobs.Add(a, out1); queued.Cancel(); Check((string)queued.Public()["state"] == "cancelled", "cancel before start");
        return failures;
    }
}

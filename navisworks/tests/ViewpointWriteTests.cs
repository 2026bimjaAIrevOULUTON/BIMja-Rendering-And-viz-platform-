// Tests for writing saved viewpoints (Core/ViewpointWrite.cs): request checks, the dry-run confirm code, site boxes.
// No Navisworks needed. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using BIMja.NavisworksBridge.Core;

static class ViewpointWriteTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL viewpoint write: " + what); } }
    static IDictionary<string, object> J(string s) => (IDictionary<string, object>)Json.Parse(s);
    static string Refused(string json) { try { ViewpointWriteRequest.Parse(J(json)); return null; } catch (BridgeException e) { return e.Message; } }
    const string Vp = "{\"name\":\"01 Entrance\",\"position\":[115,197.5,1.6],\"rotation\":[0,0,0,2],\"fov_v_deg\":60}";
    const string Vp2 = "{\"name\":\"02 Lobby\",\"position\":[115,202,1.6],\"rotation\":[0.5,0.5,0.5,0.5],\"fov_v_deg\":55}";

    /// <summary>Returns the number of failed checks.</summary>
    public static int Run()
    {
        var body = J("{\"folder\":\"Auto walkthrough\",\"replace\":\"folder\",\"dry_run\":true,\"viewpoints\":[" + Vp + "," + Vp2 + "],\"animation\":{\"name\":\"Walk\",\"duration_s\":42,\"keys\":[" + Vp + "," + Vp2 + "],\"cuts\":[{\"after\":0,\"delay_s\":2}]}}");
        var q = ViewpointWriteRequest.Parse(body);
        Check(q.Folder == "Auto walkthrough" && q.Replace == "folder" && q.DryRun && q.Viewpoints.Count == 2, "parsed");
        Check(q.Viewpoints[0].Rotation[3] == 1 && q.Viewpoints[0].FovDeg == 60 && q.Viewpoints[1].Position[1] == 202, "rotation normalised, values kept");
        Check(q.Animation.Name == "Walk" && q.Animation.Keys.Count == 2 && q.Animation.Cuts[0].After == 0 && q.Animation.Cuts[0].DelaySeconds == 2 && q.Animation.DurationSeconds == 42, "animation");
        var sum = q.Summary(); Check(((string)sum["in_words"]).Contains("2 saved viewpoints") && ((string)sum["in_words"]).Contains("Undo"), "summary in words: " + sum["in_words"]);
        Check(ViewpointWriteRequest.Parse(J("{\"viewpoints\":[" + Vp + "]}")).DryRun, "dry run is the default");
        Check(ViewpointWriteRequest.Parse(J("{\"replace\":true,\"viewpoints\":[" + Vp + "]}")).Replace == "viewpoints", "replace true = same-named viewpoints");

        // confirm code: same request on the same document gives the same code; dry_run and confirm and key order do not matter
        var c1 = ViewpointWriteRequest.ConfirmCode(@"C:\models\a.nwd", body);
        var again = J("{\"confirm\":\"x\",\"dry_run\":false,\"animation\":{\"cuts\":[{\"delay_s\":2,\"after\":0}],\"keys\":[" + Vp + "," + Vp2 + "],\"duration_s\":42,\"name\":\"Walk\"},\"viewpoints\":[" + Vp + "," + Vp2 + "],\"replace\":\"folder\",\"folder\":\"Auto walkthrough\"}");
        Check(c1.Length == 12 && c1.All(Uri.IsHexDigit), "12 hex digits: " + c1);
        Check(ViewpointWriteRequest.ConfirmCode(@"C:\models\a.nwd", again) == c1, "same request, other key order, same code");
        Check(ViewpointWriteRequest.ConfirmCode(@"C:\models\b.nwd", body) != c1, "other document, other code");
        var moved = J(Json.Write(body).Replace("197.5", "197.6")); Check(ViewpointWriteRequest.ConfirmCode(@"C:\models\a.nwd", moved) != c1, "changed camera, other code");

        foreach (var bad in new[] {
            "{}", "{\"viewpoints\":[]}", "{\"viewpoints\":[" + Vp + "," + Vp + "]}", "{\"dry_run\":false,\"viewpoints\":[" + Vp + "]}",
            "{\"viewpoints\":[{\"name\":\"a/b\",\"position\":[0,0,0],\"rotation\":[0,0,0,1]}]}", "{\"viewpoints\":[{\"name\":\"\",\"position\":[0,0,0],\"rotation\":[0,0,0,1]}]}",
            "{\"viewpoints\":[{\"name\":\"a\",\"position\":[0,0],\"rotation\":[0,0,0,1]}]}", "{\"viewpoints\":[{\"name\":\"a\",\"position\":[0,0,0],\"rotation\":[0,0,0,0]}]}",
            "{\"viewpoints\":[{\"name\":\"a\",\"position\":[0,0,0],\"rotation\":[0,0,0,1],\"fov_v_deg\":200}]}", "{\"viewpoints\":[{\"name\":\"a\",\"position\":[1e9,0,0],\"rotation\":[0,0,0,1]}]}",
            "{\"replace\":\"everything\",\"viewpoints\":[" + Vp + "]}", "{\"replace\":\"folder\",\"viewpoints\":[" + Vp + "]}", "{\"folder\":\"a\\\\b\",\"viewpoints\":[" + Vp + "]}",
            "{\"viewpoints\":[" + Vp + "],\"animation\":{\"keys\":[" + Vp + "]}}", "{\"viewpoints\":[" + Vp + "],\"animation\":{\"keys\":[" + Vp + "," + Vp2 + "],\"cuts\":[{\"after\":5,\"delay_s\":1}]}}",
            "{\"viewpoints\":[" + Vp + "],\"animation\":{\"keys\":[" + Vp + "," + Vp2 + "],\"cuts\":[{\"after\":0,\"delay_s\":-1}]}}", "{\"viewpoints\":[" + Vp + "],\"animation\":\"Walk\"}" })
            Check(Refused(bad) != null, "refused: " + bad);
        Check(Refused("{\"dry_run\":false,\"viewpoints\":[" + Vp + "]}").Contains("dry_run: true"), "says how to get a confirm code");

        // site boxes
        var b = SiteFacts.Box(1000, 2000, 0, 1100, 2050, 300, 0.01); Check(b != null && b[0] == 10 && b[3] == 11 && b[5] == 3, "box in metres");
        Check(SiteFacts.Box(1, 0, 0, 0, 1, 1, 1) == null && SiteFacts.Box(double.NaN, 0, 0, 1, 1, 1, 1) == null, "empty or bad box");
        Check(SiteFacts.RevitCategories.Keys.SequenceEqual(SiteFacts.IfcTypes.Keys), "every role has Revit and IFC names");
        return failures;
    }
}

// Tests for the studio requests (Core/StudioWrite.cs): sets, colours, UI automation finds, props and command lists.
// No Navisworks needed. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using BIMja.NavisworksBridge.Core;

static class StudioTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL studio: " + what); } }
    static IDictionary<string, object> J(string s) => (IDictionary<string, object>)Json.Parse(s);
    static string Refused(Action a) { try { a(); return null; } catch (BridgeException e) { return e.Message; } }

    public static int Run()
    {
        // sets: OR of ANDs, a flat condition list is one group, dry run by default
        var body = J("{\"folder\":\"BIMja sets\",\"sets\":[{\"name\":\"Roads\",\"groups\":[[{\"category\":\"Element\",\"property\":\"Category\",\"value\":\"Roads\"}],[{\"category\":\"Item\",\"property\":\"Layer\",\"op\":\"contains\",\"value\":\"ASPHALT\"}]]},{\"name\":\"Walls\",\"groups\":[{\"category\":\"Element\",\"property\":\"Category\",\"value\":\"Walls\"}]},{\"name\":\"Picked\",\"from_selection\":true}]}");
        var q = SetsRequest.Parse(body);
        Check(q.DryRun && q.Folder == "BIMja sets" && q.Replace == "none" && q.Sets.Count == 3, "sets parsed");
        Check(q.Sets[0].Groups.Count == 2 && q.Sets[0].Groups[1][0].Op == "contains" && q.Sets[0].Kind == "search", "OR groups kept");
        Check(q.Sets[1].Groups.Count == 1 && q.Sets[1].Groups[0].Count == 1, "flat condition list = one group");
        Check(q.Sets[2].FromSelection && q.Sets[2].Kind == "selection", "from_selection is a selection set");
        var words = (string)q.Summary()["in_words"]; Check(words.Contains("2 search sets") && words.Contains("1 selection set") && words.Contains("Nothing in the model changes"), "summary: " + words);
        Check(Refused(() => SetsRequest.Parse(J("{\"sets\":[]}"))) != null, "empty sets refused");
        Check(Refused(() => SetsRequest.Parse(J("{\"sets\":[{\"name\":\"A\"}]}"))).Contains("groups"), "set without rules refused");
        Check(Refused(() => SetsRequest.Parse(J("{\"sets\":[{\"name\":\"A\",\"from_selection\":true},{\"name\":\"a\",\"from_selection\":true}]}"))).Contains("twice"), "duplicate names refused");
        Check(Refused(() => SetsRequest.Parse(J("{\"sets\":[{\"name\":\"A\",\"groups\":[[{\"category\":\"Element\",\"property\":\"Category\",\"op\":\"like\",\"value\":\"x\"}]]}]}"))).Contains("op"), "bad op refused");
        Check(Refused(() => SetsRequest.Parse(J("{\"replace\":\"all\",\"sets\":[{\"name\":\"A\",\"from_selection\":true}]}"))).Contains("replace"), "bad replace refused");
        Check(SetsRequest.Parse(J("{\"sets\":[{\"name\":\"A\",\"groups\":[[{\"category\":\"Element\",\"property\":\"Mark\",\"op\":\"has\"}]]}]}")).Sets[0].Groups[0][0].Value == null, "has needs no value");
        // the dry-run code ignores dry_run/confirm and changes with the request
        var b2 = J(Json.Write(body)); b2["dry_run"] = false; b2["confirm"] = "x";
        Check(ViewpointWriteRequest.ConfirmCode("d", body) == ViewpointWriteRequest.ConfirmCode("d", b2), "sets confirm code stable");

        // colours
        var c = ColoursRequest.Parse(J("{\"items\":[{\"set\":\"BIMja sets/Roads\",\"colour\":[0.2,0.2,0.22]},{\"label\":\"Glass\",\"groups\":[[{\"category\":\"Element\",\"property\":\"Category\",\"value\":\"Windows\"}]],\"transparency\":0.6},{\"reset\":true}]}"));
        Check(c.DryRun && c.Items.Count == 3 && c.Items[0].Colour[2] == 0.22 && c.Items[1].Transparency == 0.6 && c.Items[2].Reset && c.Items[2].Set == null, "colours parsed");
        Check(c.Items[0].Label == "BIMja sets/Roads", "label defaults to the set");
        Check(Refused(() => ColoursRequest.Parse(J("{\"items\":[{\"set\":\"A\",\"colour\":[1,2,0]}]}"))).Contains("0 to 1"), "colour range checked");
        Check(Refused(() => ColoursRequest.Parse(J("{\"items\":[{\"set\":\"A\"}]}"))).Contains("colour"), "nothing to do refused");
        Check(Refused(() => ColoursRequest.Parse(J("{\"items\":[{\"colour\":[1,0,0]}]}"))).Contains("set"), "colour with no target refused");

        // UI automation finds
        var u = UiInvokeRequest.Parse(J("{\"find\":{\"name_contains\":\"Assign\",\"control_type\":\"MenuItem\"},\"action\":\"invoke\"}"));
        Check(u.DryRun && u.Find.NameMatches("Assign to Selection", null) && !u.Find.NameMatches("Remove", null) && u.Find.TypeMatches("ControlType.MenuItem") && !u.Find.TypeMatches("ControlType.Button"), "find matches by part of a name and type");
        Check(!UiInvokeRequest.Parse(J("{\"find\":{\"name\":\"Materials\"},\"action\":\"focus\"}")).DryRun, "focus is read only: no dry run");
        Check(Refused(() => UiInvokeRequest.Parse(J("{\"find\":{\"name\":\"x\"},\"action\":\"click_everything\"}"))).Contains("action"), "unknown action refused");
        Check(Refused(() => UiInvokeRequest.Parse(J("{\"action\":\"invoke\"}"))).Contains("find"), "invoke without find refused");
        Check(Refused(() => UiInvokeRequest.Parse(J("{\"find\":{\"control_type\":\"Button\"}}"))).Contains("name"), "find needs a name or id");
        Check(Refused(() => UiInvokeRequest.Parse(J("{\"find\":{\"name\":\"x\"},\"action\":\"set_value\"}"))).Contains("value"), "set_value needs value");
        Check(new UiFind { Name = "Sun" }.NameMatches("sun", null) && new UiFind { AutomationId = "a1" }.NameMatches("", "a1"), "name is case-blind, id exact");

        // props, set paths, signatures, command lists
        Check(Studio.ParseProps(null).Count == Studio.DefaultProps.Length && Studio.ParseProps(J("{\"props\":[\"Element/Category\"]}"))[0].property == "Category", "props");
        Check(Refused(() => Studio.ParseProps(J("{\"props\":[\"Category\"]}"))) != null, "prop without a category refused");
        Check(Studio.SetPath(" BIMja sets / Roads ").SequenceEqual(new[] { "BIMja sets", "Roads" }), "set path split");
        Check(Studio.SignatureKey("Solid", new Dictionary<string, string> { ["b"] = "2", ["a"] = "1" }) == Studio.SignatureKey("Solid", new Dictionary<string, string> { ["a"] = "1", ["b"] = "2" }), "signature key ignores order");
        var cmds = Studio.ParseCommands("<Commands><Command id=\"RoamerGUI_OM_SUN\" displayName=\"Sun\"/><Command id=\"RoamerGUI_OM_RENDER\" displayName=\"Rendering\"/><Group name=\"RoamerGUI_OM_SUN\"/></Commands>", "sun");
        Check(cmds.Count == 1 && (string)cmds[0]["id"] == "RoamerGUI_OM_SUN" && (string)cmds[0]["label"] == "Sun", "commands filtered, de-duplicated");
        Check(Refused(() => { try { Studio.ParseCommands("<!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]><a>&e;</a>", null); } catch (System.Xml.XmlException) { throw new BridgeException(400, "dtd"); } }) == "dtd", "command list refuses DTDs");
        return failures;
    }
}

// Request checks for the studio endpoints (search sets, preview colours, selection, UI automation) that need no Navisworks,
// so they are tested on any OS (navisworks/tests). Navisworks/Studio.cs and Navisworks/UiAutomation.cs use them.
// MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>One search condition: a property (category / property display names) compared with a value.</summary>
    public sealed class StudioCondition
    {
        public string Category, Property, Op, Value;
        public static readonly string[] Ops = { "equals", "contains", "has" };
        public override string ToString() => Op == "has" ? $"{Category} > {Property} exists" : $"{Category} > {Property} {(Op == "equals" ? "=" : "contains")} \"{Value}\"";
    }

    /// <summary>A search set or selection set to create. Groups are OR-ed; the conditions inside a group are AND-ed.</summary>
    public sealed class StudioSetSpec
    {
        public string Name, Kind; public bool FromSelection;
        public List<List<StudioCondition>> Groups = new List<List<StudioCondition>>();
    }

    /// <summary>POST /api/sets/save.</summary>
    public sealed class SetsRequest
    {
        public const int MaxSets = 200, MaxGroups = 400, MaxConditions = 12;
        public string Folder, Replace; public bool DryRun; public string Confirm;
        public List<StudioSetSpec> Sets = new List<StudioSetSpec>();

        public static SetsRequest Parse(IDictionary<string, object> b)
        {
            var q = new SetsRequest
            {
                Folder = Studio.CheckName(Json.GetString(b, "folder", "BIMja sets"), "folder"),
                Replace = Json.GetString(b, "replace", "none"), DryRun = Json.GetBool(b, "dry_run", true), Confirm = Json.GetString(b, "confirm"),
            };
            if (q.Replace != "none" && q.Replace != "folder" && q.Replace != "sets") throw new BridgeException(400, "replace must be none, sets (same-named sets) or folder (the whole folder)");
            if (!(b.TryGetValue("sets", out var v) && v is List<object> l && l.Count > 0)) throw new BridgeException(400, "sets must be a non-empty list");
            if (l.Count > MaxSets) throw new BridgeException(400, $"at most {MaxSets} sets in one request");
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < l.Count; i++)
            {
                var at = $"sets[{i}]"; if (!(l[i] is IDictionary<string, object> d)) throw new BridgeException(400, $"{at} must be an object");
                var s = new StudioSetSpec { Name = Studio.CheckName(Json.GetString(d, "name"), at + ".name"), FromSelection = Json.GetBool(d, "from_selection") };
                s.Kind = Json.GetString(d, "kind", s.FromSelection ? "selection" : "search");
                if (s.Kind != "search" && s.Kind != "selection") throw new BridgeException(400, $"{at}.kind must be search or selection");
                if (!names.Add(s.Name)) throw new BridgeException(400, $"{at}.name \"{s.Name}\" is given twice");
                s.Groups = Studio.ParseGroups(d, at);
                if (s.FromSelection && s.Groups.Count > 0) throw new BridgeException(400, $"{at}: give groups or from_selection, not both");
                if (!s.FromSelection && s.Groups.Count == 0) throw new BridgeException(400, $"{at} needs groups (search conditions) or from_selection: true");
                if (s.FromSelection && s.Kind == "search") throw new BridgeException(400, $"{at}: a set from the selection is a selection set (kind selection)");
                q.Sets.Add(s);
            }
            return q;
        }

        public Dictionary<string, object> Summary()
        {
            int search = Sets.Count(s => s.Kind == "search"), sel = Sets.Count - search;
            var parts = new List<string>();
            if (search > 0) parts.Add($"{search} search set{(search == 1 ? "" : "s")}");
            if (sel > 0) parts.Add($"{sel} selection set{(sel == 1 ? "" : "s")}");
            var words = $"{string.Join(" and ", parts)} in the folder \"{Folder}\" of the Sets window";
            if (Replace == "folder") words += "; an existing folder of that name is replaced as a whole";
            else if (Replace == "sets") words += "; existing sets with the same names there are replaced";
            return new Dictionary<string, object>
            {
                ["folder"] = Folder, ["replace"] = Replace,
                ["sets"] = Sets.Select(s => (object)new Dictionary<string, object> { ["name"] = s.Name, ["kind"] = s.Kind, ["from_selection"] = s.FromSelection, ["groups"] = s.Groups.Count,
                    ["first_rule"] = s.Groups.Count > 0 ? string.Join(" and ", s.Groups[0].Select(c => c.ToString())) : "the current selection" }).ToList(),
                ["in_words"] = words + ". Nothing in the model changes; delete the folder in the Sets window to take it back.",
            };
        }
    }

    /// <summary>One entry of POST /api/appearance/colours.</summary>
    public sealed class ColourSpec
    {
        public string Label, Set; public bool Reset; public double[] Colour; public double Transparency = -1;
        public List<List<StudioCondition>> Groups = new List<List<StudioCondition>>();
    }

    /// <summary>POST /api/appearance/colours: Navisworks colour and transparency overrides (Override Color / Transparency), or a reset.</summary>
    public sealed class ColoursRequest
    {
        public bool DryRun; public string Confirm; public List<ColourSpec> Items = new List<ColourSpec>();

        public static ColoursRequest Parse(IDictionary<string, object> b)
        {
            var q = new ColoursRequest { DryRun = Json.GetBool(b, "dry_run", true), Confirm = Json.GetString(b, "confirm") };
            if (!(b.TryGetValue("items", out var v) && v is List<object> l && l.Count > 0)) throw new BridgeException(400, "items must be a non-empty list");
            if (l.Count > SetsRequest.MaxSets) throw new BridgeException(400, $"at most {SetsRequest.MaxSets} items in one request");
            for (int i = 0; i < l.Count; i++)
            {
                var at = $"items[{i}]"; if (!(l[i] is IDictionary<string, object> d)) throw new BridgeException(400, $"{at} must be an object");
                var c = new ColourSpec { Label = Json.GetString(d, "label"), Set = Json.GetString(d, "set"), Reset = Json.GetBool(d, "reset"), Groups = Studio.ParseGroups(d, at) };
                if (c.Set != null && c.Groups.Count > 0) throw new BridgeException(400, $"{at}: give set or groups, not both");
                if (d.TryGetValue("colour", out var col) && col != null)
                {
                    if (!(col is List<object> cl && cl.Count == 3 && cl.All(x => x is double n && n >= 0 && n <= 1))) throw new BridgeException(400, $"{at}.colour must be [r, g, b], each 0 to 1");
                    c.Colour = cl.Select(x => (double)x).ToArray();
                }
                if (d.TryGetValue("transparency", out var t) && t is double td) { if (td < 0 || td > 1) throw new BridgeException(400, $"{at}.transparency must be 0 to 1"); c.Transparency = td; }
                if (!c.Reset && c.Colour == null && c.Transparency < 0) throw new BridgeException(400, $"{at} needs colour, transparency or reset: true");
                if (!c.Reset && c.Set == null && c.Groups.Count == 0) throw new BridgeException(400, $"{at} needs set (\"Folder/Name\" in the Sets window) or groups");
                c.Label = c.Label ?? c.Set ?? (c.Groups.Count > 0 ? string.Join(" and ", c.Groups[0].Select(x => x.ToString())) : "the whole model");
                q.Items.Add(c);
            }
            return q;
        }
    }

    /// <summary>How UI automation finds a control: by name, part of a name or automation id, with a control type and an index.</summary>
    public sealed class UiFind
    {
        public string Name, NameContains, AutomationId, ControlType; public int Index;
        public static UiFind Parse(object o, string at)
        {
            if (o == null) return null;
            if (!(o is IDictionary<string, object> d)) throw new BridgeException(400, $"{at} must be an object: {{ name | name_contains | automation_id, control_type, index }}");
            var f = new UiFind { Name = Json.GetString(d, "name"), NameContains = Json.GetString(d, "name_contains"), AutomationId = Json.GetString(d, "automation_id"), ControlType = Json.GetString(d, "control_type"), Index = (int)Json.GetNumber(d, "index", 0) };
            if (f.Name == null && f.NameContains == null && f.AutomationId == null) throw new BridgeException(400, $"{at} needs name, name_contains or automation_id");
            if (f.Index < 0 || f.Index > 500) throw new BridgeException(400, $"{at}.index must be 0 to 500");
            return f;
        }
        public bool NameMatches(string name, string automationId) =>
            (Name == null || string.Equals(name, Name, StringComparison.OrdinalIgnoreCase)) &&
            (NameContains == null || (name ?? "").IndexOf(NameContains, StringComparison.OrdinalIgnoreCase) >= 0) &&
            (AutomationId == null || string.Equals(automationId, AutomationId, StringComparison.Ordinal));
        public bool TypeMatches(string controlType) => ControlType == null || string.Equals(StripType(controlType), StripType(ControlType), StringComparison.OrdinalIgnoreCase);
        static string StripType(string t) => (t ?? "").Replace("ControlType.", "");
        public Dictionary<string, object> ToJson() => new Dictionary<string, object> { ["name"] = Name, ["name_contains"] = NameContains, ["automation_id"] = AutomationId, ["control_type"] = ControlType, ["index"] = Index };
    }

    /// <summary>POST /api/ui/invoke.</summary>
    public sealed class UiInvokeRequest
    {
        public static readonly string[] Actions = { "invoke", "select", "toggle", "expand", "collapse", "set_value", "focus", "context_menu", "keys", "none" };
        public static readonly string[] ReadOnly = { "none", "focus" };
        public UiFind Find, Within; public string Action, Value, Keys, Confirm; public int TimeoutMs; public bool DryRun;

        public static UiInvokeRequest Parse(IDictionary<string, object> b)
        {
            var q = new UiInvokeRequest
            {
                Find = UiFind.Parse(b.TryGetValue("find", out var f) ? f : null, "find"), Within = UiFind.Parse(b.TryGetValue("within", out var w) ? w : null, "within"),
                Action = Json.GetString(b, "action", "invoke"), Value = Json.GetString(b, "value"), Keys = Json.GetString(b, "keys"),
                TimeoutMs = (int)Json.GetNumber(b, "timeout_ms", 5000), Confirm = Json.GetString(b, "confirm"),
            };
            if (!Actions.Contains(q.Action)) throw new BridgeException(400, "action must be one of " + string.Join(", ", Actions));
            q.DryRun = !ReadOnly.Contains(q.Action) && Json.GetBool(b, "dry_run", true);
            if (q.Find == null && q.Action != "keys") throw new BridgeException(400, "find is required: { name | name_contains | automation_id, control_type, index }");
            if (q.Action == "set_value" && q.Value == null) throw new BridgeException(400, "set_value needs value");
            if (q.Action == "keys" && string.IsNullOrEmpty(q.Keys)) throw new BridgeException(400, "keys needs keys, in SendKeys form (for example ^z or {ENTER})");
            if (q.Keys != null && q.Keys.Length > 200) throw new BridgeException(400, "keys is longer than 200 characters");
            if (q.TimeoutMs < 0 || q.TimeoutMs > 60000) throw new BridgeException(400, "timeout_ms must be 0 to 60000");
            return q;
        }
    }

    public static class Studio
    {
        /// <summary>A set or folder name: one line, no slash (folders are given separately), up to 120 characters.</summary>
        public static string CheckName(string s, string at)
        {
            if (string.IsNullOrWhiteSpace(s)) throw new BridgeException(400, $"{at} is required");
            s = s.Trim(); if (s.Length > 120) throw new BridgeException(400, $"{at} is longer than 120 characters");
            if (s.Any(char.IsControl)) throw new BridgeException(400, $"{at} has control characters");
            return s;
        }

        /// <summary>A set path "Folder/Sub/Name" split on / into its parts.</summary>
        public static string[] SetPath(string path)
        {
            var parts = (path ?? "").Split('/').Select(p => p.Trim()).Where(p => p.Length > 0).ToArray();
            if (parts.Length == 0) throw new BridgeException(400, "set must be a set's name or its path \"Folder/Name\" in the Sets window");
            return parts;
        }

        /// <summary>groups: [[{category, property, op, value}, ...], ...] (OR of ANDs). A flat list of conditions is one group.</summary>
        public static List<List<StudioCondition>> ParseGroups(IDictionary<string, object> d, string at)
        {
            var groups = new List<List<StudioCondition>>();
            if (!d.TryGetValue("groups", out var v) || v == null) return groups;
            if (!(v is List<object> l)) throw new BridgeException(400, $"{at}.groups must be a list of condition lists");
            if (l.Count > 0 && l.All(x => x is IDictionary<string, object>)) l = new List<object> { l };
            if (l.Count > SetsRequest.MaxGroups) throw new BridgeException(400, $"{at}.groups: at most {SetsRequest.MaxGroups} groups");
            for (int g = 0; g < l.Count; g++)
            {
                if (!(l[g] is List<object> cl && cl.Count > 0)) throw new BridgeException(400, $"{at}.groups[{g}] must be a non-empty list of conditions");
                if (cl.Count > SetsRequest.MaxConditions) throw new BridgeException(400, $"{at}.groups[{g}]: at most {SetsRequest.MaxConditions} conditions");
                var group = new List<StudioCondition>();
                for (int i = 0; i < cl.Count; i++)
                {
                    var ca = $"{at}.groups[{g}][{i}]"; if (!(cl[i] is IDictionary<string, object> c)) throw new BridgeException(400, $"{ca} must be an object");
                    var cond = new StudioCondition { Category = Json.GetString(c, "category"), Property = Json.GetString(c, "property"), Op = Json.GetString(c, "op", "equals"), Value = c.TryGetValue("value", out var val) && val != null ? Convert.ToString(val, System.Globalization.CultureInfo.InvariantCulture) : null };
                    if (cond.Category == null || cond.Property == null) throw new BridgeException(400, $"{ca} needs category and property (display names, for example Element and Category)");
                    if (!StudioCondition.Ops.Contains(cond.Op)) throw new BridgeException(400, $"{ca}.op must be equals, contains or has");
                    if (cond.Op != "has" && string.IsNullOrEmpty(cond.Value)) throw new BridgeException(400, $"{ca}.value is required for {cond.Op}");
                    if ((cond.Value ?? "").Length > 300) throw new BridgeException(400, $"{ca}.value is longer than 300 characters");
                    group.Add(cond);
                }
                groups.Add(group);
            }
            return groups;
        }

        /// <summary>Props to read for component signatures: "Category/Property" pairs.</summary>
        public static readonly string[] DefaultProps = { "Element/Category", "Element/Family", "Element/Type", "Item/Layer", "Item/Type", "Item/Material" };

        /// <summary>IFC spatial containers: walked through, never taken as elements.</summary>
        public static readonly HashSet<string> IfcSpatial = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "IfcProject", "IfcSite", "IfcBuilding", "IfcBuildingStorey", "IfcSpatialZone" };

        public static List<(string category, string property)> ParseProps(IDictionary<string, object> b)
        {
            var list = b != null && b.TryGetValue("props", out var v) && v is List<object> l && l.Count > 0 ? l.Select(x => x as string).ToList() : DefaultProps.ToList();
            if (list.Count > 20) throw new BridgeException(400, "props: at most 20");
            return list.Select((p, i) =>
            {
                var k = p?.IndexOf('/') ?? -1; if (k <= 0 || k == p.Length - 1) throw new BridgeException(400, $"props[{i}] must be \"Category/Property\", for example Element/Category");
                return (p.Substring(0, k), p.Substring(k + 1));
            }).ToList();
        }

        /// <summary>Clamp a number from a request.</summary>
        public static double Clamp(IDictionary<string, object> b, string key, double def, double min, double max)
        {
            var v = Json.GetNumber(b, key, def); if (double.IsNaN(v)) v = def; return Math.Max(min, Math.Min(max, v));
        }

        /// <summary>A component signature key, used to group identical items (same class, same props).</summary>
        public static string SignatureKey(string className, IDictionary<string, string> props) =>
            className + "|" + string.Join("|", props.OrderBy(kv => kv.Key, StringComparer.Ordinal).Select(kv => kv.Key + "=" + kv.Value));

        /// <summary>Navisworks RoamerCommands.xml: command ids with their names (attribute or child element names vary by version).</summary>
        public static List<Dictionary<string, object>> ParseCommands(string xml, string contains, int max = 500)
        {
            var doc = new System.Xml.XmlDocument { XmlResolver = null };
            using (var r = System.Xml.XmlReader.Create(new System.IO.StringReader(xml), new System.Xml.XmlReaderSettings { DtdProcessing = System.Xml.DtdProcessing.Prohibit, XmlResolver = null })) doc.Load(r);
            var outp = new List<Dictionary<string, object>>(); var seen = new HashSet<string>();
            foreach (System.Xml.XmlElement e in doc.GetElementsByTagName("*"))
            {
                var id = e.GetAttribute("id"); if (string.IsNullOrEmpty(id)) id = e.GetAttribute("Id"); if (string.IsNullOrEmpty(id)) id = e.GetAttribute("name");
                if (string.IsNullOrEmpty(id) || !seen.Add(id)) continue;
                var label = new[] { "displayName", "DisplayName", "label", "text", "tooltip", "description" }.Select(a => e.GetAttribute(a)).FirstOrDefault(a => !string.IsNullOrEmpty(a)) ?? "";
                if (contains != null && id.IndexOf(contains, StringComparison.OrdinalIgnoreCase) < 0 && label.IndexOf(contains, StringComparison.OrdinalIgnoreCase) < 0) continue;
                outp.Add(new Dictionary<string, object> { ["id"] = id, ["label"] = label, ["element"] = e.Name });
                if (outp.Count >= max) break;
            }
            return outp;
        }
    }
}

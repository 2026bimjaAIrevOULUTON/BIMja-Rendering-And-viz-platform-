// UI automation inside Navisworks, for the parts its API does not offer (Autodesk materials, sun, lighting, exposure):
//   GET  /api/ui/commands   Navisworks' own command ids (RoamerCommands.xml in the install folder)
//   POST /api/ui/command    run one command by id (undocumented framework call, read by reflection; dry run, then confirm)
//   POST /api/ui/tree       the controls of Navisworks' windows (Windows UI Automation), filtered and capped
//   POST /api/ui/invoke     find one control and press, select, toggle, expand, type or open its menu (dry run, then confirm)
// Only Navisworks' own windows (this process) are searched or touched. UI Automation runs on the bridge's worker thread, never
// on Navisworks' main thread (a UI Automation call from the UI thread into its own windows can hang). Experimental: control
// names depend on the Navisworks version and language, so agents look first (ui/tree) and then act. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Windows.Automation;
using BIMja.NavisworksBridge.Core;

namespace BIMja.NavisworksBridge.Navisworks
{
    public static class UiAutomation
    {
        // ------------------------------------------------------------------ commands
        public static Dictionary<string, object> Commands(string contains)
        {
            var dir = Path.GetDirectoryName(typeof(Autodesk.Navisworks.Api.Document).Assembly.Location) ?? "";
            string file = null;
            try { file = Directory.EnumerateFiles(dir, "RoamerCommands.xml", SearchOption.AllDirectories).OrderBy(f => f.Contains("en-US") ? 0 : 1).FirstOrDefault(); } catch (Exception) { }
            if (file == null) return new Dictionary<string, object> { ["commands"] = new List<object>(), ["note"] = $"RoamerCommands.xml was not found under {dir}; navisworks_ui_tree and navisworks_ui_invoke press ribbon buttons by name instead" };
            return new Dictionary<string, object> { ["file"] = file, ["commands"] = Studio.ParseCommands(File.ReadAllText(file), contains).Cast<object>().ToList() };
        }

        /// <summary>LcRmFrameworkInterface.ExecuteCommand(id, toolbar context), found by reflection in Navisworks' loaded assemblies.</summary>
        static MethodInfo ExecuteMethod(out object context)
        {
            context = null;
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t; try { t = asm.GetTypes().FirstOrDefault(x => x.Name == "LcRmFrameworkInterface"); } catch (ReflectionTypeLoadException e) { t = e.Types.FirstOrDefault(x => x != null && x.Name == "LcRmFrameworkInterface"); } catch (Exception) { continue; }
                if (t == null) continue;
                foreach (var m in t.GetMethods(BindingFlags.Public | BindingFlags.Static).Where(m => m.Name == "ExecuteCommand"))
                {
                    var ps = m.GetParameters();
                    if (ps.Length == 1 && ps[0].ParameterType == typeof(string)) return m;
                    if (ps.Length == 2 && ps[0].ParameterType == typeof(string) && ps[1].ParameterType.IsEnum)
                    {
                        var names = Enum.GetNames(ps[1].ParameterType); var pick = names.FirstOrDefault(n => n.EndsWith("TOOLBAR", StringComparison.OrdinalIgnoreCase)) ?? names[0];
                        context = Enum.Parse(ps[1].ParameterType, pick); return m;
                    }
                }
            }
            return null;
        }

        public static Dictionary<string, object> Command(IDictionary<string, object> b, string documentKey, Func<Func<object>, object> onMain)
        {
            var id = Json.GetString(b, "id") ?? throw new BridgeException(400, "id is required (navisworks_ui_commands lists them)");
            if (id.Length > 200 || id.Any(char.IsControl)) throw new BridgeException(400, "id is not a command id");
            var code = ViewpointWriteRequest.ConfirmCode(documentKey, b);
            var m = ExecuteMethod(out var ctx);
            var r = new Dictionary<string, object> { ["id"] = id, ["available"] = m != null, ["experimental"] = true };
            if (m == null) { r["note"] = "This Navisworks version does not offer its command call to add-ins; press the button by name with navisworks_ui_invoke instead."; return r; }
            if (Json.GetBool(b, "dry_run", true)) { r["dry_run"] = true; r["confirm"] = code; r["in_words"] = $"Runs the Navisworks command {id}, as if its button were pressed. Commands that change the model can be taken back with Undo."; return r; }
            if (Json.GetString(b, "confirm") != code) throw new BridgeException(409, "the request or the open document changed since the dry run; dry-run again and ask the person");
            onMain(() => m.Invoke(null, ctx == null ? new object[] { id } : new[] { id, ctx }));
            r["done"] = true; return r;
        }

        // ------------------------------------------------------------------ tree
        static IEnumerable<AutomationElement> Windows()
        {
            var pid = Process.GetCurrentProcess().Id;
            var cond = new PropertyCondition(AutomationElement.ProcessIdProperty, pid);
            return AutomationElement.RootElement.FindAll(TreeScope.Children, cond).Cast<AutomationElement>();
        }

        static Dictionary<string, object> Describe(AutomationElement e, int depth = -1)
        {
            var c = e.Current; var r = c.BoundingRectangle;
            var d = new Dictionary<string, object>
            {
                ["name"] = c.Name, ["control_type"] = c.ControlType?.ProgrammaticName?.Replace("ControlType.", ""), ["automation_id"] = string.IsNullOrEmpty(c.AutomationId) ? null : c.AutomationId,
                ["enabled"] = c.IsEnabled, ["rect"] = r.IsEmpty ? null : new[] { Math.Round(r.X), Math.Round(r.Y), Math.Round(r.Width), Math.Round(r.Height) },
                ["patterns"] = e.GetSupportedPatterns().Select(p => p.ProgrammaticName.Replace("PatternIdentifiers.Pattern", "").Replace("Identifiers.Pattern", "")).ToList(),
            };
            if (depth >= 0) d["depth"] = depth;
            return d;
        }

        public static Dictionary<string, object> Tree(IDictionary<string, object> b)
        {
            var nameContains = Json.GetString(b, "name_contains"); var type = Json.GetString(b, "control_type");
            int maxDepth = (int)Studio.Clamp(b, "max_depth", 25, 1, 60), maxNodes = (int)Studio.Clamp(b, "max_nodes", 400, 1, 5000);
            var within = UiFind.Parse(b.TryGetValue("within", out var w) ? w : null, "within");
            var filter = new UiFind { NameContains = nameContains, ControlType = type };
            var roots = within == null ? Windows().ToList() : new List<AutomationElement> { FindOne(within, null, 2000) ?? throw new BridgeException(404, "within: no such control in Navisworks' windows") };
            var outp = new List<object>(); int visited = 0; var walker = TreeWalker.ControlViewWalker; var clock = Stopwatch.StartNew();
            void Walk(AutomationElement e, int depth)
            {
                if (outp.Count >= maxNodes || depth > maxDepth || clock.Elapsed.TotalSeconds > 60) return; visited++;
                try
                {
                    var c = e.Current;
                    if (filter.NameMatches(c.Name, c.AutomationId) && filter.TypeMatches(c.ControlType?.ProgrammaticName)) outp.Add(Describe(e, depth));
                }
                catch (ElementNotAvailableException) { return; }
                for (var ch = walker.GetFirstChild(e); ch != null && outp.Count < maxNodes; ch = walker.GetNextSibling(ch)) Walk(ch, depth + 1);
            }
            foreach (var r in roots) Walk(r, 0);
            return new Dictionary<string, object> { ["controls"] = outp, ["visited"] = visited, ["truncated"] = outp.Count >= maxNodes, ["windows"] = roots.Count };
        }

        // ------------------------------------------------------------------ find and act
        static AutomationElement FindOne(UiFind f, UiFind within, int timeoutMs)
        {
            var clock = Stopwatch.StartNew();
            while (true)
            {
                var roots = within == null ? Windows().ToList() : new List<AutomationElement> { FindOne(within, null, 0) }.Where(x => x != null).ToList();
                int seen = 0; AutomationElement hit = null; var walker = TreeWalker.ControlViewWalker; int visited = 0;
                void Walk(AutomationElement e, int depth)
                {
                    if (hit != null || depth > 60 || visited > 50000) return; visited++;
                    try { var c = e.Current; if (f.NameMatches(c.Name, c.AutomationId) && f.TypeMatches(c.ControlType?.ProgrammaticName)) { if (seen == f.Index) { hit = e; return; } seen++; } }
                    catch (ElementNotAvailableException) { return; }
                    for (var ch = walker.GetFirstChild(e); ch != null && hit == null; ch = walker.GetNextSibling(ch)) Walk(ch, depth + 1);
                }
                foreach (var r in roots) { Walk(r, 0); if (hit != null) return hit; }
                if (clock.ElapsedMilliseconds >= timeoutMs) return null;
                Thread.Sleep(250);
            }
        }

        public static Dictionary<string, object> Invoke(UiInvokeRequest q, IDictionary<string, object> body, string documentKey)
        {
            var e = q.Find == null ? null : FindOne(q.Find, q.Within, q.TimeoutMs);
            var r = new Dictionary<string, object> { ["action"] = q.Action, ["found"] = e == null ? null : Describe(e), ["find"] = q.Find?.ToJson(), ["experimental"] = true };
            if (q.Find != null && e == null)
            {
                if (q.Action == "none" || q.Action == "focus") { r["found"] = null; return r; }
                throw new BridgeException(404, "no control matches find in Navisworks' windows: look with navisworks_ui_tree (name_contains) and check that the panel is open");
            }
            if (q.DryRun)
            {
                r["dry_run"] = true; r["confirm"] = ViewpointWriteRequest.ConfirmCode(documentKey, body);
                r["in_words"] = q.Action == "keys" ? $"Types {q.Keys} into Navisworks" + (e != null ? $" at \"{e.Current.Name}\"" : "") : $"{q.Action.Replace('_', ' ')} on \"{e.Current.Name}\" ({e.Current.ControlType?.ProgrammaticName?.Replace("ControlType.", "")}) in Navisworks";
                return r;
            }
            if (!UiInvokeRequest.ReadOnly.Contains(q.Action) && q.Confirm != ViewpointWriteRequest.ConfirmCode(documentKey, body)) throw new BridgeException(409, "the request or the open document changed since the dry run; dry-run again and ask the person");
            try
            {
                switch (q.Action)
                {
                    case "none": break;
                    case "focus": e.SetFocus(); break;
                    case "invoke":
                        if (e.TryGetCurrentPattern(InvokePattern.Pattern, out var inv)) ((InvokePattern)inv).Invoke();
                        else if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out var si)) ((SelectionItemPattern)si).Select();
                        else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out var tg)) ((TogglePattern)tg).Toggle();
                        else throw new BridgeException(409, $"\"{e.Current.Name}\" cannot be pressed (no Invoke pattern); try select, toggle or expand");
                        break;
                    case "select": Pattern<SelectionItemPattern>(e, SelectionItemPattern.Pattern).Select(); break;
                    case "toggle": Pattern<TogglePattern>(e, TogglePattern.Pattern).Toggle(); break;
                    case "expand": Pattern<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern).Expand(); break;
                    case "collapse": Pattern<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern).Collapse(); break;
                    case "set_value": Pattern<ValuePattern>(e, ValuePattern.Pattern).SetValue(q.Value); break;
                    case "context_menu": e.SetFocus(); Thread.Sleep(150); System.Windows.Forms.SendKeys.SendWait("+{F10}"); Thread.Sleep(300); break;
                    case "keys": e?.SetFocus(); Thread.Sleep(100); System.Windows.Forms.SendKeys.SendWait(q.Keys); break;
                }
            }
            catch (BridgeException) { throw; }
            catch (Exception x) { throw new BridgeException(409, $"{q.Action} failed on the control ({x.GetType().Name}: {x.Message}); Navisworks may need to be the window in front"); }
            r["done"] = true; return r;
        }

        static T Pattern<T>(AutomationElement e, AutomationPattern p) where T : BasePattern =>
            e.TryGetCurrentPattern(p, out var o) ? (T)o : throw new BridgeException(409, $"\"{e.Current.Name}\" does not support {typeof(T).Name.Replace("Pattern", "").ToLowerInvariant()}");
    }
}

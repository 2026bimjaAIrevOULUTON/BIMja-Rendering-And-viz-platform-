// Completeness of a Navisworks export (issue #10). The exporter records every selected item that did not make it into
// model.glb, with the reason; BIMja refuses to import an incomplete export until a person or agent accepts it, which
// stamps accepted_incomplete into manifest.json. Pure C#: tested on any OS by navisworks/tests.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>Items left out of an export, with reasons. Keeps the first 200 in full and counts the rest.</summary>
    public sealed class OmissionList
    {
        public const int Keep = 200;
        readonly List<object> _list = new List<object>();
        public int Count { get; private set; }
        public List<object> List => _list;

        public void Add(string id, string name, string reason)
        {
            Count++;
            if (_list.Count < Keep) _list.Add(new Dictionary<string, object> { ["id"] = id, ["name"] = name, ["reason"] = reason });
        }
    }

    public static class ExportCompleteness
    {
        /// <summary>Read manifest.json in an export folder: complete flag, omitted count, and whether it was already accepted.</summary>
        public static bool IsComplete(string exportDir, out int omitted, out bool accepted)
        {
            var m = (IDictionary<string, object>)Json.Parse(File.ReadAllText(Path.Combine(exportDir, "manifest.json")));
            omitted = (int)Json.GetNumber(m, "omitted_count", 0);
            accepted = m.ContainsKey("accepted_incomplete") && m["accepted_incomplete"] != null;
            // Version 1 manifests (before this check) carry no flag: treat them as complete, as they always were.
            return !m.ContainsKey("complete") || Json.GetBool(m, "complete", true);
        }

        /// <summary>Record that someone looked at the omissions and chose to go ahead. Written into manifest.json.</summary>
        public static void Accept(string exportDir, string by, DateTime when)
        {
            var path = Path.Combine(exportDir, "manifest.json");
            var m = (IDictionary<string, object>)Json.Parse(File.ReadAllText(path));
            m["accepted_incomplete"] = new Dictionary<string, object> { ["by"] = string.IsNullOrWhiteSpace(by) ? "user" : by, ["at"] = when.ToUniversalTime().ToString("o") };
            File.WriteAllText(path, Json.Write(m, indent: true), new UTF8Encoding(false));
        }
    }
}

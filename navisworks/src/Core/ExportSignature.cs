// What "Send / Update" compares to send only what changed: one signature per exported batch (a loaded model file), built
// from the items it holds as they are now (which items, in which order, their colour and transparency), the settings
// of the export and the date of the source file. The same signature as last time means the .bimja file written then is
// still right, so the batch is not exported again. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Globalization;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class ExportSignature
    {
        ulong _h = 14695981039346656037UL; // FNV-1a, 64 bit
        long _items;

        void Bytes(ulong v) { for (int k = 0; k < 8; k++) { _h ^= (byte)(v >> (k * 8)); _h *= 1099511628211UL; } }

        public ExportSignature Add(string s)
        {
            if (s == null) { Bytes(0xfffffffffffffffeUL); return this; }
            foreach (var ch in s) { _h ^= (byte)ch; _h *= 1099511628211UL; _h ^= (byte)(ch >> 8); _h *= 1099511628211UL; }
            Bytes((ulong)s.Length); return this;
        }

        public ExportSignature Add(double d) { Bytes((ulong)BitConverter.DoubleToInt64Bits(Math.Round(d, 6))); return this; }
        public ExportSignature Add(long n) { Bytes((ulong)n); return this; }

        /// <summary>One item of the batch, in export order: what identifies it, its colour 0..1 and its transparency 0..1.</summary>
        public ExportSignature AddItem(string identity, double r, double g, double b, double transparency)
        {
            _items++; Add(identity); Add(r); Add(g); Add(b); Add(transparency); return this;
        }

        public long Items => _items;

        /// <summary>For example "v1:1200:9f3c..." (format version, items, hash).</summary>
        public string Value => "v1:" + _items.ToString(CultureInfo.InvariantCulture) + ":" + _h.ToString("x16", CultureInfo.InvariantCulture);
    }

    /// <summary>A batch as it was exported last time: its signature and the .bimja file written for it.</summary>
    public sealed class KnownPart
    {
        public string Name, Signature, File;
    }

    /// <summary>
    /// Material assignments read from Navisworks for the studio's sync: which branch of the selection tree (or which single
    /// item) carries which material now. A branch is named by the display names from the loaded file down to the node.
    /// </summary>
    public sealed class MaterialAssignments
    {
        sealed class Entry { public List<string> Path; public string Name, Item; public long Items; }
        readonly Dictionary<string, Entry> _by = new Dictionary<string, Entry>(StringComparer.Ordinal);

        /// <summary>path: names from the loaded file down to the node that carries the material. item: when the node is one
        /// item with geometry (not a branch), its own name, else null. Called once per item with geometry under the node.</summary>
        public void Add(IList<string> path, string item, string material)
        {
            if (string.IsNullOrWhiteSpace(material) || path == null) return;
            var key = string.Join("\u0001", path) + "\u0002" + (item ?? "") + "\u0002" + material;
            if (!_by.TryGetValue(key, out var e)) _by[key] = e = new Entry { Path = new List<string>(path), Item = item, Name = material };
            e.Items++;
        }

        public int Count => _by.Count;

        /// <summary>[{ tree: "File / Layer / Node", item, material, items }], the branches with most items first, at most max.</summary>
        public List<object> ToJson(int max, out bool truncated)
        {
            var list = new List<Entry>(_by.Values);
            list.Sort((a, b) => b.Items != a.Items ? b.Items.CompareTo(a.Items) : string.CompareOrdinal(string.Join("/", a.Path) + a.Item, string.Join("/", b.Path) + b.Item));
            truncated = list.Count > max; var o = new List<object>();
            for (int k = 0; k < list.Count && k < max; k++)
            {
                var e = list[k]; var d = new Dictionary<string, object> { ["tree"] = string.Join(" / ", e.Path), ["material"] = e.Name, ["items"] = e.Items };
                if (e.Item != null) d["item"] = e.Item;
                o.Add(d);
            }
            return o;
        }
    }
}

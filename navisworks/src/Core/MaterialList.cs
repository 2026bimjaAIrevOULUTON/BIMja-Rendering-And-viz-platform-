// The materials of the open Navisworks model as the studio's material editor wants them ("Sync from Navisworks"): one
// entry per material name with its colour and opacity now, and every colour variant seen under that name.
// MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class MaterialList
    {
        sealed class Variant { public string Color; public double Opacity; public long Count; }
        readonly Dictionary<string, Dictionary<string, Variant>> _byName = new Dictionary<string, Dictionary<string, Variant>>(StringComparer.Ordinal);
        readonly Dictionary<string, Dictionary<string, object>> _info = new Dictionary<string, Dictionary<string, object>>(StringComparer.Ordinal);
        public long Items { get; private set; }
        public long Unnamed { get; private set; }

        // the same rounding as the exporter (GlbWriter.Hex), so a colour read here equals the colour in an export
        static string Hex(double r, double g, double b) => GlbWriter.Hex(new[] { r, g, b });

        /// <summary>One item: its material name (null or empty: not counted as a named material), colour 0..1 and opacity 0..1.</summary>
        public void Add(string name, double r, double g, double b, double opacity)
        {
            Items++;
            if (string.IsNullOrWhiteSpace(name)) { Unnamed++; return; }
            if (!_byName.TryGetValue(name, out var variants)) _byName[name] = variants = new Dictionary<string, Variant>();
            var op = Math.Round(Math.Max(0, Math.Min(1, opacity)), 3); var hex = Hex(r, g, b); var key = hex + "|" + op.ToString(CultureInfo.InvariantCulture);
            if (!variants.TryGetValue(key, out var v)) variants[key] = v = new Variant { Color = hex, Opacity = op };
            v.Count++;
        }

        public int Count => _byName.Count;

        /// <summary>What Navisworks says about a material (the rows of its Autodesk Material tab: category, colour, image...). The first one given for a name is kept.</summary>
        public void Describe(string name, Dictionary<string, object> info) { if (!string.IsNullOrWhiteSpace(name) && info != null && info.Count > 0 && !_info.ContainsKey(name)) _info[name] = info; }
        public bool Described(string name) => name != null && _info.ContainsKey(name);
        public Dictionary<string, object> InfoJson() { var o = new Dictionary<string, object>(); foreach (var kv in _info) o[kv.Key] = kv.Value; return o; }

        /// <summary>[{ name, color, opacity, items, colours: [{ color, opacity, items }] }], most used first. color and opacity are the most common variant.</summary>
        public List<object> ToJson(int maxVariants = 12)
        {
            return _byName.Select(kv =>
            {
                var vs = kv.Value.Values.OrderByDescending(v => v.Count).ToList();
                return new { name = kv.Key, top = vs[0], total = vs.Sum(v => v.Count), vs };
            }).OrderByDescending(m => m.total).ThenBy(m => m.name, StringComparer.Ordinal).Select(m =>
            {
                var d = new Dictionary<string, object>
                {
                    ["name"] = m.name, ["color"] = m.top.Color, ["opacity"] = m.top.Opacity, ["items"] = m.total,
                    ["colours"] = m.vs.Take(maxVariants).Select(v => (object)new Dictionary<string, object> { ["color"] = v.Color, ["opacity"] = v.Opacity, ["items"] = v.Count }).ToList(),
                };
                if (_info.TryGetValue(m.name, out var info)) d["info"] = info;
                return (object)d;
            }).ToList();
        }
    }
}

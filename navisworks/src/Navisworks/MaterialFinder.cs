// Which material an item is drawn with in Navisworks, by name.
//
// Navisworks keeps a material in two places. A material that came with the source file is on the item with the geometry
// (Item > Material, or the Material tab). A material assigned in Navisworks (Autodesk Rendering, the Autodesk library),
// or one carried by a Revit element, is on the node it was assigned to, which is often a branch above the geometry: its
// "Autodesk Material" tab. So the name of an item's material is: the nearest "Autodesk Material" on the item or above
// it, else the item's own material.
//
// The nodes that carry an Autodesk Material are found with one Navisworks search (fast, done inside Navisworks); reading
// one item's properties from here is slow (about 2 ms), so each is read once and remembered while the document is open.
// Everything here runs on Navisworks' main thread. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Navisworks.Api;

namespace BIMja.NavisworksBridge.Navisworks
{
    sealed class MaterialFinder
    {
        const string Assigned = "Autodesk Material";

        // an item's own material from the source file never changes while the document is open: kept for the session
        static string _ownDocument; static readonly Dictionary<ModelItem, string> Own = new Dictionary<ModelItem, string>();

        readonly HashSet<ModelItem> _nodes;                                                  // nodes with an Autodesk Material tab; null: the search failed, look item by item
        readonly bool _lookup;                                                               // the set can be asked "is this node in it?" (checked once, see Trusted)
        readonly Dictionary<ModelItem, string> _names = new Dictionary<ModelItem, string>(); // their names ("" = none), read when first asked
        readonly Dictionary<string, Dictionary<string, object>> _info = new Dictionary<string, Dictionary<string, object>>(StringComparer.Ordinal);
        public int AssignedNodes => _nodes?.Count ?? -1;

        public MaterialFinder(Document doc, string documentKey)
        {
            if (_ownDocument != documentKey) { Own.Clear(); _ownDocument = documentKey; }
            try
            {
                var search = new Search(); search.Selection.SelectAll(); search.Locations = SearchLocations.DescendantsAndSelf;
                search.SearchConditions.Add(SearchCondition.HasPropertyByDisplayName(Assigned, "Name"));
                _nodes = new HashSet<ModelItem>(); foreach (ModelItem i in search.FindAll(doc, false)) _nodes.Add(i);
                _lookup = Trusted();
            }
            catch (Exception) { _nodes = null; }
        }

        static string Prop(ModelItem it, string category, string property)
        {
            try { var p = it.PropertyCategories.FindPropertyByDisplayName(category, property); var s = p?.Value?.ToDisplayString(); return string.IsNullOrWhiteSpace(s) ? null : s.Trim(); }
            catch (Exception) { return null; }
        }

        /// <summary>Is a node reached another way (as a descendant of its parent) found in the set? If not, this Navisworks hands out a new
        /// object each time and the set cannot be asked: then every node is read (slower, same answer).</summary>
        bool Trusted()
        {
            try
            {
                foreach (var x in _nodes.Take(8))
                {
                    var parent = x.Ancestors.FirstOrDefault(); if (parent == null) continue;
                    return parent.DescendantsAndSelf.Take(4000).Any(c => _nodes.Contains(c)); // x itself comes back here as the parent's descendant
                }
            }
            catch (Exception) { }
            return false;
        }

        /// <summary>The Autodesk material on this node itself (not above it), or null.</summary>
        internal string AssignedName(ModelItem node)
        {
            if (_nodes != null && (_nodes.Count == 0 || (_lookup && !_nodes.Contains(node)))) return null;
            if (!_names.TryGetValue(node, out var n)) _names[node] = n = Prop(node, Assigned, "Name") ?? "";
            return n.Length == 0 ? null : n;
        }

        /// <summary>The node (the item itself or one above it) whose Autodesk Material the item is drawn with, or null.</summary>
        public ModelItem AssignedNode(ModelItem it, out string name)
        {
            foreach (ModelItem a in it.AncestorsAndSelf) { name = AssignedName(a); if (name != null) return a; }
            name = null; return null;
        }

        /// <summary>The item's own material from the source file (Item > Material, else the Material tab). ownHint: Item > Material when the caller has read it already.</summary>
        public static string OwnName(ModelItem it, string ownHint = null)
        {
            if (Own.TryGetValue(it, out var n)) return n.Length == 0 ? null : n;
            n = !string.IsNullOrWhiteSpace(ownHint) ? ownHint.Trim() : Prop(it, "Item", "Material") ?? Prop(it, "Material", "Name") ?? Prop(it, "Revit Material", "Name") ?? "";
            Own[it] = n; return n.Length == 0 ? null : n;
        }

        /// <summary>The material name of an item with geometry, or null when Navisworks only has a colour for it.</summary>
        public string NameOf(ModelItem it, string ownHint = null)
        {
            var node = AssignedNode(it, out var name);
            return node != null ? name : OwnName(it, ownHint);
        }

        /// <summary>What the Autodesk Material tab of a node says (category, colour, image, finish...), as text, read once per material name.</summary>
        public Dictionary<string, object> Info(ModelItem node, string name)
        {
            if (node == null || name == null) return null;
            if (_info.TryGetValue(name, out var known)) return known;
            var d = new Dictionary<string, object>();
            try
            {
                foreach (PropertyCategory c in node.PropertyCategories)
                {
                    if (!string.Equals(c.DisplayName, Assigned, StringComparison.OrdinalIgnoreCase)) continue;
                    foreach (DataProperty p in c.Properties)
                    {
                        if (d.Count >= 60) break;
                        try { var v = p.Value?.ToDisplayString(); if (!string.IsNullOrWhiteSpace(v) && v.Length <= 400 && !string.IsNullOrEmpty(p.DisplayName)) d[p.DisplayName] = v; } catch (Exception) { }
                    }
                }
            }
            catch (Exception) { }
            _info[name] = d; return d;
        }

        /// <summary>Every material described so far: name -> rows of its Autodesk Material tab (for the .bimja manifest).</summary>
        public Dictionary<string, object> AllInfo() { var o = new Dictionary<string, object>(); foreach (var kv in _info) if (kv.Value.Count > 0) o[kv.Key] = kv.Value; return o; }
    }

    /// <summary>What was exported from the open document in this Navisworks session: "Send / Update" sends that again, not the whole model.</summary>
    static class ExportMemory
    {
        static string _document; static List<ModelItem> _roots = new List<ModelItem>();

        public static List<ModelItem> Roots(string documentKey) => _document == documentKey ? new List<ModelItem>(_roots) : new List<ModelItem>();

        public static void Forget() { _document = null; _roots = new List<ModelItem>(); }

        /// <summary>Add what an export covered. A root under one that is already remembered adds nothing; one above replaces them.</summary>
        public static void Remember(string documentKey, IEnumerable<ModelItem> roots)
        {
            if (_document != documentKey) { _document = documentKey; _roots = new List<ModelItem>(); }
            foreach (var r in roots.ToList())
            {
                var have = new HashSet<ModelItem>(_roots);
                if (r.AncestorsAndSelf.Any(a => have.Contains(a))) continue;
                _roots = _roots.Where(x => !x.Ancestors.Any(a => a.Equals(r))).ToList(); _roots.Add(r);
            }
        }
    }
}

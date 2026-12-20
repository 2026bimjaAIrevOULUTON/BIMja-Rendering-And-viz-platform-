// One walk down the selection tree for an export.
//
// Before, every item with geometry asked Navisworks for its ancestors about four times: is something above it hidden,
// which model file is it in, which branch carries its Autodesk material, what is its path in the tree. On a model of a
// hundred thousand items at eight levels that is millions of calls into Navisworks. Here the tree is walked once from
// the top and those answers are carried down: each branch is asked once, and every item under it shares the answer.
// A hidden branch is not walked at all.
//
// What Navisworks says about one item (its id, colour, transparency and box) is read once (Leaf.Read) and used for both
// the "did anything change" signature and the export. Everything here runs on Navisworks' main thread.
// MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Navisworks.Api;

namespace BIMja.NavisworksBridge.Navisworks
{
    /// <summary>What every item directly under one node of the tree shares.</summary>
    sealed class Branch
    {
        public List<object> Parents = new List<object>(); // names from that node up to the loaded file (nearest first, at most 32)
        public ModelItem MaterialNode; public string Material; // the nearest Autodesk material at or above the node
        public ModelItem File;      // the model file the items belong to: the loaded file, or a file inside an NWD or NWF
        public bool FilesOnly;      // every node from below the loaded file down to this one is a file
        public ModelItem Top;       // the loaded file
        public object Batch;        // set by the export: the batch of File
        public string Source; public bool SourceRead; // Item > Source File: the same for every item of a node
    }

    /// <summary>One item with geometry.</summary>
    sealed class Leaf
    {
        public ModelItem Item; public Branch In;
        public ModelItem MaterialNode; public string Material; // the Autodesk material it is drawn with (on itself or above), or null
        // read from Navisworks once
        bool _read;
        public Guid Guid; public string Name; public double R, G, B, Transparency; public double[] Box;

        public void Read()
        {
            if (_read) return; _read = true;
            Guid = Item.InstanceGuid; Name = Item.DisplayName;
            var g = Item.Geometry; var col = g.ActiveColor; R = col.R; G = col.G; B = col.B; Transparency = g.ActiveTransparency;
            Box = Geometry.Box(Item.BoundingBox());
        }

        /// <summary>The model file this item belongs to (see Branch.File); an item that is itself a loaded file is its own.</summary>
        public ModelItem File => In?.File ?? Item;
        public ModelItem Top => In?.Top ?? Item;
    }

    static class TreeWalk
    {
        static readonly System.Text.RegularExpressions.Regex FileName = new System.Text.RegularExpressions.Regex(
            @"\.(nwc|nwd|nwf|rvt|rfa|dwg|dxf|dgn|ifc|ifczip|fbx|skp|3ds|dwf|dwfx|stp|step|igs|iges|sat|ipt|iam|sldprt|sldasm|prt|catpart|catproduct|pln|3dm|obj|stl|rcp|rcs|las|e57|pts|vue|jt|man|cv7|dri|rvm|wrl)$",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

        /// <summary>Is this node of the selection tree a file (an appended model, or a file inside an NWD or NWF)?</summary>
        internal static bool IsFile(ModelItem a) => string.Equals(a.ClassDisplayName, "File", StringComparison.OrdinalIgnoreCase) || FileName.IsMatch((a.DisplayName ?? "").Trim());

        /// <summary>What the items directly under `node` share, worked out from what its parent's items share.</summary>
        static Branch Under(ModelItem node, Branch parent, MaterialFinder finder)
        {
            var b = new Branch();
            b.Parents.Add(node.DisplayName);
            if (parent != null) for (int k = 0; k < parent.Parents.Count && b.Parents.Count < 32; k++) b.Parents.Add(parent.Parents[k]);
            string own = finder?.AssignedName(node);
            if (own != null) { b.MaterialNode = node; b.Material = own; } else if (parent != null) { b.MaterialNode = parent.MaterialNode; b.Material = parent.Material; }
            if (parent == null) { b.Top = node; b.File = node; b.FilesOnly = true; }               // a loaded file
            else if (parent.FilesOnly && IsFile(node)) { b.Top = parent.Top; b.File = node; b.FilesOnly = true; } // a file inside it
            else { b.Top = parent.Top; b.File = parent.File; b.FilesOnly = false; }
            return b;
        }

        /// <summary>What the items under a root's parent share, from the root's ancestors (once per root).</summary>
        static Branch Above(ModelItem root, MaterialFinder finder)
        {
            var chain = root.Ancestors.ToList(); // nearest first, the loaded file last
            Branch b = null;
            for (int k = chain.Count - 1; k >= 0; k--) b = Under(chain[k], b, finder);
            return b;
        }

        /// <summary>
        /// Every item with geometry under the roots, in tree order, each once. visit returns false to stop the walk.
        /// Hidden branches are skipped unless includeHidden. finder: null when material names are not wanted.
        /// </summary>
        public static void Each(IEnumerable<ModelItem> roots, bool includeHidden, MaterialFinder finder, Func<Leaf, bool> visit)
        {
            var seen = new HashSet<ModelItem>(); bool stop = false;
            void Walk(ModelItem node, Branch above)
            {
                if (stop) return;
                if (!includeHidden && node.IsHidden) return;
                if (node.HasGeometry && seen.Add(node))
                {
                    var leaf = new Leaf { Item = node, In = above };
                    string own = finder?.AssignedName(node);
                    if (own != null) { leaf.MaterialNode = node; leaf.Material = own; } else if (above != null) { leaf.MaterialNode = above.MaterialNode; leaf.Material = above.Material; }
                    if (!visit(leaf)) { stop = true; return; }
                }
                Branch under = null;
                foreach (ModelItem child in node.Children)
                {
                    if (under == null) under = Under(node, above, finder);
                    Walk(child, under);
                    if (stop) return;
                }
            }
            foreach (ModelItem root in roots)
            {
                if (stop) break;
                if (!includeHidden && root.Ancestors.Any(a => a.IsHidden)) continue;
                Walk(root, Above(root, finder));
            }
        }

        public static List<Leaf> Collect(IEnumerable<ModelItem> roots, bool includeHidden, MaterialFinder finder)
        {
            var list = new List<Leaf>(); Each(roots, includeHidden, finder, l => { list.Add(l); return true; }); return list;
        }
    }
}

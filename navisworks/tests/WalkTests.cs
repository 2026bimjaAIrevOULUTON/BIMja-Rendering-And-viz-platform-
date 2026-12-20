// The add-in's tree walk (TreeWalk.cs) and geometry read (Geometry.cs) on an invented model made of the stand-in
// Navisworks types (navisworks/check/AutodeskStubs.cs): every answer is compared with the way it was worked out before
// (one walk up the tree per item), and the calls into "Navisworks" are counted. MIT licence, see LICENSE.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.ComApi;
using Autodesk.Navisworks.Api.Interop.ComApi;
using BIMja.NavisworksBridge.Core;
using BIMja.NavisworksBridge.Navisworks;

static class WalkTests
{
    static int failures;
    static void Check(bool ok, string what) { if (!ok) { failures++; Console.Error.WriteLine("FAIL walk: " + what); } }
    public static string Summary = "";

    public static int Run()
    {
        Tree(); Shared(); Search.StubFind = null; ComApiBridge.StubPath = null;
        return failures;
    }

    // ------------------------------------------------------------------ an invented model
    static ModelItem Node(ModelItem parent, string name, string cls = "Group", bool geometry = false)
    {
        var n = new ModelItem { StubName = name, StubClass = cls, StubGeometry = geometry, StubParent = parent };
        parent?.StubChildren.Add(n); return n;
    }

    static void Material(ModelItem n, string name)
    {
        n.StubProperties.List.Add(new PropertyCategory { DisplayName = "Autodesk Material", Properties = new[] { new DataProperty { DisplayName = "Name", Value = VariantData.FromDisplayString(name) } } });
    }

    /// <summary>A federated model: an NWD that holds NWC files (one inside another folder file), and a second loaded file.</summary>
    static List<ModelItem> Model(int seed, int perGroup, out List<ModelItem> withMaterial)
    {
        var rnd = new Random(seed); withMaterial = new List<ModelItem>(); var tops = new List<ModelItem>();
        var nwd = Node(null, "Campus.nwd", "File"); tops.Add(nwd);
        var extra = Node(null, "Site survey", "File"); tops.Add(extra); // a loaded file whose name is not a file name
        var files = new List<ModelItem> { Node(nwd, "ARC.nwc", "File"), Node(nwd, "STR.nwc", "Model"), Node(Node(nwd, "MEP.nwd", "File"), "HVAC.nwc", "File"), extra };
        int id = 0;
        foreach (var file in files)
            for (int level = 0; level < 3; level++)
            {
                var lv = Node(file, "Level " + level, "Layer"); if (rnd.Next(9) == 0) lv.StubHidden = true;
                if (rnd.Next(5) == 0) { Material(lv, "Concrete - Cast In Situ"); withMaterial.Add(lv); }
                for (int g = 0; g < 4; g++)
                {
                    var group = Node(lv, g == 3 ? "drawing.dwg" : "Walls " + g, "Group"); // a node named like a file below a layer is not a model file
                    if (rnd.Next(7) == 0) group.StubHidden = true;
                    if (rnd.Next(4) == 0) { Material(group, "Asphalt - Wet"); withMaterial.Add(group); }
                    var element = Node(group, "Element", "Composite Object");
                    for (int i = 0; i < perGroup; i++)
                    {
                        var leaf = Node(i % 3 == 0 ? element : group, "Solid " + (id++), "Solid", true);
                        if (rnd.Next(25) == 0) leaf.StubHidden = true;
                        if (rnd.Next(30) == 0) { Material(leaf, "Glass - Clear"); withMaterial.Add(leaf); }
                        leaf.StubGuid = i % 2 == 0 ? Guid.NewGuid() : Guid.Empty;
                        leaf.StubBox = new BoundingBox3D { IsEmpty = false, Min = new Point3D(id, 0, 0), Max = new Point3D(id + 1, 1, 1) };
                        leaf.StubModelGeometry.ActiveColor = new Color(0.1, 0.2, 0.3); leaf.StubModelGeometry.ActiveTransparency = 0.25;
                    }
                }
            }
        return tops;
    }

    // ------------------------------------------------------------------ the way it was worked out before (0.3.1)
    static List<ModelItem> OldItems(IEnumerable<ModelItem> roots, bool includeHidden)
    {
        var seen = new HashSet<ModelItem>(); var list = new List<ModelItem>();
        foreach (ModelItem sel in roots)
            foreach (ModelItem it in sel.DescendantsAndSelf)
            {
                if (!it.HasGeometry || !seen.Add(it)) continue;
                if (!includeHidden && it.AncestorsAndSelf.Any(a => a.IsHidden)) continue;
                list.Add(it);
            }
        return list;
    }
    static ModelItem OldBatchRoot(ModelItem it)
    {
        var chain = it.AncestorsAndSelf.ToList(); if (chain.Count == 0) return it;
        var pick = chain[chain.Count - 1];
        for (int k = chain.Count - 2; k >= 1; k--) { if (TreeWalk.IsFile(chain[k])) pick = chain[k]; else break; }
        return pick;
    }

    static void Tree()
    {
        var tops = Model(3, 6, out var withMaterial);
        Search.StubFind = () => withMaterial; var finder = new MaterialFinder(new Document(), "walk-test");
        Check(finder.AssignedNodes == withMaterial.Count && withMaterial.Count > 10, $"the search finds the nodes with a material ({finder.AssignedNodes})");

        var all = tops.SelectMany(t => t.DescendantsAndSelf).ToList(); var rnd = new Random(1);
        var rootSets = new List<List<ModelItem>> { tops, new List<ModelItem> { tops[0] } };
        for (int k = 0; k < 40; k++) rootSets.Add(Enumerable.Range(0, 1 + rnd.Next(4)).Select(_ => all[rnd.Next(all.Count)]).ToList()); // anywhere in the tree, also one root inside another
        int compared = 0;
        foreach (var roots in rootSets)
            foreach (bool includeHidden in new[] { false, true })
            {
                var old = OldItems(roots, includeHidden); var now = TreeWalk.Collect(roots, includeHidden, finder);
                if (!old.SequenceEqual(now.Select(l => l.Item))) { Check(false, $"the same items in the same order ({old.Count} before, {now.Count} now)"); continue; }
                foreach (var l in now)
                {
                    var it = l.Item; compared++;
                    var node = finder.AssignedNode(it, out var name);
                    if (!ReferenceEquals(node, l.MaterialNode) || name != l.Material) { Check(false, $"material of {it.StubName}: {name} before, {l.Material} now"); break; }
                    if (!ReferenceEquals(OldBatchRoot(it), l.File)) { Check(false, $"model file of {it.StubName}: {OldBatchRoot(it).StubName} before, {l.File.StubName} now"); break; }
                    if (!ReferenceEquals(it.AncestorsAndSelf.Last(), l.Top)) { Check(false, $"loaded file of {it.StubName}"); break; }
                    var parents = it.Ancestors.Take(32).Select(a => (object)a.DisplayName).ToList();
                    if (!parents.SequenceEqual(l.In?.Parents ?? new List<object>())) { Check(false, $"tree path of {it.StubName}"); break; }
                }
            }
        Check(compared > 1000, $"items compared ({compared})");

        // the model files found: ARC.nwc, STR.nwc and HVAC.nwc inside the NWD (a file inside a file inside it), and the second loaded file
        var leaves = TreeWalk.Collect(tops, true, finder);
        var fileNames = leaves.Select(l => l.File.StubName).Distinct().OrderBy(x => x, StringComparer.Ordinal).ToList();
        Check(string.Join(",", fileNames) == "ARC.nwc,HVAC.nwc,STR.nwc,Site survey", "one model file per NWC, also inside an NWD: " + string.Join(",", fileNames));
        Check(leaves.Any(l => l.Material == "Asphalt - Wet" && !ReferenceEquals(l.MaterialNode, l.Item)) && leaves.Any(l => l.Material == "Glass - Clear" && ReferenceEquals(l.MaterialNode, l.Item)), "materials from a branch and from the item itself");
        Check(leaves.Where(l => l.In != null).GroupBy(l => l.In).All(g => g.Select(l => l.Item.StubParent).Distinct().Count() == 1), "the items of one node share what is known about it");

        // a root with geometry and no parent, a hidden root, a root under a hidden branch
        var lone = Node(null, "lone.nwc", "File", true); var one = TreeWalk.Collect(new[] { lone }, false, finder);
        Check(one.Count == 1 && ReferenceEquals(one[0].File, lone) && ReferenceEquals(one[0].Top, lone) && one[0].In == null, "an item that is itself a loaded file");
        var hiddenBranch = all.First(n => n.StubHidden && n.StubChildren.Count > 0); var under = hiddenBranch.DescendantsAndSelf.First(n => n.StubGeometry);
        Check(TreeWalk.Collect(new[] { under }, false, finder).Count == 0 && TreeWalk.Collect(new[] { under }, true, finder).Count == 1, "an item under a hidden branch is left out unless hidden items are asked for");
        int visited = 0; TreeWalk.Each(tops, true, finder, l => ++visited < 10); Check(visited == 10, "the walk stops when asked");

        // what each item says about itself is read once
        var first = leaves[0]; long c0 = StubCalls.Count; first.Read(); long c1 = StubCalls.Count; first.Read();
        Check(c1 - c0 == 4 && StubCalls.Count == c1 && first.Box != null && first.Transparency == 0.25 && first.R == 0.1, $"an item is read once ({c1 - c0} calls)");

        // calls into Navisworks: before (items, then model file, material, tree path per item) against one walk
        var big = Model(8, 60, out var mats); Search.StubFind = () => mats; var f2 = new MaterialFinder(new Document(), "walk-test-2");
        StubCalls.Count = 0; var o = OldItems(big, false);
        foreach (var it in o) { OldBatchRoot(it); f2.AssignedNode(it, out _); var p = it.Ancestors.Take(32).Select(a => (object)a.DisplayName).ToList(); }
        long before = StubCalls.Count; StubCalls.Count = 0;
        var n2 = TreeWalk.Collect(big, false, f2); long after = StubCalls.Count;
        Check(o.Count == n2.Count && o.Count > 2000 && after * 4 < before, $"far fewer calls ({before:N0} before, {after:N0} now for {o.Count:N0} items)");
        Summary = $"{o.Count:N0} items: {before:N0} calls before, {after:N0} now";
    }

    // ------------------------------------------------------------------ geometry: a part that repeats
    sealed class Vertex : InwSimpleVertex { public Array At; public object coord { get { Reads++; return At; } } public static long Reads; }
    sealed class Transform : InwLTransform3f3 { public Array M; public object Matrix => M; }
    sealed class Path : InwOaPath3
    {
        public Array Data; public Func<IEnumerable> List; public static long Listed;
        public object ArrayData => Data;
        public IEnumerable Fragments() { Listed++; return List(); }
    }
    sealed class Fragment : InwOaFragment3
    {
        public Path On; public double[] Matrix; public float[] Tris; public static long Generated, Listed;
        public InwOaPath path { get { Listed++; return On; } }
        public object GetLocalToWorldMatrix() { var m = Array.CreateInstance(typeof(double), new[] { 16 }, new[] { 1 }); for (int k = 0; k < 16; k++) m.SetValue(Matrix[k], k + 1); return new Transform { M = m }; }
        public void GenerateSimplePrimitives(nwEVertexProperty p, InwSimplePrimitivesCB cb)
        {
            Generated++;
            Vertex V(int at) { var a = Array.CreateInstance(typeof(float), new[] { 3 }, new[] { 1 }); for (int k = 0; k < 3; k++) a.SetValue(Tris[at + k], k + 1); return new Vertex { At = a }; }
            for (int t = 0; t < Tris.Length; t += 9) cb.Triangle(V(t), V(t + 3), V(t + 6));
        }
    }
    static Array Ints(params int[] v) { var a = Array.CreateInstance(typeof(int), new[] { v.Length }, new[] { 1 }); for (int k = 0; k < v.Length; k++) a.SetValue(v[k], k + 1); return a; }
    static double[] Move(double x, double y, double z) => new[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1 };
    static float[] Wedge(float s) => new[] { 0f, 0, 0, s, 0, 0, 0, s, 0, 0, 0, 0, 0, s, 0, 0, 0, 2 * s, 0, 0, 0, 0, 0, 2 * s, s, 0, 0, s, 0, 0, 0, 0, 2 * s, 0, s, 0 };

    static void Shared()
    {
        // 200 copies of one part with two fragments each, the way Navisworks lists them: every copy's path lists the
        // fragments of all copies. Plus 20 parts of their own.
        const int copies = 200; var items = new List<ModelItem>(); var paths = new Dictionary<ModelItem, Path>(); var boxes = new Dictionary<ModelItem, double[]>();
        var shapeA = Wedge(1); var shapeB = Wedge(0.5f); var everyFragment = new List<Fragment>(); var rnd = new Random(4);
        for (int i = 0; i < copies; i++)
        {
            var it = new ModelItem { StubName = "bolt " + i, StubGeometry = true }; var path = new Path { Data = Ints(1, 7, i), List = () => everyFragment };
            double x = rnd.Next(0, 500), y = rnd.Next(0, 500), z = rnd.Next(0, 50);
            everyFragment.Add(new Fragment { On = path, Matrix = Move(x, y, z), Tris = shapeA }); everyFragment.Add(new Fragment { On = path, Matrix = Move(x, y, z + 2), Tris = shapeB });
            items.Add(it); paths[it] = path; boxes[it] = new[] { x, y, z, x + 1, y + 1, z + 3 };
        }
        for (int i = 0; i < 20; i++)
        {
            var it = new ModelItem { StubName = "wall " + i, StubGeometry = true }; var path = new Path { Data = Ints(1, 9, i) }; float s = 2 + i;
            var own = new List<Fragment> { new Fragment { On = path, Matrix = Move(i * 10, -100, 0), Tris = Wedge(s) } }; path.List = () => own;
            items.Add(it); paths[it] = path; boxes[it] = new[] { i * 10.0, -100, 0, i * 10 + s, -100 + s, 2 * s };
        }
        // one copy whose box in "Navisworks" is somewhere else: what is kept for it must not be trusted
        var odd = items[57]; boxes[odd] = new[] { 9000.0, 9000, 9000, 9001, 9001, 9003 };
        ComApiBridge.StubPath = it => paths[it];

        (float[] p, uint[] i) Read(ModelItem it, SharedGeometry shared, out bool fromMemory)
        {
            var mb = new MeshBuilder(); var box = boxes[it];
            fromMemory = Geometry.Collect(it, mb, shared, shared == null ? null : (Func<MeshBuilder, bool>)(m => MeshBuilder.BoxError(m.WorldBox(MatrixConvention.RowVector), box) <= 0.02));
            mb.Build(MatrixConvention.RowVector, 1, new double[3], out var p, out var idx); return (p, idx);
        }

        Fragment.Generated = 0; Fragment.Listed = 0; Path.Listed = 0;
        var before = items.Select(it => Read(it, null, out _)).ToList();
        long generatedBefore = Fragment.Generated, listedBefore = Fragment.Listed;
        Check(generatedBefore == copies * 2 + 20 && listedBefore == copies * copies * 2 + 20, $"before: every copy is read, and every read looks through all copies ({generatedBefore} reads, {listedBefore:N0} fragments looked at)");

        Fragment.Generated = 0; Fragment.Listed = 0; var store = new SharedGeometry(); int memory = 0; bool same = true;
        for (int k = 0; k < items.Count; k++)
        {
            var now = Read(items[k], store, out var fromMemory); if (fromMemory) memory++;
            if (!now.p.SequenceEqual(before[k].p) || !now.i.SequenceEqual(before[k].i)) same = false;
        }
        Check(same, "every item is the same mesh as when it was read itself");
        Check(memory == copies - 2 && store.Rejected == 1 && store.Shapes == 1, $"198 copies placed from memory, one read after a mismatch ({memory}, {store.Rejected}, {store.Shapes})");
        Check(Fragment.Generated == 2 + 2 + 20 && Fragment.Listed == 2 * (copies * 2) + 20 && store.Seen(ComNumbers.Key(Ints(1, 7, 3))), $"now: the part is read once ({Fragment.Generated} reads, {Fragment.Listed:N0} fragments looked at)");
        Check(store.Waiting == 0, "nothing left waiting");
        Summary += $"; {copies} copies of a part: {generatedBefore} geometry reads and {listedBefore:N0} fragments looked at before, {Fragment.Generated} and {Fragment.Listed:N0} now";

        // a copy listed with fewer fragments than the part read is not kept (it is read itself)
        var pathA = new Path { Data = Ints(2, 1) }; var pathB = new Path { Data = Ints(2, 2) }; var a = new ModelItem(); var b = new ModelItem();
        var listed = new List<Fragment> { new Fragment { On = pathA, Matrix = Move(0, 0, 0), Tris = shapeA }, new Fragment { On = pathA, Matrix = Move(0, 0, 2), Tris = shapeB }, new Fragment { On = pathB, Matrix = Move(5, 0, 0), Tris = shapeA } };
        pathA.List = () => listed; pathB.List = () => listed; paths[a] = pathA; paths[b] = pathB; boxes[a] = new[] { 0.0, 0, 0, 1, 1, 3 }; boxes[b] = new[] { 5.0, 0, 0, 6, 1, 2 };
        var s2 = new SharedGeometry(); Read(a, s2, out _); Read(b, s2, out var bFromMemory);
        Check(!bFromMemory && s2.Shapes == 0, "a copy with another number of fragments is read itself");
    }
}

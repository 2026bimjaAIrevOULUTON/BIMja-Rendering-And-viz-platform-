// Reads an item's triangles through Navisworks' COM API (the .NET API has no triangle access):
// ComApiBridge.ToInwOaPath(item) -> path.Fragments() -> fragment.GenerateSimplePrimitives(callback),
// with each fragment's GetLocalToWorldMatrix(). Must run on Navisworks' main thread.
//
// Speed (this is the slowest part of an export): a corner is copied out of its COM array in one step (Core/ComNumbers.cs),
// and a part that repeats is read once and placed again from memory (Core/SharedGeometry.cs).
using System;
using System.Collections.Generic;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.ComApi;
using Autodesk.Navisworks.Api.Interop.ComApi;
using BIMja.NavisworksBridge.Core;

namespace BIMja.NavisworksBridge.Navisworks
{
    /// <summary>Receives Navisworks' primitives for one fragment and passes triangles, lines and points to the MeshBuilder.</summary>
    sealed class PrimitiveCollector : InwSimplePrimitivesCB
    {
        public MeshBuilder Target;
        readonly float[] _nine = new float[9];
        public void Triangle(InwSimpleVertex v1, InwSimpleVertex v2, InwSimpleVertex v3)
        {
            var a = (Array)(object)v1.coord; var b = (Array)(object)v2.coord; var c = (Array)(object)v3.coord;
            if (ComNumbers.Floats(a, _nine, 0, 3) && ComNumbers.Floats(b, _nine, 3, 3) && ComNumbers.Floats(c, _nine, 6, 3)) Target.Triangle(_nine);
        }
        readonly float[] _six = new float[6];
        // lines and points are kept too (issue #10): grid lines, setting-out and 2D linework are often nothing else
        public void Line(InwSimpleVertex v1, InwSimpleVertex v2)
        {
            var a = (Array)(object)v1.coord; var b = (Array)(object)v2.coord;
            if (ComNumbers.Floats(a, _six, 0, 3) && ComNumbers.Floats(b, _six, 3, 3)) Target.Line(_six);
        }
        public void Point(InwSimpleVertex v1)
        {
            var a = (Array)(object)v1.coord;
            if (ComNumbers.Floats(a, _six, 0, 3)) Target.Point(_six[0], _six[1], _six[2]);
        }
        public void SnapPoint(InwSimpleVertex v1) => Target.SnapPoint();
    }

    static class Geometry
    {
        static double[] Matrix(InwOaFragment3 frag)
        {
            var t = (InwLTransform3f3)(object)frag.GetLocalToWorldMatrix();
            var values = new double[16];
            if (!ComNumbers.Doubles((Array)(object)t.Matrix, values, 0, 16)) throw new InvalidOperationException("Navisworks gave a matrix with fewer than 16 numbers");
            return values;
        }

        /// <summary>
        /// Collect the triangles, lines and points of one item (no children) into a MeshBuilder.
        /// shared: parts that repeat are read once and placed from there (null: read every item itself).
        /// matches: asked about an item placed from `shared`; false means it does not match Navisworks' box, and it is read itself.
        /// Returns true when the item was placed from `shared` (not read from Navisworks).
        /// </summary>
        public static bool Collect(ModelItem item, MeshBuilder mb, SharedGeometry shared = null, Func<MeshBuilder, bool> matches = null)
        {
            var path = (InwOaPath3)ComApiBridge.ToInwOaPath(item);
            var own = ComNumbers.Key((Array)(object)path.ArrayData);
            if (shared != null && matches != null && shared.TryPlace(own, mb))
            {
                if (mb.Triangles > 0 && matches(mb)) return true;
                shared.Reject(); mb.Clear();
            }
            // the other copies are kept the first time one copy of a part is read, not again after that
            bool keep = shared != null && !shared.Seen(own);
            var cb = new PrimitiveCollector { Target = mb };
            var all = new List<InwOaFragment3>(); var mine = new List<InwOaFragment3>();
            Dictionary<PathKey, List<InwOaFragment3>> others = null;
            foreach (InwOaFragment3 frag in path.Fragments())
            {
                all.Add(frag);
                // Shared (instanced) geometry lists the fragments of the other copies too: keep the ones on this item's path.
                var key = ComNumbers.Key((Array)(object)frag.path.ArrayData);
                if (key.Equals(own)) { mine.Add(frag); continue; }
                if (!keep) continue;
                if (others == null) others = new Dictionary<PathKey, List<InwOaFragment3>>();
                if (!others.TryGetValue(key, out var list)) others[key] = list = new List<InwOaFragment3>();
                list.Add(frag);
            }
            var use = mine.Count > 0 ? mine : all;
            foreach (var frag in use)
            {
                mb.BeginFragment(Matrix(frag));
                frag.GenerateSimplePrimitives(nwEVertexProperty.eNORMAL, cb);
            }
            // the other copies of this part: keep what was read, with their matrices, so they are not read again
            // (a part with lines or points is not kept: SharedGeometry keeps triangles only, and its copies are read themselves)
            if (others != null && mine.Count > 0 && !mb.HasLinework && shared.Room(mb.Triangles))
            {
                var copies = new List<KeyValuePair<PathKey, double[][]>>();
                foreach (var kv in others)
                {
                    if (kv.Value.Count != mine.Count) continue;
                    var ms = new double[mine.Count][]; for (int f = 0; f < ms.Length; f++) ms[f] = Matrix(kv.Value[f]);
                    copies.Add(new KeyValuePair<PathKey, double[][]>(kv.Key, ms));
                }
                shared.Keep(own, mb, copies);
            }
            return false;
        }

        public static double[] Box(BoundingBox3D b) => b == null || b.IsEmpty ? null : new[] { b.Min.X, b.Min.Y, b.Min.Z, b.Max.X, b.Max.Y, b.Max.Z };
    }
}

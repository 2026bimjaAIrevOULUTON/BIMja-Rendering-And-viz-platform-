// Reads an item's triangles, lines and points through Navisworks' COM API (the .NET API has no triangle access):
// ComApiBridge.ToInwOaPath(item) -> path.Fragments() -> fragment.GenerateSimplePrimitives(callback),
// with each fragment's GetLocalToWorldMatrix(). Must run on Navisworks' main thread.
using System;
using System.Collections.Generic;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.ComApi;
using Autodesk.Navisworks.Api.Interop.ComApi;
using BIMja.NavisworksBridge.Core;

namespace BIMja.NavisworksBridge.Navisworks
{
    /// <summary>Receives Navisworks' primitives for one fragment and passes triangles, lines and points to the MeshBuilder.
    /// Snap points are only counted (they are snapping aids, not geometry).</summary>
    sealed class PrimitiveCollector : InwSimplePrimitivesCB
    {
        public MeshBuilder Target;
        public void Triangle(InwSimpleVertex v1, InwSimpleVertex v2, InwSimpleVertex v3)
        {
            var a = (Array)(object)v1.coord; var b = (Array)(object)v2.coord; var c = (Array)(object)v3.coord;
            Target.Triangle(N(a, 0), N(a, 1), N(a, 2), N(b, 0), N(b, 1), N(b, 2), N(c, 0), N(c, 1), N(c, 2));
        }
        public void Line(InwSimpleVertex v1, InwSimpleVertex v2)
        {
            var a = (Array)(object)v1.coord; var b = (Array)(object)v2.coord;
            Target.Line(N(a, 0), N(a, 1), N(a, 2), N(b, 0), N(b, 1), N(b, 2));
        }
        public void Point(InwSimpleVertex v1)
        {
            var a = (Array)(object)v1.coord;
            Target.Point(N(a, 0), N(a, 1), N(a, 2));
        }
        public void SnapPoint(InwSimpleVertex v1) => Target.SnapPoint();

        /// <summary>The k-th number of a COM array, whatever its lower bound (Navisworks' arrays start at 1).</summary>
        internal static double N(Array a, int k) => Convert.ToDouble(a.GetValue(a.GetLowerBound(0) + k));
    }

    static class Geometry
    {
        /// <summary>Collect the triangles, lines and points of one item (no children) into a MeshBuilder. Returns the number of fragments used.</summary>
        public static int Collect(ModelItem item, MeshBuilder mb)
        {
            var path = (InwOaPath3)ComApiBridge.ToInwOaPath(item);
            var own = (Array)(object)path.ArrayData;
            var cb = new PrimitiveCollector { Target = mb };
            var all = new List<InwOaFragment3>(); var mine = new List<InwOaFragment3>();
            foreach (InwOaFragment3 frag in path.Fragments())
            {
                all.Add(frag);
                // Shared (instanced) geometry can list fragments of other instances too: keep the ones on this item's path.
                if (SamePath((Array)(object)frag.path.ArrayData, own)) mine.Add(frag);
            }
            var use = mine.Count > 0 ? mine : all;
            foreach (var frag in use)
            {
                var t = (InwLTransform3f3)(object)frag.GetLocalToWorldMatrix();
                var m = (Array)(object)t.Matrix;
                var values = new double[16];
                for (int k = 0; k < 16; k++) values[k] = PrimitiveCollector.N(m, k);
                mb.BeginFragment(values);
                frag.GenerateSimplePrimitives(nwEVertexProperty.eNORMAL, cb);
            }
            return use.Count;
        }

        static bool SamePath(Array a, Array b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++)
                if (!Equals(a.GetValue(a.GetLowerBound(0) + i), b.GetValue(b.GetLowerBound(0) + i))) return false;
            return true;
        }

        public static double[] Box(BoundingBox3D b) => b == null || b.IsEmpty ? null : new[] { b.Min.X, b.Min.Y, b.Min.Z, b.Max.X, b.Max.Y, b.Max.Z };
    }
}

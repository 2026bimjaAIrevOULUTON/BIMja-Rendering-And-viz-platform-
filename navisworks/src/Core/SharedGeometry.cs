// A part that repeats (the same bolt, rack or fitting placed thousands of times) is read from Navisworks once.
//
// For an item whose geometry is shared, Navisworks lists the fragments of every copy, each with its own path and its own
// matrix; the local triangles are the same for all of them. So when the first copy is read, its triangles are kept here
// together with the matrices of the other copies. When one of those copies comes up later, it is placed from what was
// kept: no second read, and no second look through all the copies (which made the old read grow with the square of the
// number of copies).
//
// The caller checks every item placed this way against Navisworks' own bounding box for it, and reads the item itself
// when the two do not agree. What is kept is limited (MaxTriangles); a shape is forgotten when its last copy was placed.
// Pure C#: tested by navisworks/tests. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;

namespace BIMja.NavisworksBridge.Core
{
    public sealed class SharedGeometry
    {
        sealed class Shape { public Array[] Fragments; public long Triangles; public int Waiting; }
        struct Copy { public Shape Shape; public double[][] Matrices; }

        readonly Dictionary<PathKey, Copy> _copies = new Dictionary<PathKey, Copy>();
        readonly HashSet<PathKey> _seen = new HashSet<PathKey>(); // every copy of a part that was kept once: its part is not kept a second time
        long _held, _last;

        /// <summary>The most triangles kept at one time (36 bytes each when Navisworks gave single precision).</summary>
        public long MaxTriangles = 12000000;
        public long Shapes { get; private set; }     // parts read once for several copies
        public long Reused { get; private set; }     // copies placed without reading them again
        public long Rejected { get; private set; }   // copies that did not match their bounding box and were read themselves
        public long TrianglesReused { get; private set; }
        public int Waiting => _copies.Count;

        /// <summary>Can a part of this many triangles still be kept?</summary>
        public bool Room(long triangles) => triangles > 0 && _held + triangles <= MaxTriangles;

        /// <summary>
        /// Was this path part of a part that was kept before? Then its part is not kept again: an item that is read itself
        /// although it was kept (its box did not match, or it could not be checked) must not bring back the copies that
        /// were placed already.
        /// </summary>
        public bool Seen(PathKey path) => _seen.Contains(path);

        /// <summary>
        /// Keep the part that was just read into `mesh` (its fragments, in order) for its other copies.
        /// own: the path of the item that was read. copies: for each other copy, its path key and one matrix per fragment
        /// (16 numbers each, as Navisworks gives them). A copy with another number of fragments, or one that was kept
        /// before, is left out. Returns how many were kept.
        /// </summary>
        public int Keep(PathKey own, MeshBuilder mesh, IEnumerable<KeyValuePair<PathKey, double[][]>> copies)
        {
            int n = mesh.Fragments; long tris = mesh.Triangles; if (n == 0 || !Room(tris) || _seen.Contains(own)) return 0;
            Shape shape = null; int kept = 0; _seen.Add(own);
            foreach (var c in copies)
            {
                if (c.Value == null || c.Value.Length != n || !_seen.Add(c.Key)) continue;
                if (shape == null)
                {
                    shape = new Shape { Fragments = new Array[n], Triangles = tris };
                    for (int f = 0; f < n; f++) shape.Fragments[f] = Narrow(mesh.FragmentTriangles(f));
                }
                _copies[c.Key] = new Copy { Shape = shape, Matrices = c.Value }; shape.Waiting++; kept++;
            }
            if (shape != null) { _held += tris; Shapes++; }
            return kept;
        }

        /// <summary>Place the copy with this path into `mesh` from what was kept. False when nothing is kept for it.</summary>
        public bool TryPlace(PathKey path, MeshBuilder mesh)
        {
            if (!_copies.TryGetValue(path, out var c)) return false;
            _copies.Remove(path);
            for (int f = 0; f < c.Shape.Fragments.Length; f++) mesh.AddFragment(c.Matrices[f], c.Shape.Fragments[f]);
            if (--c.Shape.Waiting == 0) _held -= c.Shape.Triangles;
            Reused++; TrianglesReused += c.Shape.Triangles; _last = c.Shape.Triangles;
            return true;
        }

        /// <summary>A copy placed from here did not match its bounding box: the caller reads it itself.</summary>
        public void Reject() { Rejected++; Reused--; TrianglesReused -= _last; _last = 0; }

        public void Clear() { _copies.Clear(); _seen.Clear(); _held = 0; }

        public Dictionary<string, object> Report() => new Dictionary<string, object>
        {
            ["parts_read_once"] = Shapes, ["copies_not_read_again"] = Reused, ["triangles_not_read_again"] = TrianglesReused, ["copies_read_after_a_mismatch"] = Rejected,
        };

        /// <summary>Single precision when every number survives it unchanged (Navisworks gives single precision), else as it is.</summary>
        static Array Narrow(double[] d)
        {
            var f = new float[d.Length];
            for (int k = 0; k < d.Length; k++) { f[k] = (float)d[k]; if (f[k] != d[k]) return d; }
            return f;
        }
    }
}

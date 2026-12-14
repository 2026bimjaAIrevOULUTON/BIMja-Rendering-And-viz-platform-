// Collects one item's primitives as Navisworks hands them over (local coordinates plus each fragment's local-to-world
// matrix): triangles, line segments and points. Works out how to apply the matrix, converts to metres in the model
// frame and welds shared corners so the GLB stays small. Every primitive kind is kept and counted, so an export can say
// exactly what it holds and what it dropped (issue #10: line-only items used to vanish without a word).
// Pure C#: tested on any OS by navisworks/tests.
using System;
using System.Collections.Generic;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>How a 16-number Navisworks matrix (1-based array) is applied to a point.</summary>
    public enum MatrixConvention
    {
        /// <summary>Row vector times matrix: translation in elements 13-15 (DirectX style). Expected for InwLTransform3f3.</summary>
        RowVector,
        /// <summary>Matrix times column vector: translation in elements 4, 8, 12.</summary>
        ColumnVector,
        /// <summary>Points are already in world coordinates.</summary>
        None,
    }

    /// <summary>What one item's primitives came to once welded (see MeshBuilder.Build).</summary>
    public sealed class BuiltMesh
    {
        public float[] Positions = new float[0];       // x, y, z per vertex (metres, model frame, offset removed)
        public uint[] Triangles = new uint[0];         // three per triangle
        public uint[] Lines = new uint[0];             // two per line segment
        public uint[] Points = new uint[0];            // one per point
        public int DroppedTriangles, DroppedLines;     // degenerate after welding (zero area or zero length)
        public bool IsEmpty => Triangles.Length == 0 && Lines.Length == 0 && Points.Length == 0;
        /// <summary>triangles, lines, points or mixed; empty when nothing survived.</summary>
        public string Kind
        {
            get
            {
                int kinds = (Triangles.Length > 0 ? 1 : 0) + (Lines.Length > 0 ? 1 : 0) + (Points.Length > 0 ? 1 : 0);
                if (kinds == 0) return "empty";
                if (kinds > 1) return "mixed";
                return Triangles.Length > 0 ? "triangles" : Lines.Length > 0 ? "lines" : "points";
            }
        }
    }

    public sealed class MeshBuilder
    {
        readonly List<double[]> _matrices = new List<double[]>();   // one per fragment, 16 values, 0-based
        // Local coordinates (double: model coordinates can be far from the origin) and the fragment of each primitive.
        readonly List<double> _tri = new List<double>(); readonly List<int> _triFrag = new List<int>();   // 9 per triangle
        readonly List<double> _lin = new List<double>(); readonly List<int> _linFrag = new List<int>();   // 6 per line
        readonly List<double> _pts = new List<double>(); readonly List<int> _ptsFrag = new List<int>();   // 3 per point
        public int Triangles => _triFrag.Count;
        public int Lines => _linFrag.Count;
        public int Points => _ptsFrag.Count;
        /// <summary>Snap points: snapping aids Navisworks reports, not visible geometry. Counted, never exported.</summary>
        public int SnapPoints { get; private set; }
        public int Fragments => _matrices.Count;
        public bool IsEmpty => Triangles == 0 && Lines == 0 && Points == 0;

        /// <summary>Start a fragment. matrix: 16 values from InwLTransform3f3.Matrix in order (null = identity).</summary>
        public void BeginFragment(double[] matrix)
        {
            if (matrix != null && matrix.Length != 16) throw new ArgumentException("matrix must have 16 values");
            _matrices.Add(matrix ?? new double[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 });
        }

        int Frag() { if (_matrices.Count == 0) BeginFragment(null); return _matrices.Count - 1; }

        public void Triangle(double x1, double y1, double z1, double x2, double y2, double z2, double x3, double y3, double z3)
        {
            _triFrag.Add(Frag());
            _tri.Add(x1); _tri.Add(y1); _tri.Add(z1); _tri.Add(x2); _tri.Add(y2); _tri.Add(z2); _tri.Add(x3); _tri.Add(y3); _tri.Add(z3);
        }

        public void Line(double x1, double y1, double z1, double x2, double y2, double z2)
        {
            _linFrag.Add(Frag());
            _lin.Add(x1); _lin.Add(y1); _lin.Add(z1); _lin.Add(x2); _lin.Add(y2); _lin.Add(z2);
        }

        public void Point(double x, double y, double z)
        {
            _ptsFrag.Add(Frag());
            _pts.Add(x); _pts.Add(y); _pts.Add(z);
        }

        public void SnapPoint() => SnapPoints++;

        public static void Apply(double[] m, MatrixConvention c, double x, double y, double z, out double ox, out double oy, out double oz)
        {
            switch (c)
            {
                case MatrixConvention.RowVector:
                    ox = x * m[0] + y * m[4] + z * m[8] + m[12]; oy = x * m[1] + y * m[5] + z * m[9] + m[13]; oz = x * m[2] + y * m[6] + z * m[10] + m[14]; return;
                case MatrixConvention.ColumnVector:
                    ox = m[0] * x + m[1] * y + m[2] * z + m[3]; oy = m[4] * x + m[5] * y + m[6] * z + m[7]; oz = m[8] * x + m[9] * y + m[10] * z + m[11]; return;
                default: ox = x; oy = y; oz = z; return;
            }
        }

        /// <summary>Every corner of every primitive: (local list, fragment list, corners per primitive).</summary>
        IEnumerable<(List<double> coords, List<int> frags, int corners)> Kinds()
        {
            yield return (_tri, _triFrag, 3); yield return (_lin, _linFrag, 2); yield return (_pts, _ptsFrag, 1);
        }

        /// <summary>World bounding box (model units) of everything collected (triangles, lines and points), under a convention: minX, minY, minZ, maxX, maxY, maxZ.</summary>
        public double[] WorldBox(MatrixConvention c)
        {
            var b = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
            foreach (var (coords, frags, corners) in Kinds())
                for (int t = 0; t < frags.Count; t++)
                {
                    var m = _matrices[frags[t]];
                    for (int k = 0; k < corners; k++)
                    {
                        int o = (t * corners + k) * 3;
                        Apply(m, c, coords[o], coords[o + 1], coords[o + 2], out var x, out var y, out var z);
                        if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (z < b[2]) b[2] = z;
                        if (x > b[3]) b[3] = x; if (y > b[4]) b[4] = y; if (z > b[5]) b[5] = z;
                    }
                }
            return b;
        }

        /// <summary>How far a box is from Navisworks' own box for the item, relative to its size (0 = same).</summary>
        public static double BoxError(double[] a, double[] b)
        {
            double size = Math.Max(1e-6, Math.Max(b[3] - b[0], Math.Max(b[4] - b[1], b[5] - b[2])));
            double e = 0; for (int i = 0; i < 6; i++) e = Math.Max(e, Math.Abs(a[i] - b[i]));
            return e / size;
        }

        /// <summary>The convention whose result matches Navisworks' bounding box for this item best, and how well (0 = exactly).</summary>
        public MatrixConvention BestConvention(double[] expectedBox, out double error)
        {
            var best = MatrixConvention.RowVector; error = double.MaxValue;
            foreach (MatrixConvention c in new[] { MatrixConvention.RowVector, MatrixConvention.ColumnVector, MatrixConvention.None })
            {
                var e = BoxError(WorldBox(c), expectedBox);
                if (e < error - 1e-9) { error = e; best = c; }
            }
            return best;
        }

        /// <summary>
        /// The welded primitives in metres: world point * scale - offset. Corners closer than `weld` metres become one vertex,
        /// shared by triangles, lines and points. Degenerate triangles (two corners welded together) and zero-length lines are
        /// dropped and counted; points are all kept.
        /// </summary>
        public BuiltMesh Build(MatrixConvention c, double scale, double[] offset, double weld = 1e-5)
        {
            var map = new Dictionary<(long, long, long), uint>();
            var pos = new List<float>();
            // A corner's welded key; the vertex is only added when a primitive that uses it survives, so dropped
            // (degenerate) primitives leave no stray vertices behind.
            (long, long, long) Key(double[] m, List<double> coords, int o, out double x, out double y, out double z)
            {
                Apply(m, c, coords[o], coords[o + 1], coords[o + 2], out x, out y, out z);
                x = x * scale - offset[0]; y = y * scale - offset[1]; z = z * scale - offset[2];
                return ((long)Math.Round(x / weld), (long)Math.Round(y / weld), (long)Math.Round(z / weld));
            }
            uint Add((long, long, long) key, double x, double y, double z)
            {
                if (!map.TryGetValue(key, out var vi)) { vi = (uint)(pos.Count / 3); map[key] = vi; pos.Add((float)x); pos.Add((float)y); pos.Add((float)z); }
                return vi;
            }
            var r = new BuiltMesh();
            var tri = new List<uint>(_triFrag.Count * 3);
            for (int t = 0; t < _triFrag.Count; t++)
            {
                var m = _matrices[_triFrag[t]];
                var ka = Key(m, _tri, t * 9, out var ax, out var ay, out var az); var kb = Key(m, _tri, t * 9 + 3, out var bx, out var by, out var bz); var kd = Key(m, _tri, t * 9 + 6, out var dx, out var dy, out var dz);
                if (ka.Equals(kb) || kb.Equals(kd) || ka.Equals(kd)) { r.DroppedTriangles++; continue; }
                tri.Add(Add(ka, ax, ay, az)); tri.Add(Add(kb, bx, by, bz)); tri.Add(Add(kd, dx, dy, dz));
            }
            var lin = new List<uint>(_linFrag.Count * 2);
            for (int t = 0; t < _linFrag.Count; t++)
            {
                var m = _matrices[_linFrag[t]];
                var ka = Key(m, _lin, t * 6, out var ax, out var ay, out var az); var kb = Key(m, _lin, t * 6 + 3, out var bx, out var by, out var bz);
                if (ka.Equals(kb)) { r.DroppedLines++; continue; }
                lin.Add(Add(ka, ax, ay, az)); lin.Add(Add(kb, bx, by, bz));
            }
            var pts = new List<uint>(_ptsFrag.Count);
            for (int t = 0; t < _ptsFrag.Count; t++) { var k = Key(_matrices[_ptsFrag[t]], _pts, t * 3, out var x, out var y, out var z); pts.Add(Add(k, x, y, z)); }
            r.Positions = pos.ToArray(); r.Triangles = tri.ToArray(); r.Lines = lin.ToArray(); r.Points = pts.ToArray();
            return r;
        }

        /// <summary>Triangles only, as before (kept for callers that only want a surface mesh).</summary>
        public void Build(MatrixConvention c, double scale, double[] offset, out float[] positions, out uint[] indices, double weld = 1e-5)
        {
            var r = Build(c, scale, offset, weld);
            positions = r.Positions; indices = r.Triangles;
        }
    }
}

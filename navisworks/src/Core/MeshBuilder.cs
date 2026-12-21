// Collects one item's triangles, lines and points as Navisworks hands them over (local coordinates plus each fragment's
// local-to-world matrix), works out how to apply the matrix, converts to metres in the model frame and welds
// shared corners so the GLB stays small. Pure C#: tested on any OS by navisworks/tests.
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

    public sealed class MeshBuilder
    {
        readonly List<double[]> _matrices = new List<double[]>();   // one per fragment, 16 values, 0-based
        readonly List<double> _local = new List<double>();          // 9 per triangle (double: model coordinates can be far from the origin)
        readonly List<int> _fragmentOf = new List<int>();            // fragment index per triangle
        public int Triangles => _fragmentOf.Count;

        // lines and points (issue #10): local coordinates and the fragment of each, kept apart from the triangles
        readonly List<double> _lineLocal = new List<double>();      // 6 per segment
        readonly List<int> _lineFragment = new List<int>();
        readonly List<double> _pointLocal = new List<double>();     // 3 per point
        readonly List<int> _pointFragment = new List<int>();
        public int Lines => _lineFragment.Count;
        public int Points => _pointFragment.Count;
        /// <summary>Snap points Navisworks handed over: counted, never exported.</summary>
        public int SnapPoints { get; private set; }
        /// <summary>Nothing to show: no triangles, lines or points (snap points alone do not count).</summary>
        public bool IsEmpty => Triangles == 0 && Lines == 0 && Points == 0;
        /// <summary>Has lines or points as well as (or instead of) triangles.</summary>
        public bool HasLinework => Lines > 0 || Points > 0;

        public void Line(double x1, double y1, double z1, double x2, double y2, double z2)
        {
            if (_matrices.Count == 0) BeginFragment(null);
            _lineLocal.Add(x1); _lineLocal.Add(y1); _lineLocal.Add(z1); _lineLocal.Add(x2); _lineLocal.Add(y2); _lineLocal.Add(z2);
            _lineFragment.Add(_matrices.Count - 1);
        }

        /// <summary>One segment from six numbers (two ends).</summary>
        public void Line(float[] six) => Line(six[0], six[1], six[2], six[3], six[4], six[5]);

        public void Point(double x, double y, double z)
        {
            if (_matrices.Count == 0) BeginFragment(null);
            _pointLocal.Add(x); _pointLocal.Add(y); _pointLocal.Add(z);
            _pointFragment.Add(_matrices.Count - 1);
        }

        public void SnapPoint() => SnapPoints++;

        /// <summary>Start a fragment. matrix: 16 values from InwLTransform3f3.Matrix in order (null = identity).</summary>
        public void BeginFragment(double[] matrix)
        {
            if (matrix != null && matrix.Length != 16) throw new ArgumentException("matrix must have 16 values");
            _matrices.Add(matrix ?? new double[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 });
        }

        public void Triangle(double x1, double y1, double z1, double x2, double y2, double z2, double x3, double y3, double z3)
        {
            if (_matrices.Count == 0) BeginFragment(null);
            _local.Add(x1); _local.Add(y1); _local.Add(z1);
            _local.Add(x2); _local.Add(y2); _local.Add(z2);
            _local.Add(x3); _local.Add(y3); _local.Add(z3);
            _fragmentOf.Add(_matrices.Count - 1);
        }

        /// <summary>One triangle from nine numbers (three corners): what the quick corner read hands over.</summary>
        public void Triangle(float[] nine)
        {
            if (_matrices.Count == 0) BeginFragment(null);
            for (int k = 0; k < 9; k++) _local.Add(nine[k]);
            _fragmentOf.Add(_matrices.Count - 1);
        }

        /// <summary>Fragments started so far.</summary>
        public int Fragments => _matrices.Count;

        /// <summary>Forget everything collected (the same builder is then filled again).</summary>
        public void Clear()
        {
            _matrices.Clear(); _local.Clear(); _fragmentOf.Clear();
            _lineLocal.Clear(); _lineFragment.Clear(); _pointLocal.Clear(); _pointFragment.Clear(); SnapPoints = 0;
        }

        /// <summary>The local triangles of one fragment (nine numbers each), as collected. Fragments are filled one after another.</summary>
        public double[] FragmentTriangles(int fragment)
        {
            int first = _fragmentOf.IndexOf(fragment); if (first < 0) return new double[0];
            int last = first; while (last + 1 < _fragmentOf.Count && _fragmentOf[last + 1] == fragment) last++;
            var o = new double[(last - first + 1) * 9]; _local.CopyTo(first * 9, o, 0, o.Length);
            return o;
        }

        /// <summary>A whole fragment at once: its matrix and its local triangles (float[] or double[], nine numbers each).
        /// This is how a repeated part is placed again without reading it from Navisworks a second time.</summary>
        public void AddFragment(double[] matrix, Array triangles)
        {
            BeginFragment(matrix); int f = _matrices.Count - 1;
            if (triangles is float[] fl) { _local.Capacity = Math.Max(_local.Capacity, _local.Count + fl.Length); foreach (var v in fl) _local.Add(v); }
            else if (triangles is double[] d) _local.AddRange(d);
            else throw new ArgumentException("triangles must be float[] or double[]");
            for (int t = triangles.Length / 9; t > 0; t--) _fragmentOf.Add(f);
        }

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

        /// <summary>World bounding box (model units) of what was collected, under a convention: minX, minY, minZ, maxX, maxY, maxZ.</summary>
        public double[] WorldBox(MatrixConvention c)
        {
            var b = new[] { double.MaxValue, double.MaxValue, double.MaxValue, double.MinValue, double.MinValue, double.MinValue };
            for (int t = 0; t < _fragmentOf.Count; t++)
            {
                var m = _matrices[_fragmentOf[t]];
                for (int k = 0; k < 3; k++)
                {
                    int o = t * 9 + k * 3;
                    Apply(m, c, _local[o], _local[o + 1], _local[o + 2], out var x, out var y, out var z);
                    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (z < b[2]) b[2] = z;
                    if (x > b[3]) b[3] = x; if (y > b[4]) b[4] = y; if (z > b[5]) b[5] = z;
                }
            }
            // lines and points count too, so the convention can be found from an item made of lines only
            void Grow(List<double> local, int o, int f)
            {
                Apply(_matrices[f], c, local[o], local[o + 1], local[o + 2], out var x, out var y, out var z);
                if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (z < b[2]) b[2] = z;
                if (x > b[3]) b[3] = x; if (y > b[4]) b[4] = y; if (z > b[5]) b[5] = z;
            }
            for (int l = 0; l < _lineFragment.Count; l++) { Grow(_lineLocal, l * 6, _lineFragment[l]); Grow(_lineLocal, l * 6 + 3, _lineFragment[l]); }
            for (int q = 0; q < _pointFragment.Count; q++) Grow(_pointLocal, q * 3, _pointFragment[q]);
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
        /// The welded mesh in metres: world point * scale - offset. Corners closer than `weld` metres become one vertex.
        /// Degenerate triangles (two corners welded together) are dropped.
        /// </summary>
        public void Build(MatrixConvention c, double scale, double[] offset, out float[] positions, out uint[] indices, double weld = 1e-5)
        {
            var map = new Dictionary<(long, long, long), uint>();
            var pos = new List<float>(); var idx = new List<uint>(_fragmentOf.Count * 3);
            var tri = new uint[3];
            for (int t = 0; t < _fragmentOf.Count; t++)
            {
                var m = _matrices[_fragmentOf[t]];
                for (int k = 0; k < 3; k++)
                {
                    int o = t * 9 + k * 3;
                    Apply(m, c, _local[o], _local[o + 1], _local[o + 2], out var x, out var y, out var z);
                    x = x * scale - offset[0]; y = y * scale - offset[1]; z = z * scale - offset[2];
                    var key = ((long)Math.Round(x / weld), (long)Math.Round(y / weld), (long)Math.Round(z / weld));
                    if (!map.TryGetValue(key, out var vi)) { vi = (uint)(pos.Count / 3); map[key] = vi; pos.Add((float)x); pos.Add((float)y); pos.Add((float)z); }
                    tri[k] = vi;
                }
                if (tri[0] == tri[1] || tri[1] == tri[2] || tri[0] == tri[2]) continue;
                idx.Add(tri[0]); idx.Add(tri[1]); idx.Add(tri[2]);
            }
            positions = pos.ToArray(); indices = idx.ToArray();
        }

        /// <summary>
        /// The lines and points in metres (world point * scale - offset), with shared ends welded like Build does.
        /// lineIndices: two per segment; pointIndices: one per point; both index into positions.
        /// </summary>
        public void BuildLinework(MatrixConvention c, double scale, double[] offset, out float[] positions, out uint[] lineIndices, out uint[] pointIndices, double weld = 1e-5)
        {
            var map = new Dictionary<(long, long, long), uint>(); var pos = new List<float>();
            uint Vertex(List<double> local, int o, int f)
            {
                Apply(_matrices[f], c, local[o], local[o + 1], local[o + 2], out var x, out var y, out var z);
                x = x * scale - offset[0]; y = y * scale - offset[1]; z = z * scale - offset[2];
                var key = ((long)Math.Round(x / weld), (long)Math.Round(y / weld), (long)Math.Round(z / weld));
                if (!map.TryGetValue(key, out var vi)) { vi = (uint)(pos.Count / 3); map[key] = vi; pos.Add((float)x); pos.Add((float)y); pos.Add((float)z); }
                return vi;
            }
            var li = new uint[_lineFragment.Count * 2];
            for (int l = 0; l < _lineFragment.Count; l++) { li[l * 2] = Vertex(_lineLocal, l * 6, _lineFragment[l]); li[l * 2 + 1] = Vertex(_lineLocal, l * 6 + 3, _lineFragment[l]); }
            var pi = new uint[_pointFragment.Count];
            for (int q = 0; q < _pointFragment.Count; q++) pi[q] = Vertex(_pointLocal, q * 3, _pointFragment[q]);
            positions = pos.ToArray(); lineIndices = li; pointIndices = pi;
        }
    }
}

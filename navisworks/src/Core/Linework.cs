// Lines and points from Navisworks (grid lines, setting-out, 2D linework from DWG, survey points) for the export (issue #10).
//
// Navisworks hands an item's geometry over as triangles, lines, points and snap points. Before this, only triangles were
// kept, so an item made of lines vanished and a selection of only lines had nothing to export. GLB viewers can draw lines,
// but the rest of the route (the .bimja studio files, IFC, Fragments, Blender's Cycles) renders surfaces only. So every
// line becomes a thin square rod and every point a small octahedron, in the model frame (metres, z up), and they go through
// the export like any other triangles: instances, scene parts, Fragments and Blender all see them, and the item keeps its
// identity, transform and units. Snap points are counted and never exported (they are for snapping, not for showing).
// Every item records what it was made of (extras "geometry" and "linework"), and the export's manifest counts them.
// Pure C#: tested by navisworks/tests. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;

namespace BIMja.NavisworksBridge.Core
{
    public static class Linework
    {
        /// <summary>The rod width used when the request gives none: 2 cm (visible in a building model, thin next to walls).</summary>
        public const double DefaultWidthM = 0.02;

        /// <summary>What an item is made of: triangles, lines, points, mixed or empty (snap points do not count).</summary>
        public static string Kind(long triangles, long lines, long points)
        {
            int kinds = (triangles > 0 ? 1 : 0) + (lines > 0 ? 1 : 0) + (points > 0 ? 1 : 0);
            if (kinds == 0) return "empty";
            if (kinds > 1) return "mixed";
            return triangles > 0 ? "triangles" : lines > 0 ? "lines" : "points";
        }

        /// <summary>
        /// Add rods for the lines and octahedra for the points to a welded triangle mesh. positions: x, y, z per vertex
        /// (metres, model frame). lineIndices: two per segment and pointIndices: one per point, into linePositions.
        /// width: rod width and point size in metres (a point is 1.25 times as wide as a rod). Returns the new arrays
        /// through pos and idx; zeroLength counts the segments left out because both ends are the same point.
        /// </summary>
        public static void Append(ref float[] pos, ref uint[] idx, float[] linePositions, uint[] lineIndices, uint[] pointIndices, double width, out int zeroLength)
        {
            if (width <= 0 || double.IsNaN(width)) throw new ArgumentException("line width must be more than 0");
            if (lineIndices != null && lineIndices.Length % 2 != 0) throw new ArgumentException("line indices must come in pairs");
            zeroLength = 0;
            var p = new List<float>(pos ?? new float[0]); var t = new List<uint>(idx ?? new uint[0]);
            int nv = linePositions == null ? 0 : linePositions.Length / 3;
            double h = width / 2;
            if (lineIndices != null)
                for (int s = 0; s < lineIndices.Length; s += 2)
                {
                    uint ia = lineIndices[s], ib = lineIndices[s + 1];
                    if (ia >= nv || ib >= nv) throw new ArgumentException($"line index out of range ({Math.Max(ia, ib)} of {nv})");
                    double ax = linePositions[ia * 3], ay = linePositions[ia * 3 + 1], az = linePositions[ia * 3 + 2];
                    double bx = linePositions[ib * 3], by = linePositions[ib * 3 + 1], bz = linePositions[ib * 3 + 2];
                    double dx = bx - ax, dy = by - ay, dz = bz - az, len = Math.Sqrt(dx * dx + dy * dy + dz * dz);
                    if (len < 1e-6) { zeroLength++; continue; }
                    dx /= len; dy /= len; dz /= len;
                    // u: across the rod, horizontal where it can be (a vertical rod uses x); v = d x u
                    double ux, uy, uz;
                    if (Math.Abs(dz) > 0.99) { ux = 1; uy = 0; uz = 0; } else { ux = dy; uy = -dx; uz = 0; }
                    double ul = Math.Sqrt(ux * ux + uy * uy + uz * uz); ux /= ul; uy /= ul; uz /= ul;
                    double vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
                    uint b0 = (uint)(p.Count / 3);
                    foreach (var end in new[] { 0, 1 })
                    {
                        double cx = end == 0 ? ax : bx, cy = end == 0 ? ay : by, cz = end == 0 ? az : bz;
                        foreach (var (su, sv) in new[] { (-1, -1), (1, -1), (1, 1), (-1, 1) })
                        {
                            p.Add((float)(cx + h * (su * ux + sv * vx))); p.Add((float)(cy + h * (su * uy + sv * vy))); p.Add((float)(cz + h * (su * uz + sv * vz)));
                        }
                    }
                    // four sides (outward), then the two end caps
                    for (int k = 0; k < 4; k++)
                    {
                        uint a0 = b0 + (uint)k, a1 = b0 + (uint)((k + 1) % 4), c0 = a0 + 4, c1 = a1 + 4;
                        t.Add(a0); t.Add(a1); t.Add(c1); t.Add(a0); t.Add(c1); t.Add(c0);
                    }
                    t.Add(b0); t.Add(b0 + 3); t.Add(b0 + 2); t.Add(b0); t.Add(b0 + 2); t.Add(b0 + 1);
                    t.Add(b0 + 4); t.Add(b0 + 5); t.Add(b0 + 6); t.Add(b0 + 4); t.Add(b0 + 6); t.Add(b0 + 7);
                }
            if (pointIndices != null)
            {
                double r = width * 1.25 / 2;
                foreach (var ip in pointIndices)
                {
                    if (ip >= nv) throw new ArgumentException($"point index out of range ({ip} of {nv})");
                    double cx = linePositions[ip * 3], cy = linePositions[ip * 3 + 1], cz = linePositions[ip * 3 + 2];
                    uint b0 = (uint)(p.Count / 3);
                    foreach (var (ox, oy, oz) in new[] { (r, 0.0, 0.0), (-r, 0.0, 0.0), (0.0, r, 0.0), (0.0, -r, 0.0), (0.0, 0.0, r), (0.0, 0.0, -r) })
                    { p.Add((float)(cx + ox)); p.Add((float)(cy + oy)); p.Add((float)(cz + oz)); }
                    // +x 0, -x 1, +y 2, -y 3, +z 4, -z 5: eight faces, outward
                    foreach (var (a, b, c) in new[] { (0, 2, 4), (2, 1, 4), (1, 3, 4), (3, 0, 4), (2, 0, 5), (1, 2, 5), (3, 1, 5), (0, 3, 5) })
                    { t.Add(b0 + (uint)a); t.Add(b0 + (uint)b); t.Add(b0 + (uint)c); }
                }
            }
            pos = p.ToArray(); idx = t.ToArray();
        }
    }
}

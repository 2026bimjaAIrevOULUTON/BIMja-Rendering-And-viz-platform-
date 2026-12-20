// Reads the numbers of an array that came from a COM call in one step.
//
// Navisworks hands over a triangle corner, a matrix or a path as a COM array, which .NET sees as an array that starts
// at 1. Reading it number by number (Array.GetValue) wraps every number in an object: on five million triangles that
// alone took two seconds in our measurement, against 0.15 seconds for one Array.Copy per corner. An array of another
// kind than expected is still read, the slow way. Pure C#: tested by navisworks/tests. MIT licence, see LICENSE.
using System;

namespace BIMja.NavisworksBridge.Core
{
    public static class ComNumbers
    {
        static readonly Type Float1 = typeof(float).MakeArrayType(1), Double1 = typeof(double).MakeArrayType(1), Int1 = typeof(int).MakeArrayType(1);
        [ThreadStatic] static double[] _d; [ThreadStatic] static float[] _f;

        /// <summary>Copy the first `count` numbers of `a` to `into` at `at`, as floats. False when `a` is too short.</summary>
        public static bool Floats(Array a, float[] into, int at, int count)
        {
            if (a == null || a.Rank != 1 || a.Length < count) return false;
            var t = a.GetType(); int lb = a.GetLowerBound(0);
            if (t == Float1 || t == typeof(float[])) { Array.Copy(a, lb, into, at, count); return true; }
            if (t == Double1 || t == typeof(double[]))
            {
                var d = _d; if (d == null || d.Length < count) _d = d = new double[Math.Max(16, count)];
                Array.Copy(a, lb, d, 0, count); for (int k = 0; k < count; k++) into[at + k] = (float)d[k];
                return true;
            }
            for (int k = 0; k < count; k++) into[at + k] = Convert.ToSingle(a.GetValue(lb + k));
            return true;
        }

        /// <summary>Copy the first `count` numbers of `a` to `into` at `at`, as doubles. False when `a` is too short.</summary>
        public static bool Doubles(Array a, double[] into, int at, int count)
        {
            if (a == null || a.Rank != 1 || a.Length < count) return false;
            var t = a.GetType(); int lb = a.GetLowerBound(0);
            if (t == Double1 || t == typeof(double[])) { Array.Copy(a, lb, into, at, count); return true; }
            if (t == Float1 || t == typeof(float[]))
            {
                var f = _f; if (f == null || f.Length < count) _f = f = new float[Math.Max(16, count)];
                Array.Copy(a, lb, f, 0, count); for (int k = 0; k < count; k++) into[at + k] = f[k];
                return true;
            }
            for (int k = 0; k < count; k++) into[at + k] = Convert.ToDouble(a.GetValue(lb + k));
            return true;
        }

        /// <summary>
        /// A key for an array of whole numbers (a Navisworks path): two arrays with the same numbers give the same key.
        /// Two 64-bit hashes and the length, so two different paths giving one key does not happen in practice.
        /// </summary>
        public static PathKey Key(Array a)
        {
            if (a == null || a.Rank != 1) return default(PathKey);
            int n = a.Length, lb = a.GetLowerBound(0); var t = a.GetType();
            ulong h1 = 1469598103934665603UL, h2 = 0x9E3779B97F4A7C15UL;
            if (t == Int1 || t == typeof(int[]))
            {
                var buf = new int[n]; Array.Copy(a, lb, buf, 0, n);
                for (int k = 0; k < n; k++) Mix(ref h1, ref h2, buf[k]);
            }
            else for (int k = 0; k < n; k++) Mix(ref h1, ref h2, Convert.ToInt64(a.GetValue(lb + k)));
            return new PathKey(h1, h2, n);
        }

        static void Mix(ref ulong h1, ref ulong h2, long v)
        {
            unchecked { h1 = (h1 ^ (ulong)v) * 1099511628211UL; h2 = (h2 + (ulong)v + 0x632BE59BD9B4E019UL) * 0xBF58476D1CE4E5B9UL; h2 ^= h2 >> 31; }
        }
    }

    /// <summary>The key of a Navisworks path (see ComNumbers.Key).</summary>
    public struct PathKey : IEquatable<PathKey>
    {
        public readonly ulong A, B; public readonly int Length;
        public PathKey(ulong a, ulong b, int length) { A = a; B = b; Length = length; }
        public bool Equals(PathKey o) => A == o.A && B == o.B && Length == o.Length;
        public override bool Equals(object o) => o is PathKey k && Equals(k);
        public override int GetHashCode() => unchecked((int)(A ^ (A >> 32) ^ B) * 31 + Length);
    }
}

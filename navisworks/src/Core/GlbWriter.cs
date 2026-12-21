// glTF 2.0 binary (GLB) writer for the export: one node per Navisworks item, each placing an indexed triangle mesh.
// Repeated parts share one mesh (instances, see Simplifier.cs); materials are shared by colour, opacity and name. Vertex data streams to a temporary file, so a large selection
// does not have to fit in memory twice. Node reads the result with src/glb.js; the layout matches writeGlb there.
// Input positions are in the model frame (metres, z up, origin offset already removed); the GLB is +Y up as glTF requires.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>One item's welded triangle mesh in the model frame (metres, z up).</summary>
    public sealed class ItemMesh
    {
        public string Name;
        public float[] Positions;   // x, y, z per vertex
        public uint[] Indices;      // three per triangle
        public double[] Color = { 0.75, 0.75, 0.75 }; // 0..1
        public double Opacity = 1;
        public string MaterialName; // optional
        public Dictionary<string, object> Extras = new Dictionary<string, object>();
        /// <summary>Not simplified by detail_m (rods made from lines would lose their thickness, see Linework.cs).</summary>
        public bool KeepDetail;
        public int Triangles => Indices == null ? 0 : Indices.Length / 3;
    }

    public sealed class GlbWriter : ISceneSink, IDisposable
    {
        const uint Magic = 0x46546c67, JsonChunk = 0x4e4f534a, BinChunk = 0x004e4942;
        readonly string _binPath;
        readonly FileStream _bin;
        readonly BinaryWriter _bw;
        readonly List<object> _nodes = new List<object>(), _meshes = new List<object>(), _materials = new List<object>(), _accessors = new List<object>(), _views = new List<object>(), _rootNodes = new List<object>();
        readonly Dictionary<string, int> _materialIndex = new Dictionary<string, int>();
        public long Triangles { get; private set; }       // every placed copy counted
        public long StoredTriangles { get; private set; } // what the file holds
        public int Nodes => _nodes.Count;

        public GlbWriter(string tempFolder)
        {
            _binPath = Path.Combine(tempFolder, "model.bin.tmp");
            _bin = new FileStream(_binPath, FileMode.Create, FileAccess.ReadWrite, FileShare.None, 1 << 20);
            _bw = new BinaryWriter(_bin);
        }

        void Align4() { while (_bin.Position % 4 != 0) _bw.Write((byte)0); }

        /// <summary>Add one item at its own position: a mesh and a node that places it as is.</summary>
        public void Add(ItemMesh m)
        {
            if (m.Positions == null || m.Indices == null || m.Positions.Length < 9 || m.Indices.Length < 3) return;
            int mesh = AddMesh(m); AddNode(mesh, null, m.Name, m.Extras, m.Triangles);
        }

        /// <summary>Add a mesh without placing it; returns its index for AddNode. Positions are converted from z up to y up: (x, y, z) -> (x, z, -y).</summary>
        public int AddMesh(ItemMesh m)
        {
            if (m.Positions == null || m.Indices == null || m.Positions.Length < 9 || m.Indices.Length < 3) throw new ArgumentException($"{m.Name}: empty mesh");
            int vertexCount = m.Positions.Length / 3;
            var min = new double[] { double.MaxValue, double.MaxValue, double.MaxValue };
            var max = new double[] { double.MinValue, double.MinValue, double.MinValue };
            Align4();
            long posOffset = _bin.Position;
            for (int v = 0; v < vertexCount; v++)
            {
                float x = m.Positions[v * 3], y = m.Positions[v * 3 + 2], z = -m.Positions[v * 3 + 1];
                _bw.Write(x); _bw.Write(y); _bw.Write(z);
                if (x < min[0]) min[0] = x; if (y < min[1]) min[1] = y; if (z < min[2]) min[2] = z;
                if (x > max[0]) max[0] = x; if (y > max[1]) max[1] = y; if (z > max[2]) max[2] = z;
            }
            long posLength = _bin.Position - posOffset;
            Align4();
            long idxOffset = _bin.Position;
            foreach (var i in m.Indices) { if (i >= vertexCount) throw new ArgumentException($"{m.Name}: index {i} out of range"); _bw.Write(i); }
            long idxLength = _bin.Position - idxOffset;

            _views.Add(View(posOffset, posLength, 34962));
            _accessors.Add(new Dictionary<string, object> { ["bufferView"] = _views.Count - 1, ["componentType"] = 5126, ["count"] = vertexCount, ["type"] = "VEC3", ["min"] = min, ["max"] = max });
            _views.Add(View(idxOffset, idxLength, 34963));
            _accessors.Add(new Dictionary<string, object> { ["bufferView"] = _views.Count - 1, ["componentType"] = 5125, ["count"] = m.Indices.Length, ["type"] = "SCALAR" });

            var prim = new Dictionary<string, object> { ["attributes"] = new Dictionary<string, object> { ["POSITION"] = _accessors.Count - 2 }, ["indices"] = _accessors.Count - 1, ["material"] = Material(m), ["mode"] = 4 };
            _meshes.Add(new Dictionary<string, object> { ["name"] = m.Name ?? "", ["primitives"] = new List<object> { prim } });
            StoredTriangles += m.Triangles;
            return _meshes.Count - 1;
        }

        /// <summary>
        /// Place a mesh. matrix: model frame (metres, z up), row-major 3x4 (rotation | translation), or null for none.
        /// It is written as the glTF node matrix (y up, column-major). triangles: the mesh's triangle count, for the totals.
        /// </summary>
        public void AddNode(int mesh, double[] matrix, string name, Dictionary<string, object> extras, long triangles)
        {
            if (mesh < 0 || mesh >= _meshes.Count) throw new ArgumentException("no such mesh");
            var node = new Dictionary<string, object> { ["name"] = name ?? "", ["mesh"] = mesh };
            if (matrix != null) node["matrix"] = GltfMatrix(matrix);
            if (extras != null && extras.Count > 0) node["extras"] = extras;
            _nodes.Add(node);
            _rootNodes.Add(_nodes.Count - 1);
            Triangles += triangles;
        }

        /// <summary>Model frame 3x4 (z up) to a glTF column-major 4x4 (y up): C M C^T with C (x, y, z) -> (x, z, -y).</summary>
        public static double[] GltfMatrix(double[] m)
        {
            // rows of M in the model frame
            double[,] r = { { m[0], m[1], m[2] }, { m[4], m[5], m[6] }, { m[8], m[9], m[10] } };
            double[,] C = { { 1, 0, 0 }, { 0, 0, 1 }, { 0, -1, 0 } };
            var g = new double[3, 3];
            for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) { double s = 0; for (int a = 0; a < 3; a++) for (int b = 0; b < 3; b++) s += C[i, a] * r[a, b] * C[j, b]; g[i, j] = s; }
            double tx = m[3], ty = m[11], tz = -m[7];
            return new[] { g[0, 0], g[1, 0], g[2, 0], 0, g[0, 1], g[1, 1], g[2, 1], 0, g[0, 2], g[1, 2], g[2, 2], 0, tx, ty, tz, 1 };
        }

        static Dictionary<string, object> View(long offset, long length, int target) =>
            new Dictionary<string, object> { ["buffer"] = 0, ["byteOffset"] = offset, ["byteLength"] = length, ["target"] = target };

        public static string Hex(double[] c) => "#" + string.Concat(Array.ConvertAll(new[] { c[0], c[1], c[2] }, v => ((int)Math.Round(Math.Max(0, Math.Min(1, v)) * 255)).ToString("x2", CultureInfo.InvariantCulture)));

        int Material(ItemMesh m)
        {
            double op = Math.Round(Math.Max(0, Math.Min(1, m.Opacity)), 3);
            string key = Hex(m.Color) + "|" + op.ToString(CultureInfo.InvariantCulture) + "|" + (m.MaterialName ?? "");
            if (_materialIndex.TryGetValue(key, out var k)) return k;
            var mat = new Dictionary<string, object>
            {
                ["name"] = m.MaterialName ?? ("colour " + Hex(m.Color)),
                ["doubleSided"] = true,
                ["pbrMetallicRoughness"] = new Dictionary<string, object> { ["baseColorFactor"] = new[] { Clamp(m.Color[0]), Clamp(m.Color[1]), Clamp(m.Color[2]), op }, ["metallicFactor"] = 0.0, ["roughnessFactor"] = 0.8 },
            };
            if (op < 1) mat["alphaMode"] = "BLEND";
            _materials.Add(mat);
            _materialIndex[key] = _materials.Count - 1;
            return _materials.Count - 1;
        }
        static double Clamp(double v) => Math.Max(0, Math.Min(1, v));

        /// <summary>Write the .glb: header, JSON chunk, then the binary chunk copied from the temporary file.</summary>
        public void Save(string path, Dictionary<string, object> sceneExtras = null)
        {
            Align4(); _bw.Flush();
            long binLength = _bin.Length;
            var scene = new Dictionary<string, object> { ["name"] = "Navisworks selection", ["nodes"] = _rootNodes };
            if (sceneExtras != null) scene["extras"] = sceneExtras;
            var json = new Dictionary<string, object>
            {
                ["asset"] = new Dictionary<string, object> { ["version"] = "2.0", ["generator"] = "BIMja Navisworks bridge" },
                ["scene"] = 0,
                ["scenes"] = new List<object> { scene },
                ["nodes"] = _nodes, ["meshes"] = _meshes, ["materials"] = _materials, ["accessors"] = _accessors, ["bufferViews"] = _views,
                ["buffers"] = new List<object> { new Dictionary<string, object> { ["byteLength"] = binLength } },
            };
            var jsonBytes = Encoding.UTF8.GetBytes(Json.Write(json));
            int jsonPadded = (jsonBytes.Length + 3) / 4 * 4;
            long total = 12 + 8 + jsonPadded + (binLength > 0 ? 8 + binLength : 0);
            if (total > uint.MaxValue) throw new InvalidOperationException("The selection is larger than a GLB can hold (4 GB). Export it in parts.");
            using (var f = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
            using (var w = new BinaryWriter(f))
            {
                w.Write(Magic); w.Write(2u); w.Write((uint)total);
                w.Write((uint)jsonPadded); w.Write(JsonChunk); w.Write(jsonBytes); for (int i = jsonBytes.Length; i < jsonPadded; i++) w.Write((byte)0x20);
                if (binLength > 0)
                {
                    w.Write((uint)binLength); w.Write(BinChunk); w.Flush();
                    _bin.Position = 0; _bin.CopyTo(f);
                }
            }
        }

        public void Dispose()
        {
            _bw.Dispose();
            try { File.Delete(_binPath); } catch (IOException) { }
        }
    }
}

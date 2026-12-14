// glTF 2.0 binary (GLB) writer for the export: one node per Navisworks item, one mesh each with up to three primitives
// sharing one position accessor: triangles (mode 4), line segments (mode 1) and points (mode 0). Materials are shared by
// colour, opacity and name. Vertex data streams to a temporary file, so a large selection
// does not have to fit in memory twice. Node reads the result with src/glb.js; the layout matches writeGlb there.
// Input positions are in the model frame (metres, z up, origin offset already removed); the GLB is +Y up as glTF requires.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>One item's welded geometry in the model frame (metres, z up): triangles, line segments and points.</summary>
    public sealed class ItemMesh
    {
        public string Name;
        public float[] Positions;   // x, y, z per vertex
        public uint[] Indices;      // three per triangle
        public uint[] LineIndices;  // two per line segment
        public uint[] PointIndices; // one per point
        public double[] Color = { 0.75, 0.75, 0.75 }; // 0..1
        public double Opacity = 1;
        public string MaterialName; // optional
        public Dictionary<string, object> Extras = new Dictionary<string, object>();
        public int Triangles => Indices == null ? 0 : Indices.Length / 3;
        public int Lines => LineIndices == null ? 0 : LineIndices.Length / 2;
        public int Points => PointIndices == null ? 0 : PointIndices.Length;
    }

    public sealed class GlbWriter : IDisposable
    {
        const uint Magic = 0x46546c67, JsonChunk = 0x4e4f534a, BinChunk = 0x004e4942;
        readonly string _binPath;
        readonly FileStream _bin;
        readonly BinaryWriter _bw;
        readonly List<object> _nodes = new List<object>(), _meshes = new List<object>(), _materials = new List<object>(), _accessors = new List<object>(), _views = new List<object>(), _rootNodes = new List<object>();
        readonly Dictionary<string, int> _materialIndex = new Dictionary<string, int>();
        public long Triangles { get; private set; }
        public long Lines { get; private set; }
        public long Points { get; private set; }
        public int Nodes => _nodes.Count;

        public GlbWriter(string tempFolder)
        {
            _binPath = Path.Combine(tempFolder, "model.bin.tmp");
            _bin = new FileStream(_binPath, FileMode.Create, FileAccess.ReadWrite, FileShare.None, 1 << 20);
            _bw = new BinaryWriter(_bin);
        }

        void Align4() { while (_bin.Position % 4 != 0) _bw.Write((byte)0); }

        /// <summary>
        /// Add one item. Positions are converted from z up to y up: (x, y, z) -> (x, z, -y). Returns false (and writes
        /// nothing) only when the item has no vertices or no triangles, lines or points; the caller reports that item.
        /// </summary>
        public bool Add(ItemMesh m)
        {
            if (m.Indices != null && m.Indices.Length % 3 != 0) throw new ArgumentException($"{m.Name}: triangle indices must come in threes");
            if (m.LineIndices != null && m.LineIndices.Length % 2 != 0) throw new ArgumentException($"{m.Name}: line indices must come in twos");
            int tri = m.Triangles, lin = m.Lines, pts = m.Points;
            if (m.Positions == null || m.Positions.Length < 3 || tri + lin + pts == 0) return false;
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
            _views.Add(View(posOffset, posLength, 34962));
            _accessors.Add(new Dictionary<string, object> { ["bufferView"] = _views.Count - 1, ["componentType"] = 5126, ["count"] = vertexCount, ["type"] = "VEC3", ["min"] = min, ["max"] = max });
            int posAccessor = _accessors.Count - 1;
            int material = Material(m);

            var prims = new List<object>();
            void Primitive(uint[] idx, int mode)
            {
                if (idx == null || idx.Length == 0) return;
                Align4();
                long off = _bin.Position;
                foreach (var i in idx) { if (i >= vertexCount) throw new ArgumentException($"{m.Name}: index {i} out of range"); _bw.Write(i); }
                _views.Add(View(off, _bin.Position - off, 34963));
                _accessors.Add(new Dictionary<string, object> { ["bufferView"] = _views.Count - 1, ["componentType"] = 5125, ["count"] = idx.Length, ["type"] = "SCALAR" });
                prims.Add(new Dictionary<string, object> { ["attributes"] = new Dictionary<string, object> { ["POSITION"] = posAccessor }, ["indices"] = _accessors.Count - 1, ["material"] = material, ["mode"] = mode });
            }
            Primitive(m.Indices, 4); Primitive(m.LineIndices, 1); Primitive(m.PointIndices, 0);

            _meshes.Add(new Dictionary<string, object> { ["name"] = m.Name ?? "", ["primitives"] = prims });
            var node = new Dictionary<string, object> { ["name"] = m.Name ?? "", ["mesh"] = _meshes.Count - 1 };
            if (m.Extras != null && m.Extras.Count > 0) node["extras"] = m.Extras;
            _nodes.Add(node);
            _rootNodes.Add(_nodes.Count - 1);
            Triangles += tri; Lines += lin; Points += pts;
            return true;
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

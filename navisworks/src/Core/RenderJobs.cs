// Render jobs for Navisworks' own renderer: the parts that need no Navisworks, so they are tested on any OS.
//  - RenderRequest: what an agent asks for (stills from saved viewpoints or cameras, a frame sequence for a video, or a
//    saved viewpoint animation exported by Navisworks itself), checked before anything runs.
//  - Renderers: which renderer id goes into Navisworks' image exporter ("lcodpopengl" for the viewport renderer; the
//    Autodesk ray-trace renderer's id is learned once from the Image Export dialog and kept in navisworks-render.json).
//  - RenderJob / RenderJobs: progress, cancel, outputs, kept in memory while Navisworks runs.
// The Navisworks side is in Navisworks/Renderer.cs. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

namespace BIMja.NavisworksBridge.Core
{
    /// <summary>One picture to render: a saved viewpoint (by name or "Folder/Name"), or a camera.</summary>
    public sealed class RenderShot
    {
        public string Name;           // file name stem
        public bool Current;          // the view on screen now, unchanged
        public string Viewpoint;      // saved viewpoint name or path, or null
        public double[] Position;     // camera position in metres, model frame including any origin offset (as Navisworks stores it, in metres)
        public double[] Rotation;     // Navisworks Rotation3D [A, B, C, D] (D scalar), turning a camera that looks down -Z with +Y up
        public double FovDeg;         // vertical field of view, degrees (perspective)
    }

    public sealed class RenderRequest
    {
        public string Kind;           // stills | frames | animation
        public string Name = "navisworks-render";
        public string OutDir;         // absolute; a new dated folder is made in it
        public int Width = 1920, Height = 1080;
        public string Format = "png"; // png | jpg (avi too, for kind animation)
        public string Renderer = "autodesk"; // autodesk | viewport | dialog (whatever the Image Export dialog holds)
        public string RendererId;     // explicit exporter renderer id, overrides Renderer
        public int AntiAlias = 4;     // viewport renderer only: 1, 2, 4, 8, 16, 32, 64
        public double Fps = 24;       // frames (for the MP4 that BIMja Render assembles) and animation
        public string Animation;      // kind animation: saved viewpoint animation name or path
        public List<RenderShot> Shots = new List<RenderShot>();

        public const int MaxShots = 20000, MaxSide = 8192;
        public static readonly string[] Kinds = { "stills", "frames", "animation" };
        public static readonly string[] RendererNames = { "autodesk", "viewport", "dialog" };

        public static RenderRequest Parse(IDictionary<string, object> b)
        {
            var r = new RenderRequest
            {
                Kind = Json.GetString(b, "kind", "stills"), Name = BridgeFile.SafeName(Json.GetString(b, "name", "navisworks-render")),
                OutDir = Json.GetString(b, "out_dir"), Width = (int)Json.GetNumber(b, "width", 1920), Height = (int)Json.GetNumber(b, "height", 1080),
                Format = (Json.GetString(b, "format", null) ?? "png").ToLowerInvariant(), Renderer = (Json.GetString(b, "renderer", null) ?? "autodesk").ToLowerInvariant(),
                RendererId = Json.GetString(b, "renderer_id"), AntiAlias = (int)Json.GetNumber(b, "anti_alias", 4), Fps = Json.GetNumber(b, "fps", 24),
                Animation = Json.GetString(b, "animation"),
            };
            if (!Kinds.Contains(r.Kind)) throw new BridgeException(400, "kind must be stills, frames or animation");
            if (r.Width < 16 || r.Height < 16 || r.Width > MaxSide || r.Height > MaxSide) throw new BridgeException(400, $"width and height must be 16 to {MaxSide} pixels");
            if (r.Kind == "animation" ? !new[] { "png", "jpg", "avi" }.Contains(r.Format) : !new[] { "png", "jpg" }.Contains(r.Format))
                throw new BridgeException(400, r.Kind == "animation" ? "format must be png, jpg or avi" : "format must be png or jpg");
            if (r.RendererId == null && !RendererNames.Contains(r.Renderer)) throw new BridgeException(400, "renderer must be autodesk, viewport or dialog (or give renderer_id)");
            if (r.RendererId != null && !SafeId(r.RendererId)) throw new BridgeException(400, "renderer_id may hold letters, digits, '.', '_' and '-' only");
            if (!new[] { 1, 2, 4, 8, 16, 32, 64 }.Contains(r.AntiAlias)) throw new BridgeException(400, "anti_alias must be 1, 2, 4, 8, 16, 32 or 64");
            if (r.Fps < 1 || r.Fps > 60) throw new BridgeException(400, "fps must be 1 to 60");
            if (r.OutDir != null && !Path.IsPathRooted(r.OutDir)) throw new BridgeException(400, "out_dir must be an absolute folder on this PC");

            if (r.Kind == "animation")
            {
                if (string.IsNullOrWhiteSpace(r.Animation)) throw new BridgeException(400, "kind animation needs `animation`: the name (or Folder/Name) of a saved viewpoint animation");
                return r;
            }
            if (!(b.TryGetValue("shots", out var s) && s is List<object> shots) || shots.Count == 0) throw new BridgeException(400, "shots must be a list of {viewpoint}, {current: true} or {position, rotation, fov_v_deg}");
            if (shots.Count > MaxShots) throw new BridgeException(400, $"at most {MaxShots} shots per job");
            var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < shots.Count; i++)
            {
                if (!(shots[i] is IDictionary<string, object> o)) throw new BridgeException(400, $"shot {i} must be an object");
                var shot = new RenderShot { Current = Json.GetBool(o, "current"), Viewpoint = Json.GetString(o, "viewpoint"), FovDeg = Json.GetNumber(o, "fov_v_deg", 50) };
                if (shot.Current && shot.Viewpoint != null) throw new BridgeException(400, $"shot {i}: give current or viewpoint, not both");
                if (!shot.Current && shot.Viewpoint == null)
                {
                    shot.Position = Vector(o, "position", 3, i); shot.Rotation = Vector(o, "rotation", 4, i);
                    var n = Math.Sqrt(shot.Rotation.Sum(v => v * v)); if (n < 1e-9) throw new BridgeException(400, $"shot {i}: rotation is zero");
                    for (int k = 0; k < 4; k++) shot.Rotation[k] /= n;
                    if (shot.FovDeg < 1 || shot.FovDeg > 170) throw new BridgeException(400, $"shot {i}: fov_v_deg must be 1 to 170");
                }
                var stem = r.Kind == "frames" ? "frame_" + i.ToString("D5") : BridgeFile.SafeName(Json.GetString(o, "name") ?? shot.Viewpoint ?? (shot.Current ? "current-view" : "view-" + (i + 1)));
                var unique = stem; for (int k = 2; !used.Add(unique); k++) unique = stem + "-" + k;
                shot.Name = unique; r.Shots.Add(shot);
            }
            return r;
        }

        static double[] Vector(IDictionary<string, object> o, string key, int n, int i)
        {
            if (!(o.TryGetValue(key, out var v) && v is List<object> l && l.Count == n && l.All(x => x is double d && !double.IsNaN(d) && !double.IsInfinity(d))))
                throw new BridgeException(400, $"shot {i}: {key} must be {n} numbers (or give `viewpoint` or `current: true`)");
            return l.Select(x => (double)x).ToArray();
        }

        public static bool SafeId(string s) => s.Length > 0 && s.Length <= 64 && s.All(c => char.IsLetterOrDigit(c) || c == '.' || c == '_' || c == '-');

        /// <summary>Navisworks' exporter format id for an image format.</summary>
        public static string ImageFormatId(string format) => format == "jpg" ? "lcodpexjpg" : "lcodpexpng";
        /// <summary>The animation exporter's format id (measured on Navisworks 2027 by others; see docs/NAVISWORKS-RENDER.md).</summary>
        public static string AnimationFormatId(string format) => format == "avi" ? "lcodpavi" : "image_anim_adapter_" + ImageFormatId(format);
    }

    /// <summary>Renderer ids for Navisworks' exporters, and the Autodesk id learned from the Image Export dialog.</summary>
    public static class Renderers
    {
        /// <summary>The viewport (OpenGL) renderer, as Navisworks' exporters name it.</summary>
        public const string Viewport = "lcodpopengl";
        static readonly string[] ViewportIds = { "lcodpopengl", "lcodpviewport" };

        public static string DefaultPath => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BIMja", "navisworks-render.json");

        public static string LearnedAutodesk(string path)
        {
            try { return File.Exists(path) && Json.Parse(File.ReadAllText(path)) is IDictionary<string, object> o ? Json.GetString(o, "autodesk_renderer_id") : null; }
            catch (FormatException) { return null; }
            catch (IOException) { return null; }
        }

        /// <summary>
        /// Keep the renderer id the Image Export dialog last used, if it is not the viewport one. Returns what was learned
        /// (null when the dialog still holds the viewport renderer or nothing).
        /// </summary>
        public static string Learn(string path, string dialogRendererId, string navisworksVersion)
        {
            if (string.IsNullOrEmpty(dialogRendererId) || ViewportIds.Contains(dialogRendererId.ToLowerInvariant())) return null;
            if (!RenderRequest.SafeId(dialogRendererId)) throw new BridgeException(409, "the Image Export dialog holds a renderer id this add-in does not accept: " + dialogRendererId.Length + " characters");
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(path, Json.Write(new Dictionary<string, object>
            {
                ["autodesk_renderer_id"] = dialogRendererId, ["learned"] = DateTime.UtcNow.ToString("o"), ["navisworks"] = navisworksVersion ?? "",
                ["note"] = "Learned by the BIMja add-in from Navisworks' Image Export dialog (Renderer: Autodesk). Delete this file to learn again.",
            }, indent: true), new UTF8Encoding(false));
            return dialogRendererId;
        }

        /// <summary>The id to put in export.image.renderer, or null to leave the dialog's own setting alone.</summary>
        public static string Resolve(RenderRequest r, string learnedAutodesk)
        {
            if (r.RendererId != null) return r.RendererId;
            switch (r.Renderer)
            {
                case "viewport": return Viewport;
                case "dialog": return null;
                default:
                    return learnedAutodesk ?? throw new BridgeException(409,
                        "The Autodesk renderer's id is not known yet. In Navisworks: Output > Image, set Renderer to Autodesk, press OK and save one picture; " +
                        "then call navisworks_render_learn (POST /api/render/learn). Or render with renderer \"dialog\" or \"viewport\".");
            }
        }

        public static bool IsViewport(string id) => id != null && ViewportIds.Contains(id.ToLowerInvariant());
    }

    /// <summary>Navisworks camera from metres: model units = metres / toMetres.</summary>
    public static class RenderCamera
    {
        public static double[] ToModelUnits(double[] metres, double toMetres)
        {
            if (!(toMetres > 0)) throw new BridgeException(409, "the document's units are unknown");
            return metres.Select(v => v / toMetres).ToArray();
        }
        public static double FovRadians(double deg) => deg * Math.PI / 180;
    }

    public sealed class RenderJob
    {
        static int _next;
        public readonly string Id;
        public readonly RenderRequest Request;
        public readonly string Dir;
        public readonly DateTime Created = DateTime.UtcNow;
        public string State = "queued"; // queued | running | done | failed | cancelled
        public string Error, RendererId;
        public int Done;
        public double Seconds;
        public readonly List<object> Outputs = new List<object>();
        public readonly List<object> Warnings = new List<object>();
        volatile bool _cancel;
        readonly object _lock = new object();

        public RenderJob(RenderRequest r, string dir)
        {
            Request = r; Dir = dir; Id = "nwr" + Interlocked.Increment(ref _next).ToString("D3") + "-" + Created.ToString("HHmmss");
        }

        public int Total => Request.Kind == "animation" ? 1 : Request.Shots.Count;
        public bool CancelRequested => _cancel;
        public bool Finished => State == "done" || State == "failed" || State == "cancelled";
        public void Cancel() { _cancel = true; lock (_lock) if (State == "queued") State = "cancelled"; }

        public void Start(string rendererId) { lock (_lock) { if (State == "queued") State = "running"; RendererId = rendererId; } }
        public void Frame(string file, double seconds, long bytes)
        {
            lock (_lock) { Done++; Seconds += seconds; Outputs.Add(new Dictionary<string, object> { ["file"] = file, ["bytes"] = bytes, ["seconds"] = Math.Round(seconds, 2) }); }
        }
        public void Warn(string w) { lock (_lock) if (Warnings.Count < 50) Warnings.Add(w); }
        public void Finish(string error = null)
        {
            lock (_lock)
            {
                if (Finished) return;
                State = error != null ? "failed" : _cancel ? "cancelled" : "done"; Error = error;
            }
        }

        public Dictionary<string, object> Public()
        {
            lock (_lock)
            {
                var each = Done > 0 ? Seconds / Done : 0;
                return new Dictionary<string, object>
                {
                    ["id"] = Id, ["kind"] = Request.Kind, ["name"] = Request.Name, ["state"] = State, ["error"] = Error, ["dir"] = Dir,
                    ["done"] = Done, ["total"] = Total, ["renderer_id"] = RendererId, ["width"] = Request.Width, ["height"] = Request.Height, ["format"] = Request.Format,
                    ["fps"] = Request.Fps, ["seconds"] = Math.Round(Seconds, 1), ["seconds_per_frame"] = Math.Round(each, 2),
                    ["eta_seconds"] = State == "running" && Done > 0 ? Math.Round(each * (Total - Done)) : (object)null,
                    ["frame_pattern"] = Request.Kind == "frames" ? "frame_%05d." + Request.Format : null,
                    ["outputs"] = Outputs.Count > 200 ? Outputs.Take(3).Concat(Outputs.Skip(Outputs.Count - 3)).ToList() : new List<object>(Outputs),
                    ["outputs_count"] = Outputs.Count, ["warnings"] = new List<object>(Warnings),
                };
            }
        }
    }

    /// <summary>Jobs started while this Navisworks runs; one runs at a time (Navisworks renders on its main thread).</summary>
    public sealed class RenderJobs
    {
        readonly Dictionary<string, RenderJob> _jobs = new Dictionary<string, RenderJob>();
        readonly object _lock = new object();

        public RenderJob Add(RenderRequest r, string dir)
        {
            lock (_lock)
            {
                if (_jobs.Values.Any(j => !j.Finished)) throw new BridgeException(409, "a Navisworks render is already running; wait for it or cancel it (navisworks_render_cancel)");
                var j = new RenderJob(r, dir); _jobs[j.Id] = j;
                foreach (var old in _jobs.Values.Where(x => x.Finished).OrderBy(x => x.Created).Take(Math.Max(0, _jobs.Count - 20)).ToList()) _jobs.Remove(old.Id);
                return j;
            }
        }
        public RenderJob Get(string id) { lock (_lock) return id != null && _jobs.TryGetValue(id, out var j) ? j : throw new BridgeException(404, "no such render job: " + id); }
        public List<object> All() { lock (_lock) return _jobs.Values.OrderBy(j => j.Created).Select(j => (object)j.Public()).ToList(); }
        public RenderJob Running() { lock (_lock) return _jobs.Values.FirstOrDefault(j => !j.Finished); }
    }

    public static class RenderFolders
    {
        /// <summary>A new folder for a job: parent\name-yyyyMMdd-HHmmss. Parent defaults to the linked project's renders\navisworks.</summary>
        public static string ForJob(string parent, string name, DateTime now)
        {
            if (string.IsNullOrEmpty(parent)) throw new BridgeException(400, "out_dir is required when no BIMja project is linked");
            parent = Path.GetFullPath(parent);
            foreach (var sys in new[] { Environment.SpecialFolder.Windows, Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.System })
            {
                var root = Environment.GetFolderPath(sys);
                if (!string.IsNullOrEmpty(root) && (parent + Path.DirectorySeparatorChar).StartsWith(Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new BridgeException(400, "out_dir must not be inside a Windows or Program Files folder");
            }
            return BridgeFile.NewExportFolder(parent, name, now);
        }
    }
}

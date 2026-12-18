# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Angad Tiwari (BIMja)
#
# OpenUSD (.usd, .usda, .usdc, .usdz) -> BIMja export folder: model.glb + manifest.json + viewpoints.json, the same layout
# the Navisworks add-in writes (docs/NAVISWORKS-BRIDGE.md), so src/navisworks.js importExport turns it into the render
# scene (or scene parts), Fragments for the web viewer and render jobs with no new code path. See docs/USD-IMPORT.md.
#
#   python usd_to_export.py <model.usd> <out_dir> [--simplify none|light|strong|auto] [--min-size-m M] [--detail-m M]
#          [--no-instances] [--properties none|basic|all] [--meters-per-unit X] [--keep-spaces] [--name NAME]
#
# What it keeps:
#   - One glTF node per element. An element is a prim that carries BIM data (ifc:* or bim:* attributes, assetInfo), an
#     instance of a prototype, or a mesh with neither above it. Its meshes (also those inside instances) are its parts.
#   - Instancing: meshes of a USD prototype (instanceable references) and of a PointInstancer are written once and placed
#     by each node's matrix, which src/glb.js reads as instances. Repeated meshes in a flat file (same shape, moved and/or
#     turned by a multiple of 90 degrees about the vertical) become instances too, as the add-in's Simplifier does.
#   - BIM data: GlobalId, IFC class, name, type, storey (from the Site > Building > Storey prim tree), category, and with
#     --properties all (the default) every other custom attribute, grouped by property set (ifc:pset:<Pset>:<Prop>).
#   - Colours: displayColor, else the bound UsdPreviewSurface diffuseColor and opacity. Cameras become viewpoints.
#   - Left out, as in the repo's IFC import: IfcSpace (unless --keep-spaces), IfcOpeningElement and IfcSite.
# Simplify presets match navisworks/src/Core/Simplifier.cs: light leaves out elements under 5 cm and merges corners within
# 5 mm, strong 15 cm and 2 cm, auto is light above 50,000 elements. Every decision is counted in manifest.json.
#
# Needs usd-core (pip install usd-core; Pixar's modified Apache 2.0 licence) and numpy (BSD). Progress goes to stderr as
# JSON lines; the summary is the last line on stdout.
import argparse, hashlib, json, math, os, struct, sys, tempfile, time
from datetime import datetime, timezone

try:
    import numpy as np
    from pxr import Usd, UsdGeom, UsdShade, Gf, Sdf
except ImportError as e:  # reported to Node as a structured error
    print(json.dumps({"error": f"missing Python package: {e.name or e}. Install with: python -m pip install usd-core numpy", "code": "missing_dependency"}))
    sys.exit(3)

FORMAT = "bimja-navisworks-export"
PRESETS = {"none": (0.0, 0.0), "light": (0.05, 0.005), "strong": (0.15, 0.02)}
AUTO_ITEMS = 50000
GLB_LIMIT = 4_000_000_000
DEFAULT_COLOR = (0.8, 0.8, 0.8)
GENERIC_MESH_NAMES = {"mesh", "geom", "geometry", "shape", "body", "solid"}
t_start = time.time()


def log(**kw):
    sys.stderr.write(json.dumps({"seconds": round(time.time() - t_start, 1), **kw}) + "\n"); sys.stderr.flush()


def humanise(s):
    """CableTray -> Cable Tray, BuildingStorey_Level_1 stays; underscores become spaces."""
    s = str(s or "")
    out = []
    for i, c in enumerate(s):
        if i and c.isupper() and (s[i - 1].islower() or (i + 1 < len(s) and s[i + 1].islower() and s[i - 1].isupper())):
            out.append(" ")
        out.append(c)
    return "".join(out).replace("_", " ").strip()


def short_id(s, n=80):
    s = str(s)
    if len(s) <= n:
        return s
    h = hashlib.blake2b(s.encode(), digest_size=5).hexdigest()
    return s[-(n - 11):] + "~" + h


# ---------------------------------------------------------------------------------------------- frames and matrices
def col(m):
    """Gf.Matrix4d (row-vector convention) -> numpy 4x4 for column vectors."""
    return np.array(m, dtype=np.float64).T


def stage_frame(stage, mpu_override):
    """A: USD world (its up axis, its units) -> glTF frame (+Y up, metres), as a 4x4 for column vectors."""
    up = UsdGeom.GetStageUpAxis(stage)
    authored = UsdGeom.StageHasAuthoredMetersPerUnit(stage)
    mpu = float(mpu_override) if mpu_override else float(UsdGeom.GetStageMetersPerUnit(stage))
    R = np.eye(4)
    if up == UsdGeom.Tokens.z:  # glTF = (x, z, -y)
        R[:3, :3] = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]
    S = np.diag([mpu, mpu, mpu, 1.0])
    return R @ S, up, mpu, authored


GLTF_TO_SCENE = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], dtype=np.float64)  # scene (z up) = (x, -z, y) of glTF


# ---------------------------------------------------------------------------------------------- prim data
def custom_attrs(prim):
    out = {}
    for a in prim.GetAuthoredAttributes():
        if not a.IsCustom():
            continue
        n = a.GetName()
        if n.startswith("primvars:") or n.startswith("xformOp"):
            continue
        try:
            v = a.Get()
        except Exception:
            continue
        if v is None:
            continue
        if isinstance(v, (str, int, float, bool)):
            out[n] = v
        else:
            s = str(v)
            if len(s) <= 400:
                out[n] = s
    info = prim.GetAssetInfo() or {}
    for k, v in info.items():
        if isinstance(v, (str, int, float, bool)):
            out[f"assetInfo:{k}"] = v
    return out


BIM_PREFIXES = ("ifc:", "bim:", "revit:", "userProperties:", "assetInfo:")
# Same as the repo's IFC import: rooms, openings (voids) and the site box are not rendered.
SKIP_CLASSES = {"IfcSpace", "IfcOpeningElement", "IfcSite"}


def is_bim(attrs):
    return any(k.startswith(BIM_PREFIXES) for k in attrs)


def first(attrs, *keys):
    for k in keys:
        v = attrs.get(k)
        if v not in (None, ""):
            return v
    return None


def ancestors(prim, root_path):
    names, p = [], prim.GetParent()
    while p and p.GetPath() != Sdf.Path.absoluteRootPath and p.GetPath() != root_path:
        names.append(p.GetName()); p = p.GetParent()
    return names  # nearest first


SPATIAL_PREFIXES = ("Site_", "IfcSite_", "Building_", "IfcBuilding_", "BuildingStorey_", "IfcBuildingStorey_", "Storey_", "Level_", "Project_", "IfcProject_")


def storey_of(names):
    for n in names:
        for pre in ("BuildingStorey_", "IfcBuildingStorey_", "Storey_", "Level_"):
            if n.startswith(pre):
                return n[len(pre):].replace("_", " ").strip() or n
    return None


def extras_for(prim, attrs, mode, source_file, root_path, fallback_name=None):
    names = ancestors(prim, root_path)
    gid = first(attrs, "ifc:globalId", "ifc:GlobalId", "bim:globalId", "bim:assetTag", "bim:id", "assetInfo:identifier")
    eid = short_id(gid if gid is not None else prim.GetPath().pathString)
    ifc_class = first(attrs, "ifc:class", "ifc:Class", "bim:ifcClass")
    category = first(attrs, "bim:category", "revit:category", "ifc:pset:Other:Category", "ifc:pset:Identity_Data:Category", "userProperties:category")
    name = first(attrs, "ifc:name", "bim:name", "assetInfo:name") or fallback_name or prim.GetName()
    x = {"id": eid, "name": str(name)[:200]}
    if ifc_class:
        x["class_name"] = str(ifc_class)
    if gid is not None:
        x["global_id"] = str(gid)
    x["usd_path"] = prim.GetPath().pathString
    if mode == "none":
        return x
    if category is not None:
        x["category"] = humanise(category) if " " not in str(category) else str(category)
    elif ifc_class:
        x["category"] = humanise(str(ifc_class)[3:] if str(ifc_class).startswith("Ifc") else ifc_class)
    t = first(attrs, "ifc:type", "bim:type")
    if t:
        x["type"] = str(t)
    st = storey_of(names)
    layer = st or (f"Hall {attrs['bim:hall']}" if "bim:hall" in attrs and attrs["bim:hall"] not in (-1, "-1") else None)
    if layer:
        x["layer"] = layer
    if st:
        x["storey"] = st
    mat = first(attrs, "ifc:material", "bim:material", "ifc:pset:Other:Material")
    if mat:
        x["material"] = str(mat)
    x["source_file"] = source_file
    # Spatial containers (Site, Building, Storey) say where an item is, not what it is, so they stay out of parents:
    # BIMja's category rules read parents, and "Site" would make every unmatched item terrain.
    x["parents"] = [humanise(n) for n in names if not n.startswith(SPATIAL_PREFIXES)][:4]
    if mode == "all":
        props = {}
        for k, v in attrs.items():
            if k.startswith("ifc:pset:"):
                rest = k[len("ifc:pset:"):]
                pset, _, prop = rest.partition(":")
                props.setdefault(pset or "Properties", {})[prop or pset] = v
            elif k in ("ifc:class", "ifc:globalId", "ifc:name", "ifc:type"):
                continue
            else:
                ns, _, prop = k.rpartition(":")
                props.setdefault(ns.replace(":", " ") or "Properties", {})[prop] = v
        if props:
            x["properties"] = props
    return x


def mesh_colour(prim, mesh):
    """(r, g, b), opacity, material name, authored? from displayColor or the bound UsdPreviewSurface."""
    try:
        pv = UsdGeom.PrimvarsAPI(prim).GetPrimvar("displayColor")
        if pv and pv.HasAuthoredValue():
            v = pv.Get()
            if v is not None and len(v):
                c = tuple(float(a) for a in v[0])
                op = 1.0
                po = UsdGeom.PrimvarsAPI(prim).GetPrimvar("displayOpacity")
                if po and po.HasAuthoredValue():
                    ov = po.Get(); op = float(ov[0]) if ov is not None and len(ov) else 1.0
                return c, op, None, True
    except Exception:
        pass
    try:
        mat, _ = UsdShade.MaterialBindingAPI(prim).ComputeBoundMaterial()
        if mat:
            name = mat.GetPrim().GetName()
            c, op = None, 1.0
            for s in Usd.PrimRange(mat.GetPrim()):
                sh = UsdShade.Shader(s)
                if not sh or sh.GetIdAttr().Get() != "UsdPreviewSurface":
                    continue
                i = sh.GetInput("diffuseColor")
                if i and i.Get() is not None:
                    c = tuple(float(a) for a in i.Get())
                o = sh.GetInput("opacity")
                if o and o.Get() is not None:
                    op = float(o.Get())
                break
            return c or DEFAULT_COLOR, op, name, c is not None
    except Exception:
        pass
    return DEFAULT_COLOR, 1.0, None, False


def mesh_arrays(mesh):
    """Local points (n,3) float64 and triangle indices (m,3) int64; polygons fanned. None if no triangles."""
    pts = mesh.GetPointsAttr().Get()
    counts = mesh.GetFaceVertexCountsAttr().Get()
    idx = mesh.GetFaceVertexIndicesAttr().Get()
    if pts is None or counts is None or idx is None or len(pts) == 0 or len(counts) == 0:
        return None
    P = np.asarray(pts, dtype=np.float64).reshape(-1, 3)
    C = np.asarray(counts, dtype=np.int64)
    I = np.asarray(idx, dtype=np.int64)
    if C.size and np.all(C == 3) and I.size == C.size * 3:
        F = I.reshape(-1, 3)
    else:
        starts = np.concatenate([[0], np.cumsum(C)[:-1]])
        tris = []
        for s, n in zip(starts, C):
            for k in range(1, n - 1):
                tris.append((I[s], I[s + k], I[s + k + 1]))
        if not tris:
            return None
        F = np.asarray(tris, dtype=np.int64)
    if F.size == 0 or F.max() >= len(P) or F.min() < 0:
        return None
    if mesh.GetOrientationAttr().Get() == UsdGeom.Tokens.leftHanded:
        F = F[:, [0, 2, 1]]
    return P, F


def cluster(P, F, cell):
    """Vertex clustering (the add-in's detail merge): corners in one cell become one; degenerate and repeated faces go."""
    if cell <= 0 or len(F) == 0:
        return P, F
    keys = np.floor(P / cell).astype(np.int64)
    _, inv, cnt = np.unique(keys, axis=0, return_inverse=True, return_counts=True)
    inv = inv.reshape(-1)
    sums = np.zeros((len(cnt), 3)); np.add.at(sums, inv, P)
    V = sums / cnt[:, None]
    G = inv[F]
    ok = (G[:, 0] != G[:, 1]) & (G[:, 1] != G[:, 2]) & (G[:, 0] != G[:, 2])
    G = G[ok]
    if len(G) == 0:
        return V[:0], G
    _, keep = np.unique(np.sort(G, axis=1), axis=0, return_index=True)
    G = G[np.sort(keep)]
    used, remap = np.unique(G, return_inverse=True)
    return V[used], remap.reshape(-1, 3)


# ---------------------------------------------------------------------------------------------- GLB writer (streamed)
class Glb:
    def __init__(self, tmpdir):
        self.json = {"asset": {"version": "2.0", "generator": "BIMja Render usd_to_export.py"}, "scene": 0, "scenes": [{"nodes": []}],
                     "nodes": [], "meshes": [], "materials": [], "accessors": [], "bufferViews": [], "buffers": [{"byteLength": 0}]}
        self.bin = tempfile.NamedTemporaryFile(dir=tmpdir, delete=False, suffix=".bin")
        self.len = 0; self.mats = {}; self.tris_stored = 0

    def _view(self, arr, target):
        pad = (4 - self.len % 4) % 4
        if pad:
            self.bin.write(b"\0" * pad); self.len += pad
        b = arr.tobytes()
        self.json["bufferViews"].append({"buffer": 0, "byteOffset": self.len, "byteLength": len(b), "target": target})
        self.bin.write(b); self.len += len(b)
        if self.len > GLB_LIMIT:
            raise OverflowError("model.glb would pass 4 GB: import with --simplify light or strong, or keep repeated parts as USD instances")
        return len(self.json["bufferViews"]) - 1

    def material(self, rgb, op, name):
        key = (tuple(round(c, 4) for c in rgb), round(op, 3), name or "")
        if key not in self.mats:
            hexc = "#" + "".join(f"{int(round(max(0, min(1, c)) * 255)):02x}" for c in rgb)
            m = {"name": name or f"colour {hexc}", "doubleSided": True, "pbrMetallicRoughness": {"baseColorFactor": [*key[0], op], "metallicFactor": 0, "roughnessFactor": 0.8}}
            if op < 1:
                m["alphaMode"] = "BLEND"
            self.mats[key] = len(self.json["materials"]); self.json["materials"].append(m)
        return self.mats[key]

    def mesh(self, P, F, mat, name):
        pos = np.ascontiguousarray(P, dtype=np.float32); idx = np.ascontiguousarray(F, dtype=np.uint32).reshape(-1)
        a = self.json["accessors"]
        a.append({"bufferView": self._view(pos, 34962), "componentType": 5126, "count": len(pos), "type": "VEC3",
                  "min": [float(v) for v in pos.min(axis=0)], "max": [float(v) for v in pos.max(axis=0)]})
        a.append({"bufferView": self._view(idx, 34963), "componentType": 5125, "count": int(idx.size), "type": "SCALAR"})
        self.json["meshes"].append({"name": name, "primitives": [{"attributes": {"POSITION": len(a) - 2}, "indices": len(a) - 1, "material": mat, "mode": 4}]})
        self.tris_stored += len(F)
        return len(self.json["meshes"]) - 1

    def node(self, mesh, matrix, name, extras):
        n = {"name": name, "mesh": mesh}
        if matrix is not None and not np.allclose(matrix, np.eye(4), atol=1e-12):
            n["matrix"] = [float(v) for v in matrix.T.reshape(-1)]  # column-major
        if extras:
            n["extras"] = extras
        self.json["nodes"].append(n); self.json["scenes"][0]["nodes"].append(len(self.json["nodes"]) - 1)

    def save(self, path):
        pad = (4 - self.len % 4) % 4
        if pad:
            self.bin.write(b"\0" * pad); self.len += pad
        self.bin.close(); self.json["buffers"][0]["byteLength"] = self.len
        js = json.dumps(self.json, separators=(",", ":"), ensure_ascii=False).encode("utf8")
        js += b" " * ((4 - len(js) % 4) % 4)
        total = 12 + 8 + len(js) + (8 + self.len if self.len else 0)
        if total > 0xFFFFFFFF:
            raise OverflowError("model.glb would pass 4 GB: import with --simplify light or strong")
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, total)); f.write(struct.pack("<II", len(js), 0x4E4F534A)); f.write(js)
            if self.len:
                f.write(struct.pack("<II", self.len, 0x004E4942))
                with open(self.bin.name, "rb") as b:
                    while True:
                        chunk = b.read(64 << 20)
                        if not chunk:
                            break
                        f.write(chunk)
        os.unlink(self.bin.name)


# ---------------------------------------------------------------------------------------------- converter
class Converter:
    def __init__(self, stage, out, args, source_file):
        self.stage, self.out, self.args, self.source_file = stage, out, args, source_file
        self.A, self.up, self.mpu, self.mpu_authored = stage_frame(stage, args.meters_per_unit)
        self.Ainv = None
        self.xc = UsdGeom.XformCache(Usd.TimeCode.Default())
        self.glb = Glb(out)
        self.root = stage.GetDefaultPrim().GetPath() if stage.GetDefaultPrim() else Sdf.Path.absoluteRootPath
        self.protos = {}      # USD prototype mesh path (or PointInstancer prototype mesh) -> (glb mesh, canonical local->glTF fix)
        self.shapes = {}      # flat-mesh shape hash -> glb mesh
        self.stats = dict(items_in=0, items_out=0, items_left_out_small=0, items_instanced=0, triangles_in=0, triangles_left_out_small=0,
                          triangles_placed=0, meshes_stored=0, usd_instances=0, point_instances=0, repeated_flat=0, coloured_meshes=0, cameras=0)
        self.warnings = []
        self.seen_ids = set()
        self.min_size, self.detail = 0.0, 0.0
        self.instances = not args.no_instances
        self.keep_spaces = getattr(args, "keep_spaces", False)
        self.origin = np.zeros(3)

    # --- set up the frame (origin offset for far-away models) and simplify options
    def prepare(self):
        bb = UsdGeom.BBoxCache(Usd.TimeCode.Default(), [UsdGeom.Tokens.default_, UsdGeom.Tokens.render], useExtentsHint=True)
        r = bb.ComputeWorldBound(self.stage.GetPseudoRoot()).ComputeAlignedRange()
        if not r.IsEmpty():
            lo, hi = np.array(r.GetMin()), np.array(r.GetMax())
            c = (self.A @ np.r_[(lo + hi) / 2, 1.0])[:3]  # glTF frame, metres
            if np.abs(c).max() > 5000:  # keep float32 precise: move the model near the origin, recorded in manifest.json
                off = np.round(c / 100.0) * 100.0
                self.origin = off
                T = np.eye(4); T[:3, 3] = -off
                self.A = T @ self.A
        self.Ainv = np.linalg.inv(self.A)
        preset = (self.args.simplify or "none").lower()
        return preset

    def set_simplify(self, preset, items):
        if preset == "auto":
            preset = "light" if items > AUTO_ITEMS else "none"
        if preset not in PRESETS:
            raise ValueError("simplify must be none, auto, light or strong")
        self.preset = preset
        self.min_size, self.detail = PRESETS[preset]
        if self.args.min_size_m is not None:
            self.min_size = float(self.args.min_size_m)
        if self.args.detail_m is not None:
            self.detail = float(self.args.detail_m)

    # --- walking the stage
    def traversal(self, start, instance_proxies=False):
        pred = Usd.PrimIsActive & Usd.PrimIsDefined & ~Usd.PrimIsAbstract
        if instance_proxies:
            pred = Usd.TraverseInstanceProxies(pred)
        return Usd.PrimRange(start, pred)

    def visible(self, prim):
        im = UsdGeom.Imageable(prim)
        if not im:
            return True
        try:
            if im.ComputeVisibility() == UsdGeom.Tokens.invisible:
                return False
            if im.ComputePurpose() in (UsdGeom.Tokens.guide, UsdGeom.Tokens.proxy):
                return False
        except Exception:
            pass
        return True

    def skipped(self, attrs):
        c = attrs.get("ifc:class")
        return isinstance(c, str) and c in SKIP_CLASSES and not (self.keep_spaces and c == "IfcSpace")

    def count_elements(self):
        n = 0
        it = iter(self.traversal(self.stage.GetPseudoRoot()))
        for prim in it:
            if prim.IsA(UsdGeom.PointInstancer):
                ids = UsdGeom.PointInstancer(prim).GetProtoIndicesAttr().Get()
                n += len(ids) if ids is not None else 0; it.PruneChildren(); continue
            attrs = custom_attrs(prim)
            if self.skipped(attrs):
                it.PruneChildren(); continue
            if prim.IsInstance() or is_bim(attrs):
                n += 1; it.PruneChildren(); continue
            if prim.IsA(UsdGeom.Mesh):
                n += 1
        return n

    def run(self):
        it = iter(self.traversal(self.stage.GetPseudoRoot()))
        last = time.time()
        for prim in it:
            if time.time() - last > 5:
                log(stage="read", elements=self.stats["items_out"], triangles=self.stats["triangles_placed"]); last = time.time()
            if prim.IsA(UsdGeom.Camera):
                continue
            if not self.visible(prim):
                it.PruneChildren(); continue
            if prim.IsA(UsdGeom.PointInstancer):
                self.point_instancer(prim); it.PruneChildren(); continue
            attrs = custom_attrs(prim)
            if self.skipped(attrs):
                self.stats["items_skipped_class"] = self.stats.get("items_skipped_class", 0) + 1
                it.PruneChildren(); continue
            if prim.IsInstance() or is_bim(attrs):
                self.element(prim, attrs); it.PruneChildren(); continue
            if prim.IsA(UsdGeom.Mesh):
                parent = prim.GetParent()
                nm = parent.GetName() if prim.GetName().lower() in GENERIC_MESH_NAMES and parent and parent.GetPath() != Sdf.Path.absoluteRootPath else None
                self.element(prim, attrs, fallback_name=nm)

    # --- one element: collect its meshes (through instances too), then write nodes
    def meshes_under(self, prim, world=None, proto_key=None):
        """Yield (mesh prim, matrix local->USD world (column), key for sharing or None)."""
        if prim.IsInstance():
            proto = prim.GetPrototype()
            W = world if world is not None else col(self.xc.GetLocalToWorldTransform(prim))
            self.stats["usd_instances"] += 1
            for q in self.traversal(proto):
                if q == proto:
                    continue
                if q.IsInstance():  # nested instance inside a prototype
                    L = col(self.xc.GetLocalToWorldTransform(q))
                    yield from self.meshes_under(q, W @ L)
                    continue
                if q.IsA(UsdGeom.Mesh) and self.visible(q):
                    L = col(self.xc.GetLocalToWorldTransform(q))
                    yield q, W @ L, q.GetPath().pathString if self.instances else None
            return
        if prim.IsA(UsdGeom.Mesh):
            yield prim, (world if world is not None else col(self.xc.GetLocalToWorldTransform(prim))), None
        for q in prim.GetFilteredChildren(Usd.PrimIsActive & Usd.PrimIsDefined & ~Usd.PrimIsAbstract):
            if not self.visible(q) or q.IsA(UsdGeom.Camera):
                continue
            if q.IsA(UsdGeom.PointInstancer):
                continue  # handled on its own
            yield from self.meshes_under(q)

    def element(self, prim, attrs, fallback_name=None):
        parts = list(self.meshes_under(prim))
        if not parts:
            return
        self.stats["items_in"] += 1
        x = extras_for(prim, attrs, self.args.properties, self.source_file, self.root, fallback_name)
        self.write_element(prim.GetName(), x, parts)

    def write_element(self, name, x, parts):
        # Ids must be unique: an id authored on a referenced asset (bim:assetTag, ifc:globalId) is inherited by every
        # instance of it. Repeats get an id from their USD path, and their GlobalId is dropped (kept in properties).
        if x["id"] in self.seen_ids:
            self.stats["repeated_ids"] = self.stats.get("repeated_ids", 0) + 1
            if self.stats["repeated_ids"] == 1:
                self.warnings.append(f"{x.get('global_id') or x['id']} and other ids are shared by several prims (usually authored on a referenced asset); repeats got ids from their USD path")
            x["id"] = short_id(f"{x['id']}|{x.get('usd_path', '')}")
            x.pop("global_id", None)
        self.seen_ids.add(x["id"])
        # read geometry, measure the element in metres (for small-part removal)
        read = []
        lo, hi = np.full(3, np.inf), np.full(3, -np.inf)
        tris = 0
        for mp, W, key in parts:
            entry = self.protos.get(key) if key else None
            if entry is None:
                arr = mesh_arrays(UsdGeom.Mesh(mp))
                if arr is None:
                    continue
                P, F = arr
                if key:
                    entry = self.store_proto(key, mp, P, F)
                    read.append((mp, W, key, None, None, entry)); local_box = entry["box"]; t = entry["tris_in"]
                else:
                    read.append((mp, W, None, P, F, None)); local_box = None; t = len(F)
            else:
                read.append((mp, W, key, None, None, entry)); local_box = entry["box"]; t = entry["tris_in"]
            tris += t
            G = self.A @ W
            if local_box is not None:
                b0, b1 = local_box
                corners = np.array([[b0[0] if i & 1 else b1[0], b0[1] if i & 2 else b1[1], b0[2] if i & 4 else b1[2], 1.0] for i in range(8)])
                wp = (G @ corners.T).T[:, :3]
            else:
                wp = (G[:3, :3] @ read[-1][3].T).T + G[:3, 3]
            lo = np.minimum(lo, wp.min(axis=0)); hi = np.maximum(hi, wp.max(axis=0))
        if not read:
            return
        self.stats["triangles_in"] += tris
        if self.min_size > 0 and float((hi - lo).max()) < self.min_size:
            self.stats["items_left_out_small"] += 1; self.stats["triangles_left_out_small"] += tris
            return
        instanced = False
        for mp, W, key, P, F, entry in read:
            if entry is not None:  # a USD prototype mesh: stored once, placed by this node's matrix
                if entry["mesh"] is None:
                    continue
                G = self.A @ W @ entry["fix"]
                self.glb.node(entry["mesh"], G, name, x); self.stats["triangles_placed"] += entry["tris"]; instanced = True
                continue
            mesh, G, t, shared = self.flat_mesh(mp, W, P, F)
            if mesh is None:
                continue
            self.glb.node(mesh, G, name, x); self.stats["triangles_placed"] += t; instanced = instanced or shared
        self.stats["items_out"] += 1
        if instanced:
            self.stats["items_instanced"] += 1

    def colour_material(self, mp):
        rgb, op, mname, authored = mesh_colour(mp, None)
        if authored:
            self.stats["coloured_meshes"] += 1
        return self.glb.material(rgb, op, mname)

    def store_proto(self, key, mp, P, F):
        """A prototype mesh, written once in the glTF frame and metres: positions A.p; node matrix A.W.(A^-1)."""
        tris_in = len(F)
        box = (P.min(axis=0), P.max(axis=0))
        Q = (self.A[:3, :3] @ P.T).T  # glTF axes, metres (origin offset lives in the node matrix)
        Ar = np.eye(4); Ar[:3, :3] = self.A[:3, :3]
        if self.detail > 0:
            Q, F = cluster(Q, F, self.detail)
        mesh = None
        if len(F):
            mesh = self.glb.mesh(Q, F, self.colour_material(mp), mp.GetName()); self.stats["meshes_stored"] += 1
        # node matrix must map the stored (rotated, scaled) positions: G = A W Ar^-1
        e = {"mesh": mesh, "fix": np.linalg.inv(Ar), "box": box, "tris_in": tris_in, "tris": len(F)}
        self.protos[key] = e
        return e

    def flat_mesh(self, mp, W, P, F):
        """A mesh used once in the file: world positions in the glTF frame. Repeats (same shape, moved and/or turned by
        90 degrees about the vertical) are detected by a hash of the shape and written as instances."""
        G = self.A @ W
        Q = (G[:3, :3] @ P.T).T + G[:3, 3]  # glTF world, metres
        if self.detail > 0:
            Q, F = cluster(Q, F, self.detail)
        if not len(F):
            return None, None, 0, False
        mat = self.colour_material(mp)
        if not self.instances:
            return self.glb.mesh(Q, F, mat, mp.GetName()), None, len(F), False
        fb = np.ascontiguousarray(F, dtype=np.int64).tobytes()
        tries = []
        for k in range(4):  # turns about glTF +Y (the vertical)
            c, s = [(1, 0), (0, 1), (-1, 0), (0, -1)][k]
            Rk = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]], dtype=np.float64)
            R = (Rk @ Q.T).T
            mn = R.min(axis=0)
            h = hashlib.blake2b(np.round((R - mn) * 1000).astype(np.int64).tobytes() + fb + struct.pack("<i", mat), digest_size=16).digest()
            if h in self.shapes:
                mesh, _ = self.shapes[h]
                # stored shape S = Rk.Q - mn  =>  Q = Rk^T (S + mn)
                M = np.eye(4); M[:3, :3] = Rk.T; M[:3, 3] = Rk.T @ mn
                self.stats["repeated_flat"] += 1
                return mesh, M, len(F), True
            tries.append((h, mn))
        h0, mn0 = tries[0]
        mesh = self.glb.mesh(Q - mn0, F, mat, mp.GetName()); self.stats["meshes_stored"] += 1
        self.shapes[h0] = (mesh, mn0)
        M = np.eye(4); M[:3, 3] = mn0
        return mesh, M, len(F), False

    # --- PointInstancer: each instance is an element
    def point_instancer(self, prim):
        pi = UsdGeom.PointInstancer(prim)
        try:
            Ms = pi.ComputeInstanceTransformsAtTime(Usd.TimeCode.Default(), Usd.TimeCode.Default())
        except Exception as e:
            self.warnings.append(f"{prim.GetPath()}: could not read PointInstancer transforms ({e})"); return
        idx = pi.GetProtoIndicesAttr().Get()
        targets = pi.GetPrototypesRel().GetTargets()
        if idx is None or not targets:
            return
        Wpi = col(self.xc.GetLocalToWorldTransform(prim))
        mask = pi.ComputeMaskAtTime(Usd.TimeCode.Default())
        ids = pi.GetIdsAttr().Get()
        tags = None
        for nm in ("bim_assetTag", "bim:assetTag", "assetTag", "bim_id"):
            pv = UsdGeom.PrimvarsAPI(prim).GetPrimvar(nm)
            if pv and pv.HasAuthoredValue():
                tags = pv.Get(); break
        proto_parts = []
        for t in targets:
            root = self.stage.GetPrimAtPath(t)
            if not root:
                proto_parts.append([]); continue
            parent_w = col(self.xc.GetLocalToWorldTransform(root.GetParent())) if root.GetParent() else np.eye(4)
            inv_parent = np.linalg.inv(parent_w)
            lst = []
            for q in self.traversal(root, instance_proxies=True):
                if q.IsA(UsdGeom.Mesh):
                    L = inv_parent @ col(self.xc.GetLocalToWorldTransform(q))  # mesh in the prototype's own space
                    lst.append((q, L, f"{prim.GetPath()}|{q.GetPath()}"))
            proto_parts.append(lst)
        attrs = custom_attrs(prim)
        cat_default = None
        for i, pidx in enumerate(idx):
            if mask is not None and len(mask) and not mask[i]:
                continue
            if pidx < 0 or pidx >= len(proto_parts) or not proto_parts[pidx]:
                continue
            Mi = col(Ms[i])
            parts = [(q, Wpi @ Mi @ L, key if self.instances else None) for q, L, key in proto_parts[pidx]]
            self.stats["items_in"] += 1; self.stats["point_instances"] += 1
            pname = self.stage.GetPrimAtPath(targets[pidx]).GetName()
            tag = str(tags[i]) if tags is not None and i < len(tags) else None
            eid = tag or f"{prim.GetPath()}[{ids[i] if ids is not None and i < len(ids) else i}]"
            x = {"id": short_id(eid), "name": tag or f"{pname} {i + 1}", "usd_path": f"{prim.GetPath()}[{i}]"}
            if self.args.properties != "none":
                x["category"] = humanise(attrs.get("bim:category") or pname)
                x["source_file"] = self.source_file
                x["parents"] = [humanise(prim.GetName())] + [humanise(n) for n in ancestors(prim, self.root)[:3]]
            self.write_element(pname, x, parts)

    # --- cameras -> viewpoints.json (the add-in's format: model frame, metres, z up; Navisworks quaternion convention)
    def viewpoints(self):
        out = []
        for prim in self.traversal(self.stage.GetPseudoRoot(), instance_proxies=True):
            if not prim.IsA(UsdGeom.Camera):
                continue
            cam = UsdGeom.Camera(prim).GetCamera(Usd.TimeCode.Default())
            W = self.A @ col(self.xc.GetLocalToWorldTransform(prim))
            Rg = W[:3, :3]; pos_g = W[:3, 3]
            # remove scale, then move to the scene frame (z up)
            U, _, Vt = np.linalg.svd(Rg); Rg = U @ Vt
            Rs = GLTF_TO_SCENE @ Rg
            pos = GLTF_TO_SCENE @ pos_g
            q = quat(Rs)
            fov = math.degrees(2 * math.atan(cam.verticalAperture / (2 * cam.focalLength))) if cam.focalLength > 0 else 45.0
            proj = "orthographic" if cam.projection == Gf.Camera.Orthographic else "perspective"
            folder = [humanise(n) for n in reversed(ancestors(prim, self.root))]
            out.append({"name": humanise(prim.GetName()), "path": folder, "position": [round(float(v), 4) for v in pos], "rotation": q,
                        "fov_v_deg": round(fov, 3), "projection": proj})
            self.stats["cameras"] += 1
        return out


def quat(m):
    """Unit quaternion [x, y, z, w] of a rotation matrix (columns = rotated axes)."""
    t = m[0, 0] + m[1, 1] + m[2, 2]
    if t > 0:
        s = math.sqrt(t + 1) * 2; q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1 + m[0, 0] - m[1, 1] - m[2, 2]) * 2; q = [s / 4, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1 + m[1, 1] - m[0, 0] - m[2, 2]) * 2; q = [(m[0, 1] + m[1, 0]) / s, s / 4, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = math.sqrt(1 + m[2, 2] - m[0, 0] - m[1, 1]) * 2; q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, s / 4, (m[1, 0] - m[0, 1]) / s]
    return [round(float(v), 6) for v in q]


def main():
    ap = argparse.ArgumentParser(description="OpenUSD -> BIMja export folder (model.glb, manifest.json, viewpoints.json)")
    ap.add_argument("input"); ap.add_argument("out")
    ap.add_argument("--simplify", default="none", choices=["none", "light", "strong", "auto"])
    ap.add_argument("--min-size-m", type=float); ap.add_argument("--detail-m", type=float)
    ap.add_argument("--no-instances", action="store_true")
    ap.add_argument("--keep-spaces", action="store_true", help="keep IfcSpace (rooms); openings and the site are always left out")
    ap.add_argument("--properties", default="all", choices=["none", "basic", "all"])
    ap.add_argument("--meters-per-unit", type=float)
    ap.add_argument("--name")
    args = ap.parse_args()
    if args.min_size_m is not None and not 0 <= args.min_size_m <= 10:
        ap.error("--min-size-m must be 0 to 10")
    if args.detail_m is not None and not 0 <= args.detail_m <= 1:
        ap.error("--detail-m must be 0 to 1")
    src = os.path.abspath(args.input)
    if not os.path.isfile(src):
        print(json.dumps({"error": f"USD file not found: {src}", "code": "bad_arg"})); sys.exit(2)
    os.makedirs(args.out, exist_ok=True)
    t0 = time.time()
    stage = Usd.Stage.Open(src, Usd.Stage.LoadAll)
    if stage is None:
        print(json.dumps({"error": f"could not open {src} as USD", "code": "bad_arg"})); sys.exit(2)
    t_open = time.time() - t0
    log(stage="opened", file=os.path.basename(src), seconds_open=round(t_open, 2))
    cv = Converter(stage, args.out, args, os.path.basename(src))
    preset = cv.prepare()
    items = cv.count_elements() if preset == "auto" else 0
    cv.set_simplify(preset, items)
    cv.run()
    vps = cv.viewpoints()
    if not cv.mpu_authored and not args.meters_per_unit:
        cv.warnings.append(f"the file does not say its units (metersPerUnit); read as {cv.mpu} m per unit, the USD default. Pass meters_per_unit if that is wrong")
    if cv.stats["items_left_out_small"]:
        cv.warnings.append(f"{cv.stats['items_left_out_small']:,} elements smaller than {cv.min_size * 100:g} cm were left out (simplify {cv.preset})")
    if cv.stats["items_out"] == 0:
        cv.warnings.append("no triangle meshes found in the USD file")
    glb_path = os.path.join(args.out, "model.glb")
    cv.glb.save(glb_path)
    s = cv.stats
    simplify = {"options": {"preset": cv.preset, "min_size_m": cv.min_size, "detail_m": cv.detail, "instances": cv.instances},
                "items_in": s["items_in"], "items_out": s["items_out"], "items_left_out_small": s["items_left_out_small"], "items_left_out_class": s.get("items_skipped_class", 0), "repeated_ids": s.get("repeated_ids", 0), "items_instanced": s["items_instanced"],
                "triangles_in": s["triangles_in"], "triangles_left_out_small": s["triangles_left_out_small"], "triangles_placed": s["triangles_placed"],
                "triangles_stored": cv.glb.tris_stored, "meshes_stored": s["meshes_stored"],
                "usd_instances": s["usd_instances"], "point_instances": s["point_instances"], "repeated_flat_meshes": s["repeated_flat"],
                "note": "Instances (USD prototypes, PointInstancers and repeated flat meshes) are lossless; left-out and merged detail are not."}
    manifest = {"format": FORMAT, "version": 1, "exported": datetime.now(timezone.utc).isoformat(),
                "source": {"from": "usd", "file": os.path.basename(src), "path": src, "usd_core": ".".join(str(v) for v in Usd.GetVersion())},
                "document": {"title": args.name or os.path.splitext(os.path.basename(src))[0]},
                "units": {"source": f"metersPerUnit {cv.mpu}{'' if cv.mpu_authored or args.meters_per_unit else ' (not authored)'}, upAxis {cv.up}", "to_metres": cv.mpu},
                "frame": "model.glb is glTF (+Y up, metres). viewpoints.json and origin_offset_m use the model frame (+Z up, metres). model = glTF (x, -z, y) + origin_offset_m.",
                "origin_offset_m": [round(float(v), 4) for v in (GLTF_TO_SCENE @ cv.origin)],
                "items": s["items_out"], "triangles": s["triangles_placed"], "simplify": simplify, "properties": args.properties,
                "colours_authored": s["coloured_meshes"] > 0, "cameras": s["cameras"], "warnings": cv.warnings,
                "note": "Presentation geometry for visualisation. Not a survey or engineering output."}
    with open(os.path.join(args.out, "manifest.json"), "w", encoding="utf8") as f:
        json.dump(manifest, f, indent=1)
    with open(os.path.join(args.out, "viewpoints.json"), "w", encoding="utf8") as f:
        json.dump({"viewpoints": vps}, f, indent=1)
    summary = {"dir": os.path.abspath(args.out), "glb": glb_path, "glb_bytes": os.path.getsize(glb_path), "items": s["items_out"], "triangles": s["triangles_placed"],
               "triangles_stored": cv.glb.tris_stored, "instanced": s["items_instanced"], "left_out_small": s["items_left_out_small"], "simplify": cv.preset,
               "viewpoints": len(vps), "colours_authored": s["coloured_meshes"] > 0, "seconds_open": round(t_open, 2), "seconds": round(time.time() - t0, 2),
               "peak_rss_mb": peak_mb(), "warnings": cv.warnings}
    print(json.dumps(summary))


def peak_mb():
    try:
        import resource
        r = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return round(r / 1024 if sys.platform != "darwin" else r / 1048576, 1)
    except Exception:
        return None


if __name__ == "__main__":
    try:
        main()
    except (OverflowError, ValueError) as e:
        print(json.dumps({"error": str(e), "code": "bad_arg"})); sys.exit(2)

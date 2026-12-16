# BIMja path-traced renderer (Blender Cycles worker).
# SPDX-License-Identifier: GPL-3.0-or-later
#
# BIMja Render: renders one look of a render job. The BIMja Render agent (src/blender.js) or the BIMja platform's
# render_cycles.mjs writes the scene and a per-look config, then runs this script with Blender's Python module. The model's own solids and
# render materials are rendered as they are; sky, sun, trees, lights and other dressing are presentation only.
#
# Runs as a separate program: `python3 cycles_render.py config.json [view,view]` with `pip install bpy`, or
# `blender -b -P cycles_render.py -- config.json`. Blender and its bpy module are GPL-licensed; this worker runs
# beside BIMja (owner decision, 10 Dec 2026), it is not loaded into the web app.
#
# config: {scene, out_dir, views:[{name, pos, target, fov_v_deg, panorama?, width?, height?}], width, height, samples,
#          fast?, skip_existing?, adaptive_threshold?,
#          look:{sun:[x,y,z] towards the sun (model frame), sun_strength, sun_color, sky:{hdri, sun_u, strength, tint},
#                exposure, agx_look, interior_glow, interior_lights, facade_lights},
#          dressing:{assets_dir, ground_z, surfaces, context, trees, proc_trees, cypress, lights, rooms}, materials:{role:{...}} overrides,
#          device: "auto" (GPU when Blender finds one: OptiX, CUDA, HIP, oneAPI or Metal, else CPU) | "cpu" | "gpu",
#          hide:{classes:[IFC classes], name_regex} elements left out of the picture (e.g. design-option duplicates),
#          sky:{model:"multiple"|"single"|"hosek"|"preetham", air, aerosol, ozone, altitude, sun_disc} for the procedural sky}
import bpy, bmesh, json, math, os, random, re, sys
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
CFG = json.load(open(argv[0])); BASE = os.path.dirname(os.path.abspath(argv[0]))
P = lambda p: p if os.path.isabs(p) else os.path.join(BASE, p)
SC = json.load(open(P(CFG["scene"])))
# A heavy model's scene is an index of scene parts (format bimja-render-scene-parts, see src/heavy.js): each part is a
# complete small scene, loaded and turned into meshes one after another so the whole model is never one file in memory.
SC_PARTS = None
if SC.get("format") == "bimja-render-scene-parts":
    _sb = os.path.dirname(P(CFG["scene"]))
    SC_PARTS = [q["path"] if os.path.isabs(q.get("path") or "") else os.path.join(_sb, q["file"]) for q in SC["parts"]]
    SC["elements"] = []
HEAVY = SC_PARTS is not None or CFG.get("heavy", False)
LOOK = CFG.get("look", {}); DR = CFG.get("dressing", {})
rng = random.Random(CFG.get("seed", 7))

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
LIB = bpy.data.collections.new("library"); scene.collection.children.link(LIB)
scene.view_layers[0].layer_collection.children["library"].exclude = True

# ---------------------------------------------------------------- materials
def nodes_of(mat):
    mat.use_nodes = True; nt = mat.node_tree; nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial"); bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs[0], out.inputs[0]); return nt, bsdf

def hexrgb(h, a=1.0):
    h = h.lstrip("#"); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4) for x in c) + (a,)

def box_uv(nt, swap_top=True):
    """World-aligned planar coordinates chosen by the face normal: walls get (along, z), tops get (x, y)."""
    tc = nt.nodes.new("ShaderNodeNewGeometry"); sx = nt.nodes.new("ShaderNodeSeparateXYZ"); sn = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Position"], sx.inputs[0]); nt.links.new(tc.outputs["Normal"], sn.inputs[0])
    absx = nt.nodes.new("ShaderNodeMath"); absx.operation = "ABSOLUTE"; nt.links.new(sn.outputs[0], absx.inputs[0])
    absy = nt.nodes.new("ShaderNodeMath"); absy.operation = "ABSOLUTE"; nt.links.new(sn.outputs[1], absy.inputs[0])
    absz = nt.nodes.new("ShaderNodeMath"); absz.operation = "ABSOLUTE"; nt.links.new(sn.outputs[2], absz.inputs[0])
    gx = nt.nodes.new("ShaderNodeMath"); gx.operation = "GREATER_THAN"; nt.links.new(absx.outputs[0], gx.inputs[0]); nt.links.new(absy.outputs[0], gx.inputs[1])
    top = nt.nodes.new("ShaderNodeMath"); top.operation = "GREATER_THAN"; nt.links.new(absz.outputs[0], top.inputs[0]); top.inputs[1].default_value = 0.7
    cx = nt.nodes.new("ShaderNodeCombineXYZ"); nt.links.new(sx.outputs[0], cx.inputs[0]); nt.links.new(sx.outputs[2], cx.inputs[1])  # face along y: (x, z)
    cy = nt.nodes.new("ShaderNodeCombineXYZ"); nt.links.new(sx.outputs[1], cy.inputs[0]); nt.links.new(sx.outputs[2], cy.inputs[1])  # face along x: (y, z)
    ct = nt.nodes.new("ShaderNodeCombineXYZ"); nt.links.new(sx.outputs[0], ct.inputs[0]); nt.links.new(sx.outputs[1], ct.inputs[1])
    m1 = nt.nodes.new("ShaderNodeMix"); m1.data_type = "VECTOR"; nt.links.new(gx.outputs[0], m1.inputs[0]); nt.links.new(cx.outputs[0], m1.inputs[4]); nt.links.new(cy.outputs[0], m1.inputs[5])
    m2 = nt.nodes.new("ShaderNodeMix"); m2.data_type = "VECTOR"; nt.links.new(top.outputs[0], m2.inputs[0]); nt.links.new(m1.outputs[1], m2.inputs[4]); nt.links.new(ct.outputs[0], m2.inputs[5])
    return m2.outputs[1]

def noise(nt, vec, scale, detail=6, rough=0.6):
    n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = scale; n.inputs["Detail"].default_value = detail; n.inputs["Roughness"].default_value = rough
    if vec is not None: nt.links.new(vec, n.inputs["Vector"])
    return n

def ramp(nt, src, stops):
    r = nt.nodes.new("ShaderNodeValToRGB"); el = r.color_ramp.elements
    el[0].position, el[0].color = stops[0][0], hexrgb(stops[0][1]); el[1].position, el[1].color = stops[-1][0], hexrgb(stops[-1][1])
    for pos, col in stops[1:-1]: e = el.new(pos); e.color = hexrgb(col)
    nt.links.new(src, r.inputs[0]); return r

def bump(nt, bsdf, height, strength=0.3, dist=0.01):
    b = nt.nodes.new("ShaderNodeBump"); b.inputs["Strength"].default_value = strength; b.inputs["Distance"].default_value = dist
    nt.links.new(height, b.inputs["Height"]); nt.links.new(b.outputs[0], bsdf.inputs["Normal"]); return b

def mat_brick(o):
    m = bpy.data.materials.new("brick"); nt, b = nodes_of(m); uv = box_uv(nt)
    bt = nt.nodes.new("ShaderNodeTexBrick"); nt.links.new(uv, bt.inputs["Vector"])
    bt.inputs["Scale"].default_value = 1.0; bt.inputs["Brick Width"].default_value = o.get("brick_w", 0.24); bt.inputs["Row Height"].default_value = o.get("row_h", 0.085)
    bt.inputs["Mortar Size"].default_value = o.get("mortar", 0.009); bt.inputs["Mortar Smooth"].default_value = 0.15; bt.offset = 0.5; bt.squash = 1.0
    bt.inputs["Color1"].default_value = hexrgb(o.get("c1", "#b8552f")); bt.inputs["Color2"].default_value = hexrgb(o.get("c2", "#a24526"))
    bt.inputs["Mortar"].default_value = hexrgb(o.get("mortar_c", "#c9bba8")); bt.inputs["Bias"].default_value = 0.0
    n = noise(nt, uv, 9.0, 8, 0.65); mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "OVERLAY"; mix.inputs[0].default_value = 0.22
    nt.links.new(bt.outputs["Color"], mix.inputs[6]); nt.links.new(n.outputs["Color"], mix.inputs[7]); nt.links.new(mix.outputs[2], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = 0.86
    inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0; nt.links.new(bt.outputs["Fac"], inv.inputs[1])
    fine = noise(nt, uv, 60.0, 4, 0.7); add = nt.nodes.new("ShaderNodeMath"); add.operation = "MULTIPLY_ADD"; nt.links.new(fine.outputs["Fac"], add.inputs[0]); add.inputs[1].default_value = 0.15; nt.links.new(inv.outputs[0], add.inputs[2])
    bump(nt, b, add.outputs[0], 0.45, 0.004); return m

def mat_plain(name, col, rough=0.6, metal=0.0, nscale=4.0, namt=0.08, bumpamt=0.0, coat=0.0):
    m = bpy.data.materials.new(name); nt, b = nodes_of(m)
    b.inputs["Base Color"].default_value = hexrgb(col); b.inputs["Roughness"].default_value = rough; b.inputs["Metallic"].default_value = metal
    if coat: b.inputs["Coat Weight"].default_value = coat
    if namt:
        tc = nt.nodes.new("ShaderNodeTexCoord"); n = noise(nt, tc.outputs["Object"], nscale, 8, 0.6)
        mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "OVERLAY"; mix.inputs[0].default_value = namt
        mix.inputs[6].default_value = hexrgb(col); nt.links.new(n.outputs["Color"], mix.inputs[7]); nt.links.new(mix.outputs[2], b.inputs["Base Color"])
        if bumpamt: bump(nt, b, n.outputs["Fac"], bumpamt, 0.01)
    return m

def mat_glass(o):
    """Reflective glazing over a dim interior; interior_glow > 0 lights rooms unevenly (presentation assumption)."""
    m = bpy.data.materials.new("glass"); nt, b = nodes_of(m)
    b.inputs["Base Color"].default_value = hexrgb(o.get("tint", "#c9d6d9")); b.inputs["Roughness"].default_value = 0.02
    b.inputs["Transmission Weight"].default_value = o.get("transmission", 0.92)  # see into the (empty) storeys behind
    b.inputs["IOR"].default_value = 1.52; b.inputs["Specular IOR Level"].default_value = 0.6; b.inputs["Coat Weight"].default_value = 0.6; b.inputs["Coat Roughness"].default_value = 0.02
    grid = o.get("grid")
    if grid:  # glazing bars drawn in the shader: [bay width, bar width] (presentation assumption, not modelled)
        uv = box_uv(nt); bt = nt.nodes.new("ShaderNodeTexBrick"); nt.links.new(uv, bt.inputs["Vector"]); bt.offset = 0.0; bt.squash = 1.0
        bt.inputs["Brick Width"].default_value = grid[0]; bt.inputs["Row Height"].default_value = grid[2] if len(grid) > 2 else 1.2; bt.inputs["Mortar Size"].default_value = grid[1]; bt.inputs["Mortar Smooth"].default_value = 0.0
        frame = nt.nodes.new("ShaderNodeBsdfPrincipled"); frame.inputs["Base Color"].default_value = hexrgb("#1e1f21"); frame.inputs["Metallic"].default_value = 0.7; frame.inputs["Roughness"].default_value = 0.35
        mx = nt.nodes.new("ShaderNodeMixShader"); out = [n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"][0]
        nt.links.new(bt.outputs["Fac"], mx.inputs[0]); nt.links.new(b.outputs[0], mx.inputs[1]); nt.links.new(frame.outputs[0], mx.inputs[2]); nt.links.new(mx.outputs[0], out.inputs[0])
    glow = LOOK.get("interior_glow", 0)
    if glow and not DR.get("rooms"):
        # One random value per room-sized cell (2.6 m along the facade, one storey high): some rooms lit, some dark.
        pos = nt.nodes.new("ShaderNodeNewGeometry"); sn = nt.nodes.new("ShaderNodeVectorMath"); sn.operation = "SNAP"; sn.inputs[1].default_value = (2.6, 2.6, 3.6)
        nt.links.new(pos.outputs["Position"], sn.inputs[0]); wn = nt.nodes.new("ShaderNodeTexWhiteNoise"); wn.noise_dimensions = "3D"; nt.links.new(sn.outputs[0], wn.inputs["Vector"])
        r = ramp(nt, wn.outputs["Value"], [(0.0, "#000000"), (0.38, "#020101"), (0.55, "#3a2410"), (0.8, "#a8693a"), (1.0, "#ffd3a0")])
        # warmer towards the ceiling of each storey (light pools under the soffit)
        fz = nt.nodes.new("ShaderNodeMath"); fz.operation = "WRAP"; sz = nt.nodes.new("ShaderNodeSeparateXYZ"); nt.links.new(pos.outputs["Position"], sz.inputs[0])
        nt.links.new(sz.outputs[2], fz.inputs[0]); fz.inputs[1].default_value = 3.6; fz.inputs[2].default_value = 0.0
        g = nt.nodes.new("ShaderNodeMapRange"); nt.links.new(fz.outputs[0], g.inputs[0]); g.inputs[1].default_value = 0.0; g.inputs[2].default_value = 3.6; g.inputs[3].default_value = 0.25; g.inputs[4].default_value = 1.0
        mul = nt.nodes.new("ShaderNodeMix"); mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"; mul.inputs[0].default_value = 1.0
        nt.links.new(r.outputs[0], mul.inputs[6]); cg = nt.nodes.new("ShaderNodeCombineColor"); nt.links.new(g.outputs[0], cg.inputs[0]); nt.links.new(g.outputs[0], cg.inputs[1]); nt.links.new(g.outputs[0], cg.inputs[2]); nt.links.new(cg.outputs[0], mul.inputs[7])
        nt.links.new(mul.outputs[2], b.inputs["Emission Color"]); b.inputs["Emission Strength"].default_value = glow
    return m

def mat_pavers(o):
    m = bpy.data.materials.new("pavers"); nt, b = nodes_of(m); uv = box_uv(nt)
    bt = nt.nodes.new("ShaderNodeTexBrick"); nt.links.new(uv, bt.inputs["Vector"]); bt.inputs["Brick Width"].default_value = 0.2; bt.inputs["Row Height"].default_value = 0.1
    bt.inputs["Mortar Size"].default_value = 0.004; bt.inputs["Color1"].default_value = hexrgb(o.get("c1", "#8d8a85")); bt.inputs["Color2"].default_value = hexrgb(o.get("c2", "#9b5c44"))
    bt.inputs["Mortar"].default_value = hexrgb("#3a3835"); bt.offset = 0.5
    n = noise(nt, uv, 3.0); mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "OVERLAY"; mix.inputs[0].default_value = 0.25
    nt.links.new(bt.outputs["Color"], mix.inputs[6]); nt.links.new(n.outputs["Color"], mix.inputs[7]); nt.links.new(mix.outputs[2], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = 0.8; inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1; nt.links.new(bt.outputs["Fac"], inv.inputs[1]); bump(nt, b, inv.outputs[0], 0.5, 0.004)
    return m

def mat_image(name, tex_dir, tid, scale_m, tint=None, rough_mul=1.0):
    """Poly Haven PBR texture set on world-planar coordinates (scale_m = metres per tile)."""
    m = bpy.data.materials.new(name); nt, b = nodes_of(m); uv = box_uv(nt)
    sc = nt.nodes.new("ShaderNodeVectorMath"); sc.operation = "SCALE"; sc.inputs["Scale"].default_value = 1 / scale_m; nt.links.new(uv, sc.inputs[0])
    def img(kind, non_color=False):
        f = os.path.join(tex_dir, f"{tid}_{kind}_1k.jpg")
        if not os.path.exists(f): return None
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = bpy.data.images.load(f)
        if non_color: t.image.colorspace_settings.name = "Non-Color"
        nt.links.new(sc.outputs[0], t.inputs[0]); return t
    d = img("diff")
    if d:
        if tint:
            mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "MULTIPLY"; mix.inputs[0].default_value = 1
            nt.links.new(d.outputs[0], mix.inputs[6]); mix.inputs[7].default_value = hexrgb(tint); nt.links.new(mix.outputs[2], b.inputs["Base Color"])
        else: nt.links.new(d.outputs[0], b.inputs["Base Color"])
    r = img("rough", True)
    if r: nt.links.new(r.outputs[0], b.inputs["Roughness"])
    n = img("nor_gl", True)
    if n: nm = nt.nodes.new("ShaderNodeNormalMap"); nt.links.new(n.outputs[0], nm.inputs["Color"]); nt.links.new(nm.outputs[0], b.inputs["Normal"])
    return m

def mat_grass(o):
    m = bpy.data.materials.new("grass"); nt, b = nodes_of(m); tc = nt.nodes.new("ShaderNodeTexCoord")
    n1 = noise(nt, tc.outputs["Object"], 0.35, 6, 0.6); n2 = noise(nt, tc.outputs["Object"], 18.0, 4, 0.7)
    r = ramp(nt, n1.outputs["Fac"], [(0.3, o.get("c1", "#3f5a26")), (0.55, o.get("c2", "#56702f")), (0.75, o.get("c3", "#6f7a3a"))])
    mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "OVERLAY"; mix.inputs[0].default_value = 0.35
    nt.links.new(r.outputs[0], mix.inputs[6]); nt.links.new(n2.outputs["Color"], mix.inputs[7]); nt.links.new(mix.outputs[2], b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = 0.95; bump(nt, b, n2.outputs["Fac"], 0.6, 0.02); return m

def mat_emit(name, col, strength):
    m = bpy.data.materials.new(name); nt, b = nodes_of(m); b.inputs["Base Color"].default_value = hexrgb(col)
    b.inputs["Emission Color"].default_value = hexrgb(col); b.inputs["Emission Strength"].default_value = strength; return m

MO = CFG.get("materials", {})
TEX = P(DR.get("assets_dir", "assets"))
MATS = {
    "brick": mat_brick(MO.get("brick", {})),
    "band": mat_plain("band", MO.get("band", {}).get("color", "#5b5955"), 0.62, nscale=3, namt=0.1, bumpamt=0.05),
    "frame": mat_plain("frame", MO.get("frame", {}).get("color", "#202124"), 0.32, 0.75, namt=0.0),
    "rail": mat_plain("rail", MO.get("rail", {}).get("color", "#18191a"), 0.38, 0.6, namt=0.0),
    "glass": mat_glass(MO.get("glass", {})),
    "granite": mat_plain("granite", MO.get("granite", {}).get("color", "#2c2b29"), 0.22, nscale=40, namt=0.25, coat=0.3),
    "pavers": mat_pavers(MO.get("pavers", {})),
    "planting": mat_plain("planting", "#3b2f22", 0.95, nscale=20, namt=0.3, bumpamt=0.3),
    "door": mat_plain("door", MO.get("door", {}).get("color", "#3b2a1d"), 0.45, nscale=2, namt=0.15),
    "timber": mat_plain("timber", "#6b4a2e", 0.5, nscale=2, namt=0.2),
    "concrete": mat_plain("concrete", "#a09b93", 0.85, nscale=6, namt=0.15, bumpamt=0.05),
    "plaster": mat_plain("plaster", "#d8d2c8", 0.85, nscale=5, namt=0.06),
    "grass": mat_grass(MO.get("grass", {})),
    "kerb": mat_plain("kerb", "#9d9a94", 0.8, nscale=8, namt=0.15),
    "footpath": mat_plain("footpath", "#8f8b84", 0.85, nscale=12, namt=0.2, bumpamt=0.1),
}
MATS["asphalt"] = mat_image("asphalt", os.path.join(TEX, "asphalt_02"), "asphalt_02", 3.0, tint="#7a7a7a") if os.path.isdir(os.path.join(TEX, "asphalt_02")) else mat_plain("asphalt", "#3a3a3a", 0.9, nscale=30, namt=0.3, bumpamt=0.2)
MATS["context"] = mat_plain("context", "#b9ac98", 0.85, nscale=3, namt=0.12)
MATS["context_glass"] = mat_plain("context_glass", "#2a3036", 0.1, 0.0, namt=0.0)
MATS["lamp"] = mat_emit("lamp", "#ffcf96", 12.0)

# ---------------------------------------------------------------- model geometry
RENDER_ROLE = dict(CFG.get("role_map", {}))  # optional: BIMja material id -> a built-in role below

def darker(h, k=0.85):
    h = h.lstrip("#"); return "#" + "".join(f"{max(0, min(255, int(int(h[i:i + 2], 16) * k))):02x}" for i in (0, 2, 4))
def mat_from_def(mid, d):
    """A Cycles material from a BIMja render material (colour, roughness, metalness, pattern, transmission)."""
    col = d.get("color", "#cccccc"); pat = (d.get("pattern") or "").lower(); name = (d.get("name") or mid).lower()
    if (d.get("transmission") or 0) > 0 or (d.get("opacity", 1) < 1) or "glass" in name or "glaz" in name: return mat_glass({**MO.get("glass", {}), "tint": MO.get("glass", {}).get("tint", "#c9d6d9")})
    if pat == "brick" or "brick" in name: return mat_brick({**MO.get("brick", {}), "c1": MO.get("brick", {}).get("c1", col), "c2": MO.get("brick", {}).get("c2", darker(col))})
    if pat == "paving" or "paver" in name or "paving" in name: return mat_pavers({"c1": col, "c2": darker(col, 0.75)})
    if pat == "grass" or "planting" in name or "grass" in name: return MATS["planting"]
    rough = d.get("roughness", 0.7); metal = d.get("metalness", 0.0)
    if pat in ("stone", "granite") or "granite" in name: return mat_plain(mid, col, min(rough, 0.35), metal, nscale=40, namt=0.25, coat=0.3)
    if pat in ("plaster", "concrete"): return mat_plain(mid, col, rough, metal, nscale=3, namt=0.1, bumpamt=0.05)
    if pat == "timber": return mat_plain(mid, col, rough, metal, nscale=2, namt=0.2)
    return mat_plain(mid, col, rough, metal, namt=0.0 if metal > 0.3 else 0.06)
def add_materials(defs):
    for mid, d in (defs or {}).items():
        if mid not in RENDER_ROLE: MATS["m:" + mid] = mat_from_def(mid, d); RENDER_ROLE[mid] = "m:" + mid
add_materials(SC.get("materials", {}))
PART_ROLE = {"Curtain": "glass", "Window": "glass", "Glass": "glass", "Frame": "frame", "Aluminium": "frame", "Metal": "rail", "Steel": "rail", "Rail": "rail", "Stair": "granite", "Timber": "door", "Door": "door"}
LAYER_ROLE = {"A-WINDOW": "glass", "A-CURTAIN": "glass", "A-RAIL": "rail", "A-FRAME": "frame", "C-SITE-PAVING": "pavers", "L-SITE-LANDSCAPE": "planting", "A-DOOR": "door", "A-STAIR": "granite", "A-LANDING": "granite", "S-FOUNDATION": "concrete", "S-RETAINING": "concrete", "A-TANK": "plaster", "A-ROOF": "band", "S-BEAM": "band", "S-SLAB": "band", "S-COLUMN": "brick", "A-WALL": "brick"}
SKIP_LAYERS = set(CFG.get("skip_layers", ["C-SITE-REFERENCE"]))
def colour_role(col, mat):
    key = "c:" + col + ":" + mat
    if key not in MATS:
        m = mat.lower()
        if "marble" in m: MATS[key] = mat_plain(key, col, 0.22, 0.0, nscale=1.5, namt=0.06, bumpamt=0.02, coat=0.25)
        elif "bronze" in m or "gold" in m or "steel" in m: MATS[key] = mat_plain(key, col, 0.3, 0.9, namt=0.0)
        elif "sandstone" in m or "stone" in m: MATS[key] = mat_plain(key, col, 0.82, 0.0, nscale=6, namt=0.18, bumpamt=0.12)
        elif "glass" in m: MATS[key] = mat_glass(MO.get("glass", {}))
        else: MATS[key] = mat_plain(key, col, 0.7, 0.0, nscale=4, namt=0.08)
    return key
MATS["water"] = mat_plain("water", "#1d2c33", 0.02, 0.0, namt=0.0, coat=1.0)
HIDE = CFG.get("hide", {}); HIDE_CLS = set(HIDE.get("classes", [])); HIDE_RE = re.compile(HIDE["name_regex"], re.I) if HIDE.get("name_regex") else None
HIDE_IDS = set(HIDE.get("ids", []))  # e.g. doors a sketched walkthrough passes through
hidden = 0; MESH_FACES = {}
# Instances (src/instances.js): a part may name a prototype stored once in its scene part's "prototypes" and a 3x4
# row-major matrix. They are kept per (role, prototype) and drawn by geometry nodes (Instance on Points), so a rack used
# 4,000 times costs its triangles once in memory.
PROTOS = {}; INST = {}
def fill(elements, buckets, protos=None):
    """Sort the elements' parts into one vertex/face bucket per render role."""
    global hidden
    if protos: PROTOS.update(protos)
    for e in elements:
        if e.get("layer") in SKIP_LAYERS: continue
        if (e.get("ifc_class") in HIDE_CLS) or (e.get("id") in HIDE_IDS) or (HIDE_RE and HIDE_RE.search(e.get("name") or "")): hidden += 1; continue
        group = len(e["parts"]) > 1
        for p in e["parts"]:
            cls = e.get("ifc_class") or ""
            if p.get("material") == "Water": role = "water"
            elif not e.get("render_material") and e.get("color") and not e.get("layer"):  # model colour (massing studies, landmarks) when no presentation material
                role = colour_role(e["color"], p.get("material") or e.get("material") or "")
            else: role = None
            role = role or (PART_ROLE.get(p.get("material")) if group else None) or RENDER_ROLE.get(e.get("render_material") or "") or PART_ROLE.get(p.get("material")) or LAYER_ROLE.get(e.get("layer") or "") \
                or ("glass" if "CurtainWall" in cls or "Window" in cls else "rail" if "Railing" in cls else "band" if ("Beam" in cls or "Slab" in cls or "Roof" in cls) else "granite" if "Stair" in cls else "door" if "Door" in cls else "plaster" if "Wall" in cls else "concrete")
            if p.get("proto") is not None: INST.setdefault((role, p["proto"]), []).append(p["matrix"]); continue
            bk = buckets.setdefault(role, ([], [])); o = len(bk[0]); bk[0].extend(p["verts"]); bk[1].extend([[i + o for i in f] for f in p["faces"]])
MODEL = bpy.data.collections.new("model"); scene.collection.children.link(MODEL)
def flush(buckets, suffix=""):
    """One object per render role. Heavy models skip the clean-up (merging vertices, normals, edge split, bevel), which
    costs minutes and gigabytes on millions of triangles and changes little at the distance such models are seen from."""
    for role, (V, F) in buckets.items():
        me = bpy.data.meshes.new(role + suffix)
        if HEAVY:
            import numpy as np
            v = np.asarray(V, dtype=np.float32).reshape(-1); f = np.asarray(F, dtype=np.int32).reshape(-1)
            me.vertices.add(len(V)); me.vertices.foreach_set("co", v); me.loops.add(len(f)); me.loops.foreach_set("vertex_index", f)
            me.polygons.add(len(F)); me.polygons.foreach_set("loop_start", np.arange(0, len(f), 3, dtype=np.int32)); me.polygons.foreach_set("loop_total", np.full(len(F), 3, dtype=np.int32))
            me.update(); me.validate(clean_customdata=False)
        else:
            me.from_pydata(V, [], F); me.validate(clean_customdata=False); me.update()
            bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(me); bm.free()
        ob = bpy.data.objects.new("model_" + role + suffix, me); MODEL.objects.link(ob); me.materials.append(MATS.get(role, MATS["concrete"]))
        MESH_FACES[role] = MESH_FACES.get(role, 0) + len(F)
        if HEAVY: continue
        # smooth curved surfaces (domes, drums, columns) and keep sharp arrises: smooth shading split at 35 degrees
        for f in me.polygons: f.use_smooth = True
        es = ob.modifiers.new("edges", "EDGE_SPLIT"); es.split_angle = math.radians(35); es.use_edge_sharp = False
        if role in ("brick", "band", "granite") and CFG.get("bevel", True):
            bv = ob.modifiers.new("bevel", "BEVEL"); bv.width = 0.006; bv.segments = 1; bv.limit_method = "ANGLE"; bv.angle_limit = math.radians(40); bv.harden_normals = False
def instancers():
    """One points object per (role, prototype): a point at each placement, with rotation and scale attributes, and a
    geometry nodes modifier that puts the prototype mesh on every point. The prototype objects stay out of the render."""
    if not INST: return 0
    from mathutils import Matrix
    lib = bpy.data.collections.new("prototypes"); scene.collection.children.link(lib); lib.hide_render = True; lib.hide_viewport = True
    made = {}; total = 0
    for (role, pid), mats in INST.items():
        pr = PROTOS.get(pid)
        if not pr: continue
        key = (role, pid)
        me = bpy.data.meshes.new("proto_%s_%s" % (role, pid)); me.from_pydata(pr["verts"], [], pr["faces"]); me.update()
        me.materials.append(MATS.get(role, MATS["concrete"]))
        po = bpy.data.objects.new(me.name, me); lib.objects.link(po)
        locs, rots, scls = [], [], []
        for m in mats:
            M = Matrix(((m[0], m[1], m[2], m[3]), (m[4], m[5], m[6], m[7]), (m[8], m[9], m[10], m[11]), (0, 0, 0, 1)))
            t, q, sc = M.decompose(); locs.append(t[:]); rots.append(q.to_euler()[:]); scls.append(sc[:])
        pts = bpy.data.meshes.new("inst_%s_%s" % (role, pid)); pts.from_pydata(locs, [], []); pts.update()
        a = pts.attributes.new("rot", "FLOAT_VECTOR", "POINT"); a.data.foreach_set("vector", [c for r in rots for c in r])
        a = pts.attributes.new("scl", "FLOAT_VECTOR", "POINT"); a.data.foreach_set("vector", [c for r in scls for c in r])
        ob = bpy.data.objects.new("model_inst_%s_%s" % (role, pid), pts); MODEL.objects.link(ob)
        ng = bpy.data.node_groups.new("inst_" + pid, "GeometryNodeTree")
        ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
        ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
        n = ng.nodes; gi = n.new("NodeGroupInput"); go = n.new("NodeGroupOutput")
        info = n.new("GeometryNodeObjectInfo"); info.inputs["Object"].default_value = po; info.transform_space = "ORIGINAL"
        iop = n.new("GeometryNodeInstanceOnPoints")
        rot = n.new("GeometryNodeInputNamedAttribute"); rot.data_type = "FLOAT_VECTOR"; rot.inputs["Name"].default_value = "rot"
        scl = n.new("GeometryNodeInputNamedAttribute"); scl.data_type = "FLOAT_VECTOR"; scl.inputs["Name"].default_value = "scl"
        L = ng.links.new
        L(gi.outputs[0], iop.inputs["Points"]); L(info.outputs["Geometry"], iop.inputs["Instance"])
        L(rot.outputs["Attribute"], iop.inputs["Rotation"]); L(scl.outputs["Attribute"], iop.inputs["Scale"]); L(iop.outputs["Instances"], go.inputs[0])
        ob.modifiers.new("instances", "NODES").node_group = ng
        MESH_FACES["instanced_" + role] = MESH_FACES.get("instanced_" + role, 0) + len(pr["faces"]) * len(mats); total += len(mats)
    print("instances:", total, "of", len(INST), "prototypes", flush=True)
    return total
if SC_PARTS is None:
    b = {}; fill(SC["elements"], b, SC.get("prototypes")); flush(b)
else:
    import gc, time
    for n, f in enumerate(SC_PARTS):
        t0 = time.time(); part = json.load(open(f)); add_materials(part.get("materials", {})); b = {}; fill(part["elements"], b, part.get("prototypes")); del part
        flush(b, "_%03d" % (n + 1)); del b; gc.collect()
        print("scene part %d/%d loaded in %.1f s" % (n + 1, len(SC_PARTS), time.time() - t0), flush=True)
instancers()
print("model meshes:", MESH_FACES, "hidden elements:", hidden, flush=True)

# ---------------------------------------------------------------- dressing (presentation only)
DRESS = bpy.data.collections.new("dressing"); scene.collection.children.link(DRESS)
def boxobj(name, b, mat, coll=DRESS):
    x0, y0, z0, x1, y1, z1 = b
    me = bpy.data.meshes.new(name); bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me); ob.location = ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); ob.scale = (x1 - x0, y1 - y0, z1 - z0)
    me.materials.append(mat); coll.objects.link(ob); return ob
gz = DR.get("ground_z", 0.0); gs = DR.get("ground_size", 800)
gr = DR.get("ground_rect") or [-gs / 2, -gs / 2, gs / 2, gs / 2]  # leave room for rivers or lakes below ground level
boxobj("ground", [gr[0], gr[1], gz - 0.2, gr[2], gr[3], gz - 0.01], MATS["grass"])
for r in DR.get("surfaces", []):  # {rect:[x0,y0,x1,y1], z0, z1, mat}
    x0, y0, x1, y1 = r["rect"]; boxobj("surf_" + r["mat"], [x0, y0, r.get("z0", gz - 0.1), x1, y1, r.get("z1", gz)], MATS.get(r["mat"], MATS["concrete"]))
for c in DR.get("context", []):  # neighbouring buildings: {box, mat, windows:{rows, cols}}
    b = c["box"]; boxobj("context", b, mat_plain("context", c["color"], 0.85, nscale=3, namt=0.12) if c.get("color") else MATS.get(c.get("mat", "context"), MATS["context"]))
    w = c.get("windows")
    if w:  # dark window bands on the face toward the site (presentation massing only)
        x0, y0, z0, x1, y1, z1 = b; face = w.get("face", "-y"); fh = (z1 - z0) / w["rows"]
        for i in range(w["rows"]):
            za, zb = z0 + fh * i + fh * 0.35, z0 + fh * i + fh * 0.8
            if face in ("-y", "+y"):
                yy = y0 - 0.02 if face == "-y" else y1 + 0.02; boxobj("ctxwin", [x0 + 0.6, yy - 0.01, za, x1 - 0.6, yy + 0.01, zb], MATS["context_glass"])
            else:
                xx = x0 - 0.02 if face == "-x" else x1 + 0.02; boxobj("ctxwin", [xx - 0.01, y0 + 0.6, za, xx + 0.01, y1 - 0.6, zb], MATS["context_glass"])

ASSETS = {}
def asset(aid, coll=None):
    """Append a Poly Haven model's mesh objects (one collection) into the hidden library; returns its objects."""
    key = (aid, coll)
    if key in ASSETS: return ASSETS[key]
    coll = coll or (aid + ("_LOD1" if DR.get("lod1", True) and not aid.startswith("shrub") else "_LOD0"))
    f = os.path.join(TEX, aid, f"{aid}_1k.blend")
    with bpy.data.libraries.load(f) as (src, dst): dst.collections = [coll]
    c = dst.collections[0]; LIB.children.link(c)
    obs = [o for o in c.all_objects if o.type == "MESH"]; ASSETS[key] = obs; return obs

def place_asset(aid, at, h=None, rot=None, coll=None, variant=None, scale=None):
    obs = asset(aid, coll)
    if variant is not None: obs = [obs[variant % len(obs)]]
    zmin = min((o.matrix_world @ Vector(c)).z for o in obs for c in o.bound_box); zmax = max((o.matrix_world @ Vector(c)).z for o in obs for c in o.bound_box)
    s = scale or ((h / (zmax - zmin)) if h else 1.0); rz = math.radians(rot if rot is not None else rng.uniform(0, 360))
    ox = sum(o.location.x for o in obs) / len(obs) if variant is not None else 0; oy = sum(o.location.y for o in obs) / len(obs) if variant is not None else 0
    for o in obs:
        n = bpy.data.objects.new(o.name + "_i", o.data); DRESS.objects.link(n)
        lx, ly = o.location.x - ox, o.location.y - oy
        n.location = (at[0] + s * (lx * math.cos(rz) - ly * math.sin(rz)), at[1] + s * (lx * math.sin(rz) + ly * math.cos(rz)), (at[2] if len(at) > 2 else gz) + s * (o.location.z - zmin))
        n.rotation_euler = (o.rotation_euler.x, o.rotation_euler.y, o.rotation_euler.z + rz); n.scale = tuple(s * k for k in o.scale)
def mat_foliage():
    m = bpy.data.materials.new("cypress"); nt, b = nodes_of(m); tc = nt.nodes.new("ShaderNodeTexCoord")
    n = noise(nt, tc.outputs["Object"], 9.0, 8, 0.7); r = ramp(nt, n.outputs["Fac"], [(0.3, "#1d2b17"), (0.6, "#2f4523"), (0.8, "#44602e")])
    nt.links.new(r.outputs[0], b.inputs["Base Color"]); b.inputs["Roughness"].default_value = 0.9; bump(nt, b, n.outputs["Fac"], 0.9, 0.08); return m
if DR.get("cypress"):  # clipped columnar trees (e.g. Mughal garden avenues): tall spindles with leafy bump, shared mesh
    me = bpy.data.meshes.new("cypress"); bm = bmesh.new(); bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0); bm.to_mesh(me); bm.free(); me.materials.append(mat_foliage())
    for f in me.polygons: f.use_smooth = True
    for c in DR["cypress"]:
        h, r = c.get("h", 9.0), c.get("r", 1.1); o = bpy.data.objects.new("cypress", me); DRESS.objects.link(o)
        o.location = (c["at"][0], c["at"][1], (c["at"][2] if len(c["at"]) > 2 else gz) + h * 0.5); o.scale = (r, r, h * 0.5)
for t in DR.get("trees", []): place_asset(t["asset"], t["at"], h=t.get("h"), rot=t.get("rot"), coll=t.get("coll"), variant=t.get("variant"), scale=t.get("scale"))

def mat_leaves(name, c1, c2, c3):
    m = bpy.data.materials.new(name); nt, b = nodes_of(m); tc = nt.nodes.new("ShaderNodeTexCoord")
    n = noise(nt, tc.outputs["Object"], 6.0, 10, 0.75); r = ramp(nt, n.outputs["Fac"], [(0.35, c1), (0.55, c2), (0.75, c3)])
    nt.links.new(r.outputs[0], b.inputs["Base Color"]); b.inputs["Roughness"].default_value = 0.85
    try: b.inputs["Subsurface Weight"].default_value = 0.15; b.inputs["Subsurface Radius"].default_value = (0.3, 0.5, 0.2)
    except Exception: pass
    bump(nt, b, n.outputs["Fac"], 1.0, 0.12); return m
def tree_mesh(kind, variant):
    """A procedural tree (trunk plus a lumpy crown) in a 1 m tall unit, made once per kind and variant and shared by every copy."""
    key = ("tree", kind, variant)
    if key in ASSETS: return ASSETS[key]
    r2 = random.Random(variant * 7919 + len(kind)); bark = MATS.setdefault("bark", mat_plain("bark", "#4a3b2c", 0.9, nscale=12, namt=0.3, bumpamt=0.2))
    leaves = MATS.setdefault("leaves_" + kind, mat_leaves("leaves_" + kind, *({"conifer": ("#1a2a1a", "#26402a", "#35573a"), "palm": ("#2d4a1f", "#4b6e2a", "#6f8a3a")}.get(kind, ("#24391b", "#3c5a26", "#5f7a33")))))
    me = bpy.data.meshes.new(f"tree_{kind}_{variant}"); bm = bmesh.new()
    trunk_h = {"palm": 0.85, "conifer": 0.25}.get(kind, 0.42); tr = {"palm": 0.022, "conifer": 0.03}.get(kind, 0.035)
    bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=tr * 1.3, radius2=tr * 0.8, depth=trunk_h, matrix=Matrix.Translation((0, 0, trunk_h / 2)))
    nb = len(bm.faces)
    if kind == "conifer":
        for k in range(4):
            z0 = trunk_h * 0.6 + k * 0.17; rr = 0.26 - k * 0.055
            bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=rr, radius2=0.0, depth=0.34, matrix=Matrix.Translation((0, 0, z0 + 0.17)))
    elif kind == "palm":
        for k in range(9):
            a = 2 * math.pi * k / 9 + r2.uniform(-0.2, 0.2); m = Matrix.Translation((math.cos(a) * 0.12, math.sin(a) * 0.12, trunk_h + 0.02)) @ Matrix.Rotation(a, 4, "Z") @ Matrix.Rotation(math.radians(70), 4, "Y") @ Matrix.Diagonal((0.05, 0.02, 0.17, 1))
            bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0, matrix=m)
    else:
        for k in range(7):
            a = r2.uniform(0, 2 * math.pi); d = r2.uniform(0.0, 0.17); rr = r2.uniform(0.17, 0.27)
            bmesh.ops.create_icosphere(bm, subdivisions=3, radius=rr, matrix=Matrix.Translation((math.cos(a) * d, math.sin(a) * d, trunk_h + 0.14 + r2.uniform(0, 0.24))))
        dv = [v for v in bm.verts if v.co.z > trunk_h * 0.9]
        for v in dv: v.co += v.normal * r2.uniform(-0.03, 0.03)
    for i, f in enumerate(bm.faces): f.material_index = 0 if i < nb else 1; f.smooth = i >= nb
    bm.to_mesh(me); bm.free(); me.materials.append(bark); me.materials.append(leaves); ASSETS[key] = me; return me
for t in DR.get("proc_trees", []):  # {at:[x,y,z?], h, kind: broadleaf|conifer|palm, rot?}
    me = tree_mesh(t.get("kind", "broadleaf"), t.get("variant", rng.randrange(4))); h = t.get("h", 8.0)
    o = bpy.data.objects.new("tree", me); DRESS.objects.link(o); o.location = (t["at"][0], t["at"][1], t["at"][2] if len(t["at"]) > 2 else gz)
    w = h * t.get("spread", 1.0); o.scale = (w, w, h); o.rotation_euler = (0, 0, math.radians(t.get("rot", rng.uniform(0, 360))))

def light(kind, at, power, color="#ffb46b", direction=None, size=0.05, angle=None, name="light"):
    L = bpy.data.lights.new(name, kind); L.energy = power; L.color = hexrgb(color)[:3]
    if kind in ("POINT", "SPOT"): L.shadow_soft_size = size
    if kind == "SPOT": L.spot_size = math.radians(angle or 40); L.spot_blend = 0.6
    if kind == "AREA": L.size = size
    o = bpy.data.objects.new(name, L); o.location = at; DRESS.objects.link(o); o.visible_camera = False; o.visible_glossy = kind != "AREA"; o.visible_transmission = kind != "AREA"
    if direction: o.rotation_euler = (-Vector(direction)).to_track_quat("Z", "Y").to_euler()
    return o
if LOOK.get("interior_lights", 0):  # warm ceiling lights in some rooms (presentation assumption)
    for r in DR.get("rooms", []):
        light("AREA", r["at"], r.get("power", 120) * LOOK["interior_lights"], r.get("color", "#ffc98f"), [0, 0, -1], r.get("size", 1.6))
if LOOK.get("facade_lights", 0):
    k = LOOK["facade_lights"]
    for l in DR.get("lights", []):
        light(l.get("type", "SPOT"), l["at"], l.get("power", 25) * k, l.get("color", "#ffb46b"), l.get("dir"), l.get("size", 0.05), l.get("angle"))
        if l.get("fixture", True) and l.get("type", "SPOT") != "AREA":  # small glowing fitting so the source reads in the image
            x, y, z = l["at"]; boxobj("fixture", [x - 0.03, y - 0.03, z - 0.015, x + 0.03, y + 0.03, z + 0.015], MATS["lamp"])

# ---------------------------------------------------------------- sky and sun
world = bpy.data.worlds.new("world"); scene.world = world; world.use_nodes = True; nt = world.node_tree; nt.nodes.clear()
wo = nt.nodes.new("ShaderNodeOutputWorld"); bg = nt.nodes.new("ShaderNodeBackground"); nt.links.new(bg.outputs[0], wo.inputs[0])
sky = LOOK.get("sky", {}); sun = Vector(LOOK.get("sun", [0.4, -0.6, 0.5])).normalized()
if sky.get("hdri"):
    env = nt.nodes.new("ShaderNodeTexEnvironment"); env.image = bpy.data.images.load(P(sky["hdri"]))
    tc = nt.nodes.new("ShaderNodeTexCoord"); mp = nt.nodes.new("ShaderNodeMapping"); nt.links.new(tc.outputs["Generated"], mp.inputs[0]); nt.links.new(mp.outputs[0], env.inputs[0])
    # Turn the HDRI so its sun sits at the project sun azimuth: u = 0.5 - atan2(y, x) / 2pi in Blender's equirect.
    az0 = 2 * math.pi * (0.5 - sky.get("sun_u", 0.5)); az = math.atan2(sun.y, sun.x)
    mp.inputs["Rotation"].default_value[2] = az0 - az + math.radians(sky.get("extra_rot_deg", 0))
    if sky.get("tint"):
        tm = nt.nodes.new("ShaderNodeMix"); tm.data_type = "RGBA"; tm.blend_type = "MULTIPLY"; tm.inputs[0].default_value = 1.0
        nt.links.new(env.outputs[0], tm.inputs[6]); tm.inputs[7].default_value = hexrgb(sky["tint"]); nt.links.new(tm.outputs[2], bg.inputs[0])
    else: nt.links.new(env.outputs[0], bg.inputs[0])
    bg.inputs[1].default_value = sky.get("strength", 1.0)
else:
    st = nt.nodes.new("ShaderNodeTexSky"); nt.links.new(st.outputs[0], bg.inputs[0]); bg.inputs[1].default_value = sky.get("strength", 0.3)
    st.sun_elevation = math.asin(max(-1, min(1, sun.z))); st.sun_rotation = math.pi / 2 - math.atan2(sun.y, sun.x)
    model = {"multiple": "MULTIPLE_SCATTERING", "single": "SINGLE_SCATTERING", "nishita": "SINGLE_SCATTERING", "hosek": "HOSEK_WILKIE", "preetham": "PREETHAM"}.get(sky.get("model", ""))
    try:
        if model: st.sky_type = model
        for k, a in (("air", "air_density"), ("aerosol", "aerosol_density"), ("ozone", "ozone_density"), ("altitude", "altitude"), ("turbidity", "turbidity")):
            if k in sky: setattr(st, a, sky[k])
        if "sun_disc" in sky: st.sun_disc = bool(sky["sun_disc"])
    except Exception as ex: print("sky option not supported here:", ex, flush=True)
if LOOK.get("sun_strength", 3.0) > 0 and sun.z > -0.02:
    S = bpy.data.lights.new("sun", "SUN"); S.energy = LOOK.get("sun_strength", 3.0); S.angle = math.radians(LOOK.get("sun_angle_deg", 1.0)); S.color = hexrgb(LOOK.get("sun_color", "#fff3e2"))[:3]
    so = bpy.data.objects.new("sun", S); so.rotation_euler = sun.to_track_quat("Z", "Y").to_euler(); scene.collection.objects.link(so)

# ---------------------------------------------------------------- render
scene.render.engine = "CYCLES"; cy = scene.cycles; cy.device = "CPU"; cy.samples = CFG.get("samples", 96); cy.use_denoising = True
def pick_gpu():
    """Use the best GPU backend Blender finds (OptiX, CUDA, HIP, oneAPI, Metal); returns its name or None for CPU."""
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences; kinds = [i.identifier for i in prefs.bl_rna.properties["compute_device_type"].enum_items]
        for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            if kind not in kinds: continue
            prefs.compute_device_type = kind; prefs.refresh_devices(); devs = [d for d in prefs.devices if d.type == kind]
            if devs:
                for d in prefs.devices: d.use = d.type == kind
                return kind
    except Exception as ex: print("no GPU backend:", ex, flush=True)
    return None
want = str(CFG.get("device", "auto")).lower(); gpu = pick_gpu() if want in ("auto", "gpu") else None
if gpu: cy.device = "GPU"
elif want == "gpu": print("asked for a GPU but Blender found none; rendering on the CPU", flush=True)
print("device:", ("GPU " + gpu) if gpu else "CPU", flush=True)
try: cy.denoiser = "OPENIMAGEDENOISE"
except Exception: pass
cy.max_bounces = 6; cy.diffuse_bounces = 3; cy.glossy_bounces = 3; cy.transparent_max_bounces = 12; cy.transmission_bounces = 4
if CFG.get("fast"): cy.max_bounces = 4; cy.diffuse_bounces = 2; cy.glossy_bounces = 2; cy.transmission_bounces = 3  # animation frames
scene.render.use_persistent_data = len(CFG["views"]) > 1  # keep the BVH between views / frames
cy.use_adaptive_sampling = True; cy.adaptive_threshold = CFG.get("adaptive_threshold", 0.02); cy.blur_glossy = 1.0; cy.sample_clamp_indirect = 8.0
scene.render.resolution_x = CFG.get("width", 1600); scene.render.resolution_y = CFG.get("height", 900); scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"; scene.render.film_transparent = False
vs = scene.view_settings
try: vs.view_transform = "AgX"; vs.look = LOOK.get("agx_look", "AgX - Medium High Contrast")
except Exception: pass
vs.exposure = LOOK.get("exposure", 0.0)
cam = bpy.data.cameras.new("cam"); co = bpy.data.objects.new("cam", cam); scene.collection.objects.link(co); scene.camera = co
cam.sensor_fit = "VERTICAL"; cam.clip_start = 0.1; cam.clip_end = 3000
os.makedirs(P(CFG["out_dir"]), exist_ok=True)
only = set(argv[1].split(",")) if len(argv) > 1 and argv[1] else None
for v in CFG["views"]:
    if only and v["name"] not in only: continue
    if CFG.get("skip_existing") and os.path.exists(os.path.join(P(CFG["out_dir"]), v["name"] + ".png")): continue  # resumable sequences
    co.location = v["pos"]
    if v.get("panorama"):  # 360 x 180 equirectangular, level horizon, centred on the target direction
        d = Vector(v.get("target", [v["pos"][0], v["pos"][1] + 1, v["pos"][2]])) - Vector(v["pos"]); d.z = 0
        cam.type = "PANO"; cam.panorama_type = "EQUIRECTANGULAR"
        co.rotation_euler = (math.pi / 2, 0, math.atan2(d.y, d.x) - math.pi / 2) if d.length > 1e-6 else (math.pi / 2, 0, 0)
    else:
        cam.type = "PERSP"; d = Vector(v["target"]) - Vector(v["pos"]); co.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
        cam.angle_y = math.radians(v.get("fov_v_deg", 40)); cam.shift_y = v.get("shift_y", 0.0)
    scene.render.resolution_x = v.get("width", CFG.get("width", 1600)); scene.render.resolution_y = v.get("height", CFG.get("height", 900))
    scene.render.filepath = os.path.join(P(CFG["out_dir"]), v["name"] + ".png"); bpy.ops.render.render(write_still=True)
    print("rendered", scene.render.filepath, flush=True)

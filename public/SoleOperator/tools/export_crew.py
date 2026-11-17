"""
Export the crew characters from the Blender source file to public/models/crew.glb.

  blender -b NewHumanArmature_Rigged.blend --python tools/export_crew.py -- public/models/crew.glb

Each character (Luis, Tom, Sam) becomes ONE skinned mesh with ONE material on
its own copy of the shared 43-bone rig, so it costs a single draw call in the
game. Material slots are flattened into a per-corner colour attribute: its red
channel holds a slot id (skin, top, pants, ...) that the game's crew shader
looks up in a per-character palette, which is how one mesh becomes many crew
members (and how accessories are hidden). Sam gets a copy of Luis's worker kit
(hard hat, vest, tool belt) so all three bases share the same slot layout.

The source file is never saved; everything here happens in memory.
"""
import json
import math
import sys

import bmesh
import bpy

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
OUT = argv[0] if argv else "crew.glb"

# Slot ids: keep in sync with src/scene/crew/slots.ts.
SLOTS = [
    ("_Skin", 0),
    ("_Top", 1),
    ("_Pants", 2),
    ("_Shoes", 3),
    ("_Hair", 4),
    ("_Accent", 5),
    ("Acc_Hat_", 6),
    ("Acc_Vest_", 7),
    ("Acc_Reflective", 8),
    ("Acc_Leather", 9),
    ("Acc_Pouch", 10),
    ("Acc_Steel", 11),
]
SLOT_COUNT = 16
BASES = ["Luis", "Tom", "Sam"]
LOD_RATIO = 0.3
KIT = ["HardHat", "HardHat_Brim", "ToolBelt", "Vest", "Vest_Stripes"]


def slot_of(mat_name):
    for key, sid in SLOTS:
        if key in mat_name:
            return sid
    raise RuntimeError(f"no slot for material {mat_name!r}")


def lin_to_srgb(c):
    c = max(0.0, min(1.0, c))
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055


def hex_of(mat):
    bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if mat.use_nodes else None
    col = bsdf.inputs["Base Color"].default_value if bsdf else mat.diffuse_color
    return "#" + "".join(f"{round(lin_to_srgb(col[i]) * 255):02x}" for i in range(3))


def bake_smooth_by_angle(obj):
    """Replace the 'Smooth by Angle' node modifier with smooth faces + sharp edges (which glTF keeps as split normals)."""
    angle = math.radians(30)
    for m in list(obj.modifiers):
        if m.type == "NODES" and m.node_group and "Smooth by Angle" in m.node_group.name:
            for item in m.node_group.interface.items_tree:
                if getattr(item, "in_out", None) == "INPUT" and item.name == "Angle":
                    try:
                        angle = m[item.identifier]
                    except TypeError:  # Blender 5: inputs moved off IDProperties
                        try:
                            angle = getattr(m.inputs, item.identifier) if hasattr(m, "inputs") else item.default_value
                        except Exception:
                            angle = item.default_value
                    angle = float(getattr(angle, "value", angle))
            obj.modifiers.remove(m)
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    for e in bm.edges:
        if len(e.link_faces) == 2 and e.calc_face_angle(0) > angle + 1e-4:
            e.smooth = False
    for f in bm.faces:
        f.smooth = True
    bm.to_mesh(me)
    bm.free()


def paint_slots(obj):
    me = obj.data
    attr = me.color_attributes.new("slot", "FLOAT_COLOR", "CORNER")
    slot_by_index = [slot_of(m.name) for m in me.materials]
    for poly in me.polygons:
        v = slot_by_index[poly.material_index] / (SLOT_COUNT - 1)
        for li in poly.loop_indices:
            attr.data[li].color = (v, 0.0, 0.0, 1.0)
    me.color_attributes.active_color = attr
    me.color_attributes.render_color_index = me.color_attributes.find("slot")


def palette_of(objs):
    pal = {}
    for o in objs:
        for m in o.data.materials:
            pal.setdefault(slot_of(m.name), hex_of(m))
    return {str(k): pal[k] for k in sorted(pal)}


scene = bpy.context.scene
for o in bpy.data.objects:
    o.hide_set(False)
    o.hide_viewport = False

rigs = {b: bpy.data.objects[f"{b}_Rig"] for b in BASES}


def meshes_of(rig):
    return [
        o
        for o in bpy.data.objects
        if o.type == "MESH" and any(m.type == "ARMATURE" and m.object == rig for m in o.modifiers)
    ]


# Sam gets a copy of Luis's worker kit.
for part in KIT:
    src = bpy.data.objects[f"Luis_{part}"]
    dup = src.copy()
    dup.data = src.data.copy()
    dup.name = f"Sam_{part}"
    scene.collection.objects.link(dup)
    dup.parent = rigs["Sam"]
    dup.matrix_parent_inverse = src.matrix_parent_inverse.copy()
    dup.matrix_basis = src.matrix_basis.copy()
    for m in dup.modifiers:
        if m.type == "ARMATURE":
            m.object = rigs["Sam"]

meta = {}
keep = []
for b in BASES:
    rig = rigs[b]
    parts = meshes_of(rig)
    meta[b.lower()] = {"palette": palette_of(parts), "scale": round(rig.scale.x, 4)}
    for p in parts:
        bake_smooth_by_angle(p)
    body = bpy.data.objects[f"{b}_Body"]
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()

    # LOD for the instanced background crew: no shape keys, ~30% of the triangles.
    # Material indices survive decimation, so slots are painted afterwards.
    lod = body.copy()
    lod.data = body.data.copy()
    scene.collection.objects.link(lod)
    lod.shape_key_clear()
    dec = lod.modifiers.new("Decimate", "DECIMATE")
    dec.ratio = LOD_RATIO
    bpy.context.view_layer.objects.active = lod
    bpy.ops.object.select_all(action="DESELECT")
    lod.select_set(True)
    bpy.ops.object.modifier_move_to_index(modifier="Decimate", index=0)
    bpy.ops.object.modifier_apply(modifier="Decimate")

    mat = bpy.data.materials.get("Crew") or bpy.data.materials.new("Crew")
    for o, name in ((body, b.lower()), (lod, f"{b.lower()}_lod")):
        paint_slots(o)
        o.data.materials.clear()
        o.data.materials.append(mat)
        for poly in o.data.polygons:
            poly.material_index = 0
        o.name = name
        o.data.name = name
        keep.append(o)
    rig.name = f"{b.lower()}_rig"
    rig.location = (0.0, 0.0, 0.0)
    rig.animation_data_clear()
    keep.append(rig)
    meta[b.lower()]["lodTris"] = sum(len(p.vertices) - 2 for p in lod.data.polygons)
    tris = sum(len(p.vertices) - 2 for p in body.data.polygons)
    meta[b.lower()]["tris"] = tris
    print(f"[crew] {b}: {tris} tris, keys={[k.name for k in body.data.shape_keys.key_blocks] if body.data.shape_keys else []}")

for o in list(bpy.data.objects):
    if o not in keep:
        bpy.data.objects.remove(o, do_unlink=True)

bpy.ops.object.select_all(action="DESELECT")
for o in keep:
    o.select_set(True)

bpy.ops.export_scene.gltf(
    filepath=OUT,
    export_format="GLB",
    use_selection=True,
    export_apply=False,
    export_yup=True,
    export_skins=True,
    export_morph=True,
    export_morph_normal=False,
    export_animations=False,
    export_materials="EXPORT",
    export_vertex_color="ACTIVE",
    export_all_vertex_colors=False,
    export_def_bones=False,
    export_texcoords=False,
)
with open(__file__.rsplit(".", 1)[0] + ".meta.json", "w") as f:  # palettes & triangle counts, for reference
    json.dump(meta, f, indent=2)
print("[crew] wrote", OUT)

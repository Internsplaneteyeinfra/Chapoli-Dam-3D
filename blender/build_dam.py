"""
Procedural Blender generator for the Dam Discharge Simulator GLB.

NOTE: The canonical asset pipeline is `node scripts/generate_dam_glb.mjs`, which
builds tapered piers, curved spillway faces, grass banks, and embedded textures.
Keep this Blender script aligned with config/dam.json node names if you prefer
to author in Blender instead.

Reads config/dam.json (shared with the Three.js app) and exports public/models/dam.glb.

Run (Windows example):
  "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe" --background --python blender/build_dam.py

Run (PATH):
  blender --background --python blender/build_dam.py
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG_PATH = ROOT / "config" / "dam.json"
OUT_PATH = ROOT / "public" / "models" / "dam.glb"


def load_config() -> dict:
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def clear_scene():
    import bpy

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.objects):
        for b in list(block):
            block.remove(b)


def mat(name: str, color, roughness=0.75, metallic=0.0):
    import bpy

    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Roughness"].default_value = roughness
        if "Metallic" in bsdf.inputs:
            bsdf.inputs["Metallic"].default_value = metallic
    return m


def box(name: str, size, loc, mat_ref, parent=None, rot=(0, 0, 0)):
    import bpy

    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = size
    obj.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if mat_ref:
        obj.data.materials.append(mat_ref)
    if parent:
        obj.parent = parent
    return obj


def empty(name: str, loc, parent=None):
    import bpy

    bpy.ops.object.empty_add(type="PLAIN_AXES", location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.empty_display_size = 0.8
    if parent:
        obj.parent = parent
    return obj


def plane(name: str, size_xy, loc, mat_ref, parent=None):
    import bpy

    bpy.ops.mesh.primitive_plane_add(size=1, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size_xy[0], size_xy[1], 1)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if mat_ref:
        obj.data.materials.append(mat_ref)
    if parent:
        obj.parent = parent
    return obj


def bay_centers(cfg: dict):
    g = cfg["geometry"]
    gates = cfg["gates"]
    pier = g["pierThickness_m"]
    bay_w = gates[0]["width_m"]
    n = len(gates)
    span = n * bay_w + (n + 1) * pier
    x0 = -span / 2 + pier + bay_w / 2
    return [x0 + i * (bay_w + pier) for i in range(n)]


def build(cfg: dict):
    import bpy

    g = cfg["geometry"]
    gates = cfg["gates"]
    centers = bay_centers(cfg)

    concrete = mat("Concrete", (0.78, 0.79, 0.80), 0.86)
    steel = mat("SteelGate", (0.28, 0.31, 0.35), 0.38, 0.55)
    rock = mat("RockBank", (0.42, 0.38, 0.32), 0.94)
    water_up = mat("ReservoirWater", (0.18, 0.45, 0.62), 0.12)
    water_dn = mat("Tailwater", (0.22, 0.52, 0.66), 0.18)
    rail = mat("Rail", (0.72, 0.74, 0.76), 0.35, 0.65)
    label = mat("LabelPlate", (0.95, 0.95, 0.96), 0.7)

    root = bpy.data.objects.new("DamRoot", None)
    bpy.context.collection.objects.link(root)

    structure = bpy.data.objects.new(cfg["nodes"]["structure"], None)
    bpy.context.collection.objects.link(structure)
    structure.parent = root

    crest_z = g["crestElevation_m"]
    sill_z = g["sillElevation_m"]
    found_z = g["foundationElevation_m"]
    crest_w = g["crestWidth_m"]
    crest_len = g["crestLength_m"]
    ds_run = g["downstreamFaceRun_m"]
    pier_t = g["pierThickness_m"]
    bay_w = gates[0]["width_m"]
    gate_h = gates[0]["height_m"]
    chute_len = g["chuteLength_m"]
    chute_drop = g["chuteDrop_m"]
    tw_z = g["tailwaterElevation_m"]
    res_z = g["reservoirElevation_m"]
    us_run = g.get("upstreamFaceRun_m", 14)
    river_len = g.get("riverLength_m", 90)
    res_len = g.get("reservoirLength_m", 110)
    chute_start_y = 3.5
    chute_end_y = chute_start_y + chute_len

    # Main crest deck / body
    body_h = crest_z - found_z
    box(
        "DamBody",
        (crest_len / 2, crest_w / 2 + 2, body_h / 2),
        (0, 0, found_z + body_h / 2),
        concrete,
        structure,
    )
    box(
        "UpstreamFace",
        ((crest_len - 4) / 2, us_run / 2, body_h * 0.46),
        (0, -crest_w / 2 - us_run / 2, found_z + body_h * 0.46),
        concrete,
        structure,
    )
    box(
        "ServiceDeck",
        (crest_len / 2 - 1, crest_w / 2, 0.28),
        (0, 0, crest_z + 0.28),
        concrete,
        structure,
    )
    box(
        "FoundationPad",
        ((crest_len + 20) / 2, 35, 0.75),
        (0, 10, found_z - 0.5),
        rock,
        structure,
    )

    # Abutment banks
    abut = g["abutmentWidth_m"]
    for side, sx in (("L", -crest_len / 2 - abut / 2), ("R", crest_len / 2 + abut / 2)):
        box(
            f"Bank_{side}",
            (abut / 2, 42.5, g["bankHeight_m"] / 2),
            (sx, 8, found_z + g["bankHeight_m"] / 2),
            rock,
            structure,
        )
        sign = -1 if side == "L" else 1
        box(
            f"BankSlope_{side}",
            (abut * 0.42, 27.5, g["bankHeight_m"] * 0.31),
            (sx - sign * abut * 0.15, 18, found_z + g["bankHeight_m"] * 0.38),
            rock,
            structure,
        )

    # Control house
    box(
        "ControlHouse",
        (3.5, 3.0, 2.2),
        (-crest_len / 2 + 8, -1.5, crest_z + 2.2),
        concrete,
        structure,
    )

    # Deck railings
    for y in (-crest_w / 2 + 0.3, crest_w / 2 - 0.3):
        box(
            f"Rail_Y{y:.1f}",
            (crest_len / 2 - 4, 0.06, 0.55),
            (0, y, crest_z + 1.1),
            rail,
            structure,
        )

    # Piers separating bays
    n = len(gates)
    span = n * bay_w + (n + 1) * pier_t
    pier_x0 = -span / 2 + pier_t / 2
    for i in range(n + 1):
        px = pier_x0 + i * (bay_w + pier_t)
        box(
            f"Pier_{i}",
            (pier_t / 2, crest_w / 2 + 4, (crest_z - sill_z) / 2 + 1),
            (px, 2, sill_z + (crest_z - sill_z) / 2),
            concrete,
            structure,
        )

    # Fixed guide rails / hoist frames (do not parent under moving gates)
    for i, cx in enumerate(centers):
        box(
            f"GuideRail_L_{i+1:02d}",
            (0.15, 0.2, gate_h / 2 + 1),
            (cx - bay_w / 2 + 0.25, 0.6, sill_z + gate_h / 2),
            steel,
            structure,
        )
        box(
            f"GuideRail_R_{i+1:02d}",
            (0.15, 0.2, gate_h / 2 + 1),
            (cx + bay_w / 2 - 0.25, 0.6, sill_z + gate_h / 2),
            steel,
            structure,
        )
        box(
            f"HoistBeam_{i+1:02d}",
            (bay_w / 2 + 0.4, 0.25, 0.25),
            (cx, 0.6, crest_z + 1.6),
            steel,
            structure,
        )

    # Moving gate assemblies — closed position (bottom on sill)
    for i, (gate, cx) in enumerate(zip(gates, centers)):
        gid = gate["id"]
        travel = gate["travel_m"]
        thick = gate["thickness_m"]
        # Gate root empty at sill centre — app translates this node in +Z (Blender Z-up → glTF Y-up)
        gate_root = empty(gid, (cx, 1.0, sill_z + gate["height_m"] / 2), root)
        # Panel + bracing as children so they move together
        panel = box(
            f"{gid}_Panel",
            (gate["width_m"] / 2 - 0.15, thick / 2, gate["height_m"] / 2),
            (0, 0, 0),
            steel,
            gate_root,
        )
        # Horizontal ribs
        for r in range(4):
            rz = -gate["height_m"] / 2 + (r + 1) * gate["height_m"] / 5
            box(
                f"{gid}_Rib_{r}",
                (gate["width_m"] / 2 - 0.2, thick / 2 + 0.05, 0.12),
                (0, thick / 2, rz),
                steel,
                gate_root,
            )
        # Large bay number above crest
        box(
            f"GateNumber_{i+1}",
            (1.1, 0.09, 1.1),
            (cx, 3.2, crest_z + 3.2),
            label,
            structure,
        )

        # Sill / outlet anchor — same vertical datum as Node GLB writer
        empty(cfg["nodes"]["outlets"][i], (cx, 1.4, sill_z), structure)
        empty(cfg["nodes"]["chuteStarts"][i], (cx, chute_start_y, sill_z - 0.4), structure)
        empty(cfg["nodes"]["chuteEnds"][i], (cx, chute_end_y, tw_z), structure)
        # Chute slab slopes to downstream river elevation
        actual_drop = (sill_z - 0.4) - tw_z
        chute = box(
            f"Chute_{i+1:02d}",
            (bay_w / 2 - 0.25, math.hypot(chute_len, actual_drop or chute_drop) / 2, 0.28),
            (cx, (chute_start_y + chute_end_y) / 2, ((sill_z - 0.4) + tw_z) / 2),
            concrete,
            structure,
        )
        chute.rotation_euler = (math.atan2(actual_drop or chute_drop, chute_len), 0, 0)
        for sx in (-bay_w / 2 - 0.1, bay_w / 2 + 0.1):
            box(
                f"BayWall_{i+1:02d}_{'L' if sx < 0 else 'R'}",
                (0.28, chute_len * 0.36, 3.25),
                (cx + sx, (chute_start_y + chute_end_y) / 2, sill_z - 1.5),
                concrete,
                structure,
            )

        # Store travel as custom property for documentation
        gate_root["travel_m"] = travel
        gate_root["closed_local_z"] = sill_z + gate["height_m"] / 2

    # Thick water slabs (same elevations as Node writer / dam.json)
    box(
        cfg["nodes"]["reservoir"],
        ((crest_len + 70) / 2, res_len / 2, 0.6),
        (0, -crest_w / 2 - us_run - res_len / 2 + 8, res_z - 0.55),
        water_up,
        root,
    )
    box(
        cfg["nodes"]["tailwater"],
        ((crest_len + 40) / 2, river_len / 2, 0.5),
        (0, chute_end_y + river_len / 2 - 6, tw_z - 0.45),
        water_dn,
        root,
    )
    box(
        "RiverBed",
        ((crest_len + 44) / 2, (river_len + 8) / 2, 0.6),
        (0, chute_end_y + river_len / 2 - 4, found_z + 2),
        rock,
        structure,
    )

    # Apply transforms and select export set
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bpy.context.scene.objects:
        obj.select_set(True)


def export_glb():
    import bpy

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(OUT_PATH),
        export_format="GLB",
        use_selection=False,
        export_apply=True,
        export_yup=True,
        export_animations=False,
    )


def main():
    try:
        import bpy  # noqa: F401
    except ImportError:
        print("ERROR: bpy not available. Run this script inside Blender:")
        print(f'  blender --background --python "{Path(__file__).resolve()}"')
        sys.exit(1)

    cfg = load_config()
    clear_scene()
    build(cfg)
    export_glb()
    print(f"Exported {OUT_PATH}")


if __name__ == "__main__":
    main()

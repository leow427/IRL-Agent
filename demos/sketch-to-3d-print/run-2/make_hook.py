#!/usr/bin/env python3
"""Headset hook for the wall -- plain Python, standard library only.

Run:  python3 make_hook.py
Writes: hook.stl  (binary STL, units = millimetres)

Print orientation (what the STL is laid out as)
------------------------------------------------
The STL is NOT laid out upright as it hangs on the wall.  It is laid
with one large side-profile face flat on the build plate:

    printer X = depth out from the wall      0 .. 51 mm
    printer Y = up when mounted on the wall  0 .. 80 mm
    printer Z = width (build height)         0 .. 30 mm

i.e. the 51 x 80 side profile lies in the XY plane of the bed and the
part is extruded 30 mm up in Z.  Every outer face is then vertical or
the flat top/bottom, so the part needs no supports.  The layer lines
run along the length of the hook (in the plane of the profile), not
across it, so a load on the hook bends the layers rather than pulling
them apart at the root -- the hook should not snap off at a layer line.
The only horizontal holes are the two 5 / 10 mm screw holes through the
6 mm wall plate; those are small and bridge across in one go.

Sizes below are taken straight off the sketch.  See the assumptions
marked with "ASSUMED" where the sketch does not say something.
"""

import math
import os
import struct

# ---------------------------------------------------------------- sizes (mm)
PLATE_HEIGHT = 80.0                    # side: overall height of wall plate
PLATE_THICKNESS = 6.0                  # side: wall-plate thickness (top left)
PLATE_WIDTH = 30.0                     # front: width of the whole part
ARM_TOP_BELOW_TOP = 30.0               # side: top of arm, below top of plate
ARM_THICKNESS = 8.0                    # side: thickness of the hook arm
LIP_HEIGHT_ABOVE_ARM_TOP = 14.0        # side: lip rises this far above arm top
LIP_THICKNESS = 6.0                    # side: lip thickness (top right)
ARM_PROTRUSION_FROM_PLATE_FACE = 45.0  # side: from wall-plate front face to tip
GUSSET_RUN = 18.0                      # side: gusset, horizontal leg
GUSSET_RISE = 18.0                     # side: gusset, vertical leg

HOLE_DIAMETER = 5.0                    # front note: "2 holes for 5 mm screws"
COUNTERSINK_DIAMETER = 10.0            # front note: "10 mm wide at the front"
COUNTERSINK_ANGLE_DEGREES = 90.0       # ASSUMED: standard 90 deg countersink;
                                       # the sketch gives the diameter, not depth.
                                       # Depth then follows: (10-5)/2 = 2.5 mm.
HOLE_FROM_BOTTOM = 10.0                # front: lower hole, above the bottom
HOLE_FROM_TOP = 10.0                   # front: upper hole, below the top
# Front note: "holes in the middle of the 30" -> centre at PLATE_WIDTH / 2.

HOLE_SEGMENTS = 32                     # polygon segments per hole circle

# ---------------------------------------------------------------- derived
ARM_TOP_Y = PLATE_HEIGHT - ARM_TOP_BELOW_TOP               # 50
ARM_BOTTOM_Y = ARM_TOP_Y - ARM_THICKNESS                   # 42
LIP_TOP_Y = ARM_TOP_Y + LIP_HEIGHT_ABOVE_ARM_TOP           # 64
TOTAL_DEPTH_X = PLATE_THICKNESS + ARM_PROTRUSION_FROM_PLATE_FACE  # 51
LIP_INNER_X = TOTAL_DEPTH_X - LIP_THICKNESS                # 45
GUSSET_LOWER_Y = ARM_BOTTOM_Y - GUSSET_RISE                # 24
GUSSET_TOP_X = PLATE_THICKNESS + GUSSET_RUN                # 24
COUNTERSINK_DEPTH = ((COUNTERSINK_DIAMETER - HOLE_DIAMETER) / 2.0
                     / math.tan(math.radians(COUNTERSINK_ANGLE_DEGREES / 2.0)))
CONE_BASE_X = PLATE_THICKNESS - COUNTERSINK_DEPTH          # 3.5
HOLE_CENTRES_YZ = [                                        # (Y, Z) centres
    (HOLE_FROM_BOTTOM, PLATE_WIDTH / 2.0),                 # (10, 15)
    (PLATE_HEIGHT - HOLE_FROM_TOP, PLATE_WIDTH / 2.0),     # (70, 15)
]

# Side profile in (X, Y), counter-clockwise.  The edge
# (PLATE_THICKNESS, GUSSET_LOWER_Y) -> (PLATE_THICKNESS, ARM_TOP_Y) is the
# joint with the wall plate, so it is internal and gets no face.
PROFILE = [
    (0.0, 0.0),
    (PLATE_THICKNESS, 0.0),
    (PLATE_THICKNESS, GUSSET_LOWER_Y),
    (GUSSET_TOP_X, ARM_BOTTOM_Y),
    (TOTAL_DEPTH_X, ARM_BOTTOM_Y),
    (TOTAL_DEPTH_X, LIP_TOP_Y),
    (LIP_INNER_X, LIP_TOP_Y),
    (LIP_INNER_X, ARM_TOP_Y),
    (PLATE_THICKNESS, ARM_TOP_Y),
    (PLATE_THICKNESS, PLATE_HEIGHT),
    (0.0, PLATE_HEIGHT),
]

TRIANGLES = []  # list of (a, b, c), each point an (x, y, z) tuple


def add_tri(a, b, c):
    TRIANGLES.append((a, b, c))


def add_quad(a, b, c, d):
    """Quad given in order around its perimeter, viewed from outside."""
    add_tri(a, b, c)
    add_tri(a, c, d)


def _snap(value):
    # Keep cardinal circle points exactly on their edge / axis, so that
    # neighbouring faces share bit-identical vertices.
    if abs(value) < 1e-12:
        return 0.0
    if abs(value - 1.0) < 1e-12:
        return 1.0
    if abs(value + 1.0) < 1e-12:
        return -1.0
    return value


def circle_yz(centre_y, centre_z, radius, k):
    """Point (y, z) on a hole circle, k-th of HOLE_SEGMENTS, angle k*360/N."""
    theta = 2.0 * math.pi * k / HOLE_SEGMENTS
    return (centre_y + radius * _snap(math.cos(theta)),
            centre_z + radius * _snap(math.sin(theta)))


def ring_point(x, centre_y, centre_z, radius, k):
    y, z = circle_yz(centre_y, centre_z, radius, k)
    return (x, y, z)


# ---------------------------------------------------------------- flat faces
def add_rect_flat(x0, x1, y0, y1, z, top):
    """Rectangle in the plane Z=z.  top=True -> normal +Z, else -Z."""
    if top:
        add_quad((x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z))
    else:
        add_quad((x0, y0, z), (x0, y1, z), (x1, y1, z), (x1, y0, z))


def add_wall_rect_flat(z, top):
    """Wall plate in the plane Z=z, fanned from its centre.

    The back face (X=0) is split only at the hole centres Y=10, 70,
    while the front face (X=6) is split at Y=10, 24, 42, 50, 70, so a
    regular grid cannot match both edges.  Fanning from an interior
    point lets each edge carry exactly the splits its neighbour needs.
    """
    boundary = [
        (0.0, 0.0),
        (PLATE_THICKNESS, 0.0),
        (PLATE_THICKNESS, HOLE_FROM_BOTTOM),
        (PLATE_THICKNESS, GUSSET_LOWER_Y),
        (PLATE_THICKNESS, ARM_BOTTOM_Y),
        (PLATE_THICKNESS, ARM_TOP_Y),
        (PLATE_THICKNESS, PLATE_HEIGHT - HOLE_FROM_TOP),
        (PLATE_THICKNESS, PLATE_HEIGHT),
        (0.0, PLATE_HEIGHT),
        (0.0, PLATE_HEIGHT - HOLE_FROM_TOP),
        (0.0, HOLE_FROM_BOTTOM),
    ]
    centre = (PLATE_THICKNESS / 2.0, PLATE_HEIGHT / 2.0, z)
    for p, q in zip(boundary, boundary[1:] + boundary[:1]):
        if top:
            add_tri(centre, (p[0], p[1], z), (q[0], q[1], z))
        else:
            add_tri(centre, (q[0], q[1], z), (p[0], p[1], z))


def add_profile_face(z, top):
    """Bottom (z=0) / top (z=PLATE_WIDTH) face: the side profile.

    Built from non-overlapping pieces so every shared edge is used by
    exactly one triangle of each neighbouring piece / side face:
    wall plate, hook arm, lip, and the triangular gusset.
    """
    add_wall_rect_flat(z, top)
    # Hook arm, split in X where the gusset and lip meet it.
    x_breaks = [PLATE_THICKNESS, GUSSET_TOP_X, LIP_INNER_X, TOTAL_DEPTH_X]
    for x0, x1 in zip(x_breaks, x_breaks[1:]):
        add_rect_flat(x0, x1, ARM_BOTTOM_Y, ARM_TOP_Y, z, top)
    # Lip.
    add_rect_flat(LIP_INNER_X, TOTAL_DEPTH_X, ARM_TOP_Y, LIP_TOP_Y, z, top)
    # Triangular gusset.
    a = (PLATE_THICKNESS, GUSSET_LOWER_Y, z)
    b = (PLATE_THICKNESS, ARM_BOTTOM_Y, z)
    c = (GUSSET_TOP_X, ARM_BOTTOM_Y, z)
    if top:
        add_tri(a, c, b)
    else:
        add_tri(a, b, c)


# ---------------------------------------------------------------- side faces
def add_side_face(x1, y1, x2, y2, length_breaks):
    """Profile edge extruded in Z, split at Z = 0, 15, 30 (the hole
    centre height) and at the given points along the edge."""
    points = [(x1, y1)] + list(length_breaks) + [(x2, y2)]
    z_breaks = [0.0, PLATE_WIDTH / 2.0, PLATE_WIDTH]
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        for z0, z1 in zip(z_breaks, z_breaks[1:]):
            add_quad((ax, ay, z0), (bx, by, z0),
                     (bx, by, z1), (ax, ay, z1))


def add_solid_side_faces():
    # Profile edges except the back (X=0) and the two wall-plate front
    # faces, which carry the holes.
    add_side_face(0.0, 0.0, PLATE_THICKNESS, 0.0, [])
    add_side_face(PLATE_THICKNESS, GUSSET_LOWER_Y, GUSSET_TOP_X, ARM_BOTTOM_Y, [])
    add_side_face(GUSSET_TOP_X, ARM_BOTTOM_Y, TOTAL_DEPTH_X, ARM_BOTTOM_Y,
                  [(LIP_INNER_X, ARM_BOTTOM_Y)])
    add_side_face(TOTAL_DEPTH_X, ARM_BOTTOM_Y, TOTAL_DEPTH_X, LIP_TOP_Y,
                  [(TOTAL_DEPTH_X, ARM_TOP_Y)])
    add_side_face(TOTAL_DEPTH_X, LIP_TOP_Y, LIP_INNER_X, LIP_TOP_Y, [])
    add_side_face(LIP_INNER_X, LIP_TOP_Y, LIP_INNER_X, ARM_TOP_Y, [])
    add_side_face(LIP_INNER_X, ARM_TOP_Y, PLATE_THICKNESS, ARM_TOP_Y,
                  [(GUSSET_TOP_X, ARM_TOP_Y)])
    add_side_face(PLATE_THICKNESS, PLATE_HEIGHT, 0.0, PLATE_HEIGHT, [])


# ------------------------------------------------- faces with holes (X = const)
def _angle_k(dx, dy):
    if dx > 0:
        return 0
    if dy > 0:
        return HOLE_SEGMENTS // 4
    if dx < 0:
        return HOLE_SEGMENTS // 2
    return 3 * HOLE_SEGMENTS // 4


def panel_polygon(u0, u1, v0, v1, hole_by_corner):
    """Rectangle [u0,u1] x [v0,v1] in (Y, Z) with quarter-circle bites
    taken out of the corners listed in hole_by_corner (corner -> radius).
    Returned counter-clockwise, starting at the bottom-left corner (or
    at its arc if that corner is a hole)."""
    corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
    polygon = []
    for idx, corner in enumerate(corners):
        if corner not in hole_by_corner:
            polygon.append(corner)
            continue
        radius = hole_by_corner[corner]
        prev_corner = corners[idx - 1]
        start_k = _angle_k(prev_corner[0] - corner[0],
                           prev_corner[1] - corner[1])
        # Walk the quarter arc from the previous corner towards the
        # next corner, i.e. 8 steps of -360/32 degrees.
        for step in range(HOLE_SEGMENTS // 4 + 1):
            k = (start_k - step) % HOLE_SEGMENTS
            polygon.append(circle_yz(corner[0], corner[1], radius, k))
    return polygon


def _panel_origin(u0, u1, v0, v1, hole_by_corner):
    if len(hole_by_corner) == 1:
        (hu, hv), = hole_by_corner
        return (u0 if hu == u1 else u1, v0 if hv == v1 else v1)
    # Two holes: at both top corners -> fan from bottom-left;
    # at both bottom corners -> fan from top-left.
    if any(hv == v1 for (_hu, hv) in hole_by_corner):
        return (u0, v0)
    return (u0, v1)


def add_panel(x, u0, u1, v0, v1, hole_by_corner, flip):
    """Triangulate one panel by fanning from a corner opposite the
    hole(s).  Every panel in this part is star-shaped from that corner,
    so the fan stays inside the panel and outside the hole."""
    polygon = panel_polygon(u0, u1, v0, v1, hole_by_corner)
    origin = _panel_origin(u0, u1, v0, v1, hole_by_corner)
    start = next(i for i, p in enumerate(polygon)
                 if abs(p[0] - origin[0]) < 1e-9 and abs(p[1] - origin[1]) < 1e-9)
    poly = polygon[start:] + polygon[:start]
    for i in range(1, len(poly) - 1):
        a = (x, poly[0][0], poly[0][1])
        b = (x, poly[i][0], poly[i][1])
        c = (x, poly[i + 1][0], poly[i + 1][1])
        if flip:  # back face: normal must be -X, not +X
            add_tri(a, c, b)
        else:
            add_tri(a, b, c)


def add_face_with_holes(x, u_breaks, v_breaks, holes, flip):
    """holes: list of (centre_u, centre_v, radius) in (Y, Z)."""
    for u0, u1 in zip(u_breaks, u_breaks[1:]):
        for v0, v1 in zip(v_breaks, v_breaks[1:]):
            corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            hole_by_corner = {(cu, cv): r for (cu, cv, r) in holes
                              if (cu, cv) in corners}
            if not hole_by_corner:
                a = (x, u0, v0)
                b = (x, u1, v0)
                c = (x, u1, v1)
                d = (x, u0, v1)
                if flip:
                    add_quad(a, d, c, b)
                else:
                    add_quad(a, b, c, d)
            else:
                add_panel(x, u0, u1, v0, v1, hole_by_corner, flip)


def add_wall_faces():
    v_breaks = [0.0, PLATE_WIDTH / 2.0, PLATE_WIDTH]
    # Back face (X=0): both through holes, diameter 5.
    add_face_with_holes(
        0.0,
        [0.0, HOLE_FROM_BOTTOM, PLATE_HEIGHT - HOLE_FROM_TOP, PLATE_HEIGHT],
        v_breaks,
        [(cu, cv, HOLE_DIAMETER / 2.0) for (cu, cv) in HOLE_CENTRES_YZ],
        flip=True)
    # Front face, lower strip (X=6, Y 0..24): countersink opening, dia. 10.
    add_face_with_holes(
        PLATE_THICKNESS,
        [0.0, HOLE_FROM_BOTTOM, GUSSET_LOWER_Y],
        v_breaks,
        [(HOLE_CENTRES_YZ[0][0], HOLE_CENTRES_YZ[0][1],
          COUNTERSINK_DIAMETER / 2.0)],
        flip=False)
    # Front face, upper strip (X=6, Y 50..80): countersink opening.
    add_face_with_holes(
        PLATE_THICKNESS,
        [ARM_TOP_Y, HOLE_CENTRES_YZ[1][0], PLATE_HEIGHT],
        v_breaks,
        [(HOLE_CENTRES_YZ[1][0], HOLE_CENTRES_YZ[1][1],
          COUNTERSINK_DIAMETER / 2.0)],
        flip=False)


# ---------------------------------------------------------------- holes
def add_hole_surface(x_front, r_front, x_back, r_back, centre_y, centre_z):
    """Surface between two coaxial rings, front ring at larger X.
    Quad order gives normals pointing into the hole (into the void)."""
    for k in range(HOLE_SEGMENTS):
        k2 = (k + 1) % HOLE_SEGMENTS
        add_quad(ring_point(x_front, centre_y, centre_z, r_front, k),
                 ring_point(x_front, centre_y, centre_z, r_front, k2),
                 ring_point(x_back, centre_y, centre_z, r_back, k2),
                 ring_point(x_back, centre_y, centre_z, r_back, k))


def add_holes():
    for centre_y, centre_z in HOLE_CENTRES_YZ:
        # Countersink cone: dia. 10 at the front face to dia. 5, 2.5 deep.
        add_hole_surface(PLATE_THICKNESS, COUNTERSINK_DIAMETER / 2.0,
                         CONE_BASE_X, HOLE_DIAMETER / 2.0,
                         centre_y, centre_z)
        # Straight through hole, dia. 5, to the back face.
        add_hole_surface(CONE_BASE_X, HOLE_DIAMETER / 2.0,
                         0.0, HOLE_DIAMETER / 2.0,
                         centre_y, centre_z)


# ---------------------------------------------------------------- STL output
def write_stl(path):
    with open(path, "wb") as fh:
        fh.write(b"headset hook for the wall - mm - print on side profile"
                 .ljust(80, b"\0")[:80])
        fh.write(struct.pack("<I", len(TRIANGLES)))
        for a, b, c in TRIANGLES:
            ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
            vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
            nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
            length = math.sqrt(nx * nx + ny * ny + nz * nz)
            if length > 0.0:
                nx, ny, nz = nx / length, ny / length, nz / length
            fh.write(struct.pack("<12fH", nx, ny, nz,
                                 a[0], a[1], a[2],
                                 b[0], b[1], b[2],
                                 c[0], c[1], c[2], 0))


def main():
    add_profile_face(0.0, top=False)
    add_profile_face(PLATE_WIDTH, top=True)
    add_solid_side_faces()
    add_wall_faces()
    add_holes()
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hook.stl")
    write_stl(out)
    xs = [p[0] for tri in TRIANGLES for p in tri]
    ys = [p[1] for tri in TRIANGLES for p in tri]
    zs = [p[2] for tri in TRIANGLES for p in tri]
    print("wrote %s" % out)
    print("triangles: %d" % len(TRIANGLES))
    print("bounds (mm): X %.1f..%.1f  Y %.1f..%.1f  Z %.1f..%.1f"
          % (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)))
    print("print orientation: side profile (51 x 80) flat on the bed, "
          "30 mm up in Z, no supports")


if __name__ == "__main__":
    main()

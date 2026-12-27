#!/usr/bin/env python3
"""Headset hook for the wall -- plain Python, no libraries.

Reads the sketch (all dimensions in mm) and writes hook.stl (ASCII STL,
units are mm -- STL itself carries no units, so keep this in mind).

PRINT ORIENTATION (the STL is already laid out this way, z up):
  The side profile lies flat on the build plate (profile face down) and
  the 30 mm width is printed vertically.  In STL coordinates:

      x = depth from the back of the wall plate (0 = wall back,
          6 = front of wall plate, 51 = hook tip)
      y = height as installed (0 = bottom, 80 = top)
      z = width (0..30)

  Why: every profile face is then vertical (the gusset diagonal is a
  vertical 45 deg face), the only horizontal faces are the flat top /
  bottom of the extrusion, and there are no overhangs to support.  The
  layers stack along the 30 mm width, so they run lengthwise in the
  arm instead of across its 8 mm thickness -- the arm cannot peel
  apart at the root the way it would printed upright.  The screw holes
  become horizontal (along x), which is the only compromise; they are
  small (5 / 10 mm) and go through a 6 mm plate.
"""

import math

# ----------------------------------------------------------------------
# SIZES FROM THE SKETCH (all mm)
# ----------------------------------------------------------------------
HEIGHT = 80.0                    # SIDE: overall height
WIDTH = 30.0                     # FRONT: overall width
WALL_THICKNESS = 6.0             # SIDE: wall-plate thickness
ARM_TOP_FROM_TOP = 30.0          # SIDE: top of wall plate -> top of arm
ARM_THICKNESS = 8.0              # SIDE: horizontal arm thickness
LIP_HEIGHT_ABOVE_ARM_TOP = 14.0  # SIDE: lip rises above the top of arm
LIP_THICKNESS = 6.0              # SIDE: thickness of the upstand (lip)
ARM_REACH_FROM_WALL_FRONT = 45.0  # SIDE: wall-plate front face -> tip
GUSSET_RUN_FROM_WALL_FRONT = 18.0  # SIDE: wall front -> gusset top point
GUSSET_RISE_BELOW_ARM_BOTTOM = 18.0  # SIDE: arm underside -> gusset low pt
HOLE_FROM_END = 10.0             # FRONT: hole centre to top / to bottom
HOLE_DIAMETER = 5.0              # FRONT: through hole for a 5 mm screw
COUNTERSINK_DIAMETER = 10.0      # FRONT: countersink width at the front

# ----------------------------------------------------------------------
# ASSUMPTIONS (nothing in the sketch fixes these)
# ----------------------------------------------------------------------
# * The whole side profile (wall plate, arm, lip and gusset) is
#   extruded the full 30 mm width.  The front view's horizontal lines
#   run the full 30, and no other width is dimensioned.
# * The through hole is exactly the nominal screw size, 5.0 mm
#   (no extra clearance added).
# * The countersink is a standard 90 deg included-angle cone:
#   diameter grows from 5 mm to 10 mm, so the radial gain is 2.5 mm
#   and the cone depth is 2.5 mm (leaving 3.5 mm of straight hole in
#   the 6 mm plate).
# * Sharp corners everywhere; no fillets are dimensioned.

COUNTERSINK_DEPTH = (COUNTERSINK_DIAMETER - HOLE_DIAMETER) / 2.0  # 2.5
HOLE_SEGMENTS = 32               # polygon segments per hole circle

# ----------------------------------------------------------------------
# Derived positions (x = depth, y = height), checked against the sketch
# ----------------------------------------------------------------------
ARM_TOP_Y = HEIGHT - ARM_TOP_FROM_TOP                # 50
ARM_BOTTOM_Y = ARM_TOP_Y - ARM_THICKNESS             # 42
LIP_TOP_Y = ARM_TOP_Y + LIP_HEIGHT_ABOVE_ARM_TOP     # 64
TIP_X = WALL_THICKNESS + ARM_REACH_FROM_WALL_FRONT   # 51
LIP_INNER_X = TIP_X - LIP_THICKNESS                  # 45
GUSSET_TOP_X = WALL_THICKNESS + GUSSET_RUN_FROM_WALL_FRONT  # 24
GUSSET_LOW_Y = ARM_BOTTOM_Y - GUSSET_RISE_BELOW_ARM_BOTTOM  # 24

HOLE_CENTRES_Y = (HOLE_FROM_END, HEIGHT - HOLE_FROM_END)  # (10, 70)
HOLE_CENTRE_Z = WIDTH / 2.0                          # 15, middle of 30
HOLE_RADIUS = HOLE_DIAMETER / 2.0                    # 2.5
COUNTERSINK_RADIUS = COUNTERSINK_DIAMETER / 2.0      # 5.0
COUNTERSINK_BASE_X = WALL_THICKNESS - COUNTERSINK_DEPTH  # 3.5

# Side profile, counter-clockwise in the (x, y) plane.
PROFILE = [
    (0.0, 0.0),            # back, bottom
    (WALL_THICKNESS, 0.0),  # front of wall plate, bottom
    (WALL_THICKNESS, GUSSET_LOW_Y),  # gusset, lower point
    (GUSSET_TOP_X, ARM_BOTTOM_Y),    # gusset top / underside of arm
    (TIP_X, ARM_BOTTOM_Y),           # arm tip, underside
    (TIP_X, LIP_TOP_Y),              # lip, outer top
    (LIP_INNER_X, LIP_TOP_Y),        # lip, inner top
    (LIP_INNER_X, ARM_TOP_Y),        # lip, inner bottom / top of arm
    (WALL_THICKNESS, ARM_TOP_Y),     # top of arm at the wall plate
    (WALL_THICKNESS, HEIGHT),        # front of wall plate, top
    (0.0, HEIGHT),                   # back, top
]

TRIANGLES = []  # each: (p1, p2, p3), points are (x, y, z) tuples


def add_tri(p1, p2, p3):
    """Append a triangle, dropping degenerate ones."""
    ux, uy, uz = p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]
    vx, vy, vz = p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]
    if abs(ux * vy - uy * vx) + abs(uy * vz - uz * vy) \
            + abs(uz * vx - ux * vz) < 1e-12:
        return
    TRIANGLES.append((p1, p2, p3))


def add_tri_facing(p1, p2, p3, outward):
    """Append a triangle wound so its normal points along `outward`."""
    ux, uy, uz = p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]
    vx, vy, vz = p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]
    nx = uy * vz - uz * vy
    ny = uz * vx - ux * vz
    nz = ux * vy - uy * vx
    if nx * outward[0] + ny * outward[1] + nz * outward[2] < 0:
        p2, p3 = p3, p2
    add_tri(p1, p2, p3)


# ----------------------------------------------------------------------
# Ear clipping: triangulate a simple (non-self-intersecting) polygon.
# ----------------------------------------------------------------------
def _cross2(a, b, c):
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _in_triangle(pt, a, b, c):
    # True if pt is inside (or on) triangle a,b,c, which is CCW.
    return (_cross2(a, b, pt) >= -1e-12 and _cross2(b, c, pt) >= -1e-12
            and _cross2(c, a, pt) >= -1e-12)


def ear_clip(poly):
    """Triangulate a CCW polygon; returns a list of index triples."""
    idx = list(range(len(poly)))
    out = []
    while len(idx) > 3:
        clipped = False
        for i in range(len(idx)):
            a, b, c = poly[idx[i - 1]], poly[idx[i]], poly[idx[(i + 1) % len(idx)]]
            if _cross2(a, b, c) <= 1e-12:  # reflex (or straight): not an ear
                continue
            if any(k != i and k != (i - 1) and k != (i + 1) % len(idx)
                   and _in_triangle(poly[idx[k]], a, b, c)
                   for k in range(len(idx))):
                continue
            out.append((idx[i - 1], idx[i], idx[(i + 1) % len(idx)]))
            del idx[i]
            clipped = True
            break
        if not clipped:
            raise ValueError("ear clipping failed: polygon is not simple?")
    out.append(tuple(idx))
    return out


# ----------------------------------------------------------------------
# Wall faces (planes x = 0 and x = 6) with circular holes.
# Work in 2D (u, v) and map to 3D; the face is split on a grid through
# every hole's bounding square, so neighbouring cells share whole
# edges (no T-junctions).  A cell containing a hole is triangulated as
# four corner fans around the inscribed circle; plain cells are
# triangulated as polygons carrying the circle's touch points on
# their perimeter, so the shared edges match exactly.
# ----------------------------------------------------------------------
def _circle_uv(uc, vc, r, n=HOLE_SEGMENTS):
    return [(uc + r * math.cos(2.0 * math.pi * k / n),
             vc + r * math.sin(2.0 * math.pi * k / n)) for k in range(n)]


def face_with_holes(u_min, u_max, v_min, v_max, holes, to3d, outward):
    """holes: [(u_centre, v_centre, radius)]; to3d(u, v) -> 3D point."""
    u_cuts = sorted({u_min, u_max} |
                    {round(uc - r, 9) for uc, _, r in holes} |
                    {round(uc + r, 9) for uc, _, r in holes})
    v_cuts = sorted({v_min, v_max} |
                    {round(vc - r, 9) for _, vc, r in holes} |
                    {round(vc + r, 9) for _, vc, r in holes})
    touches = []
    for uc, vc, r in holes:
        touches += [(uc, vc - r), (uc, vc + r), (uc - r, vc), (uc + r, vc)]

    def tri_uv(a, b, c):
        add_tri_facing(to3d(*a), to3d(*b), to3d(*c), outward)

    for i in range(len(u_cuts) - 1):
        for j in range(len(v_cuts) - 1):
            u0, u1, v0, v1 = u_cuts[i], u_cuts[i + 1], v_cuts[j], v_cuts[j + 1]
            hole = next((h for h in holes
                         if abs(h[0] - h[2] - u0) < 1e-9
                         and abs(h[0] + h[2] - u1) < 1e-9
                         and abs(h[1] - h[2] - v0) < 1e-9
                         and abs(h[1] + h[2] - v1) < 1e-9),
                        None)
            if hole is not None:
                uc, vc, r = hole
                corners = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
                # Quadrants in corners order: SW, SE, NE, NW.
                for q, (a0, a1) in enumerate(
                        [(math.pi, 3 * math.pi / 2), (-math.pi / 2, 0.0),
                         (0.0, math.pi / 2), (math.pi / 2, math.pi)]):
                    # 8 segments per quadrant -> 32 around the circle.
                    arc = [(uc + r * math.cos(a0 + (a1 - a0) * k / 8),
                            vc + r * math.sin(a0 + (a1 - a0) * k / 8))
                           for k in range(9)]
                    corner = corners[q]
                    for k in range(8):
                        tri_uv(corner, arc[k], arc[k + 1])
                continue
            # A touch point is on this cell only if it lies on one of
            # its four segments (both coordinates in range), not
            # merely if it shares a u or a v value with the cell.
            extra = [(u, v) for (u, v) in touches
                     if (abs(u - u0) < 1e-9 or abs(u - u1) < 1e-9) \
                         and v0 - 1e-9 <= v <= v1 + 1e-9
                     or (abs(v - v0) < 1e-9 or abs(v - v1) < 1e-9) \
                         and u0 - 1e-9 <= u <= u1 + 1e-9]
            extra = [(u, v) for (u, v) in extra
                     if not ((abs(u - u0) < 1e-9 or abs(u - u1) < 1e-9)
                             and (abs(v - v0) < 1e-9 or abs(v - v1) < 1e-9))]
            # Triangulate the cell as a polygon: its four corners
            # plus the touch points on its perimeter, in CCW order.
            # Splitting the cell with a line through a touch point
            # would put a spurious vertex on the opposite edge, where
            # the neighbouring face has none (a T-junction).
            poly = [(u0, v0)]
            poly += [(u, v) for (u, v) in sorted(extra)
                     if abs(v - v0) < 1e-9]
            poly.append((u1, v0))
            poly += [(u, v) for (u, v) in sorted(extra, key=lambda p: p[1])
                     if abs(u - u1) < 1e-9]
            poly.append((u1, v1))
            poly += [(u, v) for (u, v) in sorted(extra, reverse=True)
                     if abs(v - v1) < 1e-9]
            poly.append((u0, v1))
            poly += [(u, v) for (u, v) in sorted(extra, key=lambda p: -p[1])
                     if abs(u - u0) < 1e-9]
            for ia, ib, ic in ear_clip(poly):
                tri_uv(poly[ia], poly[ib], poly[ic])


def side_wall(p1, p2, splits_p1, splits_p2):
    """Wall over profile edge p1 -> p2, extruded z = 0..WIDTH.

    splits_p1 / splits_p2 are interior z values on the long edges at
    p1 / p2 (points shared with a hole face).  The wall is triangulated
    as a polygon in (s, t) = (along the edge, z) with every boundary
    point present, so no T-junctions occur on either long edge.
    """
    pts2d, pts3d = [], []

    def add(s, t):
        pts2d.append((s, t))
        pts3d.append((p1[0] + (p2[0] - p1[0]) * s,
                      p1[1] + (p2[1] - p1[1]) * s, t))

    add(0.0, 0.0)
    add(1.0, 0.0)
    for t in sorted(splits_p2):
        add(1.0, t)
    add(1.0, WIDTH)
    add(0.0, WIDTH)
    for t in sorted(splits_p1, reverse=True):
        add(0.0, t)
    # Outward in the xy plane is to the right of the (CCW) edge.
    dx, dy = p2[0] - p1[0], p2[1] - p1[1]
    outward = (dy, -dx, 0.0)
    for ia, ib, ic in ear_clip(pts2d):
        add_tri_facing(pts3d[ia], pts3d[ib], pts3d[ic], outward)


# Profile with extra points on the three wall-plate edges, at exactly
# the places where the hole faces (x = 0 and x = 6) split their
# boundary.  Without these, the profile face and the hole face would
# share a long edge on one side and several short edges on the other
# (a T-junction, which is not watertight).
PROFILE_FACE = [
    (0.0, 0.0),
    (WALL_THICKNESS, 0.0),
    (WALL_THICKNESS, HOLE_CENTRES_Y[0] - COUNTERSINK_RADIUS),   # 5
    (WALL_THICKNESS, HOLE_CENTRES_Y[0] + COUNTERSINK_RADIUS),   # 15
    (WALL_THICKNESS, GUSSET_LOW_Y),
    (GUSSET_TOP_X, ARM_BOTTOM_Y),
    (TIP_X, ARM_BOTTOM_Y),
    (TIP_X, LIP_TOP_Y),
    (LIP_INNER_X, LIP_TOP_Y),
    (LIP_INNER_X, ARM_TOP_Y),
    (WALL_THICKNESS, ARM_TOP_Y),
    (WALL_THICKNESS, HOLE_CENTRES_Y[1] - COUNTERSINK_RADIUS),   # 65
    (WALL_THICKNESS, HOLE_CENTRES_Y[1] + COUNTERSINK_RADIUS),   # 75
    (WALL_THICKNESS, HEIGHT),
    (0.0, HEIGHT),
    (0.0, HOLE_CENTRES_Y[1] + HOLE_RADIUS),  # 72.5
    (0.0, HOLE_CENTRES_Y[1] - HOLE_RADIUS),  # 67.5
    (0.0, HOLE_CENTRES_Y[0] + HOLE_RADIUS),  # 12.5
    (0.0, HOLE_CENTRES_Y[0] - HOLE_RADIUS),  # 7.5
]


def build():
    # Large profile faces at z = 0 and z = WIDTH.
    for z, outward in ((0.0, (0, 0, -1)), (WIDTH, (0, 0, 1))):
        for ia, ib, ic in ear_clip(PROFILE_FACE):
            add_tri_facing((PROFILE_FACE[ia][0], PROFILE_FACE[ia][1], z),
                           (PROFILE_FACE[ib][0], PROFILE_FACE[ib][1], z),
                           (PROFILE_FACE[ic][0], PROFILE_FACE[ic][1], z), outward)

    # Side walls for every profile edge, except the three exposed
    # wall-plate faces (1->2 and 8->9 are the front of the wall plate,
    # 10->0 is its back), which are handled below with holes.
    # A wall's long edges (along z at each profile point) are shared
    # with a hole face where one abuts the wall plate, and the hole
    # face splits those edges at its hole's bounding-square edges
    # (z = 15 +/- radius).  The two ends of one wall often need
    # different split sets (back holes: 12.5/17.5, front holes:
    # 10/20), so each wall is triangulated as a polygon carrying all
    # of its boundary points, rather than as two plain triangles.
    back_splits = (HOLE_CENTRE_Z - HOLE_RADIUS, HOLE_CENTRE_Z + HOLE_RADIUS)
    front_splits = (HOLE_CENTRE_Z - COUNTERSINK_RADIUS,
                    HOLE_CENTRE_Z + COUNTERSINK_RADIUS)
    wall_splits = {
        0: (back_splits, front_splits),    # bottom: back / front-low
        2: (front_splits, ()),             # gusset diagonal: front-low
        7: ((), front_splits),             # arm top: front-high
        9: (front_splits, back_splits),    # top: front-high / back
    }
    for i, (p1, p2) in enumerate(zip(PROFILE, PROFILE[1:] + PROFILE[:1])):
        if i in (1, 8, 10):  # front-low, front-high, back
            continue
        s1, s2 = wall_splits.get(i, ((), ()))
        side_wall(p1, p2, s1, s2)

    # Back face of the wall plate (x = 0), 80 (y) by 30 (z), two
    # 5 mm through holes.
    face_with_holes(0.0, HEIGHT, 0.0, WIDTH,
                    [(yc, HOLE_CENTRE_Z, HOLE_RADIUS)
                     for yc in HOLE_CENTRES_Y],
                    lambda u, v: (0.0, u, v), (-1, 0, 0))

    # Front face of the wall plate (x = 6), two separate strips
    # (arm / gusset attach between them), two 10 mm countersink rims.
    face_with_holes(0.0, GUSSET_LOW_Y, 0.0, WIDTH,
                    [(HOLE_CENTRES_Y[0], HOLE_CENTRE_Z, COUNTERSINK_RADIUS)],
                    lambda u, v: (WALL_THICKNESS, u, v), (1, 0, 0))
    face_with_holes(ARM_TOP_Y, HEIGHT, 0.0, WIDTH,
                    [(HOLE_CENTRES_Y[1], HOLE_CENTRE_Z, COUNTERSINK_RADIUS)],
                    lambda u, v: (WALL_THICKNESS, u, v), (1, 0, 0))

    # Hole tunnels: straight 5 mm bore, then the 90 deg cone to 10 mm.
    for yc in HOLE_CENTRES_Y:
        levels = [(0.0, HOLE_RADIUS),
                  (COUNTERSINK_BASE_X, HOLE_RADIUS),
                  (WALL_THICKNESS, COUNTERSINK_RADIUS)]
        for (x_a, r_a), (x_b, r_b) in zip(levels, levels[1:]):
            ca = _circle_uv(yc, HOLE_CENTRE_Z, r_a)  # in (y, z)
            cb = _circle_uv(yc, HOLE_CENTRE_Z, r_b)
            for k in range(HOLE_SEGMENTS):
                k2 = (k + 1) % HOLE_SEGMENTS
                a_pt = (x_a, ca[k][0], ca[k][1])
                a_nxt = (x_a, ca[k2][0], ca[k2][1])
                b_pt = (x_b, cb[k][0], cb[k][1])
                b_nxt = (x_b, cb[k2][0], cb[k2][1])
                # Reversed order: normals must point into the hole
                # (out of the solid), not into the material.
                add_tri(a_pt, b_nxt, a_nxt)
                add_tri(a_pt, b_pt, b_nxt)


def write_stl(path):
    with open(path, "w") as fh:
        fh.write("solid headset_hook_print_orientation_mm\n")
        for p1, p2, p3 in TRIANGLES:
            ux, uy, uz = p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]
            vx, vy, vz = p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]
            nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
            length = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
            fh.write("  facet normal %.6f %.6f %.6f\n"
                     % (nx / length, ny / length, nz / length))
            fh.write("    outer loop\n")
            for p in (p1, p2, p3):
                fh.write("      vertex %.6f %.6f %.6f\n" % p)
            fh.write("    endloop\n")
            fh.write("  endfacet\n")
        fh.write("endsolid headset_hook_print_orientation_mm\n")


if __name__ == "__main__":
    build()
    write_stl("hook.stl")
    print("wrote hook.stl: %d triangles" % len(TRIANGLES))

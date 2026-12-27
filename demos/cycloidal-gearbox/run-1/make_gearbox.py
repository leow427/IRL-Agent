#!/usr/bin/env python3
"""
Printable 15:1 cycloidal gearbox for a NEMA 17 motor.

Plain Python, standard library only.  Run it and it writes:

    parts/*.stl        one STL per part, lying flat (base on the build
                       plate, extrusion along +Z, ready to print)
    assembly.json      file + assembly position for every part, plus
                       the ring-pin count, lobe count and eccentricity

Geometry (see verify_gearbox.py for the proof)
-----------------------------------------------
* Ratio is set by the lobe count:  ratio = lobes = ring_pins - 1.
  For 15:1 that means 15 lobes on the cycloid disc and 16 fixed
  ring pins.  The disc spins (and the output rotates) at -1/15 of
  the input speed, i.e. one input turn moves the disc by one lobe
  and 15 input turns give exactly one output turn, opposite in
  direction to the input.
* The disc profile is the envelope of the fixed ring-pin circles
  as the disc orbits with centre e*(cos t, sin t) and spins at
  psi = -t / lobes (standard cycloid equations, see
  cycloid_profile_points).  At input angle 0 the profile centred
  at (e, 0) is tangent to every ring pin; it is then offset inward
  by DISC_CLEARANCE along its normals, so the printed disc never
  touches a pin.
* Output pins sit in oversized disc holes.  Because disc and output
  rotate at the same rate, a pin centre is always exactly e away
  from its hole centre, so hole radius = pin radius + e + clearance
  keeps the pin inside the hole at every angle.
* Retention: a rim cover screws (4x M3) into standoffs on the
  housing front face, overlaps the output plate by 2.5 mm radially
  and sits 0.3 mm above it, so the plate cannot slide forward off
  the disc but turns freely.  The plate can be depressed 0.4 mm
  (pin tips above the housing face), so the cover can be screwed
  down over it.
  The output hub is a separate part screwed (3x M3) to the plate,
  so every part prints flat on the bed with features pointing up
  and no downward-facing overhangs (checked in verify_gearbox.py).

Motor interface: 5 mm shaft with a 1 mm flat (bore flat at
y = +1.6 mm in the crank), 22 mm boss (housing centre bore 23 mm),
M3 clearance holes on the 31 mm square.
"""

import json
import math
import os
from collections import deque

# ----------------------------------------------------------------------
# Parameters -- change these, rerun, and the parts are regenerated.
# All dimensions in mm, angles in degrees only where stated.
# ----------------------------------------------------------------------
RATIO = 15                    # gearbox ratio, input turns : 1 output turn
LOBES = RATIO                 # cycloid disc lobes  (= ratio)
RING_PINS = RATIO + 1         # fixed ring pins      (= lobes + 1)
OUTPUT_PIN_COUNT = 6          # pins on the output plate / holes in disc
STANDOFF_COUNT = 4            # housing standoffs the cover screws into
HUB_SCREW_COUNT = 3           # M3 screws joining hub flange to output plate

R_PIN_CIRCLE = 30.0           # ring-pin centre circle radius
RING_PIN_RADIUS = 2.5         # ring pin radius
ECCENTRICITY = 1.2            # eccentric offset e (crank boss / disc centre)
DISC_CLEARANCE = 0.15         # profile shrink: backlash vs ring pins
DISC_THICKNESS = 5.6          # disc thickness (0.2 axial gap each side)
DISC_GAP = 0.2                # axial clearance disc <-> housing / output

OUTPUT_PIN_RADIUS = 2.0       # output pin radius
OUTPUT_PIN_CIRCLE = 16.0      # output pin / disc-hole centre circle radius
OUTPUT_HOLE_EXTRA = 0.2       # hole radius = pin radius + e + this
OUTPUT_PLATE_THICKNESS = 4.0
OUTPUT_PLATE_RADIUS = 32.5    # clears the housing standoffs (see below)
OUTPUT_PIN_PROTRUSION = 5.6   # pins stand 0.4 mm above the housing face,
                              # so the plate can be depressed 0.4 mm when
                              # the cover is screwed down over it
PLATE_THREAD_HOLE_RADIUS = 1.3   # M3 tap hole, hub screws into the plate
PLATE_HUB_HOLE_CIRCLE = 8.75

# Output hub is a separate part screwed onto the output plate, so the
# plate prints flat with its pins pointing up (no hub hanging below).
HUB_FLANGE_RADIUS = 11.5
HUB_FLANGE_THICKNESS = 3.0
HUB_SHAFT_RADIUS = 6.0
HUB_SHAFT_LENGTH = 10.0
HUB_BORE_RADIUS = 2.7         # input shaft passes through the hub
HUB_SCREW_RADIUS = 1.75       # M3 clearance hole in the hub flange

# Retaining cover: a rim ring screwed to standoffs on the housing
# front face, 0.5 mm above the output plate, so the plate cannot
# slide forward off the disc but still turns freely.
HOUSING_RADIUS = 39.5         # <= 80 mm overall (79 mm dia)
HOUSING_THICKNESS = 3.0
HOUSING_CENTRE_BORE_RADIUS = 11.5   # NEMA 17 boss is 22 mm dia
MOTOR_MOUNT_PITCH_HALF = 15.5       # M3 holes on a 31 mm square
SCREW_HOLE_RADIUS = 1.75            # M3 clearance hole radius
STANDOFF_RADIUS = 3.0
STANDOFF_CIRCLE = 36.3        # outside the output plate, inside housing
STANDOFF_HOLE_RADIUS = 1.3    # M3 tap hole through each standoff
COVER_OUTER_RADIUS = 39.5
COVER_INNER_RADIUS = 30.0     # 2.5 mm radial overlap with the output
                              # plate, so the cover really stops it
COVER_THICKNESS = 3.0
COVER_SCREW_RADIUS = 1.75     # M3 clearance hole in the cover

CRANK_FLANGE_RADIUS = 11.0    # fits inside the housing centre bore
CRANK_FLANGE_THICKNESS = 3.0  # fills the housing thickness
CRANK_BOSS_RADIUS = 6.0       # eccentric tube the disc centre rides on
DISC_CENTRE_HOLE_RADIUS = 6.25  # boss radius + 0.25 clearance

MOTOR_SHAFT_RADIUS = 2.5      # 5 mm shaft
MOTOR_SHAFT_FLAT_Y = 1.5      # shaft flat: 1 mm deep from the shaft surface
CRANK_BORE_RADIUS = 2.6       # shaft radius + 0.1
CRANK_BORE_FLAT_Y = 1.6       # crank flat, 0.1 clear of the shaft flat

# (no spacer pillars: they swept through the ring pins. Axial
#  retention is now by the cover on housing standoffs -- see above)

DISC_PROFILE_POINTS_PER_REV = 120  # profile samples per lobe (x 15 lobes)
CIRCLE_SEGMENTS = 32                 # segments for circles in general
PIN_SEGMENTS = 24                    # segments for small pins / holes

OUT_DIR = "parts"

# ----------------------------------------------------------------------
# Derived assembly heights (z, mm, motor mounting face at z = 0)
# ----------------------------------------------------------------------
Z_HOUSING_BOTTOM = 0.0
Z_HOUSING_TOP = Z_HOUSING_BOTTOM + HOUSING_THICKNESS            # 3.0
Z_DISC_BOTTOM = Z_HOUSING_TOP + DISC_GAP                        # 3.2
Z_DISC_TOP = Z_DISC_BOTTOM + DISC_THICKNESS                     # 8.8
Z_OUTPUT_BOTTOM = Z_DISC_TOP + DISC_GAP                         # 9.0
Z_OUTPUT_TOP = Z_OUTPUT_BOTTOM + OUTPUT_PLATE_THICKNESS         # 13.0
Z_COVER_BOTTOM = Z_OUTPUT_TOP + 0.3                             # 13.3
Z_COVER_TOP = Z_COVER_BOTTOM + COVER_THICKNESS                  # 16.5
Z_HUB_TOP = Z_OUTPUT_TOP + HUB_FLANGE_THICKNESS + HUB_SHAFT_LENGTH  # 26.0
STANDOFF_HEIGHT = Z_COVER_BOTTOM - Z_HOUSING_TOP                # 10.5
RING_PIN_HEIGHT = Z_DISC_TOP - Z_HOUSING_TOP                    # 5.8
OUTPUT_PIN_HEIGHT = Z_OUTPUT_BOTTOM - Z_DISC_BOTTOM             # 5.8
CRANK_BOSS_HEIGHT = Z_DISC_TOP - Z_HOUSING_TOP                  # 5.8
OUTPUT_HOLE_RADIUS = OUTPUT_PIN_RADIUS + ECCENTRICITY + OUTPUT_HOLE_EXTRA


# ----------------------------------------------------------------------
# 2-D helpers
# ----------------------------------------------------------------------
def signed_area(poly):
    s = 0.0
    for i in range(len(poly)):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % len(poly)]
        s += x1 * y2 - x2 * y1
    return 0.5 * s


def ensure_ccw(poly):
    return poly if signed_area(poly) > 0 else list(reversed(poly))


def ensure_cw(poly):
    return poly if signed_area(poly) < 0 else list(reversed(poly))


def circle_polygon(radius, centre=(0.0, 0.0), segments=CIRCLE_SEGMENTS,
                   start_angle=0.0):
    """CCW circle approximation."""
    cx, cy = centre
    return [(cx + radius * math.cos(start_angle + 2.0 * math.pi * i / segments),
             cy + radius * math.sin(start_angle + 2.0 * math.pi * i / segments))
            for i in range(segments)]


def d_bore_polygon(radius=CRANK_BORE_RADIUS, flat_y=CRANK_BORE_FLAT_Y,
                   segments=28):
    """CCW shaft bore: circle with a flat chord at y = flat_y."""
    half = math.sqrt(max(radius * radius - flat_y * flat_y, 0.0))
    a0 = math.asin(flat_y / radius)          # chord endpoints at +-a0
    pts = []
    # start at right chord end, go the long way around the bottom to the left
    n = segments
    for i in range(n + 1):
        ang = a0 + (2.0 * math.pi - 2.0 * a0) * i / n
        pts.append((radius * math.cos(ang), radius * math.sin(ang)))
    # drop the duplicate last point (it is the first chord end again)
    pts = pts[:-1]
    # the polygon now runs from the right chord end CCW around the bottom
    # to the left chord end; close it with the flat chord (left -> right).
    # Order: right end -> ... -> left end -> back to right end: this is
    # clockwise or ccw depending on the traversal; fix below.
    if signed_area(pts) < 0:
        pts = list(reversed(pts))
    return pts


def cycloid_profile_points():
    """Disc outline, CCW, centred on the disc centre.

    The envelope of the fixed ring-pin circles as the disc orbits
    with centre e*(cos t, sin t) and spins at psi = -t / LOBES.
    With N = RING_PINS, R = R_PIN_CIRCLE, E = ECCENTRICITY and
    Rr = RING_PIN_RADIUS, sweeping t over 0..2*pi traces the whole
    profile once (contact angle psi from the standard cycloid
    equations):

        psi(t) = atan2( sin((1-N) t), R/(E*N) - cos((1-N) t) )
        X(t)   = R cos t - Rr cos(t + psi) - E cos(N t)
        Y(t)   = -R sin t + Rr sin(t + psi) + E sin(N t)

    At input angle 0 this profile, centred at (e, 0) and unrotated,
    is tangent to every ring pin (distance exactly Rr).  The
    profile is then offset inward along its normals by
    DISC_CLEARANCE so the printed disc never touches a pin.
    Returns (points, phi_values) with phi increasing in [0, 2*pi).
    """
    n = LOBES * DISC_PROFILE_POINTS_PER_REV
    pts = []
    for k in range(n):
        t = 2.0 * math.pi * k / n
        psi = math.atan2(math.sin((1 - RING_PINS) * t),
                         R_PIN_CIRCLE / (ECCENTRICITY * RING_PINS)
                         - math.cos((1 - RING_PINS) * t))
        pts.append((R_PIN_CIRCLE * math.cos(t)
                    - RING_PIN_RADIUS * math.cos(t + psi)
                    - ECCENTRICITY * math.cos(RING_PINS * t),
                    -R_PIN_CIRCLE * math.sin(t)
                    + RING_PIN_RADIUS * math.sin(t + psi)
                    + ECCENTRICITY * math.sin(RING_PINS * t)))
    pts.reverse()  # generated clockwise; make it CCW
    # offset inward by DISC_CLEARANCE along each point's normal
    if DISC_CLEARANCE:
        offset = []
        for i, (x, y) in enumerate(pts):
            px, py = pts[i - 1]
            nx, ny = pts[(i + 1) % len(pts)]
            tx, ty = nx - px, ny - py
            length = math.hypot(tx, ty) or 1.0
            # CCW polygon: inward normal is (-ty, tx) / |tangent|
            offset.append((x - ty / length * DISC_CLEARANCE,
                           y + tx / length * DISC_CLEARANCE))
        pts = offset
    phis = [math.atan2(y, x) % (2.0 * math.pi) for x, y in pts]
    # rotate the list so phi starts at its smallest value and increases
    for k in range(len(pts)):
        if phis[k] > phis[(k + 1) % len(pts)]:   # the one wrap-around
            pts = pts[k + 1:] + pts[:k + 1]
            phis = phis[k + 1:] + phis[:k + 1]
            break
    return pts, phis


# ----------------------------------------------------------------------
# Face triangulation: polygon with holes, by bridging holes into the
# outer polygon and ear-clipping the resulting single polygon.
# ----------------------------------------------------------------------
def _seg_intersect(p1, p2, p3, p4, eps=1e-9):
    """True if segments p1-p2 and p3-p4 meet anywhere (incl. touching)."""
    def orient(a, b, c):
        v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
        if abs(v) < eps:
            return 0
        return 1 if v > 0 else -1

    def on_segment(a, b, c):  # b on ac (collinear)
        return (min(a[0], c[0]) - eps <= b[0] <= max(a[0], c[0]) + eps and
                min(a[1], c[1]) - eps <= b[1] <= max(a[1], c[1]) + eps)

    o1, o2 = orient(p1, p2, p3), orient(p1, p2, p4)
    o3, o4 = orient(p3, p4, p1), orient(p3, p4, p2)
    if o1 != o2 and o3 != o4:
        return True
    if o1 == 0 and on_segment(p1, p3, p2):
        return True
    if o2 == 0 and on_segment(p1, p4, p2):
        return True
    if o3 == 0 and on_segment(p3, p1, p4):
        return True
    if o4 == 0 and on_segment(p3, p2, p4):
        return True
    return False


def _point_in_polygon(pt, poly):
    x, y = pt
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside


def _bridge_is_valid(poly, hole, qi, pi, remaining_holes):
    """Bridge poly[qi] -> hole[pi] must not cross anything, and its
    midpoint must not lie inside any (yet unmerged) hole."""
    q = poly[qi]
    p = hole[pi]
    # edges of the current polygon, except the two incident to qi
    for i in range(len(poly)):
        j = (i + 1) % len(poly)
        if i == qi or j == qi:
            continue
        if _seg_intersect(q, p, poly[i], poly[j]):
            return False
    # edges of the current hole, except the two incident to pi
    for i in range(len(hole)):
        j = (i + 1) % len(hole)
        if i == pi or j == pi:
            continue
        if _seg_intersect(q, p, hole[i], hole[j]):
            return False
    # edges of the remaining holes
    for other in remaining_holes:
        for i in range(len(other)):
            if _seg_intersect(q, p, other[i], other[(i + 1) % len(other)]):
                return False
    mid = ((q[0] + p[0]) / 2.0, (q[1] + p[1]) / 2.0)
    if _point_in_polygon(mid, hole):
        return False
    for other in remaining_holes:
        if _point_in_polygon(mid, other):
            return False
    return True


def _merge_hole(poly, hole, qi, pi):
    """Insert `hole` into `poly` along the bridge poly[qi]-hole[pi]."""
    return (poly[:qi + 1]
            + hole[pi:] + hole[:pi + 1]
            + [poly[qi]]
            + poly[qi + 1:])


def _is_ear(idx, nxt, prv, alive, poly):
    a = poly[prv[idx]]
    b = poly[idx]
    c = poly[nxt[idx]]
    # convex turn (polygon is CCW)
    cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if cross <= 1e-12:
        return False
    eps = 1e-12
    for k in range(len(poly)):
        if not alive[k] or k in (a_idx(idx, prv), idx, nxt[idx]):
            continue
        p = poly[k]
        # ignore vertices that coincide with a triangle vertex (bridge dupes)
        if ((abs(p[0] - a[0]) < 1e-9 and abs(p[1] - a[1]) < 1e-9) or
                (abs(p[0] - b[0]) < 1e-9 and abs(p[1] - b[1]) < 1e-9) or
                (abs(p[0] - c[0]) < 1e-9 and abs(p[1] - c[1]) < 1e-9)):
            continue
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > eps and
                (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]) > eps and
                (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]) > eps):
            return False
    return True


def a_idx(idx, prv):
    return prv[idx]


def _ear_clip(poly):
    n = len(poly)
    nxt = [(i + 1) % n for i in range(n)]
    prv = [(i - 1) % n for i in range(n)]
    alive = [True] * n
    remaining = n
    queue = deque(range(n))
    triangles = []
    while remaining > 2:
        if not queue:
            # fallback: scan for any ear
            found = False
            for i in range(n):
                if alive[i] and _is_ear(i, nxt, prv, alive, poly):
                    queue.append(i)
                    found = True
                    break
            if not found:
                raise RuntimeError("ear clipping failed: no ear found")
        idx = queue.popleft()
        if not alive[idx]:
            continue
        if not _is_ear(idx, nxt, prv, alive, poly):
            continue
        a, b, c = poly[prv[idx]], poly[idx], poly[nxt[idx]]
        triangles.append((a, b, c))
        alive[idx] = False
        remaining -= 1
        p, q = prv[idx], nxt[idx]
        nxt[p] = q
        prv[q] = p
        if alive[p]:
            queue.append(p)
        if alive[q]:
            queue.append(q)
    return triangles


def _triangulate_once(outer, holes, bridge_skip):
    """One bridging + ear-clipping attempt.  `bridge_skip` picks the
    (bridge_skip+1)-th nearest valid bridge for each hole, so a
    retry uses a different set of bridges."""
    poly = list(outer)
    pending = list(holes)
    while pending:
        hole = pending.pop(0)
        candidates = []
        for pi, hp in enumerate(hole):
            for qi, qp in enumerate(poly):
                candidates.append(((hp[0] - qp[0]) ** 2 + (hp[1] - qp[1]) ** 2, qi, pi))
        candidates.sort()
        placed = False
        seen_valid = 0
        for _, qi, pi in candidates[:600]:
            if _bridge_is_valid(poly, hole, qi, pi, pending):
                if seen_valid == bridge_skip:
                    poly = _merge_hole(poly, hole, qi, pi)
                    placed = True
                    break
                seen_valid += 1
        if not placed:
            raise RuntimeError("could not bridge a hole into the face")
    return _ear_clip(poly)


def triangulate_face(outer, holes):
    """Triangulate a face.  `outer` CCW, each hole CW.
    Returns triangles as triples of (x, y) points, CCW.
    Ear clipping on a bridged polygon can occasionally get stuck on
    a bridge spike, so retry with different bridge choices (and,
    after several attempts, a different hole order)."""
    for attempt in range(12):
        order = list(holes) if attempt < 6 else list(reversed(holes))
        try:
            return _triangulate_once(outer, order, bridge_skip=attempt)
        except RuntimeError:
            continue
    raise RuntimeError("triangulation failed for all bridge attempts")


# ----------------------------------------------------------------------
# Solid building: a main extrusion plus cylindrical bosses on either
# face.  A boss is a dict: outer (CCW polygon), z0, z1, holes (list of
# CW polygons) -- holes go through the boss itself.
# ----------------------------------------------------------------------
def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _add_tri(mesh, a, b, c):
    if _dot(_cross(_sub(b, a), _sub(c, a)),
            _sub(b, a)) == 0 and False:
        pass
    # skip degenerate triangles
    n = _cross(_sub(b, a), _sub(c, a))
    if n[0] * n[0] + n[1] * n[1] + n[2] * n[2] < 1e-18:
        return
    mesh.append((a, b, c))


def _add_wall(mesh, poly, z0, z1, is_hole):
    cx = sum(p[0] for p in poly) / len(poly)
    cy = sum(p[1] for p in poly) / len(poly)
    for i in range(len(poly)):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % len(poly)]
        a = (ax, ay, z0)
        b = (bx, by, z0)
        c = (bx, by, z1)
        d = (ax, ay, z1)
        for tri in ((a, b, c), (a, c, d)):
            n = _cross(_sub(tri[1], tri[0]), _sub(tri[2], tri[0]))
            mid = ((tri[0][0] + tri[1][0] + tri[2][0]) / 3.0,
                   (tri[0][1] + tri[1][1] + tri[2][1]) / 3.0)
            if is_hole:
                desired = (cx - mid[0], cy - mid[1], 0.0)   # into the hole
            else:
                desired = (mid[0] - cx, mid[1] - cy, 0.0)   # outward
            if _dot(n, desired) < 0:
                tri = (tri[0], tri[2], tri[1])
            _add_tri(mesh, *tri)


def _add_face(mesh, tris, z, flip):
    for (a, b, c) in tris:
        if flip:
            mesh.append(((a[0], a[1], z), (c[0], c[1], z), (b[0], b[1], z)))
        else:
            mesh.append(((a[0], a[1], z), (b[0], b[1], z), (c[0], c[1], z)))


def build_solid(outer, through_holes, z_bottom, z_top, bosses=(),
                face_holes_top=None, face_holes_bottom=None):
    """outer: CCW polygon.  through_holes: list of CW polygons, used
    for the side walls through the main extrusion.
    face_holes_top / face_holes_bottom: CW polygons to cut in the two
    main faces (default: through_holes).  They differ from
    through_holes when a through hole passes under a boss -- e.g. the
    crank D-bore under the eccentric boss, or the hub bore under the
    output hub -- in which case that face must not list it again.
    bosses: list of dicts with outer (CCW), z0, z1, holes (CW list).
    A boss above the plate has z0 == z_top, z1 > z_top; a boss below
    has z1 == z_bottom, z0 < z_bottom."""
    mesh = []
    top_holes = list(through_holes if face_holes_top is None
                     else face_holes_top)
    bottom_holes = list(through_holes if face_holes_bottom is None
                        else face_holes_bottom)
    for boss in bosses:
        if boss["z1"] > z_top:      # boss on the top face
            top_holes.append(ensure_cw(boss["outer"]))
        else:                       # boss on the bottom face
            bottom_holes.append(ensure_cw(boss["outer"]))
    # top and bottom faces
    _add_face(mesh, triangulate_face(ensure_ccw(outer), top_holes), z_top, False)
    _add_face(mesh, triangulate_face(ensure_ccw(outer), bottom_holes), z_bottom, True)
    # outer wall and through-hole walls
    _add_wall(mesh, ensure_ccw(outer), z_bottom, z_top, is_hole=False)
    for hole in through_holes:
        _add_wall(mesh, hole, z_bottom, z_top, is_hole=True)
    # bosses
    for boss in bosses:
        outer_b = ensure_ccw(boss["outer"])
        _add_wall(mesh, outer_b, boss["z0"], boss["z1"], is_hole=False)
        for hole in boss.get("holes", ()):
            _add_wall(mesh, hole, boss["z0"], boss["z1"], is_hole=True)
        cap_holes = [ensure_cw(h) for h in boss.get("holes", ())]
        tris = triangulate_face(outer_b, cap_holes)
        on_top = boss["z1"] > z_top
        _add_face(mesh, tris, boss["z1"] if on_top else boss["z0"], flip=not on_top)
    return mesh


def write_stl(path, mesh, name):
    with open(path, "w") as f:
        f.write("solid %s\n" % name)
        for a, b, c in mesh:
            n = _cross(_sub(b, a), _sub(c, a))
            length = math.sqrt(_dot(n, n)) or 1.0
            f.write("  facet normal %.6f %.6f %.6f\n"
                    % (n[0] / length, n[1] / length, n[2] / length))
            f.write("    outer loop\n")
            for p in (a, b, c):
                f.write("      vertex %.6f %.6f %.6f\n" % p)
            f.write("    endloop\n")
            f.write("  endfacet\n")
        f.write("endsolid %s\n" % name)


# ----------------------------------------------------------------------
# Part definitions (all in local print coordinates, base at z = 0)
# ----------------------------------------------------------------------
def standoff_angles():
    """Standoffs sit half a ring-pin pitch off a pin, at 11.25 deg
    + k*90 deg, so they clear every ring pin by >3 mm."""
    return [math.pi / 16.0 + 2.0 * math.pi * k / STANDOFF_COUNT
            for k in range(STANDOFF_COUNT)]


def make_housing():
    outer = circle_polygon(HOUSING_RADIUS, segments=96)
    centre = ensure_cw(circle_polygon(HOUSING_CENTRE_BORE_RADIUS, segments=48))
    screws = []
    for sx in (-MOTOR_MOUNT_PITCH_HALF, MOTOR_MOUNT_PITCH_HALF):
        for sy in (-MOTOR_MOUNT_PITCH_HALF, MOTOR_MOUNT_PITCH_HALF):
            screws.append(ensure_cw(circle_polygon(
                SCREW_HOLE_RADIUS, centre=(sx, sy), segments=16)))
    bosses = []
    for k in range(RING_PINS):
        ang = 2.0 * math.pi * k / RING_PINS
        bosses.append({
            "outer": circle_polygon(RING_PIN_RADIUS,
                                    centre=(R_PIN_CIRCLE * math.cos(ang),
                                            R_PIN_CIRCLE * math.sin(ang)),
                                    segments=PIN_SEGMENTS),
            "z0": Z_HOUSING_TOP, "z1": Z_DISC_TOP, "holes": []})
    standoff_holes = []
    for ang in standoff_angles():
        centre_p = (STANDOFF_CIRCLE * math.cos(ang),
                    STANDOFF_CIRCLE * math.sin(ang))
        bosses.append({
            "outer": circle_polygon(STANDOFF_RADIUS, centre=centre_p,
                                    segments=32),
            "z0": Z_HOUSING_TOP, "z1": Z_COVER_BOTTOM,
            "holes": [ensure_cw(circle_polygon(STANDOFF_HOLE_RADIUS,
                                               centre=centre_p, segments=16))]})
        # The cover screw hole runs through the standoff and the base,
        # so it is also a through hole of the base plate (the two
        # hole walls meet at the housing top face and stay manifold).
        standoff_holes.append(ensure_cw(circle_polygon(
            STANDOFF_HOLE_RADIUS, centre=centre_p, segments=16)))
    return build_solid(outer, [centre] + screws + standoff_holes,
                       0.0, HOUSING_THICKNESS, bosses,
                       face_holes_top=[centre] + screws,
                       face_holes_bottom=[centre] + screws + standoff_holes)


def make_crank():
    outer = circle_polygon(CRANK_FLANGE_RADIUS, segments=64)
    bore = ensure_cw(d_bore_polygon())
    boss_hole = ensure_cw(d_bore_polygon())
    bosses = [{
        "outer": circle_polygon(CRANK_BOSS_RADIUS,
                                centre=(ECCENTRICITY, 0.0), segments=48),
        "z0": CRANK_FLANGE_THICKNESS,
        "z1": CRANK_FLANGE_THICKNESS + CRANK_BOSS_HEIGHT,
        "holes": [boss_hole]}]
    # The D-bore passes under the boss, so the flange front face only
    # needs the boss footprint as a hole; the bore is exposed on the back.
    return build_solid(outer, [bore], 0.0, CRANK_FLANGE_THICKNESS, bosses,
                       face_holes_top=[], face_holes_bottom=[bore])


def make_disc():
    profile, _ = cycloid_profile_points()
    centre = ensure_cw(circle_polygon(DISC_CENTRE_HOLE_RADIUS, segments=48))
    holes = []
    for k in range(OUTPUT_PIN_COUNT):
        ang = 2.0 * math.pi * k / OUTPUT_PIN_COUNT
        holes.append(ensure_cw(circle_polygon(
            OUTPUT_HOLE_RADIUS,
            centre=(OUTPUT_PIN_CIRCLE * math.cos(ang),
                    OUTPUT_PIN_CIRCLE * math.sin(ang)),
            segments=PIN_SEGMENTS)))
    return build_solid(profile, [centre] + holes, 0.0, DISC_THICKNESS, [])


def make_output_plate():
    # Local print coordinates: front face (hub side) on the bed at
    # z=0, plate 0..4, pins pointing UP 4..9.8.  Nothing hangs in the
    # air.  In assembly this part is flipped 180 deg about X, so the
    # pins point down into the disc (see assembly.json).
    outer = circle_polygon(OUTPUT_PLATE_RADIUS, segments=96)
    centre = ensure_cw(circle_polygon(HUB_BORE_RADIUS, segments=32))
    thread_holes = []
    for k in range(HUB_SCREW_COUNT):
        ang = 2.0 * math.pi * k / HUB_SCREW_COUNT
        thread_holes.append(ensure_cw(circle_polygon(
            PLATE_THREAD_HOLE_RADIUS,
            centre=(PLATE_HUB_HOLE_CIRCLE * math.cos(ang),
                    PLATE_HUB_HOLE_CIRCLE * math.sin(ang)), segments=16)))
    bosses = []
    for k in range(OUTPUT_PIN_COUNT):
        ang = 2.0 * math.pi * k / OUTPUT_PIN_COUNT
        bosses.append({
            "outer": circle_polygon(OUTPUT_PIN_RADIUS,
                                    centre=(OUTPUT_PIN_CIRCLE * math.cos(ang),
                                            OUTPUT_PIN_CIRCLE * math.sin(ang)),
                                    segments=PIN_SEGMENTS),
            "z0": OUTPUT_PLATE_THICKNESS,
            "z1": OUTPUT_PLATE_THICKNESS + OUTPUT_PIN_PROTRUSION, "holes": []})
    return build_solid(outer, [centre] + thread_holes,
                       0.0, OUTPUT_PLATE_THICKNESS, bosses)


def make_hub():
    # Flange on the bed, shaft pointing up.  Screwed to the output
    # plate front face with 3 M3 screws; input shaft passes through.
    outer = circle_polygon(HUB_FLANGE_RADIUS, segments=64)
    centre = ensure_cw(circle_polygon(HUB_BORE_RADIUS, segments=32))
    screws = []
    for k in range(HUB_SCREW_COUNT):
        ang = 2.0 * math.pi * k / HUB_SCREW_COUNT
        screws.append(ensure_cw(circle_polygon(
            HUB_SCREW_RADIUS,
            centre=(PLATE_HUB_HOLE_CIRCLE * math.cos(ang),
                    PLATE_HUB_HOLE_CIRCLE * math.sin(ang)), segments=16)))
    bosses = [{
        "outer": circle_polygon(HUB_SHAFT_RADIUS, segments=48),
        "z0": HUB_FLANGE_THICKNESS,
        "z1": HUB_FLANGE_THICKNESS + HUB_SHAFT_LENGTH,
        "holes": [ensure_cw(circle_polygon(HUB_BORE_RADIUS, segments=32))]}]
    # Shaft bore passes under the shaft tube, so the flange top face
    # only needs the shaft footprint plus the screw holes; the bore
    # itself is exposed on the bottom face.
    return build_solid(outer, [centre] + screws,
                       0.0, HUB_FLANGE_THICKNESS, bosses,
                       face_holes_top=list(screws),
                       face_holes_bottom=[centre] + screws)


def make_cover():
    # Rim ring, flat on the bed.  Screwed with 4 M3 screws into the
    # housing standoffs; its inner radius (30 mm) overlaps the output
    # plate (32.5 mm) by 2.5 mm and it sits 0.3 mm above the plate,
    # so pushing the plate up drives it against the cover's underside
    # while the plate still turns freely in the gap.
    outer = circle_polygon(COVER_OUTER_RADIUS, segments=96)
    # Rim only: the hub shaft passes through the inner opening.
    inner = ensure_cw(circle_polygon(COVER_INNER_RADIUS, segments=96))
    screws = []
    for ang in standoff_angles():
        screws.append(ensure_cw(circle_polygon(
            COVER_SCREW_RADIUS,
            centre=(STANDOFF_CIRCLE * math.cos(ang),
                    STANDOFF_CIRCLE * math.sin(ang)), segments=16)))
    return build_solid(outer, [inner] + screws,
                       0.0, COVER_THICKNESS, [])


def main():
    if max(HOUSING_RADIUS, COVER_OUTER_RADIUS, OUTPUT_PLATE_RADIUS) * 2.0 > 80.0:
        raise SystemExit("overall diameter exceeds 80 mm")
    if R_PIN_CIRCLE + RING_PIN_RADIUS + 2.0 > HOUSING_RADIUS:
        raise SystemExit("ring pins do not fit inside the housing wall")
    os.makedirs(OUT_DIR, exist_ok=True)

    # (file, mesh, assembly position, rotation_deg [x, y, z],
    #  description).  Assembly transform: rotate local point by
    #  rotation_deg, then translate by position.  The output plate
    #  is printed pins-up and flipped 180 deg about X for assembly.
    parts = [
        ("ring_housing.stl", make_housing(),
         [0.0, 0.0, Z_HOUSING_BOTTOM], [0.0, 0.0, 0.0],
         "fixed ring with ring pins and cover standoffs; motor face"),
        ("input_crank.stl", make_crank(),
         [0.0, 0.0, 0.0], [0.0, 0.0, 0.0],
         "eccentric crank on the motor shaft (D-bore, flat at +Y)"),
        ("cycloid_disc.stl", make_disc(),
         [ECCENTRICITY, 0.0, Z_DISC_BOTTOM], [0.0, 0.0, 0.0],
         "15-lobe disc; orbits at e and spins at -1/15 of the input"),
        ("output_plate.stl", make_output_plate(),
         [0.0, 0.0, Z_OUTPUT_TOP], [180.0, 0.0, 0.0],
         "output flange with pins in the disc holes (printed pins-up)"),
        ("output_hub.stl", make_hub(),
         [0.0, 0.0, Z_OUTPUT_TOP], [0.0, 0.0, 0.0],
         "output shaft, screwed to the output plate with 3x M3"),
        ("retaining_cover.stl", make_cover(),
         [0.0, 0.0, Z_COVER_BOTTOM], [0.0, 0.0, 0.0],
         "rim cover screwed to the housing standoffs with 4x M3"),
    ]

    assembly = {
        "gearbox": "15:1 printable cycloidal gearbox (NEMA 17 input)",
        "ratio": RATIO,
        "input_turns_per_output_turn": RATIO,
        "output_direction": "opposite to input",
        "ring_pins": RING_PINS,
        "lobes": LOBES,
        "eccentricity": ECCENTRICITY,
        "ring_pin_circle_radius": R_PIN_CIRCLE,
        "ring_pin_radius": RING_PIN_RADIUS,
        "output_pin_radius": OUTPUT_PIN_RADIUS,
        "output_pin_circle_radius": OUTPUT_PIN_CIRCLE,
        "output_hole_radius": OUTPUT_HOLE_RADIUS,
        "overall_diameter_max": max(2.0 * HOUSING_RADIUS,
                                    2.0 * COVER_OUTER_RADIUS,
                                    2.0 * OUTPUT_PLATE_RADIUS),
        "input_angle_0": "disc centre at (+eccentricity, 0), all parts "
                         "rotated 0 deg about Z",
        "parts": [],
    }
    for filename, mesh, position, rotation_deg, description in parts:
        write_stl(os.path.join(OUT_DIR, filename), mesh, filename[:-4])
        assembly["parts"].append({
            "file": filename,
            "position": position,
            "rotation_deg": rotation_deg,
            "ring_pins": RING_PINS,
            "lobes": LOBES,
            "eccentricity": ECCENTRICITY,
            "description": description,
            "triangles": len(mesh),
        })
        print("wrote %-20s %5d triangles   assembly position %s"
              % (filename, len(mesh), position))
    with open("assembly.json", "w") as f:
        json.dump(assembly, f, indent=2)
    print("wrote assembly.json  (ring pins=%d, lobes=%d, e=%.3f mm, "
          "ratio %d:1)" % (RING_PINS, LOBES, ECCENTRICITY, RATIO))


if __name__ == "__main__":
    main()

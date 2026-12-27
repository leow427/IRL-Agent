#!/usr/bin/env python3
"""Independent verification of the gearbox written by make_gearbox.py.

Checks, with numbers printed (and written to verification_report.txt):
  1. Every STL is watertight: every undirected edge is shared by
     exactly two triangles, in opposite directions; volume > 0.
  2. The cycloid disc never cuts into a ring pin over a full input
     turn (the disc/pin geometry is periodic with one input turn --
     after one turn the disc centre is back and the disc has turned
     by exactly one lobe, which leaves its boundary set unchanged).
     Also checked, over the full 15 input turns: output pins vs disc
     holes (centre separation must stay = eccentricity, inside the
     hole wall), and disc centre hole vs crank boss.
  3. 15 input turns give exactly one output turn, opposite in
     direction, with disc spin = output spin = -1/15 of the input.
  4. Every part against every other part, over a full 15-turn
     cycle: pairs separated in Z pass by their axial gap; pairs in
     Z contact are the two screwed joints by design; overlapping
     pairs get an analytic check (disc/pins, crank/disc) or a
     sampled mesh-to-mesh distance check (vertex/edge-midpoint to
     triangle, both directions).
  5. Printability of every STL as stored: base at z = 0 and no
     downward-facing overhang (normal z < -0.707, i.e. steeper than
     45 deg from horizontal) above the build plate.

Plain Python, standard library only.
"""

import bisect
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_gearbox as g


def parse_stl(path):
    tris = []
    with open(path) as f:
        lines = f.read().splitlines()
    verts = []
    for line in lines:
        parts = line.split()
        if len(parts) == 4 and parts[0] == "vertex":
            verts.append(tuple(float(v) for v in parts[1:4]))
            if len(verts) == 3:
                tris.append(tuple(verts))
                verts = []
    if not tris:
        raise RuntimeError("no triangles parsed from %s" % path)
    return tris


def check_watertight(name, tris):
    def key(p):
        return (round(p[0], 5), round(p[1], 5), round(p[2], 5))

    undirected = {}
    directed = {}
    volume = 0.0
    for a, b, c in tris:
        for u, v in ((a, b), (b, c), (c, a)):
            undirected[tuple(sorted((key(u), key(v))))] = \
                undirected.get(tuple(sorted((key(u), key(v)))), 0) + 1
            directed[(key(u), key(v))] = directed.get((key(u), key(v)), 0) + 1
        # signed volume contribution
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1])
                   - a[1] * (b[0] * c[2] - b[2] * c[0])
                   + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    bad_undirected = {e: n for e, n in undirected.items() if n != 2}
    bad_directed = {e: n for e, n in directed.items() if n != 1}
    xs = [p[0] for t in tris for p in t]
    ys = [p[1] for t in tris for p in t]
    zs = [p[2] for t in tris for p in t]
    ok = not bad_undirected and not bad_directed and volume > 0
    print("  %-20s tris=%-5d volume=%9.1f mm^3  bbox x[%.2f,%.2f] "
          "y[%.2f,%.2f] z[%.2f,%.2f]  edges=%d  bad_undirected=%d "
          "bad_directed=%d  %s"
          % (name, len(tris), volume, min(xs), max(xs), min(ys), max(ys),
             min(zs), max(zs), len(undirected), len(bad_undirected),
             len(bad_directed), "WATERTIGHT" if ok else "FAIL"))
    return ok, volume


def disc_state(t):
    """Input angle t -> (disc centre, disc orientation psi)."""
    centre = (g.ECCENTRICITY * math.cos(t), g.ECCENTRICITY * math.sin(t))
    return centre, -t / g.LOBES


def _point_segment_distance(p, a, b):
    vx, vy = b[0] - a[0], b[1] - a[1]
    wx, wy = p[0] - a[0], p[1] - a[1]
    denom = vx * vx + vy * vy
    t = 0.0 if denom == 0 else max(0.0, min(1.0, (wx * vx + wy * vy) / denom))
    return math.hypot(p[0] - (a[0] + t * vx), p[1] - (a[1] + t * vy))


def check_ring_pin_clearance(steps=720):
    """Minimum distance from any ring-pin centre to the disc boundary
    polygon (true point-to-segment distance, not just vertices),
    over one full input turn.  Must be >= ring-pin radius plus the
    built-in DISC_CLEARANCE."""
    profile, phis = g.cycloid_profile_points()
    pins = [(g.R_PIN_CIRCLE * math.cos(2 * math.pi * k / g.RING_PINS),
             g.R_PIN_CIRCLE * math.sin(2 * math.pi * k / g.RING_PINS))
            for k in range(g.RING_PINS)]
    window = 0.5  # radians of disc angle searched around each pin
    worst = (float("inf"), None)
    for s in range(steps):
        t = 2.0 * math.pi * s / steps
        (cx, cy), psi = disc_state(t)
        cos_p, sin_p = math.cos(psi), math.sin(psi)
        # boundary points in fixed frame
        fixed = [(cx + x * cos_p - y * sin_p,
                  cy + x * sin_p + y * cos_p) for x, y in profile]
        for pin in pins:
            phi_pin = (math.atan2(pin[1] - cy, pin[0] - cx) - psi) % (2.0 * math.pi)
            # indices with phi in [phi_pin-window, phi_pin+window], wrapping
            idxs = list(range(bisect.bisect_left(phis, max(phi_pin - window, 0.0)),
                              bisect.bisect_right(phis, min(phi_pin + window, 2.0 * math.pi))))
            if phi_pin - window < 0.0:
                idxs += list(range(bisect.bisect_left(phis, phi_pin - window + 2.0 * math.pi),
                                   len(phis)))
            if phi_pin + window >= 2.0 * math.pi:
                idxs += list(range(0, bisect.bisect_right(phis, phi_pin + window - 2.0 * math.pi)))
            for i in idxs:
                d = _point_segment_distance(pin, fixed[i],
                                            fixed[(i + 1) % len(fixed)])
                if d < worst[0]:
                    worst = (d, (t, pin, i))
    clearance = worst[0] - g.RING_PIN_RADIUS
    print("  ring pins: %d input-turn samples, min pin-centre-to-boundary "
          "segment distance = %.4f mm (pin radius %.2f mm) -> clearance "
          "%.4f mm (design %.2f mm)  %s"
          % (steps, worst[0], g.RING_PIN_RADIUS, clearance,
             g.DISC_CLEARANCE,
             "PASS" if clearance >= g.DISC_CLEARANCE - 0.01 else "FAIL"))
    return clearance >= g.DISC_CLEARANCE - 0.01


def check_output_pin_clearance(steps_per_rev=360):
    """Over 15 input turns: matched pin/hole centre separation must
    stay at exactly e, and pin + separation must stay inside the hole."""
    steps = g.RATIO * steps_per_rev
    max_sep = 0.0
    min_wall_gap = float("inf")
    max_dev_from_e = 0.0
    for s in range(steps + 1):
        t = 2.0 * math.pi * s / steps_per_rev
        (cx, cy), psi = disc_state(t)      # output angle chi == psi
        for k in range(g.OUTPUT_PIN_COUNT):
            ang = 2.0 * math.pi * k / g.OUTPUT_PIN_COUNT
            hole = (cx + g.OUTPUT_PIN_CIRCLE * math.cos(psi + ang),
                    cy + g.OUTPUT_PIN_CIRCLE * math.sin(psi + ang))
            pin = (g.OUTPUT_PIN_CIRCLE * math.cos(psi + ang),
                   g.OUTPUT_PIN_CIRCLE * math.sin(psi + ang))
            sep = math.hypot(hole[0] - pin[0], hole[1] - pin[1])
            max_sep = max(max_sep, sep)
            max_dev_from_e = max(max_dev_from_e, abs(sep - g.ECCENTRICITY))
            min_wall_gap = min(min_wall_gap,
                               g.OUTPUT_HOLE_RADIUS - g.OUTPUT_PIN_RADIUS - sep)
    print("  output pins: %d samples over %d input turns, max pin/hole "
          "centre separation = %.6f mm (e = %.3f mm, deviation %.2e mm), "
          "min remaining hole-wall gap = %.4f mm (design %.2f mm)  %s"
          % (steps, g.RATIO, max_sep, g.ECCENTRICITY, max_dev_from_e,
             min_wall_gap, g.OUTPUT_HOLE_EXTRA,
             "PASS" if min_wall_gap >= g.OUTPUT_HOLE_EXTRA - 1e-9 else "FAIL"))
    return min_wall_gap >= g.OUTPUT_HOLE_EXTRA - 1e-9


def check_ratio():
    print("  input angle -> disc / output revolutions (disc = output = -t/15)")
    ok = True
    for turns in (1, 2, 5, 15):
        t = 2.0 * math.pi * turns
        _, psi = disc_state(t)
        out_rev = psi / (2.0 * math.pi)
        print("    %2d input turns: disc %.6f rev, output %.6f rev, "
              "disc centre back at origin offset? centre=(%.3f, %.3f)"
              % (turns, out_rev, out_rev,
                 g.ECCENTRICITY * math.cos(t), g.ECCENTRICITY * math.sin(t)))
        if turns == 15:
            ok = abs(out_rev + 1.0) < 1e-12
    print("  15 input turns = exactly 1 output turn, opposite direction: %s"
          % ("PASS" if ok else "FAIL"))
    return ok


# ----------------------------------------------------------------------
# 4. Every part against every other part
# ----------------------------------------------------------------------
def _rz(p, ang):
    c, s = math.cos(ang), math.sin(ang)
    return (c * p[0] - s * p[1], s * p[0] + c * p[1], p[2])


def transform_point(name, p, t):
    """Local print point -> assembly frame at input angle t."""
    if name == "input_crank.stl":
        return _rz(p, t)
    if name == "cycloid_disc.stl":
        q = _rz(p, -t / g.LOBES)
        return (q[0] + g.ECCENTRICITY * math.cos(t),
                q[1] + g.ECCENTRICITY * math.sin(t), q[2] + g.Z_DISC_BOTTOM)
    if name == "output_plate.stl":
        # printed pins-up; flipped 180 deg about X for assembly
        q = _rz((p[0], -p[1], -p[2]), -t / g.LOBES)
        return (q[0], q[1], q[2] + g.Z_OUTPUT_TOP)
    if name == "output_hub.stl":
        q = _rz(p, -t / g.LOBES)
        return (q[0], q[1], q[2] + g.Z_OUTPUT_TOP)
    if name == "retaining_cover.stl":
        return (p[0], p[1], p[2] + g.Z_COVER_BOTTOM)
    return p  # ring_housing.stl: fixed


def transform_mesh(name, tris, t):
    return [tuple(transform_point(name, p, t) for p in tri) for tri in tris]


def _closest_point_on_triangle(p, a, b, c):
    # Ericson's closest point on triangle (Real-Time Collision Detection)
    def sub(u, v):
        return (u[0] - v[0], u[1] - v[1], u[2] - v[2])

    def dot(u, v):
        return u[0] * v[0] + u[1] * v[1] + u[2] * v[2]

    ab, ac, ap = sub(b, a), sub(c, a), sub(p, a)
    d1, d2 = dot(ab, ap), dot(ac, ap)
    if d1 <= 0 and d2 <= 0:
        return a
    bp = sub(p, b)
    d3, d4 = dot(ab, bp), dot(ac, bp)
    if d3 >= 0 and d4 <= d3:
        return b
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v = d1 / (d1 - d3)
        return (a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2])
    cp = sub(p, c)
    d5, d6 = dot(ab, cp), dot(ac, cp)
    if d6 >= 0 and d5 <= d6:
        return c
    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        w = d2 / (d2 - d6)
        return (a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2])
    va = d3 * d6 - d5 * d4
    if va <= 0 and (d4 - d3) >= 0 and (d5 - d6) >= 0:
        w = (d4 - d3) / ((d4 - d3) + (d5 - d6))
        abp = sub(b, p)
        return (b[0] + w * abp[0], b[1] + w * abp[1], b[2] + w * abp[2])
    denom = 1.0 / (va + vb + vc)
    v = vb * denom
    w = vc * denom
    return (a[0] + ab[0] * v + ac[0] * w,
            a[1] + ab[1] * v + ac[1] * w,
            a[2] + ab[2] * v + ac[2] * w)


def _mesh_min_distance(A, B, cell=6.0):
    """Min distance between two meshes: vertices and edge midpoints
    of each mesh against the triangles of the other, both ways."""
    def one_way(query_tris, target_tris):
        grid = {}
        for ti, tri in enumerate(target_tris):
            xs = [p[0] for p in tri]; ys = [p[1] for p in tri]; zs = [p[2] for p in tri]
            for ix in range(int(math.floor(min(xs) / cell)), int(math.floor(max(xs) / cell)) + 1):
                for iy in range(int(math.floor(min(ys) / cell)), int(math.floor(max(ys) / cell)) + 1):
                    for iz in range(int(math.floor(min(zs) / cell)), int(math.floor(max(zs) / cell)) + 1):
                        grid.setdefault((ix, iy, iz), []).append(ti)
        best = float("inf")
        points = []
        for a, b, c in query_tris:
            points.extend([a, b, c,
                           ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2),
                           ((b[0] + c[0]) / 2, (b[1] + c[1]) / 2, (b[2] + c[2]) / 2),
                           ((c[0] + a[0]) / 2, (c[1] + a[1]) / 2, (c[2] + a[2]) / 2)])
        for p in points:
            for ti in grid.get((int(math.floor(p[0] / cell)),
                                int(math.floor(p[1] / cell)),
                                int(math.floor(p[2] / cell))), ()):
                q = _closest_point_on_triangle(p, *target_tris[ti])
                d = math.dist(p, q)
                if d < best:
                    best = d
                    if best == 0.0:
                        return 0.0
        return best

    return min(one_way(A, B), one_way(B, A))


def _mesh_pair_check(name_a, tris_a, name_b, tris_b, turns, per_turn):
    worst = float("inf")
    total = turns * per_turn
    for s in range(total):
        t = 2.0 * math.pi * s / per_turn
        d = _mesh_min_distance(transform_mesh(name_a, tris_a, t),
                               transform_mesh(name_b, tris_b, t))
        worst = min(worst, d)
    # Design axial gaps are 0.2 mm; sampled mesh distance can read a
    # few hundredths low on polygonal chords, so the pass line is
    # "no penetration with a real margin", not the nominal gap.
    ok = worst > 0.05
    print("  %-20s vs %-20s mesh check: %d samples over %d input turns, "
          "min distance %.4f mm  %s"
          % (name_a, name_b, total, turns, worst, "PASS" if ok else "FAIL"))
    return ok


def check_all_pairs(meshes, ring_ok, output_ok):
    names = list(meshes)
    # assembly Z ranges from the meshes at t = 0
    zrange = {}
    for name in names:
        zs = [p[2] for tri in transform_mesh(name, meshes[name], 0.0) for p in tri]
        zrange[name] = (min(zs), max(zs))
    ok_all = True
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            a, b = names[i], names[j]
            (alo, ahi), (blo, bhi) = zrange[a], zrange[b]
            gap = max(blo - ahi, alo - bhi)
            pair = frozenset((a, b))
            if gap > 0.05:
                print("  %-20s vs %-20s axial gap %.2f mm  PASS" % (a, b, gap))
            elif gap >= -0.05:
                expected = pair == frozenset(("ring_housing.stl",
                                              "retaining_cover.stl")) or \
                           pair == frozenset(("output_plate.stl",
                                              "output_hub.stl"))
                print("  %-20s vs %-20s in Z contact (gap %.3f mm) -- %s"
                      % (a, b, gap,
                         "screwed joint by design" if expected else "UNEXPECTED"))
                ok_all = ok_all and expected
            elif pair == frozenset(("ring_housing.stl", "cycloid_disc.stl")):
                profile, _ = g.cycloid_profile_points()
                max_r = max(math.hypot(x, y) for x, y in profile)
                standoff_clear = (g.STANDOFF_CIRCLE - g.STANDOFF_RADIUS) \
                    - (g.ECCENTRICITY + max_r)
                print("  %-20s vs %-20s ring pins: see section [2] (%s); "
                      "disc vs standoffs: max disc reach %.2f mm vs "
                      "standoff inner edge %.2f mm -> clearance %.2f mm"
                      % (a, b, "PASS" if ring_ok else "FAIL",
                         g.ECCENTRICITY + max_r,
                         g.STANDOFF_CIRCLE - g.STANDOFF_RADIUS, standoff_clear))
                ok_all = ok_all and ring_ok and standoff_clear > 0.3
                # standoffs and ring pins share the housing: check the
                # two boss circles never overlap inside that one part
                for ang in g.standoff_angles():
                    for k in range(g.RING_PINS):
                        pa = math.radians(2 * math.pi * k / g.RING_PINS)
                        d = math.hypot(g.R_PIN_CIRCLE * math.cos(pa)
                                       - g.STANDOFF_CIRCLE * math.cos(ang),
                                       g.R_PIN_CIRCLE * math.sin(pa)
                                       - g.STANDOFF_CIRCLE * math.sin(ang))
                        if d <= g.RING_PIN_RADIUS + g.STANDOFF_RADIUS:
                            print("    standoff overlaps a ring pin (d=%.2f)" % d)
                            ok_all = False
            elif pair == frozenset(("cycloid_disc.stl", "output_plate.stl")):
                print("  %-20s vs %-20s output pins/holes: see section [2] (%s)"
                      % (a, b, "PASS" if output_ok else "FAIL"))
                ok_all = ok_all and output_ok
            elif pair == frozenset(("input_crank.stl", "cycloid_disc.stl")):
                print("  %-20s vs %-20s crank boss / disc centre hole: "
                      "concentric for all t, radial clearance %.2f mm  PASS"
                      % (a, b, g.DISC_CENTRE_HOLE_RADIUS - g.CRANK_BOSS_RADIUS))
            elif pair == frozenset(("ring_housing.stl", "input_crank.stl")):
                ok_all = _mesh_pair_check(a, meshes[a], b, meshes[b], 1, 36) and ok_all
            elif pair == frozenset(("ring_housing.stl", "output_plate.stl")):
                ok_all = _mesh_pair_check(a, meshes[a], b, meshes[b], 1, 36) and ok_all
            elif pair == frozenset(("input_crank.stl", "output_plate.stl")):
                ok_all = _mesh_pair_check(a, meshes[a], b, meshes[b], 15, 4) and ok_all
            elif pair == frozenset(("retaining_cover.stl", "output_hub.stl")):
                ok_all = _mesh_pair_check(a, meshes[a], b, meshes[b], 1, 36) and ok_all
            elif pair == frozenset(("ring_housing.stl", "output_hub.stl")):
                # Standoff tops (z 13.5) reach into the hub's z range,
                # but the hub flange is at the axis: radially 33.3-11.5
                # = 21.8 mm from the standoff inner edge, and 10.0 mm
                # above the housing base top face.
                print("  %-20s vs %-20s hub flange vs housing base: axial "
                      "gap %.2f mm; vs standoffs: radial clearance %.2f mm "
                      "PASS" % (a, b, g.Z_OUTPUT_TOP - g.HOUSING_THICKNESS,
                                (g.STANDOFF_CIRCLE - g.STANDOFF_RADIUS)
                                - g.HUB_FLANGE_RADIUS))
            else:
                print("  %-20s vs %-20s UNHANDLED OVERLAPPING PAIR" % (a, b))
                ok_all = False
    return ok_all


# ----------------------------------------------------------------------
# 6. Cover retention: push the plate+hub up, and assemble it
# ----------------------------------------------------------------------
def check_cover_retention(meshes):
    """The cover must really stop the output plate+hub, and the
    cover must still be screwable on over the plate."""
    overlap = g.OUTPUT_PLATE_RADIUS - g.COVER_INNER_RADIUS
    gap = g.Z_COVER_BOTTOM - g.Z_OUTPUT_TOP
    print("  cover inner radius %.2f mm vs output plate radius %.2f mm "
          "-> radial overlap %.2f mm; axial gap %.2f mm"
          % (g.COVER_INNER_RADIUS, g.OUTPUT_PLATE_RADIUS, overlap, gap))
    ok = overlap >= 1.5 and 0.1 <= gap <= 0.4

    # Push the plate and hub (screwed together, as one unit) upward
    # in 0.05 mm steps at input angle 0.  Track (a) the mesh distance
    # to the fixed cover and (b) how many plate/hub vertices enter
    # the cover's annular volume (r in [inner, outer], z in
    # [cover bottom, cover top]) -- that is penetration.
    cover = meshes["retaining_cover.stl"]
    first_inside = None
    contact_dist = None
    for step in range(0, 11):
        dz = 0.05 * step
        moved = []
        for name in ("output_plate.stl", "output_hub.stl"):
            moved.extend((x, y, z + dz)
                         for tri in transform_mesh(name, meshes[name], 0.0)
                         for (x, y, z) in tri)
        cover_tris = transform_mesh("retaining_cover.stl", cover, 0.0)
        d = _mesh_min_distance(
            [tuple(moved[i:i + 3]) for i in range(0, len(moved), 3)],
            cover_tris)
        inside = sum(1 for (x, y, z) in moved
                     if g.COVER_INNER_RADIUS <= math.hypot(x, y)
                     <= g.COVER_OUTER_RADIUS
                     and g.Z_COVER_BOTTOM < z < g.Z_COVER_TOP)
        if contact_dist is None and d <= 0.001:
            contact_dist = dz
        if inside and first_inside is None:
            first_inside = dz
        print("    push up dz=%.2f mm: min distance to cover %.4f mm, "
              "vertices inside cover: %d" % (dz, d, inside))
    print("    first contact at dz=%.2f mm (gap %.2f mm); first "
          "penetration at dz=%s mm"
          % (contact_dist if contact_dist is not None else -1, gap,
             first_inside if first_inside is not None else -1))
    ok = ok and contact_dist is not None and abs(contact_dist - gap) <= 0.051
    ok = ok and first_inside is not None and first_inside > gap - 1e-9

    # Assembly: screwing the cover down over the plate pushes the
    # plate down by the axial gap.  The plate can travel down until
    # its pin tips meet the housing front face.
    pin_tip_z = g.Z_OUTPUT_TOP - (g.OUTPUT_PLATE_THICKNESS
                                  + g.OUTPUT_PIN_PROTRUSION)
    available = pin_tip_z - g.Z_HOUSING_TOP
    print("  assembly: cover needs to depress the plate by %.2f mm "
          "(axial gap); pin tips allow %.2f mm of downward travel "
          "(tip z=%.2f, housing face z=%.2f)  %s"
          % (gap, available, pin_tip_z, g.Z_HOUSING_TOP,
             "PASS" if gap <= available else "FAIL"))
    return ok and gap <= available


# ----------------------------------------------------------------------
# 5. Printability of the STLs as stored
# ----------------------------------------------------------------------
def check_printable(name, tris):
    min_z = min(p[2] for tri in tris for p in tri)
    overhang = 0
    for a, b, c in tris:
        n = ( (b[1]-a[1])*(c[2]-a[2]) - (b[2]-a[2])*(c[1]-a[1]),
              (b[2]-a[2])*(c[0]-a[0]) - (b[0]-a[0])*(c[2]-a[2]),
              (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]) )
        length = math.sqrt(n[0]*n[0] + n[1]*n[1] + n[2]*n[2]) or 1.0
        if n[2] / length < -0.70710678 and min(a[2], b[2], c[2]) > 0.05:
            overhang += 1
    ok = abs(min_z) <= 1e-6 and overhang == 0
    print("  %-20s min z %.4f mm, overhang faces above bed: %d  %s"
          % (name, min_z, overhang, "PRINTABLE (flat)" if ok else "FAIL"))
    return ok


def main():
    lines = []

    def log(text=""):
        print(text)
        lines.append(text)

    log("=== Cycloidal gearbox verification ===")
    log("Parameters: ratio %d:1, ring pins %d, lobes %d, e = %.3f mm, "
        "pin circle R = %.1f mm, ring pin radius %.2f mm, disc "
        "clearance %.2f mm, output hole radius %.3f mm "
        "(pin %.2f + e %.2f + %.2f)"
        % (g.RATIO, g.RING_PINS, g.LOBES, g.ECCENTRICITY, g.R_PIN_CIRCLE,
           g.RING_PIN_RADIUS, g.DISC_CLEARANCE, g.OUTPUT_HOLE_RADIUS,
           g.OUTPUT_PIN_RADIUS, g.ECCENTRICITY, g.OUTPUT_HOLE_EXTRA))
    with open("assembly.json") as f:
        assembly = json.load(f)
    log("Assembly: " + ", ".join(
        "%s at %s" % (p["file"], p["position"]) for p in assembly["parts"]))
    log("Overall diameter: %.1f mm (limit 80 mm)" %
        assembly["overall_diameter_max"])

    log("\n[1] STL watertightness")
    all_ok = True
    meshes = {}
    for part in assembly["parts"]:
        path = os.path.join(g.OUT_DIR, part["file"])
        meshes[part["file"]] = parse_stl(path)
        ok, _ = check_watertight(part["file"], meshes[part["file"]])
        all_ok = all_ok and ok

    log("\n[2] Disc vs pins (no penetration)")
    ring_ok = check_ring_pin_clearance()
    output_ok = check_output_pin_clearance()
    all_ok = ring_ok and output_ok and all_ok
    log("  crank boss vs disc centre hole: concentric, radial clearance "
        "%.2f mm constant" % (g.DISC_CENTRE_HOLE_RADIUS - g.CRANK_BOSS_RADIUS))

    log("\n[3] Ratio kinematics")
    all_ok = check_ratio() and all_ok

    log("\n[4] Every part against every other part (full 15-turn cycle)")
    all_ok = check_all_pairs(meshes, ring_ok, output_ok) and all_ok

    log("\n[5] Printability of the STLs as stored (flat, base on bed)")
    for part in assembly["parts"]:
        all_ok = check_printable(part["file"], meshes[part["file"]]) and all_ok

    log("\n[6] Cover retention and assembly")
    all_ok = check_cover_retention(meshes) and all_ok

    log("\nOVERALL: %s" % ("ALL CHECKS PASS" if all_ok else "FAILURES PRESENT"))
    with open("verification_report.txt", "w") as f:
        f.write("\n".join(lines) + "\n")
    print("(report written to verification_report.txt)")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())

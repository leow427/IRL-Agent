#!/usr/bin/env python3
"""
Robot-head blinking-eyes board for a beginner soldering workshop.

Run with KiCad's own Python (which has the pcbnew module):

    tools/kicad-python make_board.py

Writes robot.kicad_pcb in the current directory.

Circuit
-------
NE555 astable.  Pin 3 drives LED1 through R4 to GND, and LED2
through R5 from VCC to pin 3, so the two 5 mm LEDs alternate:
one eye on while the other is off.

LED polarity (checked in LED_THT:LED_D5.0mm): the flat chord in the
footprint silk is on pad 1, and the flat side of a real LED is the
cathode (short leg).  So pad 1 = cathode, pad 2 = anode.  The LEDs
are rotated so pad 1 (cathode, flat side) is up and pad 2 (anode)
is down, and the series resistors sit below the eyes.

Pin 5 (control voltage) is bypassed to GND with a 0.01 uF capacitor
(C2), as the NE555 datasheet recommends.  A resistor to GND would
load the internal divider, drag pin 5 away from VCC/2 and shift the
trigger/threshold voltages, changing the blink rate.  A capacitor
blocks DC, so the calculated frequency above is unaffected.

Timing (RA = R1, RB = R2, C = C1):
    f     = 1.44 / ((RA + 2*RB) * C)
    T_on  = 0.693 * (RA + RB) * C      (pin 3 high, LED1 on)
    T_off = 0.693 * RB * C             (pin 3 low,  LED2 on)

    RA = 10 kOhm, RB = 68 kOhm, C = 10 uF
    f     = 1.44 / (146 kOhm * 10 uF) = 0.986 Hz   (~1 Hz, period 1.014 s)
    T_on  = 0.540 s, T_off = 0.471 s

LED current at 9 V: (9 - 2.0) / 470 ~= 15 mA, safe for the 555 output
and for a standard 5 mm LED.  Pin 4 (reset) is tied to VCC.  Power
comes from a 9 V battery on two big wire pads (J1), + on pad 1,
- on pad 2.

Layout notes
------------
* Board outline is a robot head: rounded main body, ears on both
  sides, an antenna stalk with a ball on top, and a silkscreen
  nose and smile.  Bounding box 64 x 49.5 mm.
* Eyes (LED1, LED2) are at the top, cathodes (flat side) up,
  anodes down, with their series resistors directly below them.
* U1 (DIP-8) is in the middle, pin 1 at the top left (notch).
* All parts are through-hole, on 2.54 mm / 10.16 mm pitches.
  Tracks are 0.6 mm, vias are 1.0 mm / 0.5 mm drill.
* Part values are printed directly beside / under each part, and
  polarity (+ / - for the LEDs, C1 and the battery, pin 1 for the
  chip) is printed on F.SilkS, so no instructions are needed.
* Two M3 mounting holes, one centred in each ear, symmetric
  about the board centre line.
"""

import math
import os
import sys

import wx

app = wx.App()
import pcbnew  # noqa: E402

pcbnew.LoadPlugins()

HERE = os.path.dirname(os.path.abspath(__file__))
FOOTPRINT_DIR = os.path.join(HERE, "tools", "footprints")
OUTPUT = os.path.join(HERE, "robot.kicad_pcb")

TRACK_WIDTH = 0.6   # mm, generous for beginners / hand routing
VIA_DIA = 1.0       # mm
VIA_DRILL = 0.5     # mm
CLEARANCE = 0.3     # mm

# 555 timing values (see module docstring)
RA, RB, C1_UF = 10_000.0, 68_000.0, 10.0
FREQUENCY = 1.44 / ((RA + 2 * RB) * C1_UF * 1e-6)
T_ON = 0.693 * (RA + RB) * C1_UF * 1e-6
T_OFF = 0.693 * RB * C1_UF * 1e-6


def mm(value):
    return pcbnew.FromMM(float(value))


def vec(x, y):
    return pcbnew.VECTOR2I(int(round(x * 1e6)), int(round(y * 1e6)))


def add_track(board, net, layer, start, end):
    track = pcbnew.PCB_TRACK(board)
    track.SetStart(vec(*start))
    track.SetEnd(vec(*end))
    track.SetWidth(mm(TRACK_WIDTH))
    track.SetLayer(layer)
    track.SetNet(net)
    board.Add(track)
    return track


def add_via(board, net, position):
    via = pcbnew.PCB_VIA(board)
    via.SetPosition(vec(*position))
    via.SetWidth(mm(VIA_DIA))
    via.SetDrill(mm(VIA_DRILL))
    via.SetViaType(pcbnew.VIATYPE_THROUGH)
    via.SetNet(net)
    board.Add(via)
    return via


def add_silk_text(board, text, position, size=1.27, thickness=0.15):
    item = pcbnew.PCB_TEXT(board)
    item.SetText(text)
    item.SetPosition(vec(*position))
    item.SetLayer(pcbnew.F_SilkS)
    item.SetTextSize(vec(size, size))
    item.SetTextThickness(mm(thickness))
    item.SetHorizJustify(pcbnew.GR_TEXT_H_ALIGN_CENTER)
    item.SetVertJustify(pcbnew.GR_TEXT_V_ALIGN_CENTER)
    item.SetTextAngleDegrees(0)
    board.Add(item)
    return item


def add_silk_segment(board, start, end, width=0.25):
    shape = pcbnew.PCB_SHAPE(board)
    shape.SetShape(pcbnew.SHAPE_T_SEGMENT)
    shape.SetStart(vec(*start))
    shape.SetEnd(vec(*end))
    shape.SetWidth(mm(width))
    shape.SetLayer(pcbnew.F_SilkS)
    board.Add(shape)
    return shape


def add_silk_circle(board, centre, radius, width=0.15, filled=True):
    shape = pcbnew.PCB_SHAPE(board)
    shape.SetShape(pcbnew.SHAPE_T_CIRCLE)
    shape.SetCenter(vec(*centre))
    shape.SetEnd(vec(centre[0] + radius, centre[1]))
    shape.SetWidth(mm(width))
    shape.SetLayer(pcbnew.F_SilkS)
    if filled:
        shape.SetFilled(True)
    board.Add(shape)
    return shape


def move_reference(footprint, position):
    """Move a footprint's Reference field to an absolute board position."""
    field = footprint.GetField("Reference")
    field.SetPosition(vec(*position))
    return field


def add_footprint(board, nets, library, name, reference, value,
                  position, rotation, pad_nets):
    path = os.path.join(FOOTPRINT_DIR, library + ".pretty")
    footprint = pcbnew.FootprintLoad(path, name)
    if footprint is None:
        raise RuntimeError("could not load footprint %s:%s" % (library, name))
    footprint.SetReference(reference)
    footprint.SetValue(value)
    footprint.SetPosition(vec(*position))
    footprint.SetOrientationDegrees(rotation)
    board.Add(footprint)
    for pad in footprint.Pads():
        if pad.GetNumber() in pad_nets:
            pad.SetNet(nets[pad_nets[pad.GetNumber()]])
        else:
            # Mounting holes have no numbered pads; guard anyway.
            pass
    return footprint


def arc_points(cx, cy, radius, start_deg, end_deg, steps):
    """Points along an arc (KiCad Y grows downwards, so 90 deg = south)."""
    points = []
    for i in range(steps + 1):
        angle = math.radians(start_deg + (end_deg - start_deg) * i / steps)
        points.append((cx + radius * math.cos(angle),
                       cy + radius * math.sin(angle)))
    return points


def main():
    print("555 astable: RA=%dk RB=%dk C1=%guF" % (RA // 1000, RB // 1000, C1_UF))
    print("  frequency = %.3f Hz, period = %.3f s" % (FREQUENCY, 1.0 / FREQUENCY))
    print("  T_on (LED1) = %.3f s, T_off (LED2) = %.3f s" % (T_ON, T_OFF))
    assert 0.8 < FREQUENCY < 1.2, "blink rate must be about 1 Hz"

    board = pcbnew.NewBoard(OUTPUT)

    # --- design rules / netclass -------------------------------------
    design = board.GetDesignSettings()
    design.m_MinClearance = mm(CLEARANCE)
    design.m_TrackMinWidth = mm(0.3)
    design.m_MinThroughDrill = mm(0.4)
    design.m_ViasMinSize = mm(0.8)
    design.m_ViasMinAnnularWidth = mm(0.2)
    design.m_HoleClearance = mm(0.25)
    design.m_HoleToHoleMin = mm(0.5)
    design.m_CopperEdgeClearance = mm(0.3)
    design.m_SilkClearance = mm(0.15)
    design.SetCopperLayerCount(2)
    design.SetBoardThickness(mm(1.6))

    default_netclass = design.m_NetSettings.GetDefaultNetclass()
    default_netclass.SetClearance(mm(CLEARANCE))
    default_netclass.SetTrackWidth(mm(TRACK_WIDTH))
    default_netclass.SetViaDiameter(mm(VIA_DIA))
    default_netclass.SetViaDrill(mm(VIA_DRILL))
    default_netclass.SetWireWidth(mm(0.3))

    # --- nets ----------------------------------------------------------
    net_names = ["GND", "VCC", "OUT", "DISCH", "THRESH", "LED1_A", "LED2_A", "P5"]
    nets = {}
    for code, name in enumerate(net_names, start=1):
        net = pcbnew.NETINFO_ITEM(board, name, code)
        board.Add(net)
        nets[name] = net

    F_CU = pcbnew.F_Cu
    B_CU = pcbnew.B_Cu
    EDGE_CUTS = board.GetLayerID("Edge.Cuts")

    # --- footprints ----------------------------------------------------
    # U1: NE555, DIP-8, 300 mil.  Pin 1 top-left, notch on top.
    add_footprint(board, nets, "Package_DIP", "DIP-8_W7.62mm",
                  "U1", "NE555", (26.0, 30.0), 0,
                  {"1": "GND", "2": "THRESH", "3": "OUT", "4": "VCC",
                   "5": "P5", "6": "THRESH", "7": "DISCH", "8": "VCC"})

    # Eyes: 5 mm LEDs, rotated 270 deg so pad 1 is up and pad 2 is
    # down.  Pad 1 is the cathode (flat side of the LED, flat chord
    # in the footprint silk), pad 2 is the anode.
    add_footprint(board, nets, "LED_THT", "LED_D5.0mm",
                  "LED1", "5mm RED", (18.0, 18.73), 270,
                  {"1": "GND", "2": "LED1_A"})
    led2 = add_footprint(board, nets, "LED_THT", "LED_D5.0mm",
                         "LED2", "5mm RED", (42.0, 18.73), 270,
                         {"1": "OUT", "2": "LED2_A"})

    # Resistors: axial 1/4 W, 10.16 mm pitch.
    r1 = add_footprint(board, nets, "Resistor_THT",
                       "R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal",
                       "R1", "10k", (20.0, 44.5), 0,
                       {"1": "VCC", "2": "DISCH"})
    r2 = add_footprint(board, nets, "Resistor_THT",
                       "R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal",
                       "R2", "68k", (20.0, 48.0), 0,
                       {"1": "DISCH", "2": "THRESH"})
    # Eye resistors sit directly below the eyes, anodes down.
    r4 = add_footprint(board, nets, "Resistor_THT",
                       "R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal",
                       "R4", "470", (14.0, 26.0), 0,
                       {"1": "LED1_A", "2": "OUT"})
    r5 = add_footprint(board, nets, "Resistor_THT",
                       "R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal",
                       "R5", "470", (37.0, 26.0), 0,
                       {"1": "LED2_A", "2": "VCC"})
    # References next to (not under) each resistor body.
    move_reference(r1, (14.0, 43.0))
    move_reference(r2, (15.0, 49.0))
    move_reference(r4, (10.5, 26.0))
    move_reference(r5, (33.0, 22.5))
    move_reference(led2, (49.5, 23.5))

    # Capacitors: C1 radial electrolytic (pad 1 = +), C2 disc
    # ceramic for pin 5, C3 disc ceramic for power decoupling.
    add_footprint(board, nets, "Capacitor_THT",
                  "C_Radial_D6.3mm_H11.0mm_P2.50mm",
                  "C1", "10uF 25V", (43.25, 44.0), 0,
                  {"1": "THRESH", "2": "GND"})
    add_footprint(board, nets, "Capacitor_THT",
                  "C_Disc_D5.0mm_W2.5mm_P2.50mm",
                  "C2", "10n", (38.0, 38.0), 0,
                  {"1": "P5", "2": "GND"})
    c3 = add_footprint(board, nets, "Capacitor_THT",
                       "C_Disc_D5.0mm_W2.5mm_P2.50mm",
                       "C3", "100n", (37.0, 30.0), 0,
                       {"1": "VCC", "2": "GND"})
    move_reference(c3, (35.2, 27.5))

    # 9 V battery: two big wire pads, pad 1 = +, pad 2 = -.
    j1 = add_footprint(board, nets, "Connector_Wire",
                       "SolderWire-0.75sqmm_1x02_P7mm_D1.25mm_OD3.5mm",
                       "J1", "9V", (9.0, 46.5), 0,
                       {"1": "VCC", "2": "GND"})
    move_reference(j1, (11.5, 49.0))

    # Two M3 mounting holes, centred in the ears, symmetric
    # about the board centre line x=30.
    for ref, pos in (("MH1", (1.5, 20.0)), ("MH2", (58.5, 20.0))):
        mh = add_footprint(board, nets, "MountingHole", "MountingHole_3.2mm_M3",
                           ref, "M3", pos, 0, {})
        mh.GetField("Reference").SetVisible(False)
        mh.GetField("Value").SetVisible(False)

    # --- board outline: robot head -------------------------------------
    # Main body x 5..55, y 10..50, with r=4 corners, wide ears
    # x -2..5 and 55..62 at y 15..25, and a thin antenna stalk
    # x 29..31 topped by a ball of r=3.5 centred at (30, 4.0).
    # Traced as one closed loop, symmetric about x=30.
    outline = [(29.0, 10.0)]
    outline += arc_points(9.0, 14.0, 4.0, -90, -180, 12)     # top-left corner
    outline += [(5.0, 15.0), (-2.0, 15.0), (-2.0, 25.0), (5.0, 25.0),
                (5.0, 46.0)]
    outline += arc_points(9.0, 46.0, 4.0, 180, 90, 12)       # bottom-left
    outline += [(51.0, 50.0)]
    outline += arc_points(51.0, 46.0, 4.0, 90, 0, 12)        # bottom-right
    outline += [(55.0, 25.0), (62.0, 25.0), (62.0, 15.0),
                (55.0, 15.0), (55.0, 14.0)]
    outline += arc_points(51.0, 14.0, 4.0, 0, -90, 12)       # top-right
    outline += [(31.0, 10.0), (31.0, 4.0), (33.5, 4.0)]
    outline += arc_points(30.0, 4.0, 3.5, 0, -180, 16)       # antenna ball
    outline += [(26.5, 4.0), (29.0, 4.0), (29.0, 10.0)]
    # Drop duplicate consecutive points (compare at nm resolution:
    # arc endpoints carry float dust that would round to the same
    # nm coordinate and create a zero-length Edge.Cuts segment).
    points = []
    seen = set()
    for point in outline:
        key = (round(point[0] * 1e6), round(point[1] * 1e6))
        if points and key == seen:
            continue
        points.append(point)
        seen = key
    # Closing segment last -> first is zero-length if the outline
    # already ends on its first point; the loop below skips it.
    for start, end in zip(points, points[1:] + points[:1]):
        if start == end:
            continue
        shape = pcbnew.PCB_SHAPE(board)
        shape.SetShape(pcbnew.SHAPE_T_SEGMENT)
        shape.SetStart(vec(*start))
        shape.SetEnd(vec(*end))
        shape.SetWidth(mm(0.05))
        shape.SetLayer(EDGE_CUTS)
        board.Add(shape)

    # --- routing (all 0.6 mm) ------------------------------------------
    # VCC: west spine up, top spine east, feed for R5.  Pin 8 and pin 4
    # are fed on the back, so the front stays clear for OUT / GND.
    for start, end in [
            ((9.0, 46.5), (8.0, 46.5)),
            ((8.0, 46.5), (8.0, 11.5)),
            ((8.0, 11.5), (47.16, 11.5)),
            ((47.16, 11.5), (47.16, 26.0)),
            ((33.62, 30.0), (37.0, 30.0)),   # pin 8 -> C3 (pad 1)
            ((20.0, 37.62), (26.0, 37.62)),  # pin 4 -> R1
            ((20.0, 37.62), (20.0, 44.5))]:
        add_track(board, nets["VCC"], F_CU, start, end)
    # Pin 8 on the back: via east of pin 8, north, west to the spine.
    add_track(board, nets["VCC"], B_CU, (35.32, 30.0), (35.32, 17.0))
    add_track(board, nets["VCC"], B_CU, (35.32, 17.0), (11.0, 17.0))
    add_track(board, nets["VCC"], F_CU, (11.0, 17.0), (8.0, 17.0))
    add_via(board, nets["VCC"], (35.32, 30.0))
    add_via(board, nets["VCC"], (11.0, 17.0))
    # Pin 4 on the back: via on the pin 4 track, west to a via on
    # the west spine.
    add_track(board, nets["VCC"], B_CU, (24.3, 37.62), (8.5, 37.62))
    add_track(board, nets["VCC"], F_CU, (8.5, 37.62), (8.0, 37.62))
    add_via(board, nets["VCC"], (24.3, 37.62))
    add_via(board, nets["VCC"], (8.5, 37.62))

    # GND: west spine from LED1 cathode (pad 1, up), east spine
    # from C3 / C2 / C1, pin 1 via B.Cu.
    for start, end in [
            ((18.0, 18.73), (12.0, 18.73)),
            ((12.0, 18.73), (12.0, 46.5)),
            ((12.0, 46.5), (16.0, 46.5)),
            ((26.0, 30.0), (24.3, 30.0)),
            ((39.5, 30.0), (39.5, 32.0)),
            ((39.5, 32.0), (49.5, 32.0)),
            ((49.5, 15.5), (49.5, 28.5)),
            ((49.5, 28.5), (49.5, 32.0)),
            ((49.5, 32.0), (49.5, 44.0)),
            ((40.5, 38.0), (49.5, 38.0)),
            ((49.5, 44.0), (45.75, 44.0))]:
        add_track(board, nets["GND"], F_CU, start, end)
    add_track(board, nets["GND"], B_CU, (24.3, 30.0), (12.0, 30.0))
    add_via(board, nets["GND"], (24.3, 30.0))
    add_via(board, nets["GND"], (12.0, 30.0))
    # Bridge the west and east GND spines on the back, jogging north
    # west of the VCC back feeds, then east above the eyes.
    add_track(board, nets["GND"], B_CU, (12.0, 42.5), (7.0, 42.5))
    add_track(board, nets["GND"], B_CU, (7.0, 42.5), (7.0, 15.5))
    add_track(board, nets["GND"], B_CU, (7.0, 15.5), (49.5, 15.5))
    add_via(board, nets["GND"], (12.0, 42.5))
    add_via(board, nets["GND"], (49.5, 15.5))

    # THRESH: pin 2 -> pin 6 on the front, pin 6 -> C1 / R2 on the back.
    for start, end in [
            ((26.0, 32.54), (23.0, 32.54)),
            ((23.0, 32.54), (23.0, 28.2)),
            ((23.0, 28.2), (31.0, 28.2)),
            ((31.0, 28.2), (31.0, 35.08)),
            ((31.0, 35.08), (33.62, 35.08)),
            ((33.62, 35.08), (35.32, 35.08)),
            ((43.25, 44.0), (43.25, 42.3))]:
        add_track(board, nets["THRESH"], F_CU, start, end)
    for start, end in [
            ((35.32, 35.08), (41.5, 35.08)),
            ((41.5, 35.08), (41.5, 37.0)),
            ((41.5, 37.0), (42.5, 37.0)),
            ((42.5, 37.0), (42.5, 39.0)),
            ((42.5, 39.0), (41.5, 39.0)),
            ((41.5, 39.0), (41.5, 46.0)),
            ((41.5, 46.0), (31.86, 46.0)),
            ((31.86, 46.0), (31.86, 48.0)),
            ((41.5, 42.3), (43.25, 42.3)),
            ((30.16, 48.0), (31.86, 48.0))]:
        add_track(board, nets["THRESH"],
                  B_CU if start[0] != 30.16 else F_CU, start, end)
    add_via(board, nets["THRESH"], (35.32, 35.08))
    add_via(board, nets["THRESH"], (43.25, 42.3))
    add_via(board, nets["THRESH"], (31.86, 48.0))

    # DISCH: pin 7 -> R1 -> R2.
    for start, end in [
            ((33.62, 32.54), (36.5, 32.54)),
            ((36.5, 32.54), (36.5, 44.5)),
            ((36.5, 44.5), (30.16, 44.5)),
            ((30.16, 44.5), (30.16, 46.0)),
            ((30.16, 46.0), (20.0, 46.0)),
            ((20.0, 46.0), (20.0, 48.0))]:
        add_track(board, nets["DISCH"], F_CU, start, end)

    # OUT: pin 3 -> R4 (below LED1) and -> LED2 cathode (pad 1, up).
    for start, end in [
            ((26.0, 35.08), (20.5, 35.08)),
            ((20.5, 35.08), (20.5, 18.73)),
            ((20.5, 18.73), (42.0, 18.73)),
            ((20.5, 26.0), (24.16, 26.0))]:
        add_track(board, nets["OUT"], F_CU, start, end)

    # LED anodes (pad 2, down) from the resistors below the eyes.
    for start, end in [
            ((14.0, 26.0), (18.0, 26.0)),
            ((18.0, 26.0), (18.0, 21.27)),
            ((37.0, 26.0), (42.0, 26.0)),
            ((42.0, 26.0), (42.0, 21.27))]:
        add_track(board, nets["LED1_A" if start[0] < 30 else "LED2_A"],
                  F_CU, start, end)

    # Pin 5 -> C2 (0.01 uF) -> GND, on the back so the front stays
    # clear of the discharge track.  No resistor: a capacitor
    # blocks DC, leaving pin 5 at VCC/2 as the datasheet intends.
    add_track(board, nets["P5"], F_CU, (33.62, 37.62), (35.32, 37.62))
    add_track(board, nets["P5"], F_CU, (38.0, 36.3), (38.0, 38.0))
    add_track(board, nets["P5"], B_CU, (35.32, 36.3), (38.0, 36.3))
    add_track(board, nets["P5"], B_CU, (35.32, 36.3), (35.32, 37.62))
    add_via(board, nets["P5"], (35.32, 37.62))
    add_via(board, nets["P5"], (38.0, 36.3))

    # --- silkscreen: values and polarity, no instructions needed -------
    # Face: nose and a smile between the eyes and the chip.
    add_silk_circle(board, (30.0, 22.0), 1.2, width=0.15, filled=True)
    mouth = arc_points(30.0, 22.0, 4.0, 30, 150, 8)
    for start, end in zip(mouth, mouth[1:]):
        add_silk_segment(board, start, end, width=0.25)
    add_silk_text(board, "ROBOT HEAD", (28.0, 16.2), size=1.4,
                  thickness=0.15)
    add_silk_text(board, "1 Hz", (44.5, 36.5), size=1.4, thickness=0.15)
    add_silk_text(board, "NE555", (29.8, 41.0), size=1.4, thickness=0.15)
    add_silk_text(board, "1", (24.8, 27.4), size=1.2, thickness=0.15)
    # LED polarity: - at the cathode (pad 1, up, flat side), + at
    # the anode (pad 2, down).
    add_silk_text(board, "-", (14.5, 18.73), size=1.1, thickness=0.15)
    add_silk_text(board, "+", (14.5, 21.27), size=1.1, thickness=0.15)
    add_silk_text(board, "-", (45.5, 18.73), size=1.1, thickness=0.15)
    add_silk_text(board, "+", (45.5, 21.27), size=1.1, thickness=0.15)
    # Component values, directly beside / under each part.
    add_silk_text(board, "470", (18.58, 23.88), size=1.0, thickness=0.15)
    add_silk_text(board, "470", (42.08, 23.88), size=1.0, thickness=0.15)
    add_silk_text(board, "10k", (25.08, 42.13), size=1.27, thickness=0.15)
    add_silk_text(board, "68k", (34.0, 48.0), size=1.27, thickness=0.15)
    add_silk_text(board, "10n", (39.25, 40.5), size=1.27, thickness=0.15)
    add_silk_text(board, "100n", (39.25, 33.5), size=1.27, thickness=0.15)
    add_silk_text(board, "10uF", (51.0, 44.0), size=1.27, thickness=0.15)
    # Battery: + on pad 1 (left), - on pad 2 (right), 9 V.
    add_silk_text(board, "+", (9.5, 42.5), size=1.6, thickness=0.15)
    add_silk_text(board, "-", (17.0, 42.5), size=1.6, thickness=0.15)
    add_silk_text(board, "9V", (18.0, 40.0), size=1.6, thickness=0.15)

    board.BuildListOfNets()
    board.Save(OUTPUT)
    print("saved %s" % OUTPUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())

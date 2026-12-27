#!/usr/bin/env python3
"""Build gearbox.html: a single self-contained file (no internet,
no libraries) that renders the real STL meshes in WebGL, animates
the cycloidal kinematics, and lets you drag to orbit, pull the
parts apart with an explode slider, and change the input speed.

Run `python3 make_gearbox.py` first, then `python3 make_html.py`.
"""

import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_gearbox as g

COLORS = {
    "ring_housing.stl": "#4a7fb5",
    "input_crank.stl": "#f2b234",
    "cycloid_disc.stl": "#e85d26",
    "output_plate.stl": "#27b8a3",
    "output_hub.stl": "#3fd6c2",
    "retaining_cover.stl": "#8a97ad",
}
LABELS = {
    "ring_housing.stl": "Ring housing (fixed)",
    "input_crank.stl": "Input crank (eccentric)",
    "cycloid_disc.stl": "Cycloid disc (15 lobes)",
    "output_plate.stl": "Output plate",
    "output_hub.stl": "Output hub",
    "retaining_cover.stl": "Retaining cover",
}


def parse_stl(path):
    tris = []
    verts = []
    with open(path) as f:
        for line in f:
            parts = line.split()
            if len(parts) == 4 and parts[0] == "vertex":
                verts.append(tuple(round(float(v), 4) for v in parts[1:4]))
                if len(verts) == 3:
                    tris.append(tuple(verts))
                    verts = []
    return tris


def smooth_normals_and_edges(tris):
    """Smooth vertex normals (averaged over neighbouring faces whose
    normals differ by < 30 deg, so cylinders and the disc profile
    shade smoothly but rims stay sharp) and the *real* edges: an
    undirected mesh edge is drawn only if its two incident faces meet
    at a sharp angle (dihedral > 25 deg).  Triangulation diagonals,
    wall-quad diagonals and the facet lines of polygonal circles are
    therefore omitted; only rims and flats remain."""
    def normal_of(tri):
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = tri
        ux, uy, uz = bx - ax, by - ay, bz - az
        vx, vy, vz = cx - ax, cy - ay, cz - az
        nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        length = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
        return (nx / length, ny / length, nz / length)

    face_normals = [normal_of(tri) for tri in tris]
    incident = {}
    for ti, tri in enumerate(tris):
        for p in tri:
            incident.setdefault((round(p[0], 4), round(p[1], 4), round(p[2], 4)),
                                []).append(ti)
    normals = []
    for ti, tri in enumerate(tris):
        fn = face_normals[ti]
        for p in tri:
            sx = sy = sz = 0.0
            for tj in incident[(round(p[0], 4), round(p[1], 4), round(p[2], 4))]:
                other = face_normals[tj]
                if other[0] * fn[0] + other[1] * fn[1] + other[2] * fn[2] > 0.866025:
                    sx += other[0]; sy += other[1]; sz += other[2]
            length = math.sqrt(sx * sx + sy * sy + sz * sz) or 1.0
            normals.extend((sx / length, sy / length, sz / length))

    edge_map = {}
    for ti, tri in enumerate(tris):
        for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
            key = tuple(sorted((a, b)))
            edge_map.setdefault(key, []).append(ti)
    edges = []
    cos_min = math.cos(math.radians(25.0))
    for (a, b), tis in edge_map.items():
        if len(tis) != 2:
            edges.extend(a); edges.extend(b)
            continue
        n1, n2 = face_normals[tis[0]], face_normals[tis[1]]
        if n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] < cos_min:
            edges.extend(a); edges.extend(b)
    return normals, edges


def main():
    with open("assembly.json") as f:
        assembly = json.load(f)
    parts = []
    for entry in assembly["parts"]:
        tris = parse_stl(os.path.join(g.OUT_DIR, entry["file"]))
        positions = []
        for tri in tris:
            for p in tri:
                positions.extend(p)
        normals, edges = smooth_normals_and_edges(tris)
        parts.append({
            "name": entry["file"],
            "label": LABELS.get(entry["file"], entry["file"]),
            "color": COLORS.get(entry["file"], "#aaaaaa"),
            "position": entry["position"],
            "rotation_deg": entry.get("rotation_deg", [0.0, 0.0, 0.0]),
            "positions": positions,
            "normals": normals,
            "edges": edges,
            "triangles": len(tris),
        })

    # Marker dots (viewer only, ride on the parts to make rotation visible)
    profile, _ = g.cycloid_profile_points()
    disc_marker = min(profile, key=lambda p: abs(math.atan2(p[1], p[0])))
    markers = {
        "ring_housing.stl": [g.R_PIN_CIRCLE, 0.0, g.Z_DISC_TOP],
        "input_crank.stl": [g.ECCENTRICITY, 0.0,
                            g.CRANK_FLANGE_THICKNESS + g.CRANK_BOSS_HEIGHT],
        "cycloid_disc.stl": [disc_marker[0], disc_marker[1], g.DISC_THICKNESS],
        "output_plate.stl": [g.OUTPUT_PIN_CIRCLE, 0.0,
                             g.OUTPUT_PLATE_THICKNESS + g.OUTPUT_PIN_HEIGHT],
        "output_hub.stl": [0.0, 0.0,
                           g.HUB_FLANGE_THICKNESS + g.HUB_SHAFT_LENGTH],
        "retaining_cover.stl": [g.STANDOFF_CIRCLE, 0.0, g.COVER_THICKNESS],
    }
    for part in parts:
        part["marker"] = markers.get(part["name"])

    params = {
        "ratio": g.RATIO,
        "ringPins": g.RING_PINS,
        "lobes": g.LOBES,
        "eccentricity": g.ECCENTRICITY,
        "pinCircle": g.R_PIN_CIRCLE,
        "outputPins": g.OUTPUT_PIN_COUNT,
    }
    html = HTML_TEMPLATE.replace("__PARTS_JSON__", json.dumps(parts))
    html = html.replace("__PARAMS_JSON__", json.dumps(params))
    with open("gearbox.html", "w") as f:
        f.write(html)
    total = sum(p["triangles"] for p in parts)
    print("wrote gearbox.html  (%.1f KB, %d triangles embedded from parts/*.stl)"
          % (len(html) / 1024.0, total))


HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>15:1 Cycloidal Gearbox — Interactive 3D</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: #0b1020; color: #eef2ff;
               font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  header { display: flex; align-items: baseline; gap: 16px; padding: 14px 22px 10px;
           border-bottom: 1px solid #26314d; background: linear-gradient(180deg,#141e38,#0d1428); }
  header h1 { margin: 0; font-size: 30px; letter-spacing: .5px; }
  header .sub { font-size: 17px; color: #aebcdc; }
  .badge { margin-left: auto; font-size: 22px; font-weight: 700; color: #0b1020;
           background: #ffc94d; border-radius: 10px; padding: 6px 14px; white-space: nowrap; }
  main { display: flex; height: calc(100% - 68px); }
  #stage { flex: 1; position: relative; min-width: 0; }
  canvas { display: block; width: 100%; height: 100%; cursor: grab; touch-action: none; }
  canvas:active { cursor: grabbing; }
  #hint { position: absolute; left: 16px; bottom: 14px; font-size: 16px; color: #c9d4ee;
          background: rgba(8,12,26,.72); padding: 8px 12px; border-radius: 8px;
          border: 1px solid #2a3757; pointer-events: none; }
  aside { width: 360px; flex: none; overflow-y: auto; padding: 18px 20px 24px;
          border-left: 1px solid #26314d; background: #101830; }
  aside h2 { margin: 18px 0 10px; font-size: 19px; color: #ffd27a; }
  aside h2:first-child { margin-top: 0; }
  .row { display: flex; gap: 10px; margin-bottom: 12px; }
  button { flex: 1; font-size: 18px; font-weight: 650; padding: 11px 8px; border: 0;
           border-radius: 9px; cursor: pointer; background: #ffc94d; color: #14100a; }
  button.secondary { background: #243252; color: #eef2ff; }
  label.slider { display: block; font-size: 17px; margin: 14px 0 6px; }
  label.slider b { color: #ffd27a; float: right; }
  input[type=range] { width: 100%; height: 34px; accent-color: #ffc94d; cursor: pointer; }
  .checks { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 12px; margin-top: 10px; }
  .checks label { font-size: 16px; display: flex; gap: 8px; align-items: center; cursor: pointer; }
  .checks input { width: 20px; height: 20px; accent-color: #ffc94d; }
  .swatch { width: 16px; height: 16px; border-radius: 4px; display: inline-block; flex: none; }
  .readouts { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .readout { background: #0a1122; border: 1px solid #26314d; border-radius: 9px; padding: 10px 12px; }
  .readout .k { font-size: 14px; color: #9fb0d4; text-transform: uppercase; letter-spacing: .6px; }
  .readout .v { font-size: 24px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .readout .v small { font-size: 14px; color: #9fb0d4; font-weight: 500; }
  ul { margin: 8px 0; padding-left: 22px; font-size: 16px; line-height: 1.5; color: #d7e0f5; }
  .note { font-size: 15px; color: #9fb0d4; line-height: 1.5; }
  #fallback { position: absolute; inset: 0; display: none; place-items: center; font-size: 22px; text-align: center; padding: 30px; }
  @media (max-width: 900px) { main { flex-direction: column; } aside { width: 100%; border-left: 0; } }
</style>
</head>
<body>
<header>
  <h1>15:1 Cycloidal Gearbox</h1>
  <span class="sub">NEMA 17 input &middot; 16 ring pins &middot; 15 lobes &middot; e = 1.2 mm</span>
  <span class="badge">15 : 1</span>
</header>
<main>
  <div id="stage">
    <canvas id="gl"></canvas>
    <div id="hint">Drag to orbit &nbsp;&middot;&nbsp; Scroll / pinch to zoom &nbsp;&middot;&nbsp; White dots ride on each part</div>
    <div id="fallback">WebGL is not available in this browser,<br>so the 3D gearbox cannot be shown.</div>
  </div>
  <aside>
    <h2>Controls</h2>
    <div class="row">
      <button id="playBtn">&#10074;&#10074; Pause</button>
      <button id="stepBtn" class="secondary">+1 input turn</button>
    </div>
    <div class="row">
      <button id="resetBtn" class="secondary">Reset view</button>
    </div>
    <label class="slider">Input speed <b id="speedVal">36 RPM</b></label>
    <input type="range" id="speed" min="0" max="120" step="1" value="36">
    <label class="slider">Exploded view <b id="explodeVal">0%</b></label>
    <input type="range" id="explode" min="0" max="100" step="1" value="0">
    <div class="checks">
      <label><input type="checkbox" id="edges" checked> Real edges</label>
      <label><input type="checkbox" id="markers" checked> Marker dots</label>
      <label><input type="checkbox" id="grid" > Grid</label>
      <label><input type="checkbox" id="topxray" checked> See-through plate, hub &amp; cover</label>
      <label><input type="checkbox" id="xray" > See-through housing</label>
      <label><input type="checkbox" id="cut" > Cutaway (x &gt; 0)</label>
    </div>
    <h2>Parts</h2>
    <div class="checks" id="partChecks"></div>
    <h2>Live motion</h2>
    <div class="readouts">
      <div class="readout"><div class="k">Input angle</div><div class="v" id="roInputDeg">0&deg;</div></div>
      <div class="readout"><div class="k">Input turns</div><div class="v" id="roInputTurns">0.00</div></div>
      <div class="readout"><div class="k">Disc angle</div><div class="v" id="roDiscDeg">0&deg;</div></div>
      <div class="readout"><div class="k">Disc centre</div><div class="v" id="roCentre">(1.20, 0.00)</div></div>
      <div class="readout"><div class="k">Output angle</div><div class="v" id="roOutDeg">0&deg;</div></div>
      <div class="readout"><div class="k">Output turns</div><div class="v" id="roOutTurns">0.00</div></div>
    </div>
    <h2>How it works</h2>
    <ul>
      <li>The crank turns with the motor; its eccentric boss pushes the disc centre around a circle of radius <b>e = 1.2 mm</b>.</li>
      <li>The disc rolls inside the 16 fixed ring pins. With one lobe fewer than pins, it turns <b>backwards</b> by one lobe per input turn: <b>&minus;1/15</b>.</li>
      <li>Output pins sit in oversized disc holes (hole radius = pin radius + e + 0.2 mm), so the wobble is absorbed and the output plate turns with the disc: <b>&minus;1/15</b>.</li>
      <li>15 input turns = exactly <b>one output turn, opposite</b> to the input.</li>
      <li>The output hub is screwed (3&times; M3) to the plate; a rim cover screws (4&times; M3) to housing standoffs 0.5 mm above the plate, so it cannot fall off but turns freely.</li>
      <li>Pull the <b>Exploded view</b> slider to separate the parts along the axis. By default the plate, hub and cover are see-through, so the disc and all 16 ring pins stay solid and visible; <b>Cutaway</b> removes the x &gt; 0 half of the housing, cover and plate.</li>
    </ul>
    <p class="note">The shapes drawn are the real <code>parts/*.stl</code> meshes embedded in this file (no internet needed). Clearances: 0.15 mm to the ring pins, 0.20 mm in the output holes, 0.25 mm on the crank boss.</p>
  </aside>
</main>
<script>
"use strict";
const PARTS = __PARTS_JSON__;
const PARAMS = __PARAMS_JSON__;
const ECC = PARAMS.eccentricity, LOBES = PARAMS.lobes;

/* ---------- WebGL setup ---------- */
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl', { antialias: true });
if (!gl) document.getElementById('fallback').style.display = 'grid';
gl.getExtension('OES_element_index_uint');
const vsSrc = `
attribute vec3 aPos; attribute vec3 aNormal;
uniform mat4 uMVP; uniform mat4 uModel;
varying vec3 vNormal; varying vec3 vWorld;
void main() {
  vWorld = (uModel * vec4(aPos, 1.0)).xyz;
  vNormal = normalize(mat3(uModel) * aNormal);
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const fsSrc = `
precision mediump float;
uniform vec3 uColor; uniform vec3 uLightDir; uniform vec3 uCamPos;
uniform float uLit; uniform float uOpacity; uniform float uClip;
varying vec3 vNormal; varying vec3 vWorld;
void main() {
  if (uClip > 0.5 && vWorld.x > 0.0) discard;
  if (uLit < 0.5) { gl_FragColor = vec4(uColor, 1.0); return; }
  vec3 n = normalize(vNormal);
  vec3 l = normalize(uLightDir);
  float diff = max(dot(n, l), 0.0);
  float hemi = 0.5 + 0.5 * n.y;               // sky / ground ambience
  vec3 v = normalize(uCamPos - vWorld);
  vec3 h = normalize(l + v);
  float spec = pow(max(dot(n, h), 0.0), 60.0) * 0.45;
  vec3 col = uColor * (0.30 + 0.25 * hemi + 0.75 * diff) + spec;
  gl_FragColor = vec4(col, uOpacity);
}`;
function shader(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
const prog = gl.createProgram();
gl.attachShader(prog, shader(gl.VERTEX_SHADER, vsSrc));
gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, fsSrc));
gl.linkProgram(prog); gl.useProgram(prog);
const A = {
  pos: gl.getAttribLocation(prog, 'aPos'),
  nrm: gl.getAttribLocation(prog, 'aNormal'),
  mvp: gl.getUniformLocation(prog, 'uMVP'),
  model: gl.getUniformLocation(prog, 'uModel'),
  color: gl.getUniformLocation(prog, 'uColor'),
  light: gl.getUniformLocation(prog, 'uLightDir'),
  cam: gl.getUniformLocation(prog, 'uCamPos'),
  lit: gl.getUniformLocation(prog, 'uLit'),
  opacity: gl.getUniformLocation(prog, 'uOpacity'),
  clip: gl.getUniformLocation(prog, 'uClip'),
};
gl.uniform3f(A.light, 0.5, 0.65, 0.6);
gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

/* ---------- Mesh building (normals and real edges come from the generator) ---------- */
function buildBuffers(positions, normals, edges) {
  const pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
  const nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(normals), gl.STATIC_DRAW);
  const eb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, eb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(edges), gl.STATIC_DRAW);
  return { pb, nb, eb, count: positions.length / 3, edgeCount: edges.length / 3 };
}
const meshes = PARTS.map(p => Object.assign({}, p, buildBuffers(p.positions, p.normals, p.edges)));

/* Marker sphere */
function sphereBuffers(radius, segLat, segLon) {
  const pos = [], nrm = [];
  for (let i = 0; i <= segLat; i++) {
    const phi = Math.PI * i / segLat;
    for (let j = 0; j <= segLon; j++) {
      const th = 2 * Math.PI * j / segLon;
      const x = radius * Math.sin(phi) * Math.cos(th), y = radius * Math.sin(phi) * Math.sin(th), z = radius * Math.cos(phi);
      pos.push(x, y, z); nrm.push(x/radius, y/radius, z/radius);
    }
  }
  const idx = [];
  for (let i = 0; i < segLat; i++) for (let j = 0; j < segLon; j++) {
    const a = i*(segLon+1)+j, b = a+segLon+1;
    idx.push(a, b, a+1, b, b+1, a+1);
  }
  const pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.STATIC_DRAW);
  const nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(nrm), gl.STATIC_DRAW);
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  return { pb, nb, ib, count: idx.length };
}
const sphere = sphereBuffers(1.45, 12, 12);

/* Grid lines */
const gridPos = [];
for (let v = -80; v <= 80; v += 20) {
  gridPos.push(v, -80, -3, v, 80, -3, -80, v, -3, 80, v, -3);
}
const gridBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridPos), gl.STATIC_DRAW);

/* ---------- Math helpers ---------- */
function matMul(a, b) { // a * b, column-major
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
    for (let k = 0; k < 4; k++) o[c*4+r] += a[k*4+r] * b[c*4+k];
  return o;
}
function modelMatrix(tx, ty, tz, angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1];
}
function rxMatrix(angle) {  // rotation about X (column-major)
  const c = Math.cos(angle), s = Math.sin(angle);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}
function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2), o = 1 / (near - far);
  return [f/aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far+near)*o, -1, 0, 0, 2*far*near*o, 0];
}
function lookAt(eye, target, up) {
  let zx = eye[0]-target[0], zy = eye[1]-target[1], zz = eye[2]-target[2];
  let zl = Math.hypot(zx, zy, zz); zx/=zl; zy/=zl; zz/=zl;
  let xx = up[1]*zz - up[2]*zy, xy = up[2]*zx - up[0]*zz, xz = up[0]*zy - up[1]*zx;
  let xl = Math.hypot(xx, xy, xz); xx/=xl; xy/=xl; xz/=xl;
  const yx = zy*xz - zz*xy, yy = zz*xx - zx*xz, yz = zx*xy - zy*xx;
  return [xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
          -(xx*eye[0]+xy*eye[1]+xz*eye[2]),
          -(yx*eye[0]+yy*eye[1]+yz*eye[2]),
          -(zx*eye[0]+zy*eye[1]+zz*eye[2]), 1];
}

/* ---------- State and UI ---------- */
let theta = 0, playing = true, last = performance.now();
// Start close, looking down at the disc: housing and disc solid,
// output plate / hub / cover see-through (see topxray default).
let camTheta = -0.7, camPhi = 0.95, camRadius = 88;
const TARGET = [0, 0, 11];
const $ = id => document.getElementById(id);
const speedInput = $('speed'), explodeInput = $('explode');
const playBtn = $('playBtn');
function setPlaying(v) {
  playing = v;
  playBtn.innerHTML = playing ? '&#10074;&#10074; Pause' : '&#9654; Play';
}
playBtn.onclick = () => setPlaying(!playing);
$('stepBtn').onclick = () => { theta += 2 * Math.PI; };
$('resetBtn').onclick = () => { camTheta = -0.7; camPhi = 0.95; camRadius = 88; };
speedInput.oninput = () => $('speedVal').textContent = speedInput.value + ' RPM';
explodeInput.oninput = () => $('explodeVal').textContent = explodeInput.value + '%';

/* Starting state from the URL hash, e.g.
   gearbox.html#view=top&pause&explode=50&speed=36&theta=3&xray=1&cut=0 */
(function applyHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const views = { iso: [-0.7, 0.95, 88], top: [0, 0.12, 95],
                  side: [0, Math.PI / 2, 100], front: [-Math.PI / 2, Math.PI / 2, 100] };
  if (views[h.get('view')]) [camTheta, camPhi, camRadius] = views[h.get('view')];
  if (h.has('speed')) { speedInput.value = h.get('speed'); speedInput.oninput(); }
  if (h.has('explode')) { explodeInput.value = h.get('explode'); explodeInput.oninput(); }
  if (h.has('theta')) theta = parseFloat(h.get('theta')) * 2 * Math.PI;
  if (h.has('pause')) setPlaying(false);
  if (h.has('xray')) $('xray').checked = h.get('xray') !== '0';
  if (h.has('topxray')) $('topxray').checked = h.get('topxray') !== '0';
  if (h.has('grid')) $('grid').checked = h.get('grid') !== '0';
  if (h.has('cut')) $('cut').checked = h.get('cut') !== '0';
  if (h.has('edges')) $('edges').checked = h.get('edges') !== '0';
})();

const partChecks = $('partChecks');
meshes.forEach((m, i) => {
  const lab = document.createElement('label');
  lab.innerHTML = '<input type="checkbox" checked> <span class="swatch" style="background:' + m.color + '"></span> ' + m.label;
  lab.querySelector('input').onchange = e => m.visible = e.target.checked;
  m.visible = true;
  partChecks.appendChild(lab);
});

let dragging = false, px = 0, py = 0;
canvas.addEventListener('pointerdown', e => { dragging = true; px = e.clientX; py = e.clientY; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => {
  if (!dragging) return;
  camTheta -= (e.clientX - px) * 0.0055;
  camPhi -= (e.clientY - py) * 0.0055;
  camPhi = Math.max(0.12, Math.min(Math.PI - 0.12, camPhi));
  px = e.clientX; py = e.clientY;
});
canvas.addEventListener('pointerup', () => dragging = false);
canvas.addEventListener('pointercancel', () => dragging = false);
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  camRadius = Math.max(45, Math.min(380, camRadius * Math.exp(e.deltaY * 0.0011)));
}, { passive: false });

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  gl.viewport(0, 0, canvas.width, canvas.height);
}
window.addEventListener('resize', resize);

function hexToRgb(hex) {
  return [parseInt(hex.slice(1,3),16)/255, parseInt(hex.slice(3,5),16)/255, parseInt(hex.slice(5,7),16)/255];
}
function drawMesh(m, model, view, proj, color, opacity, clip) {
  gl.uniformMatrix4fv(A.model, false, new Float32Array(model));
  gl.uniformMatrix4fv(A.mvp, false, new Float32Array(matMul(matMul(proj, view), model)));
  gl.uniform3f(A.color, color[0], color[1], color[2]);
  gl.uniform1f(A.lit, 1); gl.uniform1f(A.opacity, opacity);
  gl.uniform1f(A.clip, clip ? 1 : 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.enableVertexAttribArray(A.pos);
  gl.vertexAttribPointer(A.pos, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.nb); gl.enableVertexAttribArray(A.nrm);
  gl.vertexAttribPointer(A.nrm, 3, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, m.count);
}
function drawEdges(m, model, view, proj) {
  gl.uniformMatrix4fv(A.model, false, new Float32Array(model));
  gl.uniformMatrix4fv(A.mvp, false, new Float32Array(matMul(matMul(proj, view), model)));
  gl.uniform3f(A.color, 0.04, 0.05, 0.09);
  gl.uniform1f(A.lit, 0); gl.uniform1f(A.clip, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.eb); gl.enableVertexAttribArray(A.pos);
  gl.vertexAttribPointer(A.pos, 3, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.LINES, 0, m.edgeCount);
}
function drawIndexed(s, model, view, proj, color) {
  gl.uniformMatrix4fv(A.model, false, new Float32Array(model));
  gl.uniformMatrix4fv(A.mvp, false, new Float32Array(matMul(matMul(proj, view), model)));
  gl.uniform3f(A.color, color[0], color[1], color[2]);
  gl.uniform1f(A.lit, 1); gl.uniform1f(A.opacity, 1); gl.uniform1f(A.clip, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.pb); gl.enableVertexAttribArray(A.pos);
  gl.vertexAttribPointer(A.pos, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.nb); gl.enableVertexAttribArray(A.nrm);
  gl.vertexAttribPointer(A.nrm, 3, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.ib);
  gl.drawElements(gl.TRIANGLES, s.count, gl.UNSIGNED_SHORT, 0);
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.05)); last = now;
  if (playing) theta += (speedInput.value / 60) * 2 * Math.PI * dt;
  resize();
  const eye = [TARGET[0] + camRadius * Math.sin(camPhi) * Math.cos(camTheta),
               TARGET[1] + camRadius * Math.sin(camPhi) * Math.sin(camTheta),
               TARGET[2] + camRadius * Math.cos(camPhi)];
  const view = lookAt(eye, TARGET, [0, 0, 1]);
  const proj = perspective(Math.PI * 45 / 180, canvas.width / canvas.height, 1, 1000);
  gl.uniform3f(A.cam, eye[0], eye[1], eye[2]);
  gl.clearColor(0.043, 0.063, 0.133, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const ex = explodeInput.value / 100;
  const discAngle = -theta / LOBES, outAngle = -theta / LOBES;
  const cx = ECC * Math.cos(theta), cy = ECC * Math.sin(theta);
  const explodeZ = { 'ring_housing.stl': 0, 'input_crank.stl': -10,
                     'cycloid_disc.stl': 10, 'output_plate.stl': 22,
                     'output_hub.stl': 22, 'retaining_cover.stl': 34 };
  const motionAngle = { 'input_crank.stl': theta, 'cycloid_disc.stl': discAngle,
                        'output_plate.stl': outAngle, 'output_hub.stl': outAngle };
  const models = {};
  for (const m of meshes) {
    const p = m.position;
    let model = modelMatrix(m.name === 'cycloid_disc.stl' ? cx : p[0],
                            m.name === 'cycloid_disc.stl' ? cy : p[1],
                            p[2] + (explodeZ[m.name] || 0) * ex,
                            motionAngle[m.name] || 0);
    const rot = m.rotation_deg || [0, 0, 0];
    if (rot[0]) model = matMul(model, rxMatrix(rot[0] * Math.PI / 180));
    models[m.name] = model;
  }

  if ($('grid').checked) {
    const model = modelMatrix(0, 0, 0, 0);
    gl.uniformMatrix4fv(A.model, false, new Float32Array(model));
    gl.uniformMatrix4fv(A.mvp, false, new Float32Array(matMul(matMul(proj, view), model)));
    gl.uniform3f(A.color, 0.18, 0.24, 0.42); gl.uniform1f(A.lit, 0);
    gl.uniform1f(A.clip, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf); gl.enableVertexAttribArray(A.pos);
    gl.vertexAttribPointer(A.pos, 3, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.LINES, 0, gridPos.length / 3);
  }
  const isFixed = m => m.name === 'ring_housing.stl';
  const isTop = m => m.name === 'output_plate.stl' || m.name === 'output_hub.stl'
                  || m.name === 'retaining_cover.stl';
  const isTransparent = m => ($('xray').checked && isFixed(m))
                          || ($('topxray').checked && isTop(m));
  const drawPart = (m, transparent) => {
    if (!m.visible) return;
    const model = models[m.name];
    const clipped = $('cut').checked && (isFixed(m) || isTop(m));
    if (clipped) gl.disable(gl.CULL_FACE);
    drawMesh(m, model, view, proj, hexToRgb(m.color), transparent ? 0.25 : 1, clipped);
    if (clipped) gl.enable(gl.CULL_FACE);
    if ($('edges').checked && !transparent) drawEdges(m, model, view, proj);
    if ($('markers').checked && m.marker) {
      const mm = matMul(model, modelMatrix(m.marker[0], m.marker[1], m.marker[2], 0));
      drawIndexed(sphere, mm, view, proj, [1, 1, 1]);
    }
  };
  // Opaque pass (housing and disc solid by default), then
  // see-through parts on top (depth write off).
  for (const m of meshes) if (!isTransparent(m)) drawPart(m, false);
  if (meshes.some(isTransparent)) {
    gl.depthMask(false);
    for (const m of meshes) if (isTransparent(m)) drawPart(m, true);
    gl.depthMask(true);
  }

  const deg = a => ((a * 180 / Math.PI) % 360 + 360) % 360;
  $('roInputDeg').innerHTML = deg(theta).toFixed(1) + '&deg;';
  $('roInputTurns').textContent = (theta / (2 * Math.PI)).toFixed(2);
  $('roDiscDeg').innerHTML = deg(discAngle).toFixed(1) + '&deg;';
  $('roCentre').textContent = '(' + cx.toFixed(2) + ', ' + cy.toFixed(2) + ')';
  $('roOutDeg').innerHTML = deg(outAngle).toFixed(1) + '&deg;';
  $('roOutTurns').textContent = (outAngle / (2 * Math.PI)).toFixed(4);
}
requestAnimationFrame(frame);
</script>
</body>
</html>
"""
if __name__ == "__main__":
    main()

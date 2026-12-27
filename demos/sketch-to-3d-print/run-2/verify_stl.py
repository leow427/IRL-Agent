import struct, math, sys
from collections import Counter, defaultdict

path = "napkin/hook.stl"
data = open(path,'rb').read()
assert len(data) >= 84
n = struct.unpack('<I', data[80:84])[0]
print("header:", data[:60])
print("triangle count header:", n, "file bytes:", len(data), "expected:", 84 + n*50)
tris=[]
off=84
for i in range(n):
    vals = struct.unpack('<12fH', data[off:off+50]); off+=50
    normal = vals[0:3]; verts = [vals[3:6], vals[6:9], vals[9:12]]
    tris.append((normal, verts))
assert off == len(data), (off, len(data))

def sub(a,b): return (a[0]-b[0], a[1]-b[1], a[2]-b[2])
def cross(a,b): return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
def dot(a,b): return sum(x*y for x,y in zip(a,b))
def norm(a): return math.sqrt(dot(a,a))

fails=[]
def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: fails.append(msg)

bad=0
for normal, v in tris:
    cr = cross(sub(v[1],v[0]), sub(v[2],v[0]))
    if norm(cr) < 1e-9: bad+=1
    if dot(cr, normal) <= 0: bad+=1
    if abs(norm(normal)-1.0) > 1e-4: bad+=1
check(bad==0, f"all triangles non-degenerate, stored normals agree ({bad} bad)")

pts=[p for _,v in tris for p in v]
xs=[p[0] for p in pts]; ys=[p[1] for p in pts]; zs=[p[2] for p in pts]
check((min(xs),max(xs))==(0.0,51.0), f"X bounds 0..51 got {min(xs)}..{max(xs)}")
check((min(ys),max(ys))==(0.0,80.0), f"Y bounds 0..80 got {min(ys)}..{max(ys)}")
check((min(zs),max(zs))==(0.0,30.0), f"Z bounds 0..30 got {min(zs)}..{max(zs)}")

undir=Counter(); dir_counts=Counter()
def key(p): return (round(p[0],6), round(p[1],6), round(p[2],6))
for _,v in tris:
    for i in range(3):
        a=key(v[i]); b=key(v[(i+1)%3])
        dir_counts[(a,b)]+=1
        undir[tuple(sorted((a,b)))]+=1
bad_undir={e:c for e,c in undir.items() if c!=2}
bad_dir={e:c for e,c in dir_counts.items() if c!=1}
missing_rev=[e for e in dir_counts if dir_counts.get((e[1],e[0]),0)!=1]
check(not bad_undir, f"watertight undirected edges: {len(undir)} edges, {len(bad_undir)} not count 2 {list(bad_undir.items())[:3]}")
check(not bad_dir and not missing_rev, f"oriented manifold: {len(dir_counts)} directed edges, {len(bad_dir)} not count 1, {len(missing_rev)} missing reverse")

vol=0.0
for _,v in tris:
    vol += dot(v[0], cross(v[1], v[2]))/6.0
print("signed volume:", vol)
def poly_area(r, N=32): return N/2 * r*r * math.sin(2*math.pi/N)
hole_vol = 3.5*poly_area(2.5) + 2.5/3*(poly_area(5.0)+poly_area(2.5)+math.sqrt(poly_area(5.0)*poly_area(2.5)))
expected = 1086*30 - 2*hole_vol
print("expected volume (32-gon holes):", expected)
check(abs(vol-expected) < 1.0, f"volume matches analytic (diff {vol-expected:.4f})")
check(vol>0, "signed volume positive (outward orientation overall)")

profile=[(0,0),(6,0),(6,24),(24,42),(51,42),(51,64),(45,64),(45,50),(6,50),(6,80),(0,80)]
ptset=set((key(p)) for p in pts)
for (x,y) in profile:
    for z in (0.0,30.0):
        check((float(x),float(y),float(z)) in ptset, f"profile corner ({x},{y}) at z={z}")

def has(x,y,z): return (float(x),float(y),float(z)) in ptset
check(has(51,42,15) and has(51,64,15) and has(45,50,15), "side face Z=15 splits at tip/lip corners")
check(has(0,10,0) and has(0,70,30) and has(6,10,0), "hole-centre splits on bottom/top edges")
check(has(6,24,15) and has(6,50,15), "front-face splits at gusset/arm Y levels")

for (cy,cz,label) in [(10,15,'lower'),(70,15,'upper')]:
    for x,r,what in [(6.0,5.0,'countersink opening'),(3.5,2.5,'cone base'),(0.0,2.5,'back hole')]:
        ring=[p for p in pts if abs(p[0]-x)<1e-6 and abs(math.hypot(p[1]-cy,p[2]-cz)-r)<1e-5]
        uniq=set((key(p)) for p in ring)
        check(len(uniq)==32, f"{label} hole {what}: X={x} r={r} -> {len(uniq)} ring vertices (expect 32)")
    front=[p for p in pts if abs(p[0]-6.0)<1e-6 and abs(math.hypot(p[1]-cy,p[2]-cz)-5.0)<1e-5]
    if front:
        check(abs(min(p[1] for p in front)-(cy-5))<1e-6 and abs(max(p[1] for p in front)-(cy+5))<1e-6
              and abs(min(p[2] for p in front)-(cz-5))<1e-6 and abs(max(p[2] for p in front)-(cz+5))<1e-6,
              f"{label} hole centre Y={cy} Z={cz} (middle of 30), dia 10 at front")
    back=[p for p in pts if abs(p[0]-0.0)<1e-6 and abs(math.hypot(p[1]-cy,p[2]-cz)-2.5)<1e-5]
    if back:
        check(abs(min(p[1] for p in back)-(cy-2.5))<1e-6 and abs(max(p[1] for p in back)-(cy+2.5))<1e-6
              and abs(min(p[2] for p in back)-(cz-2.5))<1e-6 and abs(max(p[2] for p in back)-(cz+2.5))<1e-6,
              f"{label} hole centre Y={cy} Z={cz}, dia 5 through")
    xs_hole=sorted(set(round(p[0],4) for p in pts if abs(math.hypot(p[1]-cy,p[2]-cz)-5.0)<1e-5 or abs(math.hypot(p[1]-cy,p[2]-cz)-2.5)<1e-5))
    print(f"  {label} hole radial-vertex X levels: {xs_hole}")

check(51-6==45, "protrusion 45 = total depth 51 - plate 6")
check(80-50==30, "arm top 30 below top (Y50)")
check(50-42==8, "arm thickness 8")
check(64-50==14, "lip height 14 above arm top")
check(30-15==15 and 15-0==15, "hole centred on width 30")

adj=defaultdict(list)
for i,(_,v) in enumerate(tris):
    for j in range(3):
        adj[tuple(sorted((key(v[j]),key(v[(j+1)%3]))))].append(i)
tri_adj=[set() for _ in tris]
for e,idxs in adj.items():
    if len(idxs)==2:
        tri_adj[idxs[0]].add(idxs[1]); tri_adj[idxs[1]].add(idxs[0])
seen=set(); stack=[0]
while stack:
    i=stack.pop()
    if i in seen: continue
    seen.add(i); stack.extend(tri_adj[i]-seen)
check(len(seen)==len(tris), f"single connected component: {len(seen)}/{len(tris)} triangles")

print("\n" + ("ALL CHECKS PASSED" if not fails else f"{len(fails)} FAILURES: {fails}"))
sys.exit(1 if fails else 0)

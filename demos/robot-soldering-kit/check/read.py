import pcbnew,json,sys,math
b=pcbnew.LoadBoard(sys.argv[1]);mm=lambda v:round(v/1e6,3);o={'parts':[],'tracks':0,'vias':0}
for f in b.GetFootprints():
    o['parts'].append(dict(ref=f.GetReference(),value=f.GetValue(),fp=f.GetFPIDAsString(),x=mm(f.GetPosition().x),y=mm(f.GetPosition().y),side=f.GetLayerName(),models=len(f.Models()),pads={p.GetNumber():p.GetNetname() for p in f.Pads() if p.GetNumber()},attr=sorted({p.GetAttribute() for p in f.Pads()})))
for t in b.GetTracks(): o['vias' if t.GetClass()=='PCB_VIA' else 'tracks']+=1
p=pcbnew.SHAPE_POLY_SET();ok=b.GetBoardPolygonOutlines(p,False) if True else 0
bb=p.BBox();o['size']=[mm(bb.GetWidth()),mm(bb.GetHeight())];o['outlineFill']=round(p.Area()/max(1,bb.GetWidth()*bb.GetHeight()),3);o['minTrack']=min([mm(t.GetWidth()) for t in b.GetTracks() if t.GetClass()!='PCB_VIA'] or [0]);o['zones']=len(b.Zones())
print('@@'+json.dumps(o))

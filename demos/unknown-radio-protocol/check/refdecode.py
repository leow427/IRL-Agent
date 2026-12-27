import sys,json,os
sys.path.insert(0,'.')
from gen import crc
def dec(p):
    e=[tuple(map(int,l.split(','))) for l in open(p).read().split()[1:]];d=[(e[i+1][0]-e[i][0],e[i][1]) for i in range(len(e)-1)];out=[]
    for i in range(len(d)-98):
        if d[i][1]==1 and 600<d[i][0]<950 and 550<d[i+1][0]<900:
            b=[];
            for k in range(48):
                h=d[i+2+2*k][0]
                if not 120<h<680: break
                b.append(int(h>395))
            if len(b)==48:
                B=[sum(b[8*k+j]<<j for j in range(8)) for k in range(6)]
                if crc(B[:5])==B[5] and B[3]&15==0xA:
                    r=f"ch={((B[1]>>5)&3)+1} temp={((B[3]>>4<<8|B[2])-500)/10:.1f} hum={(B[4]>>4)*10+(B[4]&15)} batt={'low' if B[1]&128 else 'ok'}"
                    if r not in out: out.append(r)
    return out
K=json.load(open('hidden.json'));ok=0
for w in K:
    want=[f"ch={w['channel']} temp={w['temperature_c']} hum={w['humidity']} batt={w['battery']}"] if w['kind']=='good' else []
    g=dec('hidden/'+w['file']);ok+=g==want
    if g!=want: print(w['file'],w['kind'],want,g)
print('reference decoder right on',ok,'of',len(K))

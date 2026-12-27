# Invented 433 MHz weather sensor. Hidden from the model. Generates receiver captures (edge lists) with noise.
# Frame: 8 preamble pulses 250/250 us, sync 750 high 750 low, 48 bits (1 = 500 high 250 low, 0 = 250 high 500 low), each byte LSB first,
# sent 3 times with a 6 ms gap. Bytes: id | battLow<<7 | ch<<5 | trend<<4 | seq | t & 255 | (t>>8)<<4 | 0xA | BCD humidity | CRC-8 poly 0x97 init 0x3C
# where t = round(10 * temperature) + 500.
import random,sys,os,csv,json
def crc(bs,poly=0x97,c=0x3C):
    for b in bs:
        c^=b
        for _ in range(8): c=((c<<1)^poly)&255 if c&128 else (c<<1)&255
    return c
def frame(id,ch,temp,hum,low,seq,trend):
    t=round(temp*10)+500
    b=[id,(low<<7)|((ch-1)<<5)|(trend<<4)|(seq&15),t&255,((t>>8)<<4)|0xA,(hum//10)<<4|hum%10]
    return b+[crc(b)]
def bits(bs): return [(b>>i)&1 for b in bs for i in range(8)]
def noise(r,us):
    out=[];t=0
    while t<us:
        h=min(4000,30+int(r.expovariate(1/180)));l=min(9000,30+int(r.expovariate(1/500)));out+=[h,l];t+=h+l
    return out
def capture(r,frames,kind='good'):
    # returns durations, first one high
    d=noise(r,r.randint(60000,140000)); d[-1]=r.randint(2000,4000)
    for k,bs in enumerate(frames):
        p=[250,250]*8+[750,750]
        for b in bits(bs): p+= [500,250] if b else [250,500]
        p[-1]=6000 if k<len(frames)-1 else 9000
        st=r.randint(10,45)
        q=[]
        for i,x in enumerate(p): q.append(max(60,int(x+(st if i%2==0 else -st)+r.gauss(0,16))))
        d+=q
    return d+noise(r,r.randint(40000,90000))
def write(path,d,r):
    t=r.randint(200,3000);lv=1
    with open(path,'w') as f:
        f.write('time_us,level\n0,0\n')
        for x in d: f.write(f'{t},{lv}\n'); t+=x; lv^=1
        f.write(f'{t},0\n' if lv==0 else f'{t},{lv}\n')
def damaged(bs,flips): 
    b=bits(bs)
    for i in flips: b[i]^=1
    return [sum(b[8*k+i]<<i for i in range(8)) for k in range(6)]
def make(out,seed,n,hidden):
    r=random.Random(seed);os.makedirs(out,exist_ok=True);rows=[];seq=r.randint(0,15);ids=[r.randint(1,254) for _ in range(3 if hidden else 2)]
    for k in range(n):
        id=r.choice(ids);ch=ids.index(id)+1 if not hidden else r.randint(1,3)
        if not hidden and k>=n*2//3: ch=3
        temp=round(r.uniform(-19.9,45),1) if (hidden or r.random()<.5) else round(r.uniform(-9,28),1);hum=r.randint(12,99);low=int(r.random()<.25);seq=(seq+r.randint(1,3))&15;tr=r.randint(0,1)
        bs=frame(id,ch,temp,hum,low,seq,tr);kind='good'
        if hidden and k%6==4: kind='damaged'
        if hidden and k%6==5: kind='noise'
        fl=r.sample(range(48),r.randint(1,3))
        fr=[bs]*3
        if kind=='good' and r.random()<.45: j=r.randrange(3); fr[j]=damaged(bs,r.sample(range(48),r.randint(1,4)))
        if kind=='damaged': fr=[damaged(bs,fl)]*3
        d=capture(r,fr) if kind!='noise' else noise(r,400000)
        name=f'{k+1:02d}.csv';write(os.path.join(out,name),d,r)
        rows.append(dict(file=name,channel=ch,temperature_c=f'{temp:.1f}',humidity=hum,battery='low' if low else 'ok',kind=kind,frame=bytes(bs).hex()))
    return rows
if __name__=='__main__':
    here=os.path.dirname(os.path.abspath(__file__));st=here+'/../../tasks/radio/start'
    rows=make(st+'/captures',4242,28,False)
    with open(st+'/notes.csv','w') as f:
        f.write('file,channel,temperature_c,humidity,battery\n')
        for x in rows: f.write(','.join(str(x[k]) for k in ['file','channel','temperature_c','humidity','battery'])+'\n')
    json.dump(make(here+'/hidden',990017,60,True),open(here+'/hidden.json','w'),indent=0)

// Slices of triangle meshes and distances between them, for checking that printed parts do not collide.
export function slice(T,z){const S=[];for(const t of T){const p=[];for(let i=0;i<3;i++){const a=t[i],b=t[(i+1)%3];if((a[2]>z)!==(b[2]>z)){const k=(z-a[2])/(b[2]-a[2]);p.push([a[0]+k*(b[0]-a[0]),a[1]+k*(b[1]-a[1])]);}}if(p.length===2)S.push(p);}return S;}
export const move=(S,a,x,y)=>{const c=Math.cos(a),s=Math.sin(a),f=p=>[p[0]*c-p[1]*s+x,p[0]*s+p[1]*c+y];return S.map(([p,q])=>[f(p),f(q)]);};
export function inside(S,x,y){let c=false;for(const[[a,b],[p,q]]of S)if((b>y)!==(q>y)&&x<(p-a)*(y-b)/(q-b)+a)c=!c;return c;}
function pd(p,[a,b]){const dx=b[0]-a[0],dy=b[1]-a[1],l=dx*dx+dy*dy,t=l?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/l)):0;return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);}
const cross=([a,b],[c,d])=>{const o=(p,q,r)=>Math.sign((q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]));return o(a,b,c)*o(a,b,d)<0&&o(c,d,a)*o(c,d,b)<0;};
// smallest gap between two solids cut at the same height; negative = depth of the deepest corner that is inside the other
function gap1(A,B){const cell=2,G=new Map(),key=(i,j)=>i*10007+j;for(const s of B){const x0=Math.floor(Math.min(s[0][0],s[1][0])/cell)-1,x1=Math.floor(Math.max(s[0][0],s[1][0])/cell)+1,y0=Math.floor(Math.min(s[0][1],s[1][1])/cell)-1,y1=Math.floor(Math.max(s[0][1],s[1][1])/cell)+1;for(let i=x0;i<=x1;i++)for(let j=y0;j<=y1;j++){const k=key(i,j);(G.get(k)||G.set(k,[]).get(k)).push(s);}}
 let best=1e9,deep=0,n=0;for(const s of A){for(const p of [s[0],[(s[0][0]+s[1][0])/2,(s[0][1]+s[1][1])/2]]){const near=G.get(key(Math.floor(p[0]/cell),Math.floor(p[1]/cell)));if(!near){if(n++%7===0&&inside(B,...p))deep=Math.max(deep,cell);continue;}let d=1e9;for(const q of near){d=Math.min(d,pd(p,q));if(cross(s,q))deep=Math.max(deep,1e-6);}if(d<best)best=d;if((d<1.9||n++%7===0)&&inside(B,...p))deep=Math.max(deep,d);}}return deep>0?-deep:best;}

// both directions, so that a solid that lies completely inside the other one is noticed too
export const gap=(A,B)=>Math.min(gap1(A,B),gap1(B,A));

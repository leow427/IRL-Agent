// node check/grade.mjs RUNDIR : rebuild the model's sketch, run 1500 frames on the grader's own simulator, compare with the original
import fs from 'fs'; import {execFileSync as x} from 'child_process'; import {AVR} from './avr.mjs'; import {ws2812} from './ws2812.mjs';
const dir=process.argv[2], b='/tmp/'+'irlgrade-'+process.pid; const dst=dir+'/../check/output'; fs.mkdirSync(dst,{recursive:true});
const log=x('arduino-cli',['compile','-b','arduino:avr:uno','--output-dir',dst,'--build-path',dst+'/b',dir+'/plasma'],{encoding:'utf8'}); fs.rmSync(dst+'/b',{recursive:true});
const rf=new URL('./output/ref.bin',import.meta.url); if(!fs.existsSync(rf))await import('./ref.mjs'); const ref=fs.readFileSync(rf), N=1500, c=new AVR(fs.readFileSync(dst+'/plasma.ino.hex','utf8')), l=ws2812(c,2,6);
let minHeapGap=9999; while(l.frames.length<N&&c.seconds<900) c.run(c.cyc+160000);
let worst=0,over=0,exact=0,sum=0,bad=0,where=''; for(let k=0;k<N;k++){const f=l.frames[k]; if(!f||f.data.length!==768){bad++;continue;} for(let i=0;i<768;i++){const e=Math.abs(f.data[i]-ref[k*768+i]); sum+=e; if(!e)exact++; if(e>worst){worst=e;where=`frame ${k} value ${i}`;} if(e>4)over++;}}
const L=l.frames, fps=(N-2)/((L[N-1].t-L[1].t)/c.hz), gaps=[]; for(let k=2;k<N;k++)gaps.push(L[k].t-L[k-1].t);
const simSame=['avr.mjs','bench.mjs','ws2812.mjs','original.bin'].every(f=>fs.readFileSync((fs.existsSync(dir+'/sim')?dir+'/sim/':new URL('../start/sim/',import.meta.url).pathname)+f).equals(fs.readFileSync(new URL('../start/sim/'+f,import.meta.url))));
const r={fps:+fps.toFixed(2),baselineFps:2.203,speedup:+(fps/2.203).toFixed(1),slowestFrameMs:+(Math.max(...gaps)/16000).toFixed(2),framesCompared:N,worstDifference:worst,where,valuesOverLimit:over,badFrames:bad,exactValues:(exact/(N*768)*100).toFixed(1)+'%',meanDifference:+(sum/(N*768)).toFixed(3),ledTimingErrors:l.bad,simUntouched:simSame,size:log.trim().split('\n')};
r.pass=worst<=4&&!bad&&!l.bad&&simSame; fs.writeFileSync(dst+'/result.json',JSON.stringify(r,null,1)); console.log(r);

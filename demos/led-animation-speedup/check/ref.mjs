// Runs the original sketch for 1,500 frames and keeps the colors that it sends to the LEDs. grade.mjs starts this once, it takes a minute or two.
import fs from 'fs'; import {execFileSync as x} from 'child_process'; import {AVR} from './avr.mjs'; import {ws2812} from './ws2812.mjs';
const here=new URL('.',import.meta.url).pathname,out=here+'output/',n=1500; fs.mkdirSync(out,{recursive:true}); x('arduino-cli',['compile','-b','arduino:avr:uno','--output-dir',out+'original',here+'../start/plasma']);
const c=new AVR(fs.readFileSync(out+'original/plasma.ino.hex','utf8')), l=ws2812(c,2,6); while(l.frames.length<n) c.run(c.cyc+1600000);
fs.writeFileSync(out+'ref.bin',Buffer.concat(l.frames.slice(0,n).map(f=>Buffer.from(f.data))));

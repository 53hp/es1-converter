import { writeFileSync } from 'fs';
function vlq(n){const b=[n&0x7f];while(n>>=7)b.unshift((n&0x7f)|0x80);return b;}
const ev=[[0,[0xff,0x51,3,0x07,0xa1,0x20]]];
const r=()=>Math.round((Math.random()-0.5)*14); // off-grid jitter
for(let b=0;b<6;b++)for(let s=0;s<16;s++){const t=b*384+s*24;
  if(s%4===0) ev.push([t+Math.abs(r()),[0x99,36,100]],[t+20,[0x89,36,0]]);
  if(s===4||s===12) ev.push([t+Math.abs(r()),[0x99,38,120]],[t+20,[0x89,38,0]]);
  if(s%2===0) ev.push([t+Math.abs(r()),[0x99,s===14?46:42,s%4?70:115]],[t+10,[0x89,42,0]]);
}
ev.sort((a,b)=>a[0]-b[0]);let t=0;const trk=[];for(const [tk,b] of ev){trk.push(...vlq(tk-t),...b);t=tk;}
trk.push(...vlq(6*384-t),0xff,0x2f,0);const L=trk.length;
writeFileSync(process.argv[2], new Uint8Array([0x4d,0x54,0x68,0x64,0,0,0,6,0,0,0,1,0,96,0x4d,0x54,0x72,0x6b,(L>>24)&255,(L>>16)&255,(L>>8)&255,L&255,...trk]));

import { readFileSync } from 'fs';
const dir = new URL("..", import.meta.url).href.replace(/\/$/, "");
const es1 = await import(dir + '/es1.js');
const mf = await import(dir + '/midi-file.js');
// build SMF: ppq 96, drums ch10, kick every beat, offgrid snare, 6 bars long, EOT at bar 6
function vlq(n){const b=[n&0x7f];while(n>>=7)b.unshift((n&0x7f)|0x80);return b;}
function smf(events, eot, ppq=96){ // events: [tick, bytes]
  events.sort((a,b)=>a[0]-b[0]); let t=0; const trk=[];
  for(const [tk,b] of events){trk.push(...vlq(tk-t),...b);t=tk;}
  trk.push(...vlq(eot-t),0xff,0x2f,0);
  const L=trk.length;
  return new Uint8Array([0x4d,0x54,0x68,0x64,0,0,0,6,0,0,0,1,0,ppq,0x4d,0x54,0x72,0x6b,(L>>24)&255,(L>>16)&255,(L>>8)&255,L&255,...trk]).buffer;
}
const ev=[[0,[0xff,0x51,3,0x07,0xa1,0x20]]];
for(let b=0;b<6;b++)for(let q=0;q<4;q++){const t=b*384+q*96; ev.push([t,[0x99,36,100]],[t+20,[0x89,36,0]]);}
ev.push([96+5,[0x99,38,127]],[96+40,[0x89,38,0]]);      // snare slightly late (5 ticks)
ev.push([12*1+1,[0x99,42,90]],[12*1+10,[0x89,42,0]]);   // hat at ~32nd #1
const m = mf.parseMidiFile(smf(ev, 6*384));
const A = (c,msg)=>{ if(!c){console.log('FAIL',msg);process.exitCode=1;} else console.log('ok  ',msg); };
A(mf.songBars(m,0)===6,'songBars=6 got '+mf.songBars(m,0));
let c = mf.convert(m,{scale:0});
A(c.pages===4 && c.bars===4,'16th auto -> 4 pages/4 bars');
A(c.trimmed===8,'trimmed 8 kicks from bars 5-6 got '+c.trimmed);
const kick=c.sources.find(s=>s.id==='d36'), sn=c.sources.find(s=>s.id==='d38'), hh=c.sources.find(s=>s.id==='d42');
A(kick.steps.filter(Boolean).length===16 && kick.steps[0]&&kick.steps[4]&&kick.steps[60],'kick 16 hits on beats');
A(sn.steps[4],'late snare snapped to step 5');
A(hh.steps[1]&&!hh.steps[0],'hat past halfway snaps to 16th step 2');
c = mf.convert(m,{scale:1});
A(c.pages===4 && c.bars===2,'32nd -> 2 bars max');
const hh2=c.sources.find(s=>s.id==='d42'); A(hh2.steps[1],'hat lands on 32nd step 2');
const k2=c.sources.find(s=>s.id==='d36'); A(k2.steps[16]&&k2.steps[56]&&k2.steps.filter(Boolean).length===8,'32nd kick positions');
c = mf.convert(m,{scale:2});
const k3=c.sources.find(s=>s.id==='d36'); A(c.pages===4&&k3.steps[3]&&k3.steps[16]&&k3.steps[19]&&!k3.steps[12],'8th triplet page layout');
// short 1-bar loop with EOT at 2 bars
const ev2=[[0,[0x99,36,100]],[10,[0x89,36,0]]];
const m2=mf.parseMidiFile(smf(ev2,768));
A(mf.songBars(m2,0)===2,'EOT on bar line extends to 2 bars');
A(mf.convert(m2,{scale:0}).pages===2,'auto 2 pages');
A(mf.convert(m2,{scale:1}).pages===4,'32nd 2 bars = 4 pages');
// 7-bit roundtrip and sizes
const p = es1.defaultPattern(); p.scale=1; p.length=3; p.tempo=133.7; p.parts[0].steps[5]=true; p.accent[63]=true;
const dump = es1.patternDump(p, 5);
A(dump.length===5+1980+1,'dump length '+dump.length);
A(dump[2]===0x34,'channel nibble');
A(dump.every((b,i)=>i===0||i===dump.length-1||b<0x80),'all data bytes 7-bit');
const r = es1.parseSysex(dump);
A(r.type==='pattern'&&r.pattern.scale===1&&r.pattern.length===3&&Math.abs(r.pattern.tempo-133.7)<1e-9&&r.pattern.parts[0].steps[5]&&r.pattern.accent[63],'roundtrip');
const raw = es1.patternToBytes(p); A(raw[0]===((133<<6|7)>>8)&&raw[1]===((133<<6|7)&255),'tempo bytes');
A(JSON.stringify(es1.playOrder(3,2))===JSON.stringify([...Array(12).keys(),...[...Array(12).keys()].map(x=>x+16)]),'playOrder triplet');

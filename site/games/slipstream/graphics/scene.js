import {LENGTH,roadPoint} from './track.js';
import {Mesh,box,noise} from '../../../graphics/mesh.js';
export const CHUNK = 100, PIECES = LENGTH / CHUNK;
const ink='273448', pale='9baab1', edge='657781', amber='f78d53', cyan='8bebed';

function foundation(m,f,x,y,z,w,h,l,c,r=c,e=0,kind=0) {
  box(m,[0,0,0],w,h,l,c,r,e,kind,(dx,dy,dz)=>roadPoint(f,x+dx,y+dy,z+dz));
}
function tower(m,track,s,side,rng) {
 const f=track.frame(s);
 const offset=side*(40+rng()*50), w=6+rng()*12,l=6+rng()*13,h=8+rng()*35;
 const y=-12;
 foundation(m,f,offset,y+h/2,0,w,h,l,'586478','8a8b91',0,4);
 foundation(m,f,offset,y+h-.1,0,w+1,.65,l+1,'39495e','70767f');
 foundation(m,f,offset,y+h+2.3,0,w*.66,4.8,l*.62,'546478','87939c',0,4);
 // Vertical fins, service bands and rooftop plant describe the building at racing distance.
 for(let i=0;i<2;i++){
   const sx=(i?1:-1)*(w*.45);
   foundation(m,f,offset+sx,y+h*.52,-l*.505,.19,h*.78,.22,'9ca5a2');
 }
 const levels=Math.floor(h/6);
 for(let i=1;i<=levels;i++){
   foundation(m,f,offset,y+6*i,0,w+.18,.24,l+.18,'77848c');
 }
 if(rng()>.6) {
   foundation(m,f,offset,y+h+6.5,0,.16,8,.16,'94989b');
   foundation(m,f,offset,y+h+10.6,0,.26,.30,.26,'ff9278','ff9278',1);
 }
}

function arch(m,f,variant) {
 for(const side of [-1,1]) {
   const x=side*10.4;
   foundation(m,f,x,.9,0,1.7,2.4,2.5,'475461','818487');
   const p=(a,b,c)=>roadPoint(f,side*a,b,c);
   const foot=[p(9.9,1.4,-.6),p(9.9,1.4,.6),p(10.8,1.4,.6),p(10.8,1.4,-.6)];
   const cap=[p(7.15,7.7,-.65),p(7.15,7.7,.65),p(8.2,7.7,.65),p(8.2,7.7,-.65)];
   m.solid(foot,cap,variant?'8a6151':'697481','b5b2a9');
   m.quad(p(10.02,1.9,-.62),p(9.85,1.9,-.62),p(7.47,7.18,-.69),p(7.68,7.18,-.69),variant?amber:cyan,.85);
 }
 foundation(m,f,0,7.53,0,15.6,1.06,1.47,'4f5965','92999c');
 foundation(m,f,0,7.39,-.755,12.3,.14,.07,variant?amber:cyan,variant?amber:cyan,.9);
 for(let i=-2;i<=2;i++)foundation(m,f,i*.62,7.80,-.756,.29,.19,.08,'e2ecea','e2ecea',.8);
}

function lamp(m,f,k) {
 const side=k%2===0?1:-1,x=side*8.95;
 foundation(m,f,x,1.95,0,.14,3.9,.18,'586674');
 foundation(m,f,x-side*.42,3.94,0,1.02,.14,.28,'8d9399');
 foundation(m,f,x-side*.64,3.85,0,.51,.075,.24,'d3ece7','d3ece7',1);
}

// Layered cliffs share a floor with the valley. Broken ridgelines avoid isolated pyramid silhouettes.
function rock(m,f,rng) {
 const side=rng()>.5?1:-1,x=side*(44+rng()*48),z=rng()*24;
 const base=-32,w=10+rng()*20,h=5+rng()*13;
 const lower=[],shoulder=[],summit=[];
 for(let i=0;i<8;i++){
   const a=2*Math.PI*i/8;
   const vx=Math.cos(a)*w*(.86+.22*rng()),vz=Math.sin(a)*w*(1+.52*rng());
   lower.push(roadPoint(f,x+vx*1.23,base,z+vz*1.19));
   shoulder.push(roadPoint(f,x+vx*.80,-13+h*.55+rng()*1.6,z+vz*.84));
   summit.push(roadPoint(f,x+vx*.50,-12+h+rng()*2.1,z+vz*.56));
 }
 const sides=['4e4b5c','665661','57596a','454958'];
 for(let i=0;i<8;i++){
    const j=(i+1)%8;
    m.quad(lower[i],lower[j],shoulder[j],shoulder[i],sides[(i+2)%4]);
    m.quad(shoulder[i],shoulder[j],summit[j],summit[i],sides[i%4]);
    if(i>0 && i<7)m.tri(summit[0],summit[i],summit[j],'9e8583');
 }
}

function billboard(m,f,side) {
 const x=side*11.7;
 foundation(m,f,x,1.8,0,.29,3.5,.35,'596576');
 foundation(m,f,x,4,-.15,4.3,1.38,.32,'354353','89949a');
 const p=(xx,yy)=>roadPoint(f,x+xx,yy,-.33);
 for(let i=-1;i<=1;i++){
   const t=i*1.12,d=side>0?-1:1;
   m.quad(p(t-.36*d,3.52),p(t-.04*d,3.52),p(t+.38*d,4),p(t+.10*d,4),amber,.8);
   m.quad(p(t+.10*d,4),p(t+.38*d,4),p(t-.04*d,4.48),p(t-.36*d,4.48),amber,.8);
 }
}

export function makeChunk(track,id) {
 const m=new Mesh(), begin=id*CHUNK, end=begin+CHUNK;
 function strip(a,b,x0,x1,h0,h1,col,em=0,kind=0) {
   m.quad(roadPoint(a,x0,h0),roadPoint(b,x0,h0),roadPoint(b,x1,h1),roadPoint(a,x1,h1),col,em,kind);
 }
 for(let s=begin;s<end;s+=5) {
   const a=track.frame(s), b=track.frame(s+5),i=s/5;
   strip(a,b,-8,8,0,0, i%5===0?'424854':'414752',0,1);
   for(const sign of [-1,1]){
     const bands=[
       [7.67,7.82,.014,.014,'e3d7b7',.08],
       [8,8.63,0,.12,i%4<2?'c26d52':'a9a8a1',0],
       [8.63,8.70,.12,.62,'566677',0],[8.70,9.04,.62,.65,'acb3b0',0],
       [9.04,9.12,.65,-1.25,ink,0],
       [8.625,8.675,.36,.42,i%6<4?'9fdee0':'506372',i%6<4?.65:0]
     ];
     for(const [x0,x1,y0,y1,c,e] of bands)strip(a,b,sign*x0,sign*x1,y0,y1,c,e);
     if(i%4===0)strip(a,b,sign*2.60,sign*2.69,.022,.022,'b7b9b2');
     // Fine basin grooves spanning the track break up the tarmac into modular slabs.
     if(i%7===0)strip(a,track.frame(s+.13),sign*2.7,sign*7.62,.021,.021,'313c49');
   }
   if(s%300===0) {
     for(let k=0;k<16;k++)for(let j=0;j<2;j++){
       if((k+j)%2===0)strip(track.frame(s+j*.6),track.frame(s+(j+1)*.6),-7.5+k*.94,-7.5+(k+1)*.94,.026,.026,'d5dbd2');
     }
   }
 }
 // The retaining deck sits over an industrial valley with a continuous rock floor.
 for(let q=begin;q<end;q+=20){
   const a=track.frame(q),b=track.frame(q+20);
   for(const sign of [-1,1]){
     strip(a,b,0,sign*28,-29,-28,'31394c',0,6);
     strip(a,b,sign*28,sign*82,-28,-27,'414250',0,6);
     strip(a,b,sign*82,sign*155,-27,-41,'504b58',0,6);
   }
 }
 const rng=noise(id*8173+32);
 for(let n=0;n<3;n++){
   const F=track.frame(begin+14+n*32);
   if(id%4!==2)tower(m,track,begin+n*29+16,id%3===0?-1:1,rng);
   rock(m,F,rng);
 }
 for(let j=0;j<2;j++)lamp(m,track.frame(begin+j*50+12),id+j);
 if(id%5===1||id===0)arch(m,track.frame(begin+(id===0?76:56)),id%2);
 if(id%3===2)billboard(m,track.frame(begin+18),id%2?1:-1);
 return m.finish();
}

// Geometry for the CPU renderer and the GPU decal share the authored paint layout.
export const padHalfWidth = pad => Math.min(4, Math.max(.45, pad.halfWidth || 1.5));

export function padPaint(w) {
  const faces = [];
  function quad(color, emission, height, ...points) {
    faces.push({color, emission, height, points});
  }
  quad('42646a', .15, .039, [-w,-3.2], [-w,3.2], [w,3.2], [w,-3.2]);
  for (const x of [-w, w*.94]) {
    quad('66f3d5', .95, .052, [x,-3.2], [x,3.2], [x+.07,3.2], [x+.07,-3.2]);
  }
  for (const z of [-2,0,2]) for (const side of [-1,1]) {
    quad('91fbe4', .95, .055, [0,z+1], [side*w*.76,z-.12], [side*w*.76,z-.53], [0,z+.54]);
  }
  return faces;
}

export function makePads(track,pads) {
 const mesh=new Mesh();
 for(const pad of pads) {
   if(!Number.isFinite(pad.s)||!Number.isFinite(pad.lateral))continue;
   for(const face of padPaint(padHalfWidth(pad))){
     const corners=face.points.map(([x,z])=>roadPoint(track.frame(pad.s+z),pad.lateral+x,face.height));
     mesh.quad(...corners,face.color,face.emission);
   }
 }
 return mesh.finish();
}

export function makeShadow() {
 const m=new Mesh();
 for(let i=0;i<24;i++){
   const a=i*Math.PI/12,b=(i+1)*Math.PI/12,pt=(angle,r)=>[Math.cos(angle)*2.02*r,0,Math.sin(angle)*2.69*r];
   m.tri([0,0,0],pt(a,.61),pt(b,.61),'111923',.62,5,[0,1,0]);
   m.quad(pt(a,.61),pt(a,.83),pt(b,.83),pt(b,.61),'111923',.39,5,[0,1,0]);
   m.quad(pt(a,.83),pt(a,1.10),pt(b,1.10),pt(b,.83),'111923',.16,5,[0,1,0]);
 }
 return m.finish();
}

export function makeSignalParts() {
 const bar=new Mesh(),tail=new Mesh(),spark=new Mesh();
 // Unit-length arm points along local X. Joint endpoints come from a Rust skeleton.
 box(bar,[.5,0,0],1,.16,.35,'cc8153','f2b074');
 box(bar,[.50,.084,-.02],.63,.035,.23,'99edeb','99edeb',.95);
 tail.quad([0,0,-.13],[.94,.04,-.13],[.72,-.46,-.13],[.07,-.62,-.13],'ffc56c',.6);
 for(let i=0;i<4;i++) {
  const a=i*Math.PI*.5,b=(i+1)*Math.PI*.5;
  spark.tri([0,0,.65],[Math.cos(a)*.11,Math.sin(a)*.11,0],[Math.cos(b)*.11,Math.sin(b)*.11,0],'ffc868',1);
 }
 return {arm:bar.finish(),flag:tail.finish(),spark:spark.finish()};
}

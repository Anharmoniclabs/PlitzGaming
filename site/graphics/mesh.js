// Interleaved triangle stream: position, geometric normal, sRGB color, emissive term and material.
export const STRIDE = 11;
export const add=(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
export const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
export const scale=(a,s)=>[a[0]*s,a[1]*s,a[2]*s];
export const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const norm=a=>scale(a,1/(Math.hypot(...a)||1));
const cache=new Map();
export function rgb(hex) {
  if(Array.isArray(hex)) return hex;
  if(!cache.has(hex)) {
    const v=parseInt(hex,16); cache.set(hex,[(v>>16)/255,((v>>8)&255)/255,(v&255)/255]);
  }
  return cache.get(hex);
}

export class Mesh {
  constructor(){this.data=[];}
  tri(a,b,c,color,em=0,kind=0,n=null) {
    n=n||norm(cross(sub(b,a),sub(c,a)));
    const col=rgb(color);
    for (const p of [a,b,c]) this.data.push(...p,...n,...col,em,kind);
  }
  quad(a,b,c,d,color,em=0,kind=0,n=null) {
    n=n||norm(cross(sub(b,a),sub(c,a)));
    this.tri(a,b,c,color,em,kind,n); this.tri(a,c,d,color,em,kind,n);
  }
  // Eight corners, clockwise footprint: left-back, left-front, right-front, right-back.
  solid(base,top,body,roof=body,em=0,kind=0) {
    this.quad(...top,roof,em,kind);
    for (let i=0;i<4;i++) {
      let j=(i+1)%4;
      this.quad(base[i],base[j],top[j],top[i],body,em,kind);
    }
  }
  finish(){return new Float32Array(this.data);}
}

export function box(mesh,center,width,height,length,body,roof=body,em=0,kind=0,axis=null){
  const pos=(x,y,z)=>axis?axis(x,y,z):[center[0]+x,center[1]+y,center[2]+z];
  const corners=y=>[pos(-width/2,y,-length/2),pos(-width/2,y,length/2),pos(width/2,y,length/2),pos(width/2,y,-length/2)];
  mesh.solid(corners(-height/2),corners(height/2),body,roof,em,kind);
}

export function noise(seed) {
  let x=seed>>>0;
  return () => { x=(Math.imul(1664525,x)+1013904223)>>>0; return x/4294967296; };
}

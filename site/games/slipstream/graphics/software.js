import {paintPanorama} from './sky-image.js';
import {STRIDE,dot} from '../../../graphics/mesh.js';
const cap=x=>Math.max(0,Math.min(255,Math.round(x)));
const css=rgb=>'rgb('+rgb.map(cap).join(',')+')';
function backdrop(ctx,c,W,H){
 const horizon=H*(.5+.5*c.lensY*c.forward[1]/Math.max(c.up[1],.2));
 const sky=ctx.createLinearGradient(0,0,0,Math.max(10,horizon*1.07));
 sky.addColorStop(0,'#243a58');sky.addColorStop(.55,'#777b94');sky.addColorStop(1,'#dfa890');ctx.fillStyle=sky;ctx.fillRect(0,0,W,H);
 const sun=[.525,.162,.835],sz=dot(sun,c.forward);
 if(sz>.1){
   const x=W*.5*(1+c.lensX*dot(sun,c.right)/sz), y=H*.5*(1-c.lensY*dot(sun,c.up)/sz), r=H*.084*c.lensY*.5/sz;
   ctx.save();ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.clip();ctx.fillStyle='#ffd5a8';
   ctx.fillRect(x-r,y-r,r*2,r*1.28);
   for(let yy=y+r*.28;yy<y+r;yy+=r*.11)ctx.fillRect(x-r,yy,r*2,r*.077);ctx.restore();
 }
 const a=Math.atan2(c.forward[0],c.forward[2]);
 for(let layer=0;layer<3;layer++){
   ctx.fillStyle=['#8a8395','#666f81','#434e60'][layer];ctx.beginPath();ctx.moveTo(0,H);
   for(let x=0;x<W+10;x+=8) {
      const v=a+Math.atan((2*x/W-1)/c.lensX), j=layer*11;
      const rid=Math.abs(Math.sin(v*10+j)*.37+Math.sin(v*23-j)*.32+Math.sin(v*49+j)*.19+Math.sin(v*83-j)*.09);
      ctx.lineTo(x,horizon+H*(.007+layer*.051-rid*.085));
   }
   ctx.lineTo(W,H);ctx.closePath();ctx.fill();
 }
}
// Perspective-correct depth lets the same close camera pass over asphalt, decals,
// body panels and independently drawn vehicles without painter-order artifacts.
function clipNear(verts){
 const poly=[];let prev=verts[2];
 for(const v of verts){
  if((v[2]>.21)!==(prev[2]>.21)){
    const t=(.21-prev[2])/(v[2]-prev[2]);poly.push([prev[0]+t*(v[0]-prev[0]),prev[1]+t*(v[1]-prev[1]),.21]);
  }
  if(v[2]>.21)poly.push(v);prev=v;
 }
 return poly;
}
function assetsFor(mesh,cache){
 let data=cache.get(mesh);if(data)return data;
 const count=mesh.length/(STRIDE*3);
 // Shared positions are projected once per draw. The mesh retains per-face shading.
 const coords=[],index=new Uint32Array(count*3),lookup=new Map();
 for(let i=0;i<index.length;i++){
   const k=i*STRIDE,x=mesh[k],y=mesh[k+1],z=mesh[k+2];
   const key=x+'|'+y+'|'+z;let n=lookup.get(key);
   if(n===undefined){n=coords.length/3;coords.push(x,y,z);lookup.set(key,n);}
   index[i]=n;
 }
 data={xyz:new Float32Array(coords),index,view:new Float32Array(coords.length),screen:new Float32Array(coords.length)};
 cache.set(mesh,data);return data;
}
function boundsAndAxes(c,m){
 const local=[m.x,m.y,m.z],origin=m.origin.map((v,i)=>v-c.eye[i]);
 return [c.right,c.up,c.forward].map(b=>[dot(local[0],b),dot(local[1],b),dot(local[2],b),dot(origin,b)]);
}
function triangle(p,x0,y0,z0,x1,y1,z1,x2,y2,z2,rc,gc,bc,alpha,kind) {
 const {W,H,zbuf,pixels,grain,camera,focal}=p;
 const minY=Math.max(0,Math.ceil(Math.min(y0,y1,y2)-.5)),maxY=Math.min(H-1,Math.floor(Math.max(y0,y1,y2)-.5));
 const minX=Math.max(0,Math.ceil(Math.min(x0,x1,x2)-.5)),maxX=Math.min(W-1,Math.floor(Math.max(x0,x1,x2)-.5));
 if(maxX<minX||maxY<minY)return;
 const area=(x1-x0)*(y2-y0)-(y1-y0)*(x2-x0);if(Math.abs(area)<.035)return;
 // Scanline intersections restrict inner loops to covered pixels.
 const dzX=((z1-z0)*(y2-y0)-(z2-z0)*(y1-y0))/area;
 const dzY=((x1-x0)*(z2-z0)-(x2-x0)*(z1-z0))/area;
 const xs=[x0,x1,x2],ys=[y0,y1,y2];
 const r=cap(rc),g=cap(gc),b=cap(bc),solid=(0xff000000|(b<<16)|(g<<8)|r)>>>0;
 for(let y=minY;y<=maxY;y++) {
    const sy=y+.5;let lo=Infinity,hi=-Infinity;
    for(let i=0;i<3;i++){
      const j=(i+1)%3,from=ys[i],to=ys[j];
      if((from>sy)===(to>sy))continue;
      const x=xs[i]+(sy-from)*(xs[j]-xs[i])/(to-from); if(x<lo)lo=x;if(x>hi)hi=x;
    }
    const left=Math.max(minX,Math.ceil(lo-.5)),right=Math.min(maxX,Math.floor(hi-.5));
    if(left>right)continue;
    let iz=z0+dzX*(left+.5-x0)+dzY*(sy-y0),k=y*W+left;
    for(let x=left;x<=right;x++,k++,iz+=dzX){
      if(iz<=zbuf[k])continue;
      if(alpha<.999){
        const under=pixels[k],a=alpha,ar=under&255,ag=(under>>>8)&255,ab=(under>>>16)&255;
        const nr=ar+(r-ar)*a,ng=ag+(g-ag)*a,nb=ab+(b-ab)*a;
        pixels[k]=0xff000000|(nb<<16)|(ng<<8)|nr;
      }else{
        zbuf[k]=iz;
        if(kind===4 && iz>.008){
          const vx=(x-W*.5)/focal,vy=(H*.5-y)/focal,axis=p.horizontal;
          const coord=camera.eye[axis]+(camera.forward[axis]+camera.right[axis]*vx+camera.up[axis]*vy)/iz;
          const cy=camera.eye[1]+(camera.forward[1]+camera.right[1]*vx+camera.up[1]*vy)/iz;
          const qx=coord*1.05,qy=cy*1.35,ix=Math.floor(qx),iy=Math.floor(qy);
          const fx=qx-ix,fy=qy-iy;
          pixels[k]=(fx>.20&&fx<.77&&fy>.33&&fy<.57)?((Math.imul(ix,3)+iy*13)&7)===1?0xff6483b6:0xff716962:solid;
        }else if(kind===6){
          const n=grain[((y>>2&31)<<5)+(x>>2&31)];
          pixels[k]=0xff000000|((b+n)<<16)|((g+n)<<8)|(r+n);
        }else if(kind===1){
          const n=grain[((y&31)<<5)+(x&31)];
          pixels[k]=0xff000000|((b+n)<<16)|((g+n)<<8)|(r+n);
        }else pixels[k]=solid;
      }
    }
 }
}

export function createSoftware(ctx) {
 let W=0,H=0,img,zbuf,pixels,skyImage=null,backCtx,layer;
 const cache=new WeakMap(),grain=new Int8Array(1024);
 for(let i=0;i<grain.length;i++)grain[i]=Math.round(2.5*Math.sin((i*199+.4)*(i+1)));
 function prepare(w,h){
   if(w===W&&h===H)return;
   W=w;H=h;zbuf=new Float32Array(W*H);
   if(typeof OffscreenCanvas!=='undefined')layer=new OffscreenCanvas(W,H);
   else if(ctx.canvas.ownerDocument){layer=ctx.canvas.ownerDocument.createElement('canvas');layer.width=W;layer.height=H;}
   else {try{layer=new ctx.canvas.constructor(W,H);}catch{layer=null;}}
   backCtx=layer?.getContext('2d');img=ctx.createImageData(W,H);pixels=new Uint32Array(img.data.buffer);
 }
 return {
 backend:'canvas2d',setSkyImage(image){skyImage=image;},release(mesh){cache.delete(mesh);},dispose(){},
 render(c,items,w,h){
   prepare(w,h);backdrop(ctx,c,W,H);paintPanorama(ctx,c,W,H,skyImage);
   if(backCtx)pixels.fill(0);else img.data.set(ctx.getImageData(0,0,W,H).data);
   zbuf.fill(0);
   const Hf=H*.5,Wf=W*.5,f=Hf*c.lensY,surf={W,H,pixels,zbuf,grain,camera:c,focal:f,horizontal:0};
   // Draw transparent projection/jet effects after filling the solid depth buffer.
   const order=[...items.filter(i=>!i.shadow&&!i.flame),...items.filter(i=>i.shadow||i.flame)];
   for(const item of order){
     const m=item.mesh,{xyz,index,view,screen}=assetsFor(m,cache),M=item.model;
     const [a,b,d]=boundsAndAxes(c,M);
     for(let k=0;k<xyz.length;k+=3) {
       const x=xyz[k],y=xyz[k+1],z=item.flame?-2.5+(xyz[k+2]+2.5)*item.flame:xyz[k+2];
       const h=a[0]*x+a[1]*y+a[2]*z+a[3],v=b[0]*x+b[1]*y+b[2]*z+b[3],depth=d[0]*x+d[1]*y+d[2]*z+d[3];
       view[k]=h;view[k+1]=v;view[k+2]=depth;
       screen[k]=Wf+f*h/depth;screen[k+1]=Hf-f*v/depth;screen[k+2]=1/depth;
     }
     for(let n=0;n<index.length;n+=3){
       const k=n*STRIDE,i=index[n]*3,j=index[n+1]*3,l=index[n+2]*3;
       const za=view[i+2],zb=view[j+2],zc=view[l+2];
       if(Math.max(za,zb,zc)<=.21||Math.min(za,zb,zc)>495)continue;
       if(Math.min(za,zb,zc)>.21&&(Math.max(screen[i],screen[j],screen[l])<0||Math.min(screen[i],screen[j],screen[l])>=W||Math.max(screen[i+1],screen[j+1],screen[l+1])<0||Math.min(screen[i+1],screen[j+1],screen[l+1])>=H))continue;
       const normalX=m[k+3],normalY=m[k+4],normalZ=m[k+5],kind=m[k+10],emit=m[k+9];
       let nx=normalX*M.x[0]+normalY*M.y[0]+normalZ*M.z[0],ny=normalX*M.x[1]+normalY*M.y[1]+normalZ*M.z[1],nz=normalX*M.x[2]+normalY*M.y[2]+normalZ*M.z[2];
       const vx=(view[i]+view[j]+view[l])/3,vy=(view[i+1]+view[j+1]+view[l+1])/3,vz=(za+zb+zc)/3;
       const vl=1/(Math.hypot(vx,vy,vz)||1);
       const ex=-(vx*c.right[0]+vy*c.up[0]+vz*c.forward[0])*vl,ey=-(vx*c.right[1]+vy*c.up[1]+vz*c.forward[1])*vl,ez=-(vx*c.right[2]+vy*c.up[2]+vz*c.forward[2])*vl;
       let ndv=ex*nx+ey*ny+ez*nz;
       if(ndv<0){nx=-nx;ny=-ny;nz=-nz;ndv=-ndv;}
       const lit=Math.max(0,nx*.655+ny*.696+nz*.298),up=Math.max(0,ny);
       const rim=kind===2?Math.pow(1-ndv,2):0.0;
       const spec=kind===2?Math.pow(Math.max(0,(2*lit*nx-.655)*ex+(2*lit*ny-.696)*ey+(2*lit*nz-.298)*ez),18)*115:0;
       const fog=(1-Math.exp(-Math.max(0,vz-12)*.0034))*.85;
       const shade=(v,ambient,diffuse,sky,haze)=>((v*(ambient+diffuse*lit+.16*up)*(1-emit)+v*emit)*255+rim*sky+spec)*(1-fog)+haze*fog;
       const rc=shade(m[k+6],.55,.41,36,146),gc=shade(m[k+7],.58,.32,45,134),bc=shade(m[k+8],.68,.19,58,150);
       surf.horizontal=Math.abs(nx)>.68?2:0;
       const material=kind===4&&ny>.5?0:kind;
       const alpha=item.shadow?emit:item.flame?.45:1;
       if(Math.min(za,zb,zc)>.21)triangle(surf,screen[i],screen[i+1],screen[i+2],screen[j],screen[j+1],screen[j+2],screen[l],screen[l+1],screen[l+2],rc,gc,bc,alpha,material);
       else{
          const vs=clipNear([i,j,l].map(q=>[view[q],view[q+1],view[q+2]])).map(q=>[Wf+f*q[0]/q[2],Hf-f*q[1]/q[2],1/q[2]]);
          for(let v=1;v<vs.length-1;v++)triangle(surf,...vs[0],...vs[v],...vs[v+1],rc,gc,bc,alpha,material);
       }
     }
   }
   if(backCtx){backCtx.putImageData(img,0,0);ctx.drawImage(layer,0,0);}else ctx.putImageData(img,0,0);
 }};
}

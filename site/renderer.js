import {makeCourseMaterials,makePitMaterial} from './graphics/course-materials.js';
import {makeRelayGate} from './graphics/relay-gate.js';
import {ChunkStream} from './graphics/chunk-stream.js';
import {makeRivalLights,rivalDetail} from './graphics/rival-lod.js';
import {loadPitMarker} from './graphics/prop-mesh.js';
import {loadSkyImage} from './graphics/sky-image.js';
import {buildTrack,LENGTH,roadPoint} from './graphics/track.js';
import {makeChunk,makePads,makeShadow,makeSignalParts,CHUNK,PIECES} from './graphics/scene.js';
import {makeVehicle,makePlumes} from './graphics/vehicle.js';
import {createGPU} from './graphics/gpu.js';
import {createSoftware} from './graphics/software.js';
import {norm,cross,sub,add,scale} from './graphics/mesh.js';

const WORLD={origin:[0,0,0],x:[1,0,0],y:[0,1,0],z:[0,0,1]};
function pose(track,s,lateral,height,yaw=0,roll=0) {
 const f=track.frame(s), angle=roll-f.bank;
 const z=norm([f.fx*Math.cos(yaw)+f.nx*Math.sin(yaw),f.slope,f.fz*Math.cos(yaw)+f.nz*Math.sin(yaw)]);
 const right=norm(cross([0,1,0],z)),up=norm(cross(z,right));
 return {origin:roadPoint(f,lateral,height), z, x:add(scale(right,Math.cos(angle)),scale(up,Math.sin(angle))),
  y:add(scale(up,Math.cos(angle)),scale(right,-Math.sin(angle)))};
}
function camera(f,g,aspect,t) {
 const menu=g.view==='menu',narrow=aspect<1.08;
 const parallax=menu?Math.sin(t*.23)*.19:0;
 const speed=Math.min(130,Math.max(0,g.speed));
 const lookDirection=g.steer||0;
 let eye,at;
 if(menu) {
   eye=roadPoint(f,g.lateral+(narrow?-4.35:-5.50)+parallax,narrow?3.60:3.48,narrow?-9.5:-8.0);
   at=roadPoint(f,g.lateral+(narrow?.70:-1.28),narrow?3.20:1.78,4.75);
 }else {
   eye=roadPoint(f,g.lateral-lookDirection*.34,2.94+speed*.0028,-7.6-speed*.009);
   at=roadPoint(f,g.lateral+lookDirection*.64,1.72+speed*.0016,6.8);
 }
 const forward=norm(sub(at,eye)),right=norm(cross([0,1,0],forward)),up=norm(cross(forward,right));
 const lensY=(narrow?Math.max(1.05,1.75*aspect):2.23)/(1+speed*.0008);
 return {eye,forward,right,up,lensY,lensX:lensY/aspect};
}

// Only the presentation reads engine snapshots. All progress and driving state comes from Rust.
export function createRenderer(canvas,engine) {
 if(!engine?.trackCurve||!engine?.trackHeight||!engine?.trackBank)throw Error('Renderer requires the engine track sampler.');
 const track=buildTrack(engine),distantRival=makeRivalLights();
 let rivalHistory=new Map();
 let rivalCounts={full:0,lights:0,culled:0};
 const vehicles=Array.from({length:5},(_,i)=>makeVehicle(i)),plumes=makePlumes(),shadow=makeShadow(),parts=makeSignalParts();
 const particles=Array.from({length:18},()=>({ttl:0,origin:[0,0,0],velocity:[0,0,0]}));
 let previousTick=-1,previousTime=0,nextParticle=0;
 function effects(g,t,f,items) {
   const dt=Math.max(0,Math.min(.07,t-previousTime));previousTime=t;
   if(g.view==='menu'||g.ticks<previousTick)for(const p of particles)p.ttl=0;
   if(g.ticks!==previousTick && g.view==='race' && (g.events&25)) {
     const count=(g.events&1)?10:6;
     for(let i=0;i<count;i++){
       const p=particles[nextParticle++%particles.length],variation=Math.sin(g.ticks*13.3+i*9.7);
       p.origin=roadPoint(f,g.lateral+(i%2?1:-1)*1.18,.76,-2);
       p.velocity=[f.nx*variation*4-f.fx*(4+i*.48),1.5+(i%4)*.61,f.nz*variation*4-f.fz*(4+i*.48)];
       p.ttl=.28+(i%5)*.057;
     }
   }
   previousTick=g.ticks;
   for(const p of particles)if(p.ttl>0){
     if(g.view==='race'){p.ttl-=dt;p.velocity[1]-=3.8*dt;for(let i=0;i<3;i++)p.origin[i]+=p.velocity[i]*dt;}
     if(p.ttl>0)items.push({mesh:parts.spark,model:{origin:p.origin,x:scale(WORLD.x,.8),y:scale(WORLD.y,.8),z:scale(p.velocity,-.09)}});
   }
 }
 const pitModel=pose(track,30,10.05,-.02),relayMesh=makeRelayGate();
 let pitMesh=null,pitMaterial=null,padMaterials=null;
 let padList=null,padMesh=null;
 let skyImage=null,backend=null,fallbackSurface=null,renderTarget=canvas,disposed=false;
 const stream=new ChunkStream({count:PIECES,size:CHUNK,capacity:11,
   load:id=>makeChunk(track,id),release:mesh=>backend.release(mesh)});
 const getGL=()=>canvas.getContext('webgl',{alpha:false,antialias:true,depth:true,stencil:false,preserveDrawingBuffer:false,powerPreference:'high-performance'});
 function software(separate) {
    if(separate && canvas.ownerDocument) {
      if(!fallbackSurface){
        fallbackSurface=canvas.cloneNode(false);fallbackSurface.removeAttribute('id');fallbackSurface.setAttribute('aria-hidden','true');
        Object.assign(fallbackSurface.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none'});
        canvas.after(fallbackSurface);
      }
      renderTarget=fallbackSurface;
    }else renderTarget=canvas;
    const ctx=renderTarget.getContext('2d',{alpha:false});
    if(!ctx)throw Error('A drawable graphics surface is required.');
    backend=createSoftware(ctx);
 }
 function open(){
    let gl=null;
    try{gl=getGL();if(gl){backend=createGPU(gl);renderTarget=canvas;fallbackSurface?.remove();fallbackSurface=null;return;}}
    catch(error){console.warn('GPU renderer could not initialize.',error);}
    software(!!gl);
 }
 function lost(e){e.preventDefault();if(!disposed){software(true);if(skyImage)backend.setSkyImage(skyImage);}}
 function restored(){if(!disposed){backend?.dispose();open();if(skyImage)backend.setSkyImage(skyImage);}}
 open();
 // Transfer the authored prop once, off the render loop. Its immutable mesh survives a context rebuild.
 const assetsReady=typeof location==='undefined'?Promise.resolve(false):loadPitMarker({meshopt:new URLSearchParams(location.search).get('propPack')==='meshopt'}).then(mesh=>{
   if(!disposed)pitMesh=mesh;
   return !disposed;
 }).catch(error=>{console.warn('Trackside asset unavailable.',error);return false;});
 loadSkyImage(image=>{if(!disposed){skyImage=image;backend.setSkyImage(image);}});
 canvas.addEventListener?.('webglcontextlost',lost);
 canvas.addEventListener?.('webglcontextrestored',restored);
 function resize() {
   const cw=canvas.clientWidth||canvas.width, ch=canvas.clientHeight||canvas.height;
   const ratio=Math.max(1,Math.min(globalThis.devicePixelRatio||1,1.65));
   const budget=backend.backend==='webgl'?2_100_000:440_000;
   const px=Math.min(ratio,Math.sqrt(budget/Math.max(1,cw*ch)));
   const w=Math.max(1,Math.round(cw*px)),h=Math.max(1,Math.round(ch*px));
   if(renderTarget.width!==w||renderTarget.height!==h){renderTarget.width=w;renderTarget.height=h;}
   return [w,h];
 }
 function render(g,t=0){
   if(disposed)return;
   const [w,h]=resize(),f=track.frame(g.s),c=camera(f,g,w/h,t),items=[];
   const reach=backend.backend==='webgl'?6:3;
   for(const mesh of stream.update(f.s,g.speed,reach))items.push({mesh,model:WORLD});
   if(g.pads!==padList){
     if(padMesh)backend.release(padMesh);
     padMaterials?.release(backend);padMaterials=null;
     padList=g.pads;padMesh=null;
   }
   const props=[];
   if(backend.usesMaterials){
     if(!padMaterials)padMaterials=makeCourseMaterials(track,padList||[],canvas.ownerDocument);
     for(const pad of padMaterials.surfaces){
       const distance=(pad.s-g.s+LENGTH*1.5)%LENGTH-LENGTH*.5;
       // Clip only outside the world's near/far draw range, including the chase-camera offset.
       if(distance> -24 && distance<640)props.push(pad.item);
     }
   }else{
     if(!padMesh)padMesh=makePads(track,padList||[]);
     items.push({mesh:padMesh,model:WORLD});
   }
   const target=g.relayTarget;
   if(target){
     const ds=(target.s-g.s+LENGTH*1.5)%LENGTH-LENGTH*.5;
     if(ds> -18&&ds<280){
       const model=pose(track,target.s,target.lateral,.05);
       model.x=scale(model.x,Math.max(.45,target.halfWidth));
       items.push({mesh:relayMesh,model});
     }
   }
   const pitDistance=(30-g.s+LENGTH*1.5)%LENGTH-LENGTH*.5;
   if(pitMesh && pitDistance> -20 && pitDistance<330){
     if(backend.usesMaterials){
       if(!pitMaterial)pitMaterial=makePitMaterial(pitMesh,pitModel);
       props.push(pitMaterial);
     }else items.push({mesh:pitMesh,model:pitModel});
   }
   function ship(s,lateral,vertical,yaw,roll,id,speed){
     const body=pose(track,s,lateral,.85+vertical,yaw,roll),base=pose(track,s,lateral,.035,yaw);
     items.push({mesh:shadow,model:base,shadow:true},{mesh:vehicles[id],model:body});
     const len=(.41+Math.min(1,speed/96)*.83)*(1+.11*Math.sin(t*31.7+id));
     items.push({mesh:plumes,model:body,flame:len});
   }
   // Twin articulated course signals. One sampled skeleton drives both mirror instances.
   const gateDistance=(76-g.s+LENGTH*1.5)%LENGTH-LENGTH*.5;
   if(engine.rigPose && gateDistance> -16 && gateDistance<390){
     const p=engine.rigPose(t,.68),gate=track.frame(76);
     if(p?.length>=6)for(const side of [-1,1]){
       const joint=i=>roadPoint(gate,side*(5.5+p[i*2]*2.8),8.1+p[i*2+1]*2.8,-.4);
       for(let i=0;i<2;i++){
         const a=joint(i),end=joint(i+1),axis=sub(end,a),normal=norm(cross([gate.fx,0,gate.fz],axis));
         items.push({mesh:parts.arm,model:{origin:a,x:axis,y:normal,z:[gate.fx,0,gate.fz]}});
       }
       items.push({mesh:parts.flag,model:{origin:joint(2),x:[side*gate.nx,0,side*gate.nz],y:[0,1,0],z:[gate.fx,0,gate.fz]}});
     }
   }
   effects(g,t,f,items);
   rivalCounts={full:0,lights:0,culled:0};
   const nextHistory=new Map();
   for(const r of g.opponents||[]){
     const ds=((r.s-g.s+LENGTH*1.5)%LENGTH)-LENGTH*.5;
     // The far proxy only appears over track that this frame actually submits.
     const beyondRoad=ds>(reach+1)*CHUNK-(f.s%CHUNK);
     const detail=beyondRoad?'culled':rivalDetail(ds,rivalHistory.get(r.id));
     rivalCounts[detail]++;
     nextHistory.set(r.id,detail);
     if(detail==='lights'){
       items.push({mesh:distantRival,model:pose(track,r.s,r.lateral,.85)});
     }else if(detail==='full'){
       ship(r.s,r.lateral,Math.sin(t*2+r.id)*.045,0,0,1+r.id%4,r.speed);
     }
   }
   rivalHistory=nextHistory;
   ship(g.s,g.lateral,g.y||0,g.yaw||0,g.roll||0,0,g.speed);
   backend.render(c,items,w,h,props,pitModel.origin);
   stream.prefetchNext();
 }
 function dispose() {
   if(disposed)return;
   disposed=true;stream.dispose();rivalHistory.clear();canvas.removeEventListener?.('webglcontextlost',lost);canvas.removeEventListener?.('webglcontextrestored',restored);
   backend?.dispose();fallbackSurface?.remove();
 }
 return {render,resize,dispose,assetsReady,trackPoint:track.point,get streamingStats(){return {resident:stream.meshes.size,bytes:stream.bytes,queued:stream.pending.length,evictions:stream.evictions};},get diagnostics(){return {stream:stream.stats,rivals:{...rivalCounts},materials:backend.materialStats||null};},get backend(){return backend.backend;}};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {ChunkStream} from '../site/graphics/chunk-stream.js';
import {rivalDetail,makeRivalLights} from '../site/games/slipstream/graphics/rival-lod.js';
import {makeVehicle} from '../site/games/slipstream/graphics/vehicle.js';
import {createGPU} from '../site/games/slipstream/graphics/gpu.js';

function harness(config={}) {
  const live=new Set(),released=[];
  const stream=new ChunkStream({count:36,size:100,capacity:11,
    load(id){const mesh=new Float32Array([id]);live.add(mesh);assert.ok(live.size<=11);return mesh;},
    release(mesh){assert.ok(live.delete(mesh),'every mesh retired exactly once');released.push(mesh);},...config});
  return {stream,live,released};
}
test('prefetch stays bounded and a racing-speed seam consumes a prefetched section without a visible miss',()=>{
  const {stream,live}=harness();
  stream.update(3595,0,6);stream.prefetchNext();
  assert.deepEqual(stream.stats.visible,[34,35,0,1,2,3,4,5]);
  assert.equal(stream.stats.resident.length,9);
  for(let i=0;i<4;i++){stream.update(3595,130,6);stream.prefetchNext();}
  assert.equal(stream.stats.resident.length,11);
  const misses=stream.stats.visibleMisses;
  const visible=stream.update(3602,130,6);
  assert.deepEqual(visible.map(m=>m[0]),[35,0,1,2,3,4,5,6]);
  assert.equal(stream.stats.visibleMisses,misses);
  stream.prefetchNext();
  for(let s=3600;s<11000;s+=27){
    const meshes=stream.update(s,130,6);stream.prefetchNext();
    assert.equal(meshes.length,8);
    assert.ok(meshes.every(m=>live.has(m)));
    assert.equal(stream.bytes,live.size*4);
  }
  assert.ok(stream.stats.evictions>40);
  stream.dispose();stream.dispose();
  assert.equal(live.size,0);assert.equal(stream.bytes,0);
});
test('teleports, negative coordinates, backend distance changes and small circuits keep the full visible ring',()=>{
  const {stream}=harness();
  for(const [dist,speed,ahead] of [[0,90,6],[1661,0,3],[-155,120,6],[36100,132,3]]){
    const current=Math.floor(dist/100);
    const got=stream.update(dist,speed,ahead).map(m=>m[0]);
    assert.deepEqual(got,Array.from({length:ahead+2},(_,i)=>((current-1+i)%36+36)%36));
    assert.ok(stream.bytes<=11*4);
  }
  const tiny=harness({count:3}).stream;
  assert.deepEqual(tiny.update(0,130,6).map(m=>m[0]),[2,0,1]);
  tiny.prefetchNext();assert.equal(tiny.stats.resident.length,3);
  assert.throws(()=>stream.update(0,120,12),RangeError);
});
test('rival meshes enter and leave distant light level with hysteresis',()=>{
  assert.equal(rivalDetail(110,'full'),'full');
  assert.equal(rivalDetail(114,'full'),'lights');
  assert.equal(rivalDetail(95,'lights'),'lights');
  assert.equal(rivalDetail(89,'lights'),'full');
  assert.equal(rivalDetail(390,'full'),'lights');
  assert.equal(rivalDetail(400,'lights'),'culled');
  const mesh=makeRivalLights();assert.ok(mesh.length<makeVehicle(1).length*.09);
  assert.ok(mesh.some((v,i)=>i%11===9&&v===1));
});
test('WebGL adapter retires evicted buffers after submission and frees all remaining uploads on disposal',()=>{
  const handles=new Set(),uploaded=new Map(),deletions=[];let bound,id=0;
  const gl=new Proxy({createProgram:()=>({}),createShader:()=>({}),getProgramParameter:(_,p)=>p==='LINK_STATUS'?true:0,
    getShaderParameter:()=>true,createTexture:()=>({}),createBuffer(){const h={id:++id};handles.add(h);return h;},
    bindBuffer(_,v){bound=v;},bufferData(_,data){uploaded.set(data,bound);},deleteBuffer(h){assert.ok(handles.delete(h));deletions.push(h);}},
    {get(t,k){if(k in t)return t[k];if(k.toUpperCase()===k)return k;return ()=>{};}});
  const gpu=createGPU(gl),stream=new ChunkStream({count:12,size:10,capacity:5,
    load:id=>Float32Array.from({length:33},()=>id+1),release:mesh=>gpu.release(mesh)});
  const camera={eye:[0,0,0],right:[1,0,0],up:[0,1,0],forward:[0,0,1],lensX:1,lensY:1};
  const model={origin:camera.eye,x:camera.right,y:camera.up,z:camera.forward};
  const first=stream.update(0,0,2);
  gpu.render(camera,first.map(mesh=>({mesh,model})),80,60);stream.prefetchNext();
  const existing=first.map(m=>uploaded.get(m));assert.ok(existing.every(h=>handles.has(h)));
  const next=stream.update(50,80,2);
  assert.ok(existing.every(h=>deletions.includes(h)));
  gpu.render(camera,next.map(mesh=>({mesh,model})),80,60);stream.dispose();gpu.dispose();
  assert.equal(handles.size,0);
});

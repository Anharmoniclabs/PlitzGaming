import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createEngine} from '../site/engine/api/engine.js';
import {createRenderer} from '../site/games/slipstream/renderer.js';
import {CHUNK,PIECES} from '../site/games/slipstream/graphics/scene.js';
import {LENGTH} from '../site/games/slipstream/graphics/track.js';

const bytes=await readFile(new URL('../site/engine.wasm',import.meta.url));

// Supply a memory-only canvas target. Rasterization, projection, depth and streaming
// all run in the shipped renderer; backdrop drawing is intentionally ignored.
function canvasHost(){
  const width=72,height=40;
  const canvas={width,height,clientWidth:width,clientHeight:height,constructor:null};
  let frameCount=0,lastImage;
  const context={
    canvas,createLinearGradient:()=>({addColorStop(){}}),
    fillRect(){},save(){},beginPath(){},arc(){},clip(){},restore(){},
    moveTo(){},lineTo(){},closePath(){},fill(){},
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
    getImageData:(x,y,w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
    putImageData(image){frameCount++;lastImage=image.data;}
  };
  canvas.getContext=type=>type==='2d'?context:null;
  return {
    canvas,
    get frames(){return frameCount;},
    // Transparent untouched pixels let this check distinguish a drawn road from the backdrop.
    roadCoverage(){
      let drawn=0,samples=0;
      for(let y=Math.floor(height*.62);y<height;y++){
        for(let x=Math.floor(width*.31);x<width*.69;x++){
          samples++;
          if(lastImage[(y*width+x)*4+3])drawn++;
        }
      }
      return drawn/samples;
    }
  };
}

function checkVisible(stream,position){
  const current=Math.floor(position/CHUNK);
  const expected=[-1,0,1,2,3].map(offset=>(current+offset+PIECES)%PIECES);
  for(const id of expected)assert.ok(stream.visible.includes(id),`missing road section ${id} at ${position} m`);
  for(const id of stream.visible)assert.ok(stream.resident.includes(id),`unloaded visible section ${id}`);
  assert.equal(new Set(stream.visible).size,stream.visible.length);
  assert.equal(new Set(stream.resident).size,stream.resident.length);
  assert.ok(stream.resident.length<=stream.maxResident && stream.maxResident<=11);
}

test('two real Wasm race laps keep the road resident and drawn across high-speed seams',async()=>{
  const engine=await createEngine({bytes,seed:17,storage:null});
  const host=canvasHost(),renderer=createRenderer(host.canvas,engine);
  assert.equal(renderer.backend,'canvas2d');
  let state=engine.snapshot(),prior=state,lapSeams=0;
  let lastRendered=-Infinity,distanceAtFirstSeam,draws=0;
  function draw(snapshot){
    renderer.render({...snapshot,view:'race'},snapshot.time);
    checkVisible(renderer.diagnostics.stream,snapshot.s);
    assert.ok(host.roadCoverage()>.55,`missing road at ${snapshot.distance} m`);
    lastRendered=snapshot.distance;
    draws++;
  }
  try{
    draw(state);
    while(state.ticks<16000 && lapSeams<2){
      const curve=engine.trackCurve(state.s),lateralRate=(state.lateral-prior.lateral)*60;
      const steer=curve*state.speed**2*.27/(3.4*19)+(-5.1-state.lateral)*.1-lateralRate*.025;
      prior=state;
      engine.step(1,steer,0,state.boost>.38);
      state=engine.snapshot();
      if(state.s<prior.s){
        assert.ok(state.speed>80,'race crossed the seam at less than 80 m/s');
        draw(prior);
        draw(state);
        if(!lapSeams)distanceAtFirstSeam=state.distance;
        lapSeams++;
      }else if(state.distance-lastRendered>=90){
        draw(state);
      }
    }
    assert.equal(lapSeams,2);
    assert.ok(state.distance-distanceAtFirstSeam>LENGTH-3);
    assert.equal(host.frames,draws);
    const {stream}=renderer.diagnostics;
    assert.ok(stream.prefetches>0);
    assert.ok(stream.evictions>0);
    assert.ok(stream.bytes>0);
  }finally{
    renderer.dispose();
  }
  assert.equal(renderer.diagnostics.stream.resident.length,0);
  assert.equal(renderer.diagnostics.stream.bytes,0);
  renderer.render({...state,view:'race'},state.time);
  assert.equal(host.frames,draws);
});

test('a rival just across the seam uses the full model; distant rivals use lights and culling',async()=>{
  const engine=await createEngine({bytes,storage:null}),host=canvasHost();
  const renderer=createRenderer(host.canvas,engine),s=LENGTH-1;
  const opponents=[10,150,600].map((advance,id)=>({id,s:(s+advance)%LENGTH,lateral:id-1,speed:95,distance:s+advance}));
  try{
    renderer.render({...engine.snapshot(),s,distance:s,speed:132,view:'race',opponents,visible:7},1);
    const {stream,rivals}=renderer.diagnostics;
    checkVisible(stream,s);
    assert.equal(rivals.full,1);
    assert.equal(rivals.lights,1);
    assert.equal(rivals.culled,1);
    assert.equal(host.frames,1);
  }finally{
    renderer.dispose();
  }
});

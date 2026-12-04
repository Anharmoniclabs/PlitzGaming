// Verifies the geometry consumed by both presentation backends against the shipped Rust/Wasm engine.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createEngine} from '../site/engine.js';
import {buildTrack,LENGTH,roadPoint} from '../site/games/slipstream/track.js';
import {makeChunk,makePads,makeSignalParts} from '../site/games/slipstream/scene.js';
import {makeVehicle} from '../site/games/slipstream/vehicle.js';
import {createSoftware} from '../site/graphics/software.js';

const engine=await createEngine({bytes:await readFile(new URL('../site/engine.wasm',import.meta.url)),storage:null});
const track=buildTrack(engine);

test('engine curvature closes the 3D ribbon in position, tangent and elevation',()=>{
  assert.ok(track.closureError<.01);
  assert.ok(Math.abs(track.totalTurn-Math.PI*2)<.0001);
  const a=track.frame(-.01),b=track.frame(.01);
  assert.ok(Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)<.025);
  assert.ok(Math.hypot(a.fx-b.fx,a.fz-b.fz)<.001);
  for(let s=0;s<LENGTH;s+=17){
    const f=track.frame(s);
    assert.ok(Math.abs(Math.hypot(f.fx,f.fz)-1)<1e-9);
    const l=roadPoint(f,-8),r=roadPoint(f,8);
    assert.ok(Math.abs(Math.hypot(l[0]-r[0],l[2]-r[2])-16)<1e-9);
    assert.ok(Math.abs(f.y-engine.trackHeight(s))<1e-5);
  }
});
test('visible geometry follows the course and pad edits move the rendered pad',()=>{
  const a=makeChunk(track,0),b=makeVehicle(),parts=makeSignalParts();
  for(const mesh of [a,b,parts.arm,parts.flag,parts.spark]){
    assert.equal(mesh.length%33,0);assert.ok(mesh.length>0&&mesh.every(Number.isFinite));
  }
  const pad={id:1,s:320,lateral:-4,halfWidth:1.5,charge:.3};
  const first=makePads(track,[pad]),edited=makePads(track,[{...pad,lateral:4}]);
  assert.equal(first.length,edited.length);assert.ok(first.length>0);
  assert.ok(Math.abs(Math.hypot(edited[0]-first[0],edited[2]-first[2])-8)<.01);
  assert.deepEqual([...makePads(track,[])],[]);
});

test('software rasterizer retains nearer opaque surfaces in either draw order',()=>{
  // Minimal in-memory Canvas2D host. The rasterizer itself populates these pixels.
  const gradient={addColorStop(){}};
  let frame;
  const ctx={canvas:{constructor:null}, createLinearGradient:()=>gradient,
    fillRect(){},save(){},beginPath(){},arc(){},clip(){},restore(){},
    moveTo(){},lineTo(){},closePath(){},fill(){},
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
    getImageData:(x,y,w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(img){frame=img.data;}};
  const renderer=createSoftware(ctx),model={origin:[0,0,0],x:[1,0,0],y:[0,1,0],z:[0,0,1]};
  function layer(z,color){const points=[[-1,-1,z],[1,-1,z],[0,1,z]];
    return {model,mesh:Float32Array.from(points.flatMap(p=>[...p,0,0,-1,...color,1,0]))};}
  const cam={eye:[0,0,0],right:[1,0,0],up:[0,1,0],forward:[0,0,1],lensX:1,lensY:1};
  const front=layer(2,[1,0,0]),behind=layer(3,[0,0,1]);
  for(const items of [[front,behind],[behind,front]]){
    renderer.render(cam,items,48,48);const i=4*(24*48+24);
    assert.ok(frame[i]>frame[i+2]+150);assert.equal(frame[i+3],255);
  }
});

test('existing Slipstream module paths resolve to the game-owned implementations', async () => {
  const previousImports = {
    'renderer.js': ['createRenderer'],
    'graphics/course-materials.js': ['makeCourseMaterials', 'makePitMaterial'],
    'graphics/relay-gate.js': ['makeRelayGate'],
    'graphics/rival-lod.js': ['makeRivalLights', 'rivalDetail'],
    'graphics/scene.js': ['CHUNK', 'PIECES', 'makeChunk', 'makePads', 'makeShadow', 'makeSignalParts', 'padHalfWidth', 'padPaint'],
    'graphics/track.js': ['LENGTH', 'buildTrack', 'roadPoint'],
    'graphics/vehicle.js': ['makePlumes', 'makeVehicle'],
  };

  for (const [path, names] of Object.entries(previousImports)) {
    const legacy = await import('../site/' + path);
    const filename = path.split('/').pop();
    const current = await import('../site/games/slipstream/' + filename);
    for (const name of names) {
      assert.ok(name in legacy, path + ': missing export ' + name);
      assert.strictEqual(legacy[name], current[name]);
    }
  }
});

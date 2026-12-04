import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRigEngine, encodeRig} from '../site/engine/api/rig-engine.js';
import {parseGltf} from '../site/graphics/gltf.js';
import {makeGltfFixture} from '../scripts/create-studio-sample.mjs';
const bytes = await readFile(new URL('../site/engine.wasm', import.meta.url));
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-5, `${a} != ${b}`);

test('general Rust rig samples arbitrary 3D hierarchy, quaternion rotation, blending and copied frames', async () => {
  const engine = await createRigEngine({bytes});
  const nodes = [
    {parent:2,translation:[1,0,0]}, {parent:0,translation:[0,1,0]}, {translation:[0,0,2]},
    {parent:1,translation:[0,0,3]},
  ];
  engine.setRig(nodes);
  assert.equal(engine.nodeCount,4);
  engine.setAnimation({channels:[{node:2,path:'rotation',times:[0,2],values:[0,0,0,1, 0,0,1,0],interpolation:'LINEAR'}]});
  const pose=engine.sample(1,{loop:false});
  close(pose[12],0); close(pose[13],1); close(pose[14],2);
  close(pose[3*16+12],-1); close(pose[3*16+13],1);close(pose[3*16+14],5);
  const bind=engine.sample(1,{blend:0});close(bind[12],1);close(bind[13],0);
  close(pose[12],0); // sampling another frame did not mutate the retained frame
  assert.deepEqual(engine.sample(3),pose);
});

test('rig replacement is atomic; invalid hierarchy, times and unsupported targets preserve the working rig', async () => {
  const engine = await createRigEngine({bytes});
  engine.setRig([{translation:[2,3,4]}]);
  const baseline=engine.sample(0);
  assert.throws(()=>engine.setRig([{parent:1},{parent:0}]), /Invalid/);
  assert.throws(()=>engine.setAnimation({channels:[{node:0,path:'translation',times:[1,1],values:[0,0,0,1,0,0]}]}), /Invalid/);
  assert.throws(()=>engine.setAnimation({channels:[{node:0,path:'weights',times:[0],values:[1]}]}), /Invalid/);
  assert.deepEqual(engine.sample(0),baseline);
  assert.throws(()=>encodeRig([{translation:[Infinity,0,0]}]), /Invalid/);
  assert.throws(()=>engine.setRig([{scale:[1e30,1e30,1e30]},{parent:0,scale:[1e30,1e30,1e30]}]), /Invalid/);
  assert.deepEqual(engine.sample(0),baseline);
});

test('matrix nodes, STEP clips, scale animation and independent WASM instances remain correct', async () => {
  const a=await createRigEngine({bytes}), b=await createRigEngine({bytes});
  a.setRig([{matrix:[1,0,0,0,0,1,0,0,0,0,1,0,5,6,7,1]}, {parent:0}]);
  a.setAnimation({channels:[{node:1,path:'scale',times:[0,1],values:[1,1,1,2,3,4],interpolation:'STEP'}]});
  b.setRig([{}]);
  close(a.sample(.5,{loop:false})[16],1);close(a.sample(1,{loop:false})[16],2);
  close(a.sample(1,{loop:false})[16+5],3);close(a.sample(1,{loop:false})[16+10],4);
  close(a.sample(1,{loop:false})[16+12],5);close(b.sample(0)[12],0);
  assert.throws(()=>a.setAnimation({channels:[{node:0,path:'translation',times:[0],values:[1,0,0]}]}), /Invalid/);
});

test('textured skinned GLB import runs its three-joint clip through Rust with the expected inverse-bind deformation', async () => {
  const model=parseGltf(makeGltfFixture());
  const engine=await createRigEngine({bytes});
  engine.setRig(model.nodes);
  const bind=engine.sample(0);
  model.nodes.forEach((node,index)=>node.worldMatrix.forEach((value,lane)=>close(bind[index*16+lane],value)));
  engine.setAnimation(model.animations[0]);
  const pose=engine.sample(1,{loop:false});
  const skin=model.skins[0],tip=skin.joints[2];
  const transform=(matrix,point)=>[0,1,2].map(row=>matrix[row]*point[0]+matrix[4+row]*point[1]+matrix[8+row]*point[2]+matrix[12+row]);
  const local=transform(skin.inverseBindMatrices.subarray(32,48),[.55,3,0]);
  const deformed=transform(pose.subarray(tip*16,tip*16+16),local);
  const angle=Math.PI/7;
  close(deformed[0],.55+.12*Math.cos(angle)-Math.sin(angle));
  close(deformed[1],2+.12*Math.sin(angle)+Math.cos(angle));
  close(deformed[2],0);
  assert.deepEqual(engine.sample(1,{blend:0}),bind);
  assert.ok(model.images[0].bytes.length>0, 'embedded texture survived the same import');
});

test('CUBICSPLINE channels evaluate Hermite tangents in the shipped WASM', async () => {
  const engine=await createRigEngine({bytes});engine.setRig([{}]);
  engine.setAnimation({channels:[{node:0,path:'translation',interpolation:'CUBICSPLINE',times:[0,1],
    values:[0,0,0, 0,0,0, 0,0,0, 0,0,0, 4,0,0, 0,0,0]}]});
  close(engine.sample(.5,{loop:false})[12],2);
  close(engine.sample(1,{loop:false})[12],4);
});

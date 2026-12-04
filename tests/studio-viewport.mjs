import test from 'node:test';
import assert from 'node:assert/strict';
import { skinPrimitive, multiplyMatrices, transformPoint } from '../site/studio/studio-viewport.js';

const identity = () => new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
const primitive = () => ({positions:new Float32Array([0,0,0,1,0,0,0,1,0]), normals:new Float32Array([0,0,1,0,0,1,0,0,1]), uvs:new Float32Array([0,0,1,0,0,1]), indices:new Uint32Array([0,1,2]), joints:new Uint16Array([0,1,0,0,0,1,0,0,0,1,0,0]), weights:new Float32Array([.5,.5,0,0,.5,.5,0,0,.5,.5,0,0])});

test('3D skinning blends joint transforms and preserves a retained mesh identity across animation frames',()=>{
  const source=primitive(),inverse=new Float32Array(32),worlds=new Float32Array(32);
  inverse.set(identity());inverse.set(identity(),16);worlds.set(identity());worlds.set(identity(),16);worlds[28]=4;worlds[29]=2;worlds[30]=6;
  const skin={joints:[0,1],inverseBindMatrices:inverse};
  const mesh=skinPrimitive(source,skin,worlds);
  assert.deepEqual(Array.from(mesh.vertices.subarray(0,3)),[2,1,3]);
  assert.deepEqual(Array.from(mesh.vertices.subarray(11,14)),[3,1,3]);
  assert.deepEqual(Array.from(mesh.vertices.subarray(9,11)),[0,0]);
  worlds[28]=8;
  assert.equal(skinPrimitive(source,skin,worlds,mesh),mesh);
  assert.equal(mesh.version,2);
  assert.deepEqual(Array.from(mesh.vertices.subarray(0,3)),[4,1,3]);
  assert.deepEqual(Array.from(source.positions),[0,0,0,1,0,0,0,1,0]);
});

test('inverse bind matrices cancel bind transforms and normals account for nonuniform scaling',()=>{
  const source=primitive();source.weights.fill(0);for(let i=0;i<3;i++){source.weights[i*4]=1;source.normals.set([Math.SQRT1_2,Math.SQRT1_2,0],i*3);}
  const world=identity();world[0]=2;world[12]=6;
  const inverse=identity();inverse[12]=-3;
  const mesh=skinPrimitive(source,{joints:[0],inverseBindMatrices:inverse},world);
  assert.ok(Math.abs(mesh.vertices[0])<1e-6,'bind translation is cancelled');
  assert.ok(Math.abs(mesh.vertices[3]-1/Math.sqrt(5))<1e-6);
  assert.ok(Math.abs(mesh.vertices[4]-2/Math.sqrt(5))<1e-6);
});

test('column-major composition applies child translation through parent rotation',()=>{
  const parent=new Float32Array([0,1,0,0,-1,0,0,0,0,0,1,0,3,4,5,1]);
  const child=identity();child[12]=2;
  assert.deepEqual(transformPoint(multiplyMatrices(parent,child),0,0,0),[3,6,5]);
});

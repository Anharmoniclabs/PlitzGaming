import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {cookGltf} from '../scripts/cook-gltf.mjs';
import {readProp} from '../site/graphics/prop-mesh.js';
import {STRIDE} from '../site/graphics/mesh.js';

function fixture() {
 const binary=Buffer.alloc(3*28+6);
 [[0,0,0],[1,0,0],[0,1,1]].forEach((p,i)=>{
   p.concat([0,-Math.SQRT1_2,Math.SQRT1_2]).forEach((v,j)=>binary.writeFloatLE(v,i*28+4+j*4));
 });
 [0,1,2].forEach((i,n)=>binary.writeUInt16LE(i,84+n*2));
 const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],
   nodes:[{children:[1],translation:[1,2,3]},{mesh:0,scale:[1,2,1]}],
   meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1},indices:2}]}],
   buffers:[{byteLength:binary.length,uri:'data:application/octet-stream;base64,'+binary.toString('base64')}],
   bufferViews:[{buffer:0,byteLength:84,byteStride:28},{buffer:0,byteOffset:84,byteLength:6}],
   accessors:[{bufferView:0,byteOffset:4,componentType:5126,count:3,type:'VEC3'},
     {bufferView:0,byteOffset:16,componentType:5126,count:3,type:'VEC3'},
     {bufferView:1,componentType:5123,count:3,type:'SCALAR'}]};
 return {doc,binary};
}
function toGlb(doc,binary){
 const d=structuredClone(doc);delete d.buffers[0].uri;
 const raw=Buffer.from(JSON.stringify(d)),json=Buffer.alloc((raw.length+3)&~3,32),bin=Buffer.alloc((binary.length+3)&~3);
 raw.copy(json);binary.copy(bin);const out=Buffer.alloc(28+json.length+bin.length);
 out.write('glTF');out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);
 out.writeUInt32LE(json.length,12);out.write('JSON',16);json.copy(out,20);const i=20+json.length;
 out.writeUInt32LE(bin.length,i);out.writeUInt32LE(0x004e4942,i+4);bin.copy(out,i+8);return out;
}
const cook=doc=>cookGltf(Buffer.from(JSON.stringify(doc)));
test('equivalent interleaved glTF and padded GLB bake identical indexed vertices and inverse-transpose normals',async()=>{
 const {doc,binary}=fixture(),first=await cook(doc);
 assert.deepEqual(first,await cookGltf(toGlb(doc,binary)));
 assert.deepEqual(first,await cook(doc));
 const mesh=readProp(first);
 assert.deepEqual([...mesh.slice(2*STRIDE,2*STRIDE+3)],[1,4,4]);
 assert.ok(Math.abs(mesh[4]+1/Math.sqrt(5))<1e-6);
 assert.ok(Math.abs(mesh[5]-2/Math.sqrt(5))<1e-6);
 delete doc.meshes[0].primitives[0].attributes.NORMAL;
 const face=readProp(await cook(doc));
 assert.ok(Math.abs(mesh[4]-face[4])<1e-6&&Math.abs(mesh[5]-face[5])<1e-6);
});
test('invalid index, stride, backing bytes, normals and scene references fail cooking',async()=>{
 for(const mut of [
   ({doc})=>{doc.bufferViews[0].byteStride=17;},
   ({doc})=>{doc.bufferViews[1].byteLength=3;},
   ({doc})=>{doc.buffers[0].byteLength+=1;},
   ({doc})=>{doc.nodes[1].children=[0];},
   ({doc,binary})=>{binary.writeUInt16LE(44,84);doc.buffers[0].uri='data:application/octet-stream;base64,'+binary.toString('base64');},
   ({doc,binary})=>{binary.fill(0,16,28);doc.buffers[0].uri='data:application/octet-stream;base64,'+binary.toString('base64');},
 ]){
   const f=fixture();mut(f);await assert.rejects(()=>cook(f.doc));
 }
});
test('shipped pit marker matches its authored glTF byte for byte and detects damaged content',async()=>{
 const source=await readFile(new URL('../assets/props/pit-marker.gltf',import.meta.url));
 const cooked=await readFile(new URL('../site/assets/pit-marker.pmsh',import.meta.url));
 assert.deepEqual(await cookGltf(source),cooked);
 const mesh=readProp(cooked);assert.ok(mesh.length>100*STRIDE);
 assert.ok(mesh.some((v,i)=>i%STRIDE===9&&v>.3));
 const bad=Buffer.from(cooked);bad[bad.length-1]^=1;assert.throws(()=>readProp(bad));
 assert.throws(()=>readProp(cooked.subarray(0,14)));
});

test('packed and expanded prop formats produce identical renderer input in its original draw order', async()=>{
  const {decodeProp}=await import('../site/graphics/prop-mesh.js');
  const source=await readFile(new URL('../assets/props/pit-marker.gltf',import.meta.url));
  const baseline=await readFile(new URL('../site/assets/pit-marker.pmsh',import.meta.url));
  const optimized=await readFile(new URL('../site/assets/pit-marker.meshopt.pmsh',import.meta.url));
  assert.deepEqual(await cookGltf(source,'.',{meshopt:true}),optimized);
  assert.deepEqual(await decodeProp(optimized),readProp(baseline));
  assert.ok(optimized.length<baseline.length);
  const {doc,binary}=fixture();
  assert.deepEqual(await cookGltf(Buffer.from(JSON.stringify(doc)),'.',{meshopt:true}),
                   await cookGltf(toGlb(doc,binary),'.',{meshopt:true}));
  const bounds=Buffer.from(optimized);bounds.writeUInt32LE(0xffffffff,12);
  await assert.rejects(()=>decodeProp(bounds),/payload/);
  for(const invalid of [optimized.subarray(0,27),optimized.subarray(0,-1)]){
    await assert.rejects(()=>decodeProp(invalid),/Invalid PM02/);
  }
  const damage=Buffer.from(optimized);damage[damage.length-1]^=1;
  await assert.rejects(()=>decodeProp(damage),/payload/);
});

test('both browser asset selections download and return the marker from the requested pack', async t=>{
  const {loadPitMarker}=await import('../site/graphics/prop-mesh.js');
  const seen=[];
  t.mock.method(globalThis,'fetch',async url=>{
    seen.push(url.pathname.split('/').pop());
    return new Response(await readFile(url));
  });
  const legacy=await loadPitMarker(),packed=await loadPitMarker({meshopt:true});
  assert.deepEqual(seen,['pit-marker.pmsh','pit-marker.meshopt.pmsh']);
  assert.deepEqual(packed,legacy);
});

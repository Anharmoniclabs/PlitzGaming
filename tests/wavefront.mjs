import assert from 'node:assert/strict';
import test from 'node:test';
import {parseOBJ,parseMTL} from '../site/graphics/wavefront.js';

const triangle='v 0 0 0\nv 2 0 0\nv 0 2 0\n';
const quad=triangle+'v 2 2 0\n';
const xyz=(mesh,index)=>Array.from(mesh.vertices.slice(index*11,index*11+3));
const normal=(mesh,index)=>Array.from(mesh.vertices.slice(index*11+3,index*11+6));
const uv=(mesh,index)=>Array.from(mesh.vertices.slice(index*11+9,index*11+11));
const rgb=(mesh,index)=>Array.from(mesh.vertices.slice(index*11+6,index*11+9));

test('triangulated materials keep a UV seam, normal directions and draw bounds',()=>{
  const obj=parseOBJ(`\ufeffmtllib "city materials.mtl" second.mtl\r\n${quad}
    v 10 10 10 # unused vertex beyond visible bounds
    vt 0 .25
    vt 1 1
    vt .25 .5
    vn 0 0 1e2
    usemtl painted steel
    f 1/1/1 2/2/1 3/3/1
    f 2/1/1 4/2/1 3/3/1
    usemtl other
    f -5//-1 -4//-1 -3//-1`);
  assert.deepEqual(obj.parts.map(p=>p.material),['painted steel','other']);
  assert.deepEqual(obj.bounds,{min:[0,0,0],max:[2,2,0]});
  assert.deepEqual(obj.materialLibraries,['city materials.mtl','second.mtl']);
  assert.equal(obj.triangles,3);
  assert.equal(obj.sourceVertexCount,5);
  assert.equal(obj.vertexCount,8);
  const [part,other]=obj.parts;
  assert.deepEqual([...part.mesh.indices],[0,1,2,3,4,2]);
  assert.deepEqual(uv(part.mesh,0),[0,.75]);
  assert.deepEqual(uv(part.mesh,1),[1,0]);
  assert.deepEqual(xyz(part.mesh,1),xyz(part.mesh,3));
  assert.deepEqual(normal(other.mesh,2),[0,0,1]);
  assert.deepEqual(rgb(other.mesh,0),[1,1,1]);
});

test('relative indices are resolved as of each face, quads keep original winding',()=>{
  const obj=parseOBJ(quad+'f -4 -3 -1 -2\nv 4 0 0\nf -5 -1 -3\n');
  assert.deepEqual(obj.parts.map(p=>p.material),['']);
  const mesh=obj.parts[0].mesh;
  assert.equal(obj.triangles,3);
  assert.deepEqual([...mesh.indices],[0,1,2,0,2,3,4,5,6]);
  assert.deepEqual(normal(mesh,0),[0,0,1]);
  assert.deepEqual(xyz(mesh,5),[4,0,0]);
  assert.deepEqual(uv(mesh,4),[0,0]);
  // A concave quad needs the other diagonal to keep both triangles inside.
  const concave=parseOBJ('v 0 0 0\nv 1 .2 0\nv 2 0 0\nv 1 2 0\nf 1 2 3 4');
  assert.deepEqual([...concave.parts[0].mesh.indices],[0,1,3,1,2,3]);
  assert.deepEqual(normal(concave.parts[0].mesh,3),[0,0,1]);
});

test('RGB vertices retain normalized and byte palettes, including near-black entries',()=>{
  const file=colors=>parseOBJ(`v 0 0 0 ${colors[0]}\nv 1 0 0 ${colors[1]}\nv 0 1 0\nf 1 2 3`).parts[0].mesh;
  const normalized=file(['.5 .75 1','.125 1 0']);
  assert.deepEqual(rgb(normalized,0),[.5,.75,1]);
  assert.deepEqual(rgb(normalized,1),[.125,1,0]);
  const bytes=file(['1 0 0','255 0 128']);
  assert.deepEqual(rgb(bytes,0),[Math.fround(1/255),0,0]);
  assert.deepEqual(rgb(bytes,1),[1,0,Math.fround(128/255)]);
  assert.deepEqual(rgb(bytes,2),[1,1,1]);
});

test('real RGB/alpha arrays and opaque file references are returned from MTL',()=>{
  const mtl=parseMTL(`newmtl Gold Trim
    Kd .48 .62 .81 # a matte base tint
    d -halo .75
    map_Kd -s 1 1 1 -clamp on textures/metal gold.png
    newmtl Body
    map_Kd "material/verified local.png"
    Tr .25
    Kd .34
    newmtl No texture`);
  assert.ok(mtl instanceof Map);
  assert.deepEqual(mtl.get('Gold Trim'),{color:[.48,.62,.81,.75],diffuseMap:'textures/metal gold.png'});
  assert.deepEqual(mtl.get('Body'),{color:[.34,.34,.34,.75],diffuseMap:'material/verified local.png'});
  assert.deepEqual(mtl.get('No texture'),{color:[1,1,1,1],diffuseMap:null});
});

test('malformed data receives a source line; empty models and bad faces fail closed',()=>{
  for(const face of ['1 2 0','1 2 40','-4 2 1','1 2 1','1// 2 3','1/1 2 3','1///1 2 3','1.0 2 3','1 2 3 2 1']){
    assert.throws(()=>parseOBJ(triangle+'f '+face),/OBJ line 4:/);
  }
  assert.throws(()=>parseOBJ(quad+'f 1 2 3 4'),/quad|degenerate/i);
  assert.throws(()=>parseOBJ(triangle),/no polygon faces/);
  assert.throws(()=>parseOBJ('v 0 NaN 0\n'),/OBJ line 1/);
  assert.throws(()=>parseOBJ('v 0 0 1e60\n'),/Invalid number/);
  assert.throws(()=>parseOBJ('vn 0 0 0\n'),/normal/);
  assert.throws(()=>parseMTL('Kd 1 0 0'),/newmtl/);
  assert.throws(()=>parseMTL('newmtl Anodized\nmap_Kd -s'),/line 2/);
  assert.throws(()=>parseMTL('newmtl Anodized\nTr 2'),/Opacity/);
});

// Offline glTF 2/GLB static-prop cooker. Run with Node, without dependencies.
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {checksum,HEADER,MAX_VERTICES} from '../site/graphics/prop-mesh.js';
import {STRIDE,sub,cross,dot} from '../site/graphics/mesh.js';

function requireValue(ok,text){if(!ok)throw Error(text);}
const integer = v=>Number.isSafeInteger(v)&&v>=0;
function at(array,i,name) {
  requireValue(Array.isArray(array)&&integer(i)&&i<array.length,`Missing ${name} ${i}.`); return array[i];
}
function numberVector(v,n,name){
  requireValue(Array.isArray(v)&&v.length===n&&v.every(Number.isFinite),`Invalid ${name}.`);return v;
}
function normalized(n){
  const len=Math.hypot(...n); requireValue(Number.isFinite(len)&&len>1e-12,'Degenerate triangle, transform or normal.');
  return n.map(v=>v/len);
}
const ID=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
function multiply(a,b) {
  return b.map((_,i)=>{const col=i>>2,row=i%4;let x=0;for(let k=0;k<4;k++)x+=a[row+k*4]*b[col*4+k];return x;});
}
function transform(node) {
  if(node.matrix){
    requireValue(!('translation' in node||'rotation' in node||'scale' in node),'Node mixes matrix and TRS.');
    const m=numberVector(node.matrix,16,'node matrix');
    requireValue(m[3]===0&&m[7]===0&&m[11]===0&&m[15]===1,'Expected affine node matrix.');return m;
  }
  const t=numberVector(node.translation??[0,0,0],3,'translation'),s=numberVector(node.scale??[1,1,1],3,'scale');
  const q=numberVector(node.rotation??[0,0,0,1],4,'rotation');
  requireValue(Math.abs(Math.hypot(...q)-1)<.0001,'Rotation must be a unit quaternion.');
  const [x,y,z,w]=q;
  return [[1-2*(y*y+z*z),2*(x*y+z*w),2*(x*z-y*w),0],[2*(x*y-z*w),1-2*(x*x+z*z),2*(y*z+x*w),0],
    [2*(x*z+y*w),2*(y*z-x*w),1-2*(x*x+y*y),0]].flatMap((v,i)=>v.map(n=>n*s[i])).concat(t,1);
}
function parseFile(bytes) {
  if(bytes.length<4||bytes.toString('ascii',0,4)!=='glTF')return {doc:JSON.parse(bytes.toString('utf8'))};
  requireValue(bytes.length>=20&&bytes.readUInt32LE(4)===2&&bytes.readUInt32LE(8)===bytes.length,'Invalid GLB header.');
  let doc,bin;
  for(let i=12;i<bytes.length;){
    requireValue(i+8<=bytes.length,'Truncated GLB chunk header.');
    const size=bytes.readUInt32LE(i),type=bytes.readUInt32LE(i+4),start=i+8;
    requireValue(size%4===0&&start+size<=bytes.length,'Invalid GLB chunk length.');
    if(!doc) {
      requireValue(type===0x4e4f534a,'First GLB chunk must be JSON.');
      doc=JSON.parse(bytes.toString('utf8',start,start+size));
    }else if(type===0x004e4942){
      requireValue(!bin,'Multiple GLB binary chunks.');bin=bytes.subarray(start,start+size);
    }
    i=start+size;
  }
  return {doc,bin};
}
async function getBuffers(doc,bin,baseDir) {
  return Promise.all((doc.buffers??[]).map(async(b,i)=>{
    let bytes;
    if(b.uri===undefined){requireValue(i===0&&bin,'Missing GLB buffer.');bytes=bin;}
    else if(/^data:(application\/octet-stream|application\/gltf-buffer);base64,/.test(b.uri)){
      const payload=b.uri.slice(b.uri.indexOf(',')+1);
      requireValue(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload),'Invalid embedded buffer.');
      bytes=Buffer.from(payload,'base64');
    }else{
      const url=new URL(b.uri,pathToFileURL(resolve(baseDir)+ '/'));
      requireValue(url.protocol==='file:'&&!url.search&&!url.hash,'Expected local .bin asset.');
      bytes=await readFile(fileURLToPath(url));
    }
    requireValue(integer(b.byteLength)&&b.byteLength>0&&bytes.length>=b.byteLength,'Truncated glTF buffer.');
    if(b.uri===undefined)requireValue(bytes.length-b.byteLength<=3,'Invalid GLB BIN padding.');
    return bytes.subarray(0,b.byteLength);
  }));
}
const COMPONENT={
  5121:{size:1,read:'readUInt8',max:255},5123:{size:2,read:'readUInt16LE',max:65535},
  5125:{size:4,read:'readUInt32LE',max:4294967295},5126:{size:4,read:'readFloatLE'}
};
function makeReader(doc,buffers,index,role) {
  const a=at(doc.accessors,index,'accessor'), view=at(doc.bufferViews,a.bufferView,'bufferView');
  requireValue(!a.sparse,'Sparse accessors are unsupported in static props.');
  const comp=COMPONENT[a.componentType], lanes={SCALAR:1,VEC3:3,VEC4:4}[a.type];
  const isIndex=role==='indices',isColor=role==='COLOR_0';
  requireValue(comp&&lanes&&integer(a.count)&&a.count>0&&a.count<=MAX_VERTICES,'Invalid accessor.');
  if(isIndex)requireValue(lanes===1&&a.componentType!==5126&&!a.normalized&&view.byteStride===undefined,'Invalid index accessor.');
  else if(isColor)requireValue(lanes>=3&&(a.componentType===5126||((a.componentType===5121||a.componentType===5123)&&a.normalized)),'Invalid COLOR_0.');
  else requireValue(lanes===3&&a.componentType===5126&&!a.normalized,`Expected float VEC3 ${role}.`);
  const b=at(buffers,view.buffer,'buffer'),vo=view.byteOffset??0,ao=a.byteOffset??0,packed=comp.size*lanes;
  const stride=view.byteStride??packed,start=vo+ao;
  requireValue(integer(view.byteLength)&&integer(vo)&&integer(ao)&&vo+view.byteLength<=b.length,'Buffer view out of bounds.');
  if(view.byteStride!==undefined)requireValue(integer(stride)&&stride>=4&&stride<=252&&stride%4===0,'Invalid vertex stride.');
  requireValue(ao%comp.size===0&&start%comp.size===0&&stride>=packed&&ao+(a.count-1)*stride+packed<=view.byteLength,'Accessor is misaligned or out of bounds.');
  return {count:a.count,read(i){
     requireValue(integer(i)&&i<a.count,'Vertex index out of range.');
     const out=[];for(let k=0;k<lanes;k++){
       const v=b[comp.read](start+i*stride+k*comp.size);requireValue(Number.isFinite(v),'Non-finite attribute.');
       out.push(a.normalized?v/comp.max:v);
     }return out;
  }};
}
const sRGB=x=>x<=.0031308?12.92*x:1.055*Math.pow(x,1/2.4)-.055;
function material(doc,i) {
  const m=i===undefined?{}:at(doc.materials,i,'material'),pbr=m.pbrMetallicRoughness??{};
  requireValue(!pbr.baseColorTexture&&!pbr.metallicRoughnessTexture&&!m.normalTexture&&!m.emissiveTexture&&!m.occlusionTexture,'Texture material requires a textured pipeline.');
  requireValue((m.alphaMode??'OPAQUE')==='OPAQUE','Static props support opaque materials.');
  const base=numberVector(pbr.baseColorFactor??[1,1,1,1],4,'base color').slice(0,3);
  const emissive=numberVector(m.emissiveFactor??[0,0,0],3,'emissive color');
  requireValue([...base,...emissive].every(x=>x>=0&&x<=1),'Material factor out of range.');
  return {base,emissive,light:Math.max(...emissive)};
}
export async function cookGltf(input,baseDir='.',{meshopt=false}={}) {
  const {doc,bin}=parseFile(Buffer.from(input));
  requireValue(doc.asset?.version==='2.0','Expected glTF 2.0.');
  requireValue(!doc.extensionsRequired?.length&&!doc.skins?.length&&!doc.animations?.length,'Expected a static glTF without required extensions, skins or animation.');
  const buffers=await getBuffers(doc,bin,baseDir),out=[],seen=new Set();
  function emitPrimitive(p,matrix){
    requireValue((p.mode??4)===4&&!p.targets,'Expected triangle-list static mesh.');
    const pos=makeReader(doc,buffers,p.attributes.POSITION,'POSITION');
    const normals=p.attributes.NORMAL===undefined?null:makeReader(doc,buffers,p.attributes.NORMAL,'NORMAL');
    const color=p.attributes.COLOR_0===undefined?null:makeReader(doc,buffers,p.attributes.COLOR_0,'COLOR_0');
    requireValue((!normals||normals.count===pos.count)&&(!color||color.count===pos.count),'Attribute count mismatch.');
    const idx=p.indices===undefined?null:makeReader(doc,buffers,p.indices,'indices'),count=idx?.count??pos.count;
    requireValue(count%3===0&&out.length/STRIDE+count<=MAX_VERTICES,'Invalid triangle count.');
    const mat=material(doc,p.material),axes=[matrix.slice(0,3),matrix.slice(4,7),matrix.slice(8,11)];
    const invT=[cross(axes[1],axes[2]),cross(axes[2],axes[0]),cross(axes[0],axes[1])],det=dot(axes[0],invT[0]);
    requireValue(Math.abs(det)>1e-12,'Singular mesh transform.');
    for(let k=0;k<count;k+=3){
      const ids=[0,1,2].map(n=>idx?idx.read(k+n)[0]:k+n);
      if(det<0)[ids[1],ids[2]]=[ids[2],ids[1]];
      const ps=ids.map(id=>{const v=pos.read(id);return axes[0].map((_,j)=>matrix[12+j]+axes[0][j]*v[0]+axes[1][j]*v[1]+axes[2][j]*v[2]);});
      const face=normalized(cross(sub(ps[1],ps[0]),sub(ps[2],ps[0])));
      ids.forEach((id,j)=>{
        const raw=normals?.read(id),normal=raw?normalized(axes[0].map((_,n)=>(invT[0][n]*raw[0]+invT[1][n]*raw[1]+invT[2][n]*raw[2])/det)):face;
        const vc=color?.read(id)??[1,1,1];
        requireValue(vc.every(v=>v>=0&&v<=1),'COLOR_0 out of range.');
        const rgb=mat.base.map((x,n)=>sRGB(Math.min(1,Math.max(x*vc[n],mat.emissive[n]))));
        out.push(...ps[j],...normal,...rgb,mat.light,0);
      });
    }
  }
  function node(i,world,depth){
    requireValue(depth<256&&!seen.has(i),'Cyclic or multiply-parented glTF node.');
    seen.add(i);const n=at(doc.nodes,i,'node'),local=multiply(world,transform(n));
    if(n.mesh!==undefined){const mesh=at(doc.meshes,n.mesh,'mesh');for(const p of mesh.primitives)emitPrimitive(p,local);}
    for(const c of n.children??[])node(c,local,depth+1);
  }
  const scene=at(doc.scenes,doc.scene??0,'scene');for(const i of scene.nodes??[])node(i,ID,0);
  requireValue(out.length>0,'No triangle mesh in scene.');
  const result=Buffer.alloc(HEADER+out.length*4);
  result.write('PM01');result.writeUInt16LE(1,4);result.writeUInt16LE(STRIDE*4,6);result.writeUInt32LE(out.length/STRIDE,8);
  out.forEach((x,i)=>{requireValue(Number.isFinite(Math.fround(x)),'Invalid cooked vertex.');result.writeFloatLE(x,HEADER+i*4);});
  result.writeUInt32LE(checksum(result.subarray(HEADER)),12);
  if (!meshopt) return result;
  const {packProp} = await import('./pack-prop.mjs');
  return packProp(result.subarray(HEADER));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const args=process.argv.slice(2);
  const meshopt=args[0]==='--meshopt';
  if(meshopt)args.shift();
  const [input,output]=args;
  if(args.length!==2||!input||!output)throw Error('Usage: node scripts/cook-gltf.mjs [--meshopt] scene.gltf|scene.glb output.pmsh');
  const bytes=await cookGltf(await readFile(input),dirname(resolve(input)),{meshopt});
  await writeFile(output,bytes);
  console.log(`Cooked ${bytes.readUInt32LE(8)/3} triangles into ${output} (${bytes.length} bytes).`);
}

// PM01 is little-endian: magic, version (u16), stride bytes (u16), count (u32),
// FNV-1a over the vertex payload (u32), then engine triangle-list vertices.
import { STRIDE } from './mesh.js';
export const HEADER = 16;
export const INDEXED_HEADER = 28;
export const MAX_VERTICES = 1_000_000;
export function checksum(bytes) {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}
export function readProp(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEADER || data.getUint32(0) !== 0x504d3031 ||
      data.getUint16(4,true) !== 1 || data.getUint16(6,true) !== STRIDE * 4) {
    throw Error('Invalid PM01 mesh header.');
  }
  const count = data.getUint32(8,true);
  if (!count || count % 3 || count > MAX_VERTICES || bytes.length !== HEADER + count * STRIDE * 4 ||
      data.getUint32(12,true) !== checksum(bytes.subarray(HEADER))) throw Error('Invalid PM01 mesh payload.');
  const vertices = new Float32Array(count*STRIDE);
  for (let i = 0; i < vertices.length; i++) {
    const n = data.getFloat32(HEADER + i*4,true);
    if (!Number.isFinite(n)) throw Error('Non-finite PM01 vertex.');
    vertices[i] = n;
  }
  return vertices;
}
// PM02 adds the expanded and unique vertex counts, encoded stream sizes and
// payload checksum. Decode once at load time to the renderer’s existing layout.
export async function decodeProp(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (bytes.length < 4 || view.getUint32(0) !== 0x504d3032) return readProp(bytes);
  if (bytes.length < INDEXED_HEADER || view.getUint16(4,true)!==2 || view.getUint16(6,true)!==STRIDE*4)
    throw Error('Invalid PM02 mesh header.');
  const count=view.getUint32(8,true), unique=view.getUint32(12,true);
  const vsize=view.getUint32(16,true), isize=view.getUint32(20,true);
  if (!count || count%3 || count>MAX_VERTICES || !unique || unique>count || !vsize || !isize ||
      INDEXED_HEADER+vsize+isize!==bytes.length ||
      view.getUint32(24,true)!==checksum(bytes.subarray(INDEXED_HEADER))) throw Error('Invalid PM02 mesh payload.');
  const {MeshoptDecoder}=await import('./vendor/meshopt-decoder-0.23.0.mjs');
  await MeshoptDecoder.ready;
  const data=new Uint8Array(unique*STRIDE*4), indexBytes=new Uint8Array(count*4);
  const split=INDEXED_HEADER+vsize;
  MeshoptDecoder.decodeVertexBuffer(data,unique,STRIDE*4,bytes.subarray(INDEXED_HEADER,split));
  MeshoptDecoder.decodeIndexSequence(indexBytes,count,4,bytes.subarray(split));
  const floats=new DataView(data.buffer), indices=new DataView(indexBytes.buffer);
  const vertices=new Float32Array(unique*STRIDE);
  for(let i=0;i<vertices.length;i++){
    const value=floats.getFloat32(i*4,true);
    if(!Number.isFinite(value))throw Error('Non-finite PM02 vertex.');
    vertices[i]=value;
  }
  const expanded=new Float32Array(count*STRIDE);
  for(let i=0;i<count;i++) {
    const index=indices.getUint32(i*4,true);
    if(index>=unique) throw Error('PM02 vertex index out of range.');
    const start=index*STRIDE;
    expanded.set(vertices.subarray(start,start+STRIDE),i*STRIDE);
  }
  return expanded;
}
export async function loadPitMarker({meshopt=false}={}) {
  const url=meshopt?new URL('../assets/pit-marker.meshopt.pmsh',import.meta.url):new URL('../assets/pit-marker.pmsh',import.meta.url);
  const response = await fetch(url);
  if (!response.ok) throw Error(`Pit marker download failed (HTTP ${response.status}).`);
  return decodeProp(new Uint8Array(await response.arrayBuffer()));
}

// Lossless PM02 storage. The original triangle order, winding and all vertex bits
// survive decoding, including triangles that share positions but differ at seams.
import { MeshoptEncoder } from './vendor/meshopt-encoder-0.23.0.mjs';
import { checksum, INDEXED_HEADER } from '../site/graphics/prop-mesh.js';
import { STRIDE } from '../site/graphics/mesh.js';

export async function packProp(source) {
  await MeshoptEncoder.ready;
  const size = STRIDE * 4;
  const count = source.length / size;
  if (!Number.isInteger(count) || !count || count%3) throw Error('Expected packed triangle vertices.');
  const first = new Map();
  const unique = [];
  const indices = new Uint32Array(count);
  for (let i=0; i<count; i++) {
    const offset = size*i;
    const bytes = source.subarray(offset,offset+size);
    const key = bytes.toString('base64');
    let id = first.get(key);
    if (id === undefined) {
      id = unique.length;
      first.set(key,id);
      unique.push(bytes);
    }
    indices[i] = id;
  }

  // Fetch ordering only. Changing equal-depth triangle order can change which
  // material wins on the CPU and GPU paths. Exact expansion is the release gate.
  const [remap, vertexCount] = MeshoptEncoder.reorderMesh(indices,false,false);
  const vertices = Buffer.alloc(vertexCount * size);
  unique.forEach((bytes,i) => bytes.copy(vertices,remap[i] * size));
  const vertexData = MeshoptEncoder.encodeVertexBuffer(vertices,vertexCount,size);
  const indexData = MeshoptEncoder.encodeIndexSequence(new Uint8Array(indices.buffer),count,4);
  const header = Buffer.alloc(INDEXED_HEADER);
  header.write('PM02');header.writeUInt16LE(2,4);header.writeUInt16LE(size,6);
  header.writeUInt32LE(count,8);header.writeUInt32LE(vertexCount,12);
  header.writeUInt32LE(vertexData.length,16);header.writeUInt32LE(indexData.length,20);
  const result = Buffer.concat([header,vertexData,indexData]);
  result.writeUInt32LE(checksum(result.subarray(INDEXED_HEADER)),24);
  return result;
}

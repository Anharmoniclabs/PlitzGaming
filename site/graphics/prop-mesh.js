// PM01 is little-endian: magic, version (u16), stride bytes (u16), count (u32),
// FNV-1a over the vertex payload (u32), then engine triangle-list vertices.
import { STRIDE } from './mesh.js';
export const HEADER = 16;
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
export async function loadPitMarker() {
  const response = await fetch(new URL('../games/slipstream/assets/pit-marker.pmsh', import.meta.url));
  if (!response.ok) throw Error(`Pit marker download failed (HTTP ${response.status}).`);
  return readProp(new Uint8Array(await response.arrayBuffer()));
}

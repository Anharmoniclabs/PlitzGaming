// Deterministic storage benchmark. Meridian remains live generated content.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { createEngine } from '../site/engine.js';
import { buildTrack } from '../site/graphics/track.js';
import { makeChunk, PIECES } from '../site/graphics/scene.js';
import { HEADER, decodeProp } from '../site/graphics/prop-mesh.js';
import { packProp } from './pack-prop.mjs';

const read=path=>readFile(new URL(path,import.meta.url));
const engine=await createEngine({bytes:await read('../site/engine.wasm'),storage:null});
const track=buildTrack(engine);
function totals(){return {triangles:0,raw:0,encoded:0,gzipRaw:0,gzipEncoded:0,brotliRaw:0,brotliEncoded:0};}
async function measure(bytes,legacy,target){
  const packed=await packProp(bytes);
  const drawn=await decodeProp(packed);
  assert.ok(Buffer.from(drawn.buffer,drawn.byteOffset,drawn.byteLength).equals(bytes),'Triangle list differs');
  target.triangles+=packed.readUInt32LE(8)/3;
  target.raw+=legacy.length;target.encoded+=packed.length;
  target.gzipRaw+=gzipSync(legacy).length;target.gzipEncoded+=gzipSync(packed).length;
  target.brotliRaw+=brotliCompressSync(legacy).length;target.brotliEncoded+=brotliCompressSync(packed).length;
}
const pit=totals(),meridian=totals();
const marker=await read('../site/assets/pit-marker.pmsh');
await measure(marker.subarray(HEADER),marker,pit);
for(let id=0;id<PIECES;id++){
  const vertices=makeChunk(track,id);
  const bytes=Buffer.from(vertices.buffer,vertices.byteOffset,vertices.byteLength);
  await measure(bytes,bytes,meridian);
}
console.log(JSON.stringify({pit,meridian},null,2));

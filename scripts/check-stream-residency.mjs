// Replay a fixed high-speed route against the authored geometry. This measures
// typed-array residency and cache misses independently of the graphics driver.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createEngine } from "../site/engine/api/engine.js";
import { ChunkStream } from "../site/graphics/chunk-stream.js";
import { buildTrack } from "../site/games/slipstream/graphics/track.js";
import { makeChunk, CHUNK, PIECES } from "../site/games/slipstream/graphics/scene.js";

const speedMetersPerSecond = 116;
const laps = 3;
const capacity = 11;
const engine = await createEngine({
  bytes: await readFile(new URL("../site/engine.wasm", import.meta.url)),
  storage: null,
});
const track = buildTrack(engine);
let allGeometryBytes = 0;
for (let id = 0; id < PIECES; id++) {
  allGeometryBytes += makeChunk(track, id).byteLength;
}
const stream = new ChunkStream({
  count: PIECES,
  size: CHUNK,
  capacity,
  load: id => makeChunk(track, id),
  release: () => {},
});

let peakResidentBytes = 0;
let peakResident = 0;
let coldMisses;
for (let distance = 0; distance <= PIECES * CHUNK * laps; distance += speedMetersPerSecond / 60) {
  stream.update(distance, speedMetersPerSecond, 6);
  stream.prefetchNext();
  const stats = stream.stats;
  coldMisses ??= stats.visibleMisses;
  peakResident = Math.max(peakResident, stats.resident.length);
  peakResidentBytes = Math.max(peakResidentBytes, stats.bytes);
}
const { visibleMisses, evictions } = stream.stats;
assert.equal(visibleMisses, coldMisses);
assert.ok(peakResident <= capacity && peakResidentBytes < allGeometryBytes && evictions > 0);
stream.dispose();
assert.equal(stream.stats.bytes, 0);
console.log(JSON.stringify({
  speedMetersPerSecond, laps, totalChunks: PIECES, peakResident, allGeometryBytes,
  peakResidentBytes, coldMisses, subsequentVisibleMisses: visibleMisses - coldMisses, evictions,
}, null, 2));

import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  validateImageBytes, MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS,
  MAX_IMAGE_SOURCE_BYTES, MAX_IMAGE_SOURCE_DIMENSION, MAX_IMAGE_SOURCE_PIXELS,
  createProject, makeObject, validateProject,
} from '../site/studio/studio-model.js';

const sourceLimits = {
  maxBytes: MAX_IMAGE_SOURCE_BYTES,
  maxDimension: MAX_IMAGE_SOURCE_DIMENSION,
  maxPixels: MAX_IMAGE_SOURCE_PIXELS,
};

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, payload) {
  const chunk = Buffer.alloc(12 + payload.length);
  chunk.writeUInt32BE(payload.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  payload.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + payload.length)), 8 + payload.length);
  return chunk;
}
function header(width, height, byteLength = 33) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const bytes = Buffer.alloc(byteLength);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  pngChunk('IHDR', ihdr).copy(bytes, 8);
  return bytes;
}
function validLargePng() {
  const width = 512, height = 512;
  const rows = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * (1 + width * 4) + 1 + x * 4;
    rows[offset] = x % 256; rows[offset + 1] = y % 256;
    rows[offset + 2] = (x + y) % 256; rows[offset + 3] = 255;
  }
  // A standards-compliant uncompressed zlib stream makes this real PNG larger
  // than the former 256 KiB limit, independent of compressor heuristics.
  return Buffer.concat([header(width, height), pngChunk('IDAT', deflateSync(rows, { level: 0 })), pngChunk('IEND', Buffer.alloc(0))]);
}

test('runtime images larger than 256 KiB validate and persist within the 8 MiB budget', () => {
  const bytes = validLargePng();
  assert.ok(bytes.length > 256 * 1024);
  assert.ok(bytes.length < MAX_IMAGE_BYTES);
  assert.deepEqual(validateImageBytes(bytes, 'image/png'), { width: 512, height: 512 });
  const project = createProject('Large texture');
  project.objects.push(makeObject(project.nextObjectId++, 'image', 'Detailed texture', [0, 0, 0], {
    kind: 'image', mime: 'image/png', data: bytes.toString('base64'),
  }));
  assert.deepEqual(validateProject(project), project);
});

test('source preflight accepts the 42,485,561-byte 3072×4608 JC header while runtime limits stay strict', () => {
  // Header-only preflight intentionally avoids decoding a large raster. The
  // browser import test exercises the actual source image and conversion.
  const source = header(3072, 4608, 42_485_561);
  assert.deepEqual(validateImageBytes(source, 'image/png', sourceLimits), { width: 3072, height: 4608 });
  assert.throws(() => validateImageBytes(source, 'image/png'), /8 MiB/);
  assert.throws(() => validateImageBytes(header(3072, 4608), 'image/png'), /1–4096/);
  assert.deepEqual(validateImageBytes(header(MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION), 'image/png'),
    { width: 4096, height: 4096 });
  assert.equal(MAX_IMAGE_PIXELS, 4096 * 4096);
});

test('source byte, dimension, and pixel caps reject malformed or oversized inputs before image decoding', () => {
  assert.throws(() => validateImageBytes(Buffer.alloc(MAX_IMAGE_SOURCE_BYTES + 1), 'image/png', sourceLimits), /64 MiB/);
  assert.throws(() => validateImageBytes(header(MAX_IMAGE_SOURCE_DIMENSION + 1, 1), 'image/png', sourceLimits), /Image dimensions/);
  assert.throws(() => validateImageBytes(header(8192, 4097), 'image/png', sourceLimits), /Image dimensions/);
  assert.deepEqual(validateImageBytes(header(8192, 4096), 'image/png', sourceLimits), { width: 8192, height: 4096 });
  assert.throws(() => validateImageBytes(header(0, 10), 'image/png', sourceLimits), /Image dimensions/);
  assert.throws(() => validateImageBytes(header(3072, 4608).subarray(0, 32), 'image/png', sourceLimits), /truncated/);
  const spoofed = header(3072, 4608); spoofed[0] = 0;
  assert.throws(() => validateImageBytes(spoofed, 'image/png', sourceLimits), /image header/);
  for (const limits of [{ maxBytes: Infinity }, { maxDimension: 0 }, { maxPixels: -1 }]) {
    assert.throws(() => validateImageBytes(header(1, 1), 'image/png', limits), /positive safe integers/);
  }
});

test('explicit embedded-model byte limits remain independent of larger source and runtime limits', () => {
  const bytes = header(1024, 1024, 4 * 1024 * 1024 + 1);
  assert.deepEqual(validateImageBytes(bytes, 'image/png'), { width: 1024, height: 1024 });
  assert.throws(() => validateImageBytes(bytes, 'image/png', { maxBytes: 4 * 1024 * 1024 }), /4 MiB/);
});

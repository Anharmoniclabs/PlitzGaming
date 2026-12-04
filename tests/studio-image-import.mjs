import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareImageImport } from '../site/studio/studio-image-import.js';
import { MAX_IMAGE_SOURCE_BYTES, MAX_IMAGE_SOURCE_DIMENSION } from '../site/graphics/image-format.js';

function pngHeader(width, height) {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = new DataView(bytes.buffer);
  header.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  header.setUint32(16, width); header.setUint32(20, height);
  bytes[24] = 8; bytes[25] = 6;
  return bytes;
}

test('image import rejects unsupported files and oversized source metadata before reading bytes', async () => {
  let reads = 0;
  const unreadable = {
    name: 'JC.png', type: 'image/png', size: 1,
    async arrayBuffer() { reads++; throw new Error('Should not read this file.'); },
  };
  for (const [file, error] of [
    [{ ...unreadable, type: 'image/svg+xml' }, /Choose a PNG/],
    [{ ...unreadable, size: 0 }, /contain data/],
    [{ ...unreadable, size: MAX_IMAGE_SOURCE_BYTES + 1 }, /64 MiB/],
    [{ ...unreadable, type: '', name: 'unknown.raw' }, /Choose a PNG/],
  ]) await assert.rejects(prepareImageImport(file), error);
  assert.equal(reads, 0);
});

test('image import checks actual source bytes and headers before accessing a browser decoder', async () => {
  const cases = [
    [Uint8Array.of(1, 2, 3, 4), /image header/],
    [pngHeader(0, 1), /Image dimensions/],
    [pngHeader(MAX_IMAGE_SOURCE_DIMENSION + 1, 1), /Image dimensions/],
    [pngHeader(8192, 4097), /Image dimensions/],
    [new Uint8Array(MAX_IMAGE_SOURCE_BYTES + 1), /64 MiB/],
  ];
  for (const [bytes, expected] of cases) {
    let reads = 0;
    await assert.rejects(prepareImageImport({
      name: 'source.PNG', type: '', size: Math.min(bytes.length, MAX_IMAGE_SOURCE_BYTES),
      async arrayBuffer() { reads++; return bytes.buffer; },
    }), expected);
    assert.equal(reads, 1);
  }
  // These tests run in Node with no Image/document globals. A preflight bypass
  // would produce a ReferenceError rather than the expected validation error.
});

test('image import propagates a source read failure without entering image decoding', async () => {
  const failure = new Error('The source file is no longer available.');
  await assert.rejects(prepareImageImport({
    name: 'JC.webp', type: 'image/webp', size: 400,
    async arrayBuffer() { throw failure; },
  }), error => error === failure);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { processImageToCutout } from '../site/models/image-to-3d/image-to-3d-orchestrator.js';

const model = JSON.parse(readFileSync(new URL('../site/models/image-to-3d/background-segmenter.json', import.meta.url)));

test('an existing transparent cutout retains dark opaque pixels and antialiased edges', () => {
  const width = 8;
  const rgba = new Uint8ClampedArray(width * width * 4);
  for (let y = 2; y <= 5; y++) {
    for (let x = 2; x <= 5; x++) rgba[(y * width + x) * 4 + 3] = 255;
  }
  rgba.set([240, 180, 110, 0], 0);
  rgba[(width + 2) * 4 + 3] = 96;
  rgba[(width + 3) * 4 + 3] = 166;
  const result = processImageToCutout(rgba, width, width, model);
  assert.deepEqual(result.rgba, rgba);
  assert.notEqual(result.rgba, rgba);
  assert.equal(result.foregroundPixels, 17);
  assert.equal(result.probabilities[0], 0);
  assert.equal(result.probabilities[2 * width + 2], 1);
  assert.ok(Math.abs(result.probabilities[width + 2] - 96 / 255) < 1e-6);
  assert.deepEqual(processImageToCutout(result.rgba, width, width, model).rgba, rgba);
});

test('transparent mask coverage follows the selected threshold and preserves its endpoints', () => {
  const width = 256;
  const rgba = new Uint8ClampedArray(width * 4);
  for (let x = 0; x < width; x++) rgba[x * 4 + 3] = x;
  for (const threshold of [0.2, 0.5, 0.8]) {
    const { rgba: cutout, probabilities, foregroundPixels } = processImageToCutout(rgba, width, 1, model, threshold);
    assert.equal(cutout[3], 0);
    assert.equal(cutout.at(-1), 255);
    let activeCount = 0;
    for (let pixel = 0; pixel < width; pixel++) {
      const coverage = cutout[pixel * 4 + 3];
      assert.equal(coverage >= 128, probabilities[pixel] >= threshold);
      activeCount += Number(coverage >= 128);
      if (threshold === 0.5) assert.equal(coverage, pixel);
    }
    assert.equal(foregroundPixels, activeCount);
  }
});

test('an entirely transparent image has no foreground even with bright hidden RGB', () => {
  const rgba = new Uint8Array([255, 255, 255, 0, 128, 0, 255, 0]);
  assert.throws(() => processImageToCutout(rgba, 1, 2, model), /no visible foreground/i);
  assert.throws(() => processImageToCutout(rgba, 2, 2, model), /dimensions/i);
});

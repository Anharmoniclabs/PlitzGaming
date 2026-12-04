import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { predictForeground } from '../site/background-segmenter.js';
import { buildExtrudedGlb, processImageToCutout } from '../site/image-to-3d-orchestrator.js';
import { parseGltf } from '../site/graphics/gltf.js';

const execFileAsync = promisify(execFile);
const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGMM6LnDwMDAxMDAgKAAIHABvlNtc+sAAAAASUVORK5CYII=';

function redDifferenceModel() {
  const weightsInputHidden = Array(11).fill(0);
  weightsInputHidden[6] = 20;
  return {
    version: 1,
    inputSize: 11,
    hiddenSize: 1,
    weightsInputHidden,
    biasHidden: [-5],
    weightsHiddenOutput: [1],
    biasOutput: -2.5,
    defaultThreshold: 0.5,
  };
}

test('local segmentation preserves a high-contrast subject and clears the background', () => {
  const rgba = new Uint8ClampedArray(3 * 3 * 4);
  for (let pixel = 0; pixel < 9; pixel++) rgba.set([100, 100, 100, 255], pixel * 4);
  rgba.set([240, 100, 100, 255], 4 * 4);
  const model = redDifferenceModel();
  const probabilities = predictForeground(rgba, 3, 3, model);
  assert.ok(probabilities[4] > 0.9);
  assert.ok(probabilities[0] < 0.2);
  const result = processImageToCutout(rgba, 3, 3, model);
  assert.equal(result.rgba[4 * 4 + 3], 255);
  assert.equal(result.rgba[3], 0);
  assert.equal(result.foregroundPixels, 1);
});

test('silhouette extrusion exports a textured, bounded GLB accepted by Studio', () => {
  const rgba = new Uint8Array(2 * 3 * 4).fill(255);
  const mask = new Uint8Array([0, 0, 0, 255, 0, 0]);
  const glb = buildExtrudedGlb({
    rgba,
    width: 2,
    height: 3,
    mask,
    imageDataUri: tinyPng,
  });
  const model = parseGltf(glb);
  const primitive = model.meshes[0].primitives[0];
  assert.equal(primitive.positions.length / 3, 24);
  assert.equal(primitive.indices.length, 36);
  assert.equal(model.images.length, 1);
  assert.equal(model.materials[0].alphaMode, 'BLEND');
  assert.throws(() => buildExtrudedGlb({
    rgba, width: 2, height: 3, mask: new Uint8Array(6), imageDataUri: tinyPng,
  }), /empty silhouette/);
});

test('synthetic training is reproducible and exports five hold-out examples', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plitz-image-to-3d-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const run = async suffix => {
    const data = join(root, `data-${suffix}`);
    const model = join(root, `model-${suffix}.json`);
    const examples = join(root, `examples-${suffix}`);
    await execFileAsync(process.execPath, [
      'scripts/train-background-segmenter.mjs',
      '--count', '50', '--size', '24', '--seed', '127',
      '--out', data, '--model', model, '--examples', examples,
    ], { cwd: new URL('../', import.meta.url) });
    return { data, model, examples };
  };
  const first = await run('first');
  const second = await run('second');
  assert.deepEqual(await readFile(first.model), await readFile(second.model));
  const report = JSON.parse(await readFile(join(first.data, 'manifest.json'), 'utf8'));
  assert.deepEqual(report.splits, { train: 40, validation: 5, test: 5 });
  const files = await readdir(first.examples);
  assert.equal(files.length, 20);
  assert.equal(files.filter(file => file.endsWith('-extruded.glb')).length, 5);
  const model = JSON.parse(await readFile(first.model, 'utf8'));
  assert.ok(model.training.test.balancedPixelAccuracy >= 0.8);
  assert.ok(model.training.test.foregroundIoU >= 0.7);
});

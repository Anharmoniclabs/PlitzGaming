import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { predictDepth, predictForeground, silhouetteDepth } from '../site/models/image-to-3d/background-segmenter.js';
import {
  applyMeshSilhouette, buildImageMeshGlb, createMeshSilhouette, processImageToCutout,
} from '../site/models/image-to-3d/image-to-3d-orchestrator.js';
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
    depth: {
      inputSize: 15,
      hiddenSize: 1,
      weightsInputHidden: Array(15).fill(0),
      biasHidden: [1],
      weightsHiddenOutput: [0],
      biasOutput: 0,
    },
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
  const mask = new Uint8Array([255, 0, 0, 0, 0, 0]);
  const glb = buildImageMeshGlb({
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
  const expectedTopLeftPixelUv = [0, 0, 0, 1 / 3, 1 / 2, 1 / 3, 1 / 2, 0];
  for (const [index, expected] of expectedTopLeftPixelUv.entries()) {
    assert.ok(Math.abs(primitive.uvs[index] - expected) < 1e-6,
      'the top-left mesh pixel must sample the top-left texture rows');
  }
  for (let vertex = 8; vertex < 12; vertex++) {
    assert.ok(Math.abs(primitive.uvs[vertex * 2] - 0.25) < 1e-6);
    assert.ok(Math.abs(primitive.uvs[vertex * 2 + 1] - 1 / 6) < 1e-6,
      'the top side wall must sample the center of the top texture row');
  }
  assert.equal(model.images.length, 1);
  assert.equal(model.materials[0].alphaMode, 'MASK');
  assert.throws(() => buildImageMeshGlb({
    rgba, width: 2, height: 3, mask: new Uint8Array(6), imageDataUri: tinyPng,
  }), /empty silhouette/);
});

test('bundled single-view GLBs map the top of each mesh to the top of its texture in Studio', async () => {
  const examples = new URL('../models/image-to-3d/examples/', import.meta.url);
  const files = [
    ...(await readdir(examples)),
    ...(await readdir(new URL('download-4/', examples))).map(name => `download-4/${name}`),
  ].filter(name => /-(extruded|full3d)\.glb$/.test(name));
  for (const file of files) {
    const { positions, normals, uvs } = parseGltf(await readFile(new URL(file, examples))).meshes[0].primitives[0];
    let top, bottom;
    for (let i = 0; i < uvs.length / 2; i++) {
      if (normals[3 * i + 2] < 0.9) continue;
      if (top === undefined || positions[3 * i + 1] > positions[3 * top + 1]) top = i;
      if (bottom === undefined || positions[3 * i + 1] < positions[3 * bottom + 1]) bottom = i;
    }
    assert.ok(uvs[2 * top + 1] < uvs[2 * bottom + 1], `${file} has vertically reversed texture coordinates`);
  }
});

test('predicted depth creates a closed 3D surface with varying front and back geometry', () => {
  const width = 7;
  const height = 7;
  const rgba = new Uint8Array(width * height * 4).fill(200);
  const mask = new Uint8Array(width * height).fill(255);
  const depthMap = Float32Array.from({ length: width * height }, (_, pixel) =>
    (pixel % width) / (width - 1));
  const glb = buildImageMeshGlb({
    rgba,
    width,
    height,
    mask,
    depth: 0.03,
    depthMap,
    imageDataUri: tinyPng,
  });
  const primitive = parseGltf(glb).meshes[0].primitives[0];
  const frontZ = Array.from({ length: primitive.positions.length / 3 }, (_, index) =>
    primitive.positions[index * 3 + 2]).filter(value => value > 0);
  assert.ok(Math.max(...frontZ) - Math.min(...frontZ) > 0.01,
    'smoothed depth prediction must still vary the front surface');
  assert.ok(Array.from({ length: 4 }, (_, index) => primitive.normals[index * 3 + 2])
    .every(value => value > 0.9), 'front normals should preserve the source texture under lighting');
  const allZ = Array.from({ length: primitive.positions.length / 3 }, (_, index) =>
    primitive.positions[index * 3 + 2]);
  assert.ok(Math.max(...allZ) - Math.min(...allZ) < 0.12,
    'learned relief should stay shallow enough to preserve the source texture');
  assert.equal(parseGltf(glb).materials[0].alphaMode, 'MASK');

  const pointKey = index => Array.from(primitive.positions.subarray(index * 3, index * 3 + 3),
    value => value.toFixed(5)).join(',');
  const edges = new Map();
  for (let index = 0; index < primitive.indices.length; index += 3) {
    const triangle = Array.from(primitive.indices.slice(index, index + 3), pointKey);
    for (let side = 0; side < 3; side++) {
      const endpoints = [triangle[side], triangle[(side + 1) % 3]].sort();
      const key = endpoints.join('|');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok([...edges.values()].every(count => count === 2), 'closed mesh edges must each join two faces');
  const noisyDepth = Float32Array.from({ length: width * height }, (_, pixel) =>
    (Math.floor(pixel / width) + pixel % width) % 2);
  const smoothed = parseGltf(buildImageMeshGlb({
    rgba,
    width,
    height,
    mask,
    depthMap: noisyDepth,
    imageDataUri: tinyPng,
  })).meshes[0].primitives[0];
  const frontPoints = new Map();
  for (let index = 0; index < smoothed.positions.length; index += 3) {
    const x = smoothed.positions[index];
    const y = smoothed.positions[index + 1];
    const z = smoothed.positions[index + 2];
    if (z > 0) frontPoints.set(`${x.toFixed(5)},${y.toFixed(5)}`, z);
  }
  const maxNeighborStep = Math.max(...[...frontPoints].flatMap(([key, z]) => {
    const [x, y] = key.split(',').map(Number);
    return [[x + 1 / width, y], [x, y - 1 / height]].flatMap(([nextX, nextY]) => {
      const neighbor = frontPoints.get(`${nextX.toFixed(5)},${nextY.toFixed(5)}`);
      return neighbor === undefined ? [] : [Math.abs(z - neighbor)];
    });
  }));
  assert.ok(maxNeighborStep < 0.12, 'depth smoothing should remove one-pixel spikes');
  const smallRgba = new Uint8Array(2 * 2 * 4).fill(200);
  const smallMask = new Uint8Array(4).fill(255);
  assert.throws(() => buildImageMeshGlb({
    rgba: smallRgba, width: 2, height: 2, mask: smallMask,
    depthMap: new Float32Array([0, 0, NaN, 0]),
    imageDataUri: tinyPng,
  }), /Depth map/);
});

test('diagonal silhouette contacts are bridged to keep the solid manifold', () => {
  const rgba = new Uint8Array(2 * 2 * 4).fill(200);
  const mask = new Uint8Array([255, 0, 0, 255]);
  const silhouette = createMeshSilhouette(mask, 2, 2);
  assert.equal(silhouette.filter(value => value > 0).length, 3);
  const textureRgba = new Uint8ClampedArray([
    100, 0, 0, 255, 0, 100, 0, 0,
    0, 0, 100, 0, 100, 100, 100, 255,
  ]);
  const repaired = applyMeshSilhouette(textureRgba, mask, silhouette, 2, 2);
  assert.equal(repaired[7], 255);
  assert.ok(repaired[4] > 0 && repaired[5] > 0 && repaired[6] > 0);
  const glb = buildImageMeshGlb({
    rgba: new Uint8Array(2 * 2 * 4).fill(200),
    width: 2,
    height: 2,
    mask,
    imageDataUri: tinyPng,
  });
  const primitive = parseGltf(glb).meshes[0].primitives[0];
  const pointKey = index => Array.from(primitive.positions.subarray(index * 3, index * 3 + 3),
    value => value.toFixed(5)).join(',');
  const edges = new Map();
  for (let index = 0; index < primitive.indices.length; index += 3) {
    const triangle = Array.from(primitive.indices.slice(index, index + 3), pointKey);
    for (let side = 0; side < 3; side++) {
      const endpoints = [triangle[side], triangle[(side + 1) % 3]].sort();
      const key = endpoints.join('|');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok([...edges.values()].every(count => count === 2));
});

test('trained depth model predicts a normalized per-pixel map', () => {
  const rgba = new Uint8ClampedArray(2 * 2 * 4).fill(128);
  const depth = predictDepth(rgba, 2, 2, redDifferenceModel());
  assert.equal(depth.length, 4);
  assert.ok(depth.every(value => value > 0.9 && value < 0.95));
  assert.throws(() => predictDepth(rgba, 2, 2, {}), /depth network/);
});

test('depth follows the segmented silhouette instead of image texture noise', () => {
  const width = 9;
  const height = 9;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const mask = new Uint8Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const color = pixel % 2 ? 32 : 240;
    rgba.set([color, color, color, 255], pixel * 4);
  }
  for (let y = 2; y <= 6; y++) for (let x = 2; x <= 6; x++) mask[y * width + x] = 255;
  const profile = silhouetteDepth(mask, width, height);
  const depth = predictDepth(rgba, width, height, redDifferenceModel(), mask);
  assert.equal(depth[0], 0);
  assert.equal(profile[4 * width + 4], 1);
  assert.ok(depth[4 * width + 4] > depth[2 * width + 4]);
  assert.ok([...depth].every(value => value >= 0 && value <= 1));
});

test('synthetic training is reproducible and exports five hold-out examples', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plitz-image-to-3d-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const run = async suffix => {
    const data = join(root, `data-${suffix}`);
    const model = join(root, `model-${suffix}.json`);
    const examples = join(root, `examples-${suffix}`);
    await execFileAsync(process.execPath, [
      'models/image-to-3d/train.mjs',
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
  assert.ok(report.samples.some(sample => sample.shapeFamily === 'human'));
  const files = await readdir(first.examples);
  assert.equal(files.length, 20);
  assert.equal(files.filter(file => file.endsWith('-full3d.glb')).length, 5);
  const model = JSON.parse(await readFile(first.model, 'utf8'));
  assert.ok(model.training.test.balancedPixelAccuracy >= 0.8);
  assert.ok(model.training.test.foregroundIoU >= 0.7);
  assert.ok(model.training.depthTest.rootMeanSquaredError < 0.2);
});

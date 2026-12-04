import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  averageForegroundColor, DEPTH_FEATURE_COUNT, edgeColor, FEATURE_COUNT,
  predictDepth, probability, writeDepthFeatures, writeFeatures,
} from '../site/background-segmenter.js';
import {
  applyMeshSilhouette, buildImageMeshGlb, createMeshSilhouette, processImageToCutout,
} from '../site/image-to-3d-orchestrator.js';
import { parseGltf } from '../site/graphics/gltf.js';

const hiddenSize = 12;
const epochs = 22;
const samplesPerClass = 96;

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  if (!process.argv[index + 1]) throw new Error(`Missing value after ${name}.`);
  return process.argv[index + 1];
}

function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function randomBetween(random, min, max) {
  return min + random() * (max - min);
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function makeShape(random, size, background) {
  const centerX = randomBetween(random, 0.2, 0.8) * size;
  const centerY = randomBetween(random, 0.2, 0.8) * size;
  const radiusX = randomBetween(random, size * 0.13, size * 0.34);
  const radiusY = randomBetween(random, size * 0.13, size * 0.34);
  const color = Array.from({ length: 3 }, () => Math.round(randomBetween(random, 24, 232)));
  if (Math.hypot(...color.map((channel, index) => channel - background[index])) < 96) {
    const channel = Math.floor(random() * 3);
    color[channel] = background[channel] < 128 ? 232 : 24;
  }
  const type = Math.floor(random() * 3);
  if (type === 0) return { type, centerX, centerY, radiusX, radiusY, color };
  if (type === 1) return {
    type, centerX, centerY, radiusX, radiusY, color,
    angle: randomBetween(random, 0, Math.PI),
  };
  const vertices = Math.floor(randomBetween(random, 5, 10));
  const points = Array.from({ length: vertices }, (_, index) => {
    const angle = index / vertices * Math.PI * 2 + randomBetween(random, -0.18, 0.18);
    const radius = randomBetween(random, 0.72, 1) * (index % 2 ? 0.82 : 1);
    return [
      centerX + Math.cos(angle) * radiusX * radius,
      centerY + Math.sin(angle) * radiusY * radius,
    ];
  });
  return { type, centerX, centerY, radiusX, radiusY, color, points };
}

function contains(shape, x, y) {
  const dx = x - shape.centerX;
  const dy = y - shape.centerY;
  if (shape.type === 0) {
    return dx * dx / (shape.radiusX * shape.radiusX) +
      dy * dy / (shape.radiusY * shape.radiusY) <= 1;
  }
  if (shape.type === 1) {
    const cosine = Math.cos(shape.angle);
    const sine = Math.sin(shape.angle);
    const localX = dx * cosine + dy * sine;
    const localY = -dx * sine + dy * cosine;
    return Math.abs(localX) <= shape.radiusX && Math.abs(localY) <= shape.radiusY;
  }
  return pointInPolygon(x, y, shape.points);
}

function surfaceDepth(shape, x, y) {
  const dx = x - shape.centerX;
  const dy = y - shape.centerY;
  let localX = dx;
  let localY = dy;
  if (shape.type === 1) {
    const cosine = Math.cos(shape.angle);
    const sine = Math.sin(shape.angle);
    localX = dx * cosine + dy * sine;
    localY = -dx * sine + dy * cosine;
  }
  const radius = (localX / shape.radiusX) ** 2 + (localY / shape.radiusY) ** 2;
  return Math.max(0.08, Math.min(1, Math.sqrt(Math.max(0, 1 - radius))));
}

function generateSample(random, size) {
  const base = Array.from({ length: 3 }, () => Math.round(randomBetween(random, 48, 208)));
  const slopes = Array.from({ length: 3 }, () => randomBetween(random, -38, 38));
  const verticalSlopes = Array.from({ length: 3 }, () => randomBetween(random, -38, 38));
  const rgba = new Uint8Array(size * size * 4);
  const mask = new Uint8Array(size * size);
  const depths = new Float32Array(size * size);
  const shape = makeShape(random, size, base);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const pixel = y * size + x;
    const foreground = contains(shape, x + 0.5, y + 0.5);
    const depth = foreground ? surfaceDepth(shape, x + 0.5, y + 0.5) : 0;
    depths[pixel] = depth;
    const texture = randomBetween(random, -7, 7);
    for (let channel = 0; channel < 3; channel++) {
      const background = base[channel] + slopes[channel] * (x / size - 0.5) +
        verticalSlopes[channel] * (y / size - 0.5) + texture;
      rgba[pixel * 4 + channel] = clampByte(foreground
        ? shape.color[channel] * (0.48 + depth * 0.52) + texture * 0.45
        : background);
    }
    rgba[pixel * 4 + 3] = 255;
    if (foreground) mask[pixel] = 255;
  }
  return { rgba, mask, depths };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ crc >>> 1 : crc >>> 1;
  return crc >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8;
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  Buffer.from(data).copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

function encodePng(width, height, channels, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 1 ? 0 : channels === 4 ? 6 : 2;
  const scanlines = Buffer.alloc(height * (width * channels + 1));
  for (let y = 0; y < height; y++) {
    const target = y * (width * channels + 1);
    pixels.copy(scanlines, target + 1, y * width * channels, (y + 1) * width * channels);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function bytesOf(view) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
}

function createModel(random) {
  return {
    version: 1,
    inputSize: FEATURE_COUNT,
    hiddenSize,
    weightsInputHidden: Array.from({ length: hiddenSize * FEATURE_COUNT }, () => randomBetween(random, -0.18, 0.18)),
    biasHidden: Array(hiddenSize).fill(0),
    weightsHiddenOutput: Array.from({ length: hiddenSize }, () => randomBetween(random, -0.18, 0.18)),
    biasOutput: 0,
    defaultThreshold: 0.5,
    training: {
      method: 'synthetic-supervised',
      input: 'RGB pixels, average border RGB, absolute border-color difference, normalized coordinates',
      task: 'per-pixel foreground probability',
      epochs,
    },
  };
}

function makeTrainingExamples(samples, random) {
  const examples = [];
  for (const sample of samples) {
    const edge = edgeColor(sample.rgba, sample.size, sample.size);
    const foreground = [];
    const background = [];
    for (let index = 0; index < sample.mask.length; index++) {
      (sample.mask[index] ? foreground : background).push(index);
    }
    for (const [indices, label] of [[foreground, 1], [background, 0]]) {
      for (let count = 0; count < samplesPerClass; count++) {
        const index = indices[Math.floor(random() * indices.length)];
        const features = new Float32Array(FEATURE_COUNT);
        writeFeatures(sample.rgba, sample.size, sample.size, index % sample.size,
          Math.floor(index / sample.size), edge, features);
        examples.push({ features, label });
      }
    }
  }
  return examples;
}

function makeDepthExamples(samples, random) {
  const examples = [];
  for (const sample of samples) {
    const edge = edgeColor(sample.rgba, sample.size, sample.size);
    const objectColor = averageForegroundColor(sample.rgba, sample.mask);
    const foreground = [];
    for (let index = 0; index < sample.mask.length; index++) {
      if (sample.mask[index]) foreground.push(index);
    }
    for (let count = 0; count < samplesPerClass * 2; count++) {
      const index = foreground[Math.floor(random() * foreground.length)];
      const features = new Float32Array(DEPTH_FEATURE_COUNT);
      writeDepthFeatures(sample.rgba, sample.size, sample.size, index % sample.size,
        Math.floor(index / sample.size), edge, objectColor, features);
      examples.push({ features, label: sample.depths[index] });
    }
  }
  return examples;
}

function train(model, examples, rate, random) {
  const hidden = new Float32Array(hiddenSize);
  const hiddenDelta = new Float32Array(hiddenSize);
  const order = Array.from({ length: examples.length }, (_, index) => index);
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) {
      const other = Math.floor(random() * (i + 1));
      [order[i], order[other]] = [order[other], order[i]];
    }
    for (const index of order) {
      const { features, label } = examples[index];
      const prediction = probability(features, model, hidden);
      const outputDelta = prediction - label;
      for (let unit = 0; unit < hiddenSize; unit++) {
        hiddenDelta[unit] = hidden[unit] > 0
          ? outputDelta * model.weightsHiddenOutput[unit]
          : 0;
        model.weightsHiddenOutput[unit] -= rate * outputDelta * hidden[unit];
      }
      model.biasOutput -= rate * outputDelta;
      for (let unit = 0; unit < hiddenSize; unit++) {
        const delta = hiddenDelta[unit];
        const offset = unit * model.inputSize;
        for (let input = 0; input < model.inputSize; input++) {
          model.weightsInputHidden[offset + input] -= rate * delta * features[input];
        }
        model.biasHidden[unit] -= rate * delta;
      }
    }
  }
}

function trainDepth(model, examples, rate, random) {
  const hidden = new Float32Array(hiddenSize);
  const hiddenDelta = new Float32Array(hiddenSize);
  const order = Array.from({ length: examples.length }, (_, index) => index);
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) {
      const other = Math.floor(random() * (i + 1));
      [order[i], order[other]] = [order[other], order[i]];
    }
    for (const index of order) {
      const { features, label } = examples[index];
      const prediction = probability(features, model, hidden);
      const outputDelta = (prediction - label) * prediction * (1 - prediction);
      for (let unit = 0; unit < hiddenSize; unit++) {
        hiddenDelta[unit] = hidden[unit] > 0
          ? outputDelta * model.weightsHiddenOutput[unit]
          : 0;
        model.weightsHiddenOutput[unit] -= rate * outputDelta * hidden[unit];
      }
      model.biasOutput -= rate * outputDelta;
      for (let unit = 0; unit < hiddenSize; unit++) {
        const delta = hiddenDelta[unit];
        const offset = unit * model.inputSize;
        for (let input = 0; input < model.inputSize; input++) {
          model.weightsInputHidden[offset + input] -= rate * delta * features[input];
        }
        model.biasHidden[unit] -= rate * delta;
      }
    }
  }
}

function evaluate(model, examples) {
  let correct = 0;
  let truePositive = 0;
  let falsePositive = 0;
  let falseNegative = 0;
  for (const { features, label } of examples) {
    const predicted = probability(features, model) >= 0.5 ? 1 : 0;
    if (predicted === label) correct++;
    if (predicted && label) truePositive++;
    else if (predicted) falsePositive++;
    else if (label) falseNegative++;
  }
  return {
    balancedPixelAccuracy: Number((correct / examples.length).toFixed(4)),
    foregroundIoU: Number((truePositive / Math.max(1, truePositive + falsePositive + falseNegative)).toFixed(4)),
    pixels: examples.length,
  };
}

function evaluateDepth(model, examples) {
  let absoluteError = 0;
  let squaredError = 0;
  for (const { features, label } of examples) {
    const error = probability(features, model) - label;
    absoluteError += Math.abs(error);
    squaredError += error * error;
  }
  return {
    meanAbsoluteError: Number((absoluteError / examples.length).toFixed(4)),
    rootMeanSquaredError: Number(Math.sqrt(squaredError / examples.length).toFixed(4)),
    pixels: examples.length,
  };
}

function createDepthModel(random) {
  return {
    inputSize: DEPTH_FEATURE_COUNT,
    hiddenSize,
    weightsInputHidden: Array.from({ length: hiddenSize * DEPTH_FEATURE_COUNT }, () => randomBetween(random, -0.18, 0.18)),
    biasHidden: Array(hiddenSize).fill(0),
    weightsHiddenOutput: Array.from({ length: hiddenSize }, () => randomBetween(random, -0.18, 0.18)),
    biasOutput: 0,
  };
}

async function main() {
  const count = Number(option('--count', '320'));
  const size = Number(option('--size', '64'));
  const seed = Number(option('--seed', '20260612'));
  const output = path.resolve(option('--out', 'target/background-removal-data'));
  const modelPath = path.resolve(option('--model', 'site/assets/background-segmenter.json'));
  const examplesPath = path.resolve(option('--examples', 'examples/image-to-3d'));
  if (!Number.isSafeInteger(count) || count < 20 || count > 10000 ||
      !Number.isSafeInteger(size) || size < 24 || size > 256 ||
      !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError('Use --count 20..10000, --size 24..256, and an unsigned --seed.');
  }
  const random = makeRandom(seed);
  const samples = [];
  const manifest = [];
  const splitCounts = { train: 0, validation: 0, test: 0 };
  for (let index = 0; index < count; index++) {
    const split = index % 10 < 8 ? 'train' : index % 10 === 8 ? 'validation' : 'test';
    const sample = generateSample(random, size);
    sample.size = size;
    samples.push({ ...sample, split });
    const directory = path.join(output, split);
    await mkdir(directory, { recursive: true });
    const stem = String(index).padStart(5, '0');
    const imagePath = `${split}/${stem}.png`;
    const maskPath = `${split}/${stem}-mask.png`;
    const rgb = Buffer.alloc(size * size * 3);
    for (let pixel = 0; pixel < size * size; pixel++) {
      rgb[pixel * 3] = sample.rgba[pixel * 4];
      rgb[pixel * 3 + 1] = sample.rgba[pixel * 4 + 1];
      rgb[pixel * 3 + 2] = sample.rgba[pixel * 4 + 2];
    }
    await writeFile(path.join(output, imagePath), encodePng(size, size, 3, rgb));
    await writeFile(path.join(output, maskPath), encodePng(size, size, 1, bytesOf(sample.mask)));
    manifest.push({ index, split, image: imagePath, mask: maskPath });
    splitCounts[split]++;
  }
  await writeFile(path.join(output, 'manifest.json'), JSON.stringify({
    format: 'Plitz synthetic segmentation pairs v1',
    seed,
    size,
    count,
    splits: splitCounts,
    samples: manifest,
  }, null, 2) + '\n');

  const trainSamples = samples.filter(sample => sample.split === 'train');
  const validationSamples = samples.filter(sample => sample.split === 'validation');
  const testSamples = samples.filter(sample => sample.split === 'test');
  const model = createModel(random);
  model.depth = createDepthModel(random);
  const trainingExamples = makeTrainingExamples(trainSamples, random);
  const validationExamples = makeTrainingExamples(validationSamples, random);
  const testExamples = makeTrainingExamples(testSamples, random);
  const depthTrainingExamples = makeDepthExamples(trainSamples, random);
  const depthValidationExamples = makeDepthExamples(validationSamples, random);
  const depthTestExamples = makeDepthExamples(testSamples, random);
  train(model, trainingExamples, 0.025, random);
  trainDepth(model.depth, depthTrainingExamples, 0.01, random);
  model.training.seed = seed;
  model.training.syntheticSamples = count;
  model.training.validation = evaluate(model, validationExamples);
  model.training.test = evaluate(model, testExamples);
  model.training.depthValidation = evaluateDepth(model.depth, depthValidationExamples);
  model.training.depthTest = evaluateDepth(model.depth, depthTestExamples);
  await mkdir(path.dirname(modelPath), { recursive: true });
  await writeFile(modelPath, JSON.stringify(model, null, 2) + '\n');
  await mkdir(examplesPath, { recursive: true });
  for (const [index, sample] of testSamples.slice(0, 5).entries()) {
    const example = String(index + 1).padStart(2, '0');
    const segmented = processImageToCutout(sample.rgba, size, size, model);
    const imageBytes = encodePng(size, size, 4, bytesOf(segmented.rgba));
    const predictedMask = Uint8Array.from(segmented.probabilities, value =>
      Math.round(Math.max(0, Math.min(1, (value - 0.5 + 0.08) / 0.16)) * 255));
    const silhouette = createMeshSilhouette(predictedMask, size, size);
    const meshRgba = applyMeshSilhouette(segmented.rgba, predictedMask, silhouette, size, size);
    const textureBytes = encodePng(size, size, 4, bytesOf(meshRgba));
    const dataUri = `data:image/png;base64,${textureBytes.toString('base64')}`;
    const mesh = buildImageMeshGlb({
      rgba: meshRgba,
      width: size,
      height: size,
      mask: silhouette,
      depthMap: predictDepth(sample.rgba, size, size, model, silhouette),
      imageDataUri: dataUri,
    });
    const parsedMesh = parseGltf(mesh);
    if (!parsedMesh.meshes.length || !parsedMesh.meshes[0].primitives[0].indices.length) {
      throw new Error(`Generated example ${example} did not produce a valid mesh.`);
    }
    const rgb = Buffer.alloc(size * size * 3);
    for (let pixel = 0; pixel < size * size; pixel++) {
      rgb[pixel * 3] = sample.rgba[pixel * 4];
      rgb[pixel * 3 + 1] = sample.rgba[pixel * 4 + 1];
      rgb[pixel * 3 + 2] = sample.rgba[pixel * 4 + 2];
    }
    await writeFile(path.join(examplesPath, `${example}-input.png`), encodePng(size, size, 3, rgb));
    await writeFile(path.join(examplesPath, `${example}-ground-truth-mask.png`),
      encodePng(size, size, 1, bytesOf(sample.mask)));
    await writeFile(path.join(examplesPath, `${example}-predicted-cutout.png`), imageBytes);
    await writeFile(path.join(examplesPath, `${example}-full3d.glb`), mesh);
  }
  console.log(JSON.stringify({
    dataset: output,
    model: modelPath,
    examples: examplesPath,
    samples: splitCounts,
    validation: model.training.validation,
    test: model.training.test,
    depthValidation: model.training.depthValidation,
    depthTest: model.training.depthTest,
  }, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

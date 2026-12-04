export const FEATURE_COUNT = 11;
export const DEPTH_FEATURE_COUNT = FEATURE_COUNT + 3;

export function edgeColor(rgba, width, height) {
  const color = [0, 0, 0];
  let count = 0;
  for (let x = 0; x < width; x++) {
    addPixel(rgba, (x) * 4, color);
    addPixel(rgba, ((height - 1) * width + x) * 4, color);
    count += 2;
  }
  for (let y = 1; y < height - 1; y++) {
    addPixel(rgba, (y * width) * 4, color);
    addPixel(rgba, (y * width + width - 1) * 4, color);
    count += 2;
  }
  return color.map(value => value / (count * 255));
}

function addPixel(rgba, offset, output) {
  output[0] += rgba[offset];
  output[1] += rgba[offset + 1];
  output[2] += rgba[offset + 2];
}

export function writeFeatures(rgba, width, height, x, y, edge, output) {
  const offset = (y * width + x) * 4;
  for (let channel = 0; channel < 3; channel++) {
    const pixel = rgba[offset + channel] / 255;
    output[channel] = pixel;
    output[3 + channel] = edge[channel];
    output[6 + channel] = Math.abs(pixel - edge[channel]);
  }
  output[9] = width > 1 ? x / (width - 1) : 0.5;
  output[10] = height > 1 ? y / (height - 1) : 0.5;
  return output;
}

export function probability(features, model, hidden = new Float32Array(model.hiddenSize)) {
  return sigmoid(outputLogit(features, model, hidden));
}

function outputLogit(features, model, hidden) {
  const { inputSize, hiddenSize, weightsInputHidden, biasHidden, weightsHiddenOutput, biasOutput } = model;
  for (let unit = 0; unit < hiddenSize; unit++) {
    let value = biasHidden[unit];
    const offset = unit * inputSize;
    for (let input = 0; input < inputSize; input++) {
      value += weightsInputHidden[offset + input] * features[input];
    }
    hidden[unit] = Math.max(0, value);
  }
  let value = biasOutput;
  for (let unit = 0; unit < hiddenSize; unit++) value += weightsHiddenOutput[unit] * hidden[unit];
  return value;
}

function sigmoid(value) {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function validateNetwork(model) {
  if (!model || !Number.isSafeInteger(model.inputSize) || model.inputSize < FEATURE_COUNT ||
      model.inputSize > DEPTH_FEATURE_COUNT ||
      !Number.isSafeInteger(model.hiddenSize) || model.hiddenSize < 1 || model.hiddenSize > 64 ||
      model.weightsInputHidden?.length !== model.hiddenSize * model.inputSize ||
      model.biasHidden?.length !== model.hiddenSize ||
      model.weightsHiddenOutput?.length !== model.hiddenSize ||
      ![...model.weightsInputHidden, ...model.biasHidden, ...model.weightsHiddenOutput, model.biasOutput]
        .every(Number.isFinite)) {
    throw new TypeError('Invalid image-to-3D depth network.');
  }
}

export function predictForeground(rgba, width, height, model) {
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4 || width < 1 || height < 1 ||
      model?.version !== 1 || model.inputSize !== FEATURE_COUNT ||
      !Number.isSafeInteger(model.hiddenSize) || model.hiddenSize < 1 ||
      model.hiddenSize > 64 ||
      model.weightsInputHidden?.length !== model.hiddenSize * FEATURE_COUNT ||
      model.biasHidden?.length !== model.hiddenSize ||
      model.weightsHiddenOutput?.length !== model.hiddenSize ||
      ![...model.weightsInputHidden, ...model.biasHidden, ...model.weightsHiddenOutput, model.biasOutput]
        .every(Number.isFinite)) {
    throw new TypeError('Invalid image or background-segmentation model.');
  }
  const edge = edgeColor(rgba, width, height);
  const features = new Float32Array(FEATURE_COUNT);
  const hidden = new Float32Array(model.hiddenSize);
  const result = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    writeFeatures(rgba, width, height, x, y, edge, features);
    result[y * width + x] = probability(features, model, hidden);
  }
  return result;
}

export function averageForegroundColor(rgba, mask) {
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      !mask || mask.length * 4 !== rgba.length ||
      !(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray || mask instanceof Float32Array)) {
    throw new TypeError('Invalid foreground mask for depth features.');
  }
  const color = [0, 0, 0];
  let count = 0;
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const foreground = mask instanceof Float32Array ? mask[pixel] >= 0.5 : mask[pixel] >= 128;
    if (!foreground) continue;
    const offset = pixel * 4;
    for (let channel = 0; channel < 3; channel++) color[channel] += rgba[offset + channel] / 255;
    count++;
  }
  if (!count) throw new Error('The foreground mask contains no pixels for depth estimation.');
  return color.map(value => value / count);
}

export function writeDepthFeatures(rgba, width, height, x, y, edge, objectColor, output) {
  writeFeatures(rgba, width, height, x, y, edge, output);
  const offset = (y * width + x) * 4;
  for (let channel = 0; channel < 3; channel++) {
    output[FEATURE_COUNT + channel] = rgba[offset + channel] / 255 - objectColor[channel];
  }
  return output;
}

export function predictDepth(rgba, width, height, model, foregroundMask) {
  const network = model?.depth;
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
    !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width < 1 || height < 1 || rgba.length !== width * height * 4) {
    throw new TypeError('Invalid image dimensions for depth prediction.');
  }
  validateNetwork(network);
  if (network.inputSize !== DEPTH_FEATURE_COUNT) {
    throw new TypeError('Depth model has an unsupported feature count.');
  }
  const mask = foregroundMask ?? new Uint8Array(width * height).fill(255);
  if (mask.length !== width * height) throw new TypeError('Foreground mask dimensions do not match the depth image.');
  const objectColor = averageForegroundColor(rgba, mask);
  const edge = edgeColor(rgba, width, height);
  const features = new Float32Array(DEPTH_FEATURE_COUNT);
  const hidden = new Float32Array(network.hiddenSize);
  const result = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    writeDepthFeatures(rgba, width, height, x, y, edge, objectColor, features);
    result[y * width + x] = sigmoid(outputLogit(features, network, hidden));
  }
  return result;
}

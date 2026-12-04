import { predictForeground } from './background-segmenter.js';

const MAX_MESH_SIDE = 128;
const MAX_TEXTURE_DATA_URI = 5 * 1024 * 1024;

export function processImageToCutout(rgba, width, height, model, threshold = 0.5) {
  if (!Number.isFinite(threshold) || threshold < 0.1 || threshold > 0.9) {
    throw new RangeError('Background threshold must be between 0.1 and 0.9.');
  }
  const probabilities = predictForeground(rgba, width, height, model);
  const cutout = new Uint8ClampedArray(rgba);
  let foregroundPixels = 0;
  for (let pixel = 0; pixel < probabilities.length; pixel++) {
    const probability = probabilities[pixel];
    const coverage = Math.max(0, Math.min(1, (probability - threshold + 0.08) / 0.16));
    cutout[pixel * 4 + 3] = Math.round(cutout[pixel * 4 + 3] * coverage);
    if (probability >= threshold) foregroundPixels++;
  }
  if (!foregroundPixels) throw new Error('The model found no foreground. Try a lower threshold or a clearer image.');
  return { rgba: cutout, probabilities, foregroundPixels };
}

export function buildExtrudedGlb({ rgba, width, height, mask, imageDataUri, depth = 0.08 }) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > MAX_MESH_SIDE || height > MAX_MESH_SIDE ||
      !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4 ||
      !(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray || mask instanceof Float32Array) ||
      mask.length !== width * height || !Number.isFinite(depth) || depth <= 0 || depth > 1 ||
      typeof imageDataUri !== 'string' || imageDataUri.length > MAX_TEXTURE_DATA_URI ||
      !/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(imageDataUri)) {
    throw new TypeError('Invalid silhouette, texture, or extrusion dimensions.');
  }
  const active = new Uint8Array(width * height);
  let foregroundCount = 0;
  for (let index = 0; index < active.length; index++) {
    active[index] = mask instanceof Float32Array ? Number(mask[index] >= 0.5) : Number(mask[index] >= 128);
    foregroundCount += active[index];
  }
  if (!foregroundCount) throw new Error('Cannot create a mesh from an empty silhouette.');

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const extent = Math.max(width, height);
  const cell = 1 / extent;
  const xStart = -width * cell / 2;
  const yStart = height * cell / 2;
  const zFront = depth / 2;
  const zBack = -depth / 2;

  function quad(points, normal, textureCoords) {
    const base = positions.length / 3;
    for (let i = 0; i < 4; i++) {
      positions.push(...points[i]);
      normals.push(...normal);
      uvs.push(...textureCoords[i]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  function pixelUv(x, y) {
    const left = x / width;
    const right = (x + 1) / width;
    const top = 1 - y / height;
    const bottom = 1 - (y + 1) / height;
    return { left, right, top, bottom };
  }

  function occupied(x, y) {
    return x >= 0 && x < width && y >= 0 && y < height && active[y * width + x] === 1;
  }

  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!occupied(x, y)) continue;
    const x0 = xStart + x * cell;
    const x1 = x0 + cell;
    const y1 = yStart - y * cell;
    const y0 = y1 - cell;
    const uv = pixelUv(x, y);
    const frontUv = [[uv.left, uv.top], [uv.left, uv.bottom], [uv.right, uv.bottom], [uv.right, uv.top]];
    const backUv = [[uv.left, uv.top], [uv.right, uv.top], [uv.right, uv.bottom], [uv.left, uv.bottom]];
    quad([[x0, y1, zFront], [x0, y0, zFront], [x1, y0, zFront], [x1, y1, zFront]], [0, 0, 1], frontUv);
    quad([[x0, y1, zBack], [x1, y1, zBack], [x1, y0, zBack], [x0, y0, zBack]], [0, 0, -1], backUv);
    const center = [(x + 0.5) / width, 1 - (y + 0.5) / height];
    const solidUv = [center, center, center, center];
    if (!occupied(x, y - 1)) {
      quad([[x0, y1, zFront], [x1, y1, zFront], [x1, y1, zBack], [x0, y1, zBack]], [0, 1, 0], solidUv);
    }
    if (!occupied(x, y + 1)) {
      quad([[x0, y0, zFront], [x0, y0, zBack], [x1, y0, zBack], [x1, y0, zFront]], [0, -1, 0], solidUv);
    }
    if (!occupied(x + 1, y)) {
      quad([[x1, y1, zFront], [x1, y0, zFront], [x1, y0, zBack], [x1, y1, zBack]], [1, 0, 0], solidUv);
    }
    if (!occupied(x - 1, y)) {
      quad([[x0, y1, zFront], [x0, y1, zBack], [x0, y0, zBack], [x0, y0, zFront]], [-1, 0, 0], solidUv);
    }
  }

  const vertexCount = positions.length / 3;
  const indexArray = vertexCount <= 65535 ? Uint16Array.from(indices) : Uint32Array.from(indices);
  const indexComponentType = vertexCount <= 65535 ? 5123 : 5125;
  const positionBytes = floatBytes(positions);
  const normalBytes = floatBytes(normals);
  const uvBytes = floatBytes(uvs);
  const indexBytes = indexArray.BYTES_PER_ELEMENT === 2
    ? uint16Bytes(indexArray) : uint32Bytes(indexArray);
  const chunks = [];
  let byteLength = 0;
  const addBufferView = (bytes, target) => {
    const offset = byteLength;
    chunks.push({ offset, bytes });
    byteLength += bytes.length;
    while (byteLength % 4) byteLength++;
    return { buffer: 0, byteOffset: offset, byteLength: bytes.length, target };
  };
  const views = [
    addBufferView(positionBytes, 34962),
    addBufferView(normalBytes, 34962),
    addBufferView(uvBytes, 34962),
    addBufferView(indexBytes, 34963),
  ];
  const bin = new Uint8Array(byteLength);
  for (const chunk of chunks) bin.set(chunk.bytes, chunk.offset);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], positions[index + axis]);
      max[axis] = Math.max(max[axis], positions[index + axis]);
    }
  }
  const doc = {
    asset: { version: '2.0', generator: 'Plitz Studio synthetic image-to-3D orchestrator' },
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: vertexCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: vertexCount, type: 'VEC2' },
      { bufferView: 3, componentType: indexComponentType, count: indexArray.length, type: 'SCALAR' },
    ],
    images: [{ uri: imageDataUri }],
    textures: [{ source: 0 }],
    materials: [{
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.9 },
      alphaMode: 'BLEND',
      doubleSided: true,
    }],
    meshes: [{
      name: 'Extruded image silhouette',
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
        indices: 3,
        material: 0,
      }],
    }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return packGlb(doc, bin);
}

function floatBytes(values) {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  return bytes;
}

function uint16Bytes(values) {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setUint16(i * 2, values[i], true);
  return bytes;
}

function uint32Bytes(values) {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i++) view.setUint32(i * 4, values[i], true);
  return bytes;
}

function packGlb(doc, bin) {
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const jsonLength = (json.length + 3) & ~3;
  const binLength = (bin.length + 3) & ~3;
  const totalLength = 12 + 8 + jsonLength + 8 + binLength;
  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  output.fill(0x20, 20, 20 + jsonLength);
  output.set(json, 20);
  const binOffset = 20 + jsonLength;
  view.setUint32(binOffset, binLength, true);
  view.setUint32(binOffset + 4, 0x004e4942, true);
  output.set(bin, binOffset + 8);
  return output;
}

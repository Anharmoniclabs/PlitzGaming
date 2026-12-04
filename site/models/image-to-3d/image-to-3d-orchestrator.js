import { predictForeground } from './background-segmenter.js';
import { buildMultiviewSurface } from './multiview-mesh.js';

const MAX_MESH_SIDE = 128;
const MAX_TEXTURE_DATA_URI = 5 * 1024 * 1024;

export function processImageToCutout(rgba, width, height, model, threshold = 0.5) {
  if (!Number.isFinite(threshold) || threshold < 0.1 || threshold > 0.9) {
    throw new RangeError('Background threshold must be between 0.1 and 0.9.');
  }
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 ||
      !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4) {
    throw new TypeError('Invalid image dimensions or RGBA data.');
  }
  // An existing cutout already identifies its background. The hidden RGB of
  // transparent pixels is arbitrary and can match dark clothing or outlines.
  let transparentBorder = false;
  for (let x = 0; x < width && !transparentBorder; x++) {
    transparentBorder = rgba[x * 4 + 3] === 0 || rgba[((height - 1) * width + x) * 4 + 3] === 0;
  }
  for (let y = 1; y < height - 1 && !transparentBorder; y++) {
    const rowStart = y * width;
    transparentBorder = rgba[rowStart * 4 + 3] === 0 || rgba[(rowStart + width - 1) * 4 + 3] === 0;
  }
  const cutout = new Uint8ClampedArray(rgba);
  let foregroundPixels = 0;
  if (transparentBorder) {
    const probabilities = new Float32Array(width * height);
    for (let pixel = 0; pixel < probabilities.length; pixel++) {
      const alphaIndex = pixel * 4 + 3;
      probabilities[pixel] = rgba[alphaIndex] / 255;
      const probability = probabilities[pixel];
      // Map the selected threshold to 50% coverage for the mesh alpha mask.
      // With the default threshold this preserves every original alpha byte.
      const coverage = probability < threshold
        ? 0.5 * probability / threshold
        : 0.5 + 0.5 * (probability - threshold) / (1 - threshold);
      cutout[alphaIndex] = Math.round(255 * coverage);
      if (probability >= threshold) foregroundPixels++;
    }
    if (!foregroundPixels) throw new Error('The image has no visible foreground at this threshold.');
    return { rgba: cutout, probabilities, foregroundPixels };
  }
  const probabilities = predictForeground(rgba, width, height, model);
  for (let pixel = 0; pixel < probabilities.length; pixel++) {
    const alphaIndex = pixel * 4 + 3;
    if (!rgba[alphaIndex]) probabilities[pixel] = 0;
    const probability = probabilities[pixel];
    const coverage = Math.max(0, Math.min(1, (probability - threshold + 0.08) / 0.16));
    cutout[alphaIndex] = Math.round(rgba[alphaIndex] * coverage);
    if (probability >= threshold) foregroundPixels++;
  }
  if (!foregroundPixels) throw new Error('The model found no foreground. Try a lower threshold or a clearer image.');
  return { rgba: cutout, probabilities, foregroundPixels };
}

export function createMeshSilhouette(mask, width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 ||
      !(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray || mask instanceof Float32Array) ||
      mask.length !== width * height) {
    throw new TypeError('Invalid silhouette dimensions.');
  }
  const active = Uint8Array.from(mask, value =>
    mask instanceof Float32Array ? (value >= 0.5 ? 255 : 0) : (value >= 128 ? 255 : 0));
  if (width < 2 || height < 2) return active;

  const queued = new Uint8Array((width - 1) * (height - 1));
  const queue = [];
  const enqueue = (x, y) => {
    if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) return;
    const index = y * (width - 1) + x;
    if (queued[index]) return;
    queued[index] = 1;
    queue.push(index);
  };
  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) enqueue(x, y);
  }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const block = queue[cursor];
    queued[block] = 0;
    const x = block % (width - 1);
    const y = Math.floor(block / (width - 1));
    const topLeft = y * width + x;
    const topRight = topLeft + 1;
    const bottomLeft = topLeft + width;
    const bottomRight = bottomLeft + 1;
    let fill = -1;
    if (active[topLeft] && active[bottomRight] && !active[topRight] && !active[bottomLeft]) {
      fill = mask[topRight] >= mask[bottomLeft] ? topRight : bottomLeft;
    } else if (active[topRight] && active[bottomLeft] && !active[topLeft] && !active[bottomRight]) {
      fill = mask[topLeft] >= mask[bottomRight] ? topLeft : bottomRight;
    }
    if (fill < 0) continue;
    active[fill] = 255;
    const changedX = fill % width;
    const changedY = Math.floor(fill / width);
    for (let blockY = changedY - 1; blockY <= changedY; blockY++) {
      for (let blockX = changedX - 1; blockX <= changedX; blockX++) enqueue(blockX, blockY);
    }
  }
  return active;
}

export function applyMeshSilhouette(rgba, sourceMask, silhouette, width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 ||
      !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4 ||
      !(sourceMask instanceof Uint8Array || sourceMask instanceof Uint8ClampedArray || sourceMask instanceof Float32Array) ||
      sourceMask.length !== width * height ||
      !(silhouette instanceof Uint8Array) || silhouette.length !== width * height) {
    throw new TypeError('Invalid image data for the mesh silhouette.');
  }
  const result = new Uint8ClampedArray(rgba);
  for (let pixel = 0; pixel < silhouette.length; pixel++) {
    const sourceActive = sourceMask instanceof Float32Array ? sourceMask[pixel] >= 0.5 : sourceMask[pixel] >= 128;
    if (!silhouette[pixel] || sourceActive) continue;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const neighbors = [
      x > 0 ? pixel - 1 : -1,
      x + 1 < width ? pixel + 1 : -1,
      y > 0 ? pixel - width : -1,
      y + 1 < height ? pixel + width : -1,
    ];
    const color = [0, 0, 0];
    let count = 0;
    for (const neighbor of neighbors) {
      if (neighbor < 0 || !silhouette[neighbor]) continue;
      const neighborActive = sourceMask instanceof Float32Array
        ? sourceMask[neighbor] >= 0.5
        : sourceMask[neighbor] >= 128;
      if (!neighborActive) continue;
      for (let channel = 0; channel < 3; channel++) color[channel] += result[neighbor * 4 + channel];
      count++;
    }
    if (!count) throw new Error('Mesh silhouette bridge has no neighboring foreground pixels.');
    const offset = pixel * 4;
    for (let channel = 0; channel < 3; channel++) result[offset + channel] = Math.round(color[channel] / count);
    result[offset + 3] = 255;
  }
  return result;
}

export function buildImageMeshGlb({ rgba, width, height, mask, imageDataUri, depth = 0.08, depthMap }) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || width > MAX_MESH_SIDE || height > MAX_MESH_SIDE ||
      !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4 ||
      !(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray || mask instanceof Float32Array) ||
      mask.length !== width * height || !Number.isFinite(depth) || depth <= 0 || depth > 1 ||
      typeof imageDataUri !== 'string' || imageDataUri.length > MAX_TEXTURE_DATA_URI ||
      !/^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(imageDataUri)) {
    throw new TypeError('Invalid silhouette, texture, or mesh dimensions.');
  }
  const active = createMeshSilhouette(mask, width, height);
  let foregroundCount = 0;
  for (const value of active) foregroundCount += Number(value > 0);
  if (!foregroundCount) throw new Error('Cannot create a mesh from an empty silhouette.');

  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const extent = Math.max(width, height);
  const cell = 1 / extent;
  const xStart = -width * cell / 2;
  const yStart = height * cell / 2;
  const frontRelief = depthMap ? 0.05 : 0;
  const backRelief = depthMap ? 0.03 : 0;
  const normalRelief = 0.15;
  if (depthMap !== undefined &&
      (!(depthMap instanceof Float32Array) || depthMap.length !== width * height ||
       !depthMap.every(value => Number.isFinite(value) && value >= 0 && value <= 1))) {
    throw new TypeError('Depth map must contain one normalized finite value per pixel.');
  }
  const vertexDepth = depthMap === undefined ? null : new Float32Array((width + 1) * (height + 1));
  const vertexCounts = depthMap === undefined ? null : new Uint8Array((width + 1) * (height + 1));
  if (depthMap) {
    const smoothedDepth = new Float32Array(depthMap.length);
    const weights = [1, 4, 6, 4, 1];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      if (!active[pixel]) continue;
      let total = 0;
      let weightTotal = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const neighborX = x + dx;
        const neighborY = y + dy;
        if (neighborX < 0 || neighborX >= width || neighborY < 0 || neighborY >= height) continue;
        const neighbor = neighborY * width + neighborX;
        if (!active[neighbor]) continue;
        const weight = weights[dx + 2] * weights[dy + 2];
        total += depthMap[neighbor] * weight;
        weightTotal += weight;
      }
      smoothedDepth[pixel] = total / weightTotal;
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      if (!active[pixel]) continue;
      for (const [vx, vy] of [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]]) {
        const index = vy * (width + 1) + vx;
        vertexDepth[index] += smoothedDepth[pixel];
        vertexCounts[index]++;
      }
    }
    for (let i = 0; i < vertexDepth.length; i++) {
      if (vertexCounts[i]) vertexDepth[i] /= vertexCounts[i];
    }
  }

  function surfacePoint(x, y, front) {
    const surfaceDepth = vertexDepth ? vertexDepth[y * (width + 1) + x] : 0;
    const z = front
      ? depth / 2 + surfaceDepth * frontRelief
      : -depth / 2 - surfaceDepth * backRelief;
    return [xStart + x * cell, yStart - y * cell, z];
  }

  function surfaceNormal(x, y, front) {
    if (!vertexDepth) return front ? [0, 0, 1] : [0, 0, -1];
    const zAt = (vx, vy) => {
      const index = vy * (width + 1) + vx;
      const value = vertexCounts?.[index] ? vertexDepth[index] : vertexDepth[y * (width + 1) + x];
      return front
        ? depth / 2 + value * frontRelief
        : -depth / 2 - value * backRelief;
    };
    const left = Math.max(0, x - 1);
    const right = Math.min(width, x + 1);
    const top = Math.max(0, y - 1);
    const bottom = Math.min(height, y + 1);
    const dzdx = (zAt(right, y) - zAt(left, y)) / Math.max(cell, (right - left) * cell);
    const dzdy = (zAt(x, top) - zAt(x, bottom)) / Math.max(cell, (bottom - top) * cell);
    const normal = front
      ? [-dzdx * normalRelief, -dzdy * normalRelief, 1]
      : [dzdx * normalRelief, dzdy * normalRelief, -1];
    const magnitude = Math.hypot(...normal);
    return normal.map(value => value / magnitude);
  }

  function quad(points, textureCoords, smoothNormals) {
    const base = positions.length / 3;
    const first = [
      points[1][0] - points[0][0],
      points[1][1] - points[0][1],
      points[1][2] - points[0][2],
    ];
    const second = [
      points[2][0] - points[0][0],
      points[2][1] - points[0][1],
      points[2][2] - points[0][2],
    ];
    let normal = [
      first[1] * second[2] - first[2] * second[1],
      first[2] * second[0] - first[0] * second[2],
      first[0] * second[1] - first[1] * second[0],
    ];
    const magnitude = Math.hypot(...normal);
    normal = magnitude > 1e-8 ? normal.map(value => value / magnitude) : [0, 0, 1];
    for (let i = 0; i < 4; i++) {
      positions.push(...points[i]);
      normals.push(...(smoothNormals?.[i] ?? normal));
      uvs.push(...textureCoords[i]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  function pixelUv(x, y) {
    const left = x / width;
    const right = (x + 1) / width;
    const top = y / height;
    const bottom = (y + 1) / height;
    return { left, right, top, bottom };
  }

  function occupied(x, y) {
    return x >= 0 && x < width && y >= 0 && y < height && active[y * width + x] > 0;
  }

  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!occupied(x, y)) continue;
    const uv = pixelUv(x, y);
    const frontUv = [[uv.left, uv.top], [uv.left, uv.bottom], [uv.right, uv.bottom], [uv.right, uv.top]];
    const backUv = [[uv.left, uv.top], [uv.right, uv.top], [uv.right, uv.bottom], [uv.left, uv.bottom]];
    quad([
      surfacePoint(x, y, true), surfacePoint(x, y + 1, true),
      surfacePoint(x + 1, y + 1, true), surfacePoint(x + 1, y, true),
    ], frontUv, [
      surfaceNormal(x, y, true), surfaceNormal(x, y + 1, true),
      surfaceNormal(x + 1, y + 1, true), surfaceNormal(x + 1, y, true),
    ]);
    quad([
      surfacePoint(x, y, false), surfacePoint(x + 1, y, false),
      surfacePoint(x + 1, y + 1, false), surfacePoint(x, y + 1, false),
    ], backUv, [
      surfaceNormal(x, y, false), surfaceNormal(x + 1, y, false),
      surfaceNormal(x + 1, y + 1, false), surfaceNormal(x, y + 1, false),
    ]);
    const center = [(x + 0.5) / width, (y + 0.5) / height];
    const solidUv = [center, center, center, center];
    if (!occupied(x, y - 1)) {
      quad([
        surfacePoint(x, y, true), surfacePoint(x + 1, y, true),
        surfacePoint(x + 1, y, false), surfacePoint(x, y, false),
      ], solidUv);
    }
    if (!occupied(x, y + 1)) {
      quad([
        surfacePoint(x, y + 1, true), surfacePoint(x, y + 1, false),
        surfacePoint(x + 1, y + 1, false), surfacePoint(x + 1, y + 1, true),
      ], solidUv);
    }
    if (!occupied(x + 1, y)) {
      quad([
        surfacePoint(x + 1, y, true), surfacePoint(x + 1, y + 1, true),
        surfacePoint(x + 1, y + 1, false), surfacePoint(x + 1, y, false),
      ], solidUv);
    }
    if (!occupied(x - 1, y)) {
      quad([
        surfacePoint(x, y, true), surfacePoint(x, y, false),
        surfacePoint(x, y + 1, false), surfacePoint(x, y + 1, true),
      ], solidUv);
    }
  }

  const name = depthMap ? 'Predicted full 3D image mesh' : 'Extruded image silhouette';
  return packTexturedSurface({ positions, normals, uvs, indices }, imageDataUri, name, false);
}

export function buildMultiviewMeshGlb({ views, imageDataUri }) {
  if (typeof imageDataUri !== 'string' || imageDataUri.length > MAX_TEXTURE_DATA_URI ||
      !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(imageDataUri)) {
    throw new TypeError('The four-view texture atlas must be a PNG.');
  }
  return packTexturedSurface(buildMultiviewSurface(views), imageDataUri, 'Four-view character mesh', true);
}

function packTexturedSurface({ positions, normals, uvs, indices }, imageDataUri, name, atlas) {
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
  let image = { uri: imageDataUri };
  if (atlas) {
    const decoded = atob(imageDataUri.slice(imageDataUri.indexOf(',') + 1));
    const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
    image = { bufferView: views.length, mimeType: 'image/png' };
    views.push(addBufferView(bytes));
  }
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
    images: [image],
    ...(atlas ? { samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }] } : {}),
    textures: [atlas ? { source: 0, sampler: 0 } : { source: 0 }],
    materials: [{
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.9 },
      ...(atlas ? { alphaMode: 'OPAQUE' } : { alphaMode: 'MASK', alphaCutoff: 0.5, doubleSided: true }),
    }],
    meshes: [{
      name,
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

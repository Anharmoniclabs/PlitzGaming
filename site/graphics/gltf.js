import { validateImageBytes } from './image-format.js';

export const MAX_MODEL_BYTES = 8 * 1024 * 1024;
const MAX_VERTICES = 250_000;
const MAX_INDICES = 750_000;
const MAX_NODES = 1024;
const MAX_KEYS = 250_000;
const MAX_DECODED_COMPONENTS = 8_000_000;
const MAX_TEXTURE_PIXELS = 32 * 1024 * 1024;
const COMPONENTS = {
  5120: { bytes: 1, get: 'getInt8', signed: true, max: 127 },
  5121: { bytes: 1, get: 'getUint8', max: 255 },
  5122: { bytes: 2, get: 'getInt16', signed: true, max: 32767 },
  5123: { bytes: 2, get: 'getUint16', max: 65535 },
  5125: { bytes: 4, get: 'getUint32', max: 4294967295 },
  5126: { bytes: 4, get: 'getFloat32' },
};
const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function requireValue(condition, message) {
  if (!condition) throw new TypeError('glTF: ' + message);
}
function list(value, name, maximum) {
  if (value === undefined) return [];
  requireValue(Array.isArray(value) && value.length <= maximum, name + ' exceeds its supported limit or is not an array.');
  return value;
}
function record(value, name) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), name + ' must be an object.');
  return value;
}
function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
  requireValue(Number.isSafeInteger(value) && value >= min && value <= max, name + ' is out of range.');
  return value;
}
function reference(value, values, name) {
  integer(value, name, 0, values.length - 1);
  return values[value];
}
function vector(value, size, fallback, name) {
  if (value === undefined) return Float32Array.from(fallback);
  requireValue(Array.isArray(value) && value.length === size && value.every(Number.isFinite), name + ' must contain finite numbers.');
  const result = Float32Array.from(value);
  requireValue(result.every(Number.isFinite), name + ' exceeds floating-point range.');
  return result;
}
function quaternion(value, name) {
  const result = vector(value, 4, [0, 0, 0, 1], name);
  const length = Math.hypot(...result);
  requireValue(length > 1e-8, name + ' cannot be a zero quaternion.');
  for (let i = 0; i < 4; i++) result[i] /= length;
  return result;
}
function identity() {
  return Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
function multiply(a, b) {
  const output = new Float32Array(16);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) {
    for (let k = 0; k < 4; k++) output[column * 4 + row] += a[k * 4 + row] * b[column * 4 + k];
  }
  requireValue(output.every(Number.isFinite), 'Node world matrix exceeds floating-point range.');
  return output;
}
function compose(translation, rotation, scale) {
  const [x, y, z, w] = rotation;
  const [sx, sy, sz] = scale;
  return Float32Array.from([
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    translation[0], translation[1], translation[2], 1,
  ]);
}
function decodeDataUri(uri, allowedMimes, name, maxBytes) {
  requireValue(typeof uri === 'string', name + ' URI must be a string.');
  const comma = uri.indexOf(',');
  requireValue(comma >= 0 && comma < 100, name + ' must embed its bytes in a base64 data URI. External resources are not supported.');
  const header = uri.slice(0, comma);
  const mime = header.startsWith('data:') && header.endsWith(';base64') ? header.slice(5, -7) : null;
  requireValue(allowedMimes.includes(mime), name + ' must use a supported embedded base64 MIME type.');
  const encoded = uri.slice(comma + 1);
  requireValue(encoded.length <= Math.ceil(maxBytes / 3) * 4, name + ' exceeds its byte budget.');
  requireValue(encoded.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded), name + ' contains invalid base64.');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  requireValue(encoded.length / 4 * 3 - padding <= maxBytes, name + ' exceeds its byte budget.');
  let decoded;
  try { decoded = atob(encoded); } catch { throw new TypeError('glTF: Invalid base64 in ' + name + '.'); }
  return { mime, bytes: Uint8Array.from(decoded, character => character.charCodeAt(0)) };
}
function unpack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let jsonBytes = bytes;
  let binary = null;
  if (bytes.length >= 4 && view.getUint32(0, true) === 0x46546c67) {
    requireValue(bytes.length >= 20 && view.getUint32(4, true) === 2 && view.getUint32(8, true) === bytes.length,
      'GLB header or declared length is invalid.');
    let offset = 12;
    let chunk = 0;
    while (offset < bytes.length) {
      requireValue(offset + 8 <= bytes.length, 'GLB chunk header is truncated.');
      const length = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      const end = offset + 8 + length;
      requireValue(length % 4 === 0 && end <= bytes.length, 'GLB chunk length is invalid.');
      requireValue(chunk !== 0 || type === 0x4e4f534a, 'The first GLB chunk must be JSON.');
      if (type === 0x4e4f534a) {
        requireValue(chunk === 0, 'GLB contains duplicate JSON chunks.');
        jsonBytes = bytes.subarray(offset + 8, end);
      } else if (type === 0x004e4942) {
        requireValue(binary === null, 'GLB contains duplicate binary chunks.');
        binary = bytes.subarray(offset + 8, end);
      }
      offset = end;
      chunk++;
    }
  }
  let document;
  try { document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes)); }
  catch { throw new TypeError('glTF: The document is not valid UTF-8 JSON.'); }
  return { document: record(document, 'Document'), binary };
}
function generatedNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const base of [a, b, c]) { normals[base] += nx; normals[base + 1] += ny; normals[base + 2] += nz; }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    requireValue(Number.isFinite(length), 'Generated normal exceeds floating-point range.');
    if (length > 1e-12) for (let k = 0; k < 3; k++) normals[i + k] /= length;
    else normals[i + 1] = 1;
  }
  return normals;
}

/** Parse a self-contained glTF 2.0/GLB into bounded CPU scene data. No network or GPU work occurs. */
export function parseGltf(input) {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input instanceof Uint8Array
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : input;
  requireValue(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= MAX_MODEL_BYTES,
    'Model must be a nonempty glTF/GLB no larger than 8 MiB.');
  const { document: doc, binary } = unpack(bytes);
  requireValue(doc.asset?.version === '2.0' && (doc.asset.minVersion === undefined || doc.asset.minVersion === '2.0'), 'Only glTF 2.0 is supported.');
  requireValue(list(doc.extensionsRequired, 'Required extensions', 64).length === 0, 'Required extensions are unsupported; export an uncompressed glTF 2.0 model.');
  const bufferDefinitions = list(doc.buffers, 'Buffers', 64);
  let resourceBytes = 0;
  const buffers = bufferDefinitions.map((definition, index) => {
    record(definition, 'Buffer');
    const length = integer(definition.byteLength, 'Buffer byteLength', 1, MAX_MODEL_BYTES);
    let data;
    if (definition.uri !== undefined) {
      data = decodeDataUri(definition.uri, ['application/octet-stream', 'application/gltf-buffer'], 'Buffer', MAX_MODEL_BYTES).bytes;
      requireValue(data.length === length, 'Embedded buffer length differs from byteLength.');
    } else {
      requireValue(index === 0 && binary !== null, 'Buffer bytes are missing. Use self-contained GLB or embedded-resource glTF.');
      requireValue(binary.length >= length && binary.length - length <= 3, 'GLB binary buffer length differs from byteLength.');
      data = binary.subarray(0, length);
    }
    resourceBytes += data.length;
    requireValue(resourceBytes <= MAX_MODEL_BYTES, 'Decoded buffers exceed 8 MiB.');
    return data;
  });
  const views = list(doc.bufferViews, 'Buffer views', 8192).map(definition => {
    record(definition, 'Buffer view');
    requireValue(!definition.extensions?.EXT_meshopt_compression, 'Compressed buffer views are unsupported.');
    const data = reference(definition.buffer, buffers, 'Buffer reference');
    const offset = integer(definition.byteOffset ?? 0, 'Buffer view offset', 0, data.length);
    const length = integer(definition.byteLength, 'Buffer view length', 1, data.length);
    requireValue(offset + length <= data.length, 'Buffer view exceeds its backing buffer.');
    const stride = definition.byteStride === undefined ? null : integer(definition.byteStride, 'Buffer view stride', 4, 252);
    requireValue(stride === null || stride % 4 === 0, 'Buffer view stride must be a multiple of four.');
    return { bytes: data.subarray(offset, offset + length), offset, stride };
  });
  const accessors = list(doc.accessors, 'Accessors', 8192);
  const accessorCache = new Map();
  let decodedComponents = 0;
  function readAccessor(index, type, components, normalized = null) {
    const definition = record(reference(index, accessors, 'Accessor reference'), 'Accessor');
    requireValue(definition.type === type && components.includes(definition.componentType), 'Accessor shape or component type is unsupported for this attribute.');
    requireValue(definition.normalized === undefined || typeof definition.normalized === 'boolean', 'Accessor normalized must be boolean.');
    requireValue(normalized === null || Boolean(definition.normalized) === normalized, 'Accessor normalization is invalid for this attribute.');
    requireValue(!definition.sparse, 'Sparse accessors are unsupported; export dense attributes.');
    if (accessorCache.has(index)) return accessorCache.get(index);
    const component = COMPONENTS[definition.componentType];
    const width = WIDTHS[type];
    const count = integer(definition.count, 'Accessor count', 1, MAX_INDICES);
    const view = reference(definition.bufferView, views, 'Accessor buffer view');
    const offset = integer(definition.byteOffset ?? 0, 'Accessor byte offset', 0, view.bytes.length);
    const packedStride = component.bytes * width;
    const stride = view.stride ?? packedStride;
    requireValue(stride >= packedStride && stride % component.bytes === 0 &&
      offset % component.bytes === 0 && (view.offset + offset) % component.bytes === 0,
    'Accessor alignment or stride is invalid.');
    requireValue(offset + (count - 1) * stride + packedStride <= view.bytes.length, 'Accessor exceeds its buffer view.');
    requireValue(!definition.normalized || definition.componentType !== 5126, 'Float accessors cannot be normalized.');
    decodedComponents += count * width;
    requireValue(decodedComponents <= MAX_DECODED_COMPONENTS, 'Decoded accessor data exceeds the component budget.');
    const data = new DataView(view.bytes.buffer, view.bytes.byteOffset, view.bytes.byteLength);
    const output = definition.componentType === 5125 ? new Uint32Array(count * width) : new Float32Array(count * width);
    for (let i = 0; i < count; i++) for (let k = 0; k < width; k++) {
      let value = data[component.get](offset + i * stride + k * component.bytes, true);
      if (definition.normalized) value = component.signed ? Math.max(-1, value / component.max) : value / component.max;
      requireValue(Number.isFinite(value), 'Accessor contains non-finite data.');
      output[i * width + k] = value;
    }
    const result = { data: output, count, definition };
    accessorCache.set(index, result);
    return result;
  }

  let imagePixels = 0;
  const images = list(doc.images, 'Images', 64).map(definition => {
    record(definition, 'Image');
    let data, mime;
    if (definition.uri !== undefined) {
      requireValue(definition.bufferView === undefined, 'Image cannot contain both uri and bufferView.');
      ({ bytes: data, mime } = decodeDataUri(definition.uri, ['image/png', 'image/jpeg', 'image/webp'], 'Image', 4 * 1024 * 1024));
      requireValue(definition.mimeType === undefined || definition.mimeType === mime, 'Image MIME type disagrees with its data URI.');
      resourceBytes += data.length;
      requireValue(resourceBytes <= MAX_MODEL_BYTES, 'Decoded model resources exceed 8 MiB.');
    } else {
      const view = reference(definition.bufferView, views, 'Image buffer view');
      requireValue(view.stride === null, 'Image buffer views cannot have a byte stride.');
      data = view.bytes;
      mime = definition.mimeType;
    }
    const size = validateImageBytes(data, mime, { maxBytes: 4 * 1024 * 1024 });
    imagePixels += size.width * size.height;
    requireValue(imagePixels <= MAX_TEXTURE_PIXELS, 'Decoded textures exceed the 32 megapixel model budget.');
    return { bytes: data, mime, ...size };
  });
  const samplers = list(doc.samplers, 'Texture samplers', 256).map(definition => {
    record(definition, 'Sampler');
    const sampler = {
      magFilter: definition.magFilter ?? 9729,
      minFilter: definition.minFilter ?? 9987,
      wrapS: definition.wrapS ?? 10497,
      wrapT: definition.wrapT ?? 10497,
    };
    requireValue([9728, 9729].includes(sampler.magFilter) && [9728, 9729, 9984, 9985, 9986, 9987].includes(sampler.minFilter) &&
      [33071, 33648, 10497].includes(sampler.wrapS) && [33071, 33648, 10497].includes(sampler.wrapT), 'Texture sampler contains unsupported values.');
    return sampler;
  });
  const textures = list(doc.textures, 'Textures', 256).map(definition => {
    record(definition, 'Texture');
    requireValue(!definition.extensions?.KHR_texture_basisu, 'Compressed KTX textures are unsupported.');
    reference(definition.source, images, 'Texture source');
    return { image: definition.source, sampler: definition.sampler === undefined ?
      { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 } : reference(definition.sampler, samplers, 'Texture sampler') };
  });
  function material(definition = {}) {
    record(definition, 'Material');
    const pbr = definition.pbrMetallicRoughness === undefined ? {} : record(definition.pbrMetallicRoughness, 'PBR material');
    requireValue(!definition.normalTexture && !definition.occlusionTexture && !definition.emissiveTexture && !pbr.metallicRoughnessTexture,
      'This importer currently supports base-color textures; bake other texture maps into base color before importing.');
    const color = vector(pbr.baseColorFactor, 4, [1, 1, 1, 1], 'Material color');
    requireValue(color.every(value => value >= 0 && value <= 1), 'Material color must be between zero and one.');
    const alphaMode = definition.alphaMode ?? 'OPAQUE';
    requireValue(['OPAQUE', 'MASK', 'BLEND'].includes(alphaMode), 'Material alpha mode is unsupported.');
    const alphaCutoff = definition.alphaCutoff ?? 0.5;
    requireValue(Number.isFinite(alphaCutoff) && alphaCutoff >= 0, 'Material alpha cutoff is invalid.');
    requireValue(definition.doubleSided === undefined || typeof definition.doubleSided === 'boolean', 'Material doubleSided must be boolean.');
    const result = { name: String(definition.name ?? 'Material').slice(0, 128), color, doubleSided: Boolean(definition.doubleSided), alphaMode, alphaCutoff };
    for (const [key, fallback] of [['metallicFactor', 1], ['roughnessFactor', 1]]) {
      const value = pbr[key] ?? fallback;
      requireValue(Number.isFinite(value) && value >= 0 && value <= 1, key + ' must be between zero and one.');
      result[key] = value;
    }
    if (pbr.baseColorTexture !== undefined) {
      const info = record(pbr.baseColorTexture, 'Base color texture');
      requireValue((info.texCoord ?? 0) === 0 && !info.extensions?.KHR_texture_transform, 'Only untransformed TEXCOORD_0 base-color textures are supported.');
      const texture = reference(info.index, textures, 'Base color texture');
      result.texture = texture.image;
      result.sampler = texture.sampler;
    }
    return result;
  }
  const materials = list(doc.materials, 'Materials', 256).map(material);
  const defaultMaterial = materials.length;
  materials.push(material());
  // WebGL 1 repeat/mipmap textures need power-of-two backing images. Count
  // distinct image/sampler uploads, including that expansion and mip levels.
  let texturePixels = 0;
  const textureUploads = new Set();
  const powerOfTwo = value => 2 ** Math.ceil(Math.log2(value));
  for (const surface of materials) if (surface.texture !== undefined) {
    const sampler = surface.sampler;
    const key = [surface.texture, sampler.magFilter, sampler.minFilter, sampler.wrapS, sampler.wrapT].join(':');
    if (textureUploads.has(key)) continue;
    textureUploads.add(key);
    const image = images[surface.texture];
    const mipmaps = sampler.minFilter >= 9984;
    const needsPowerOfTwo = mipmaps || sampler.wrapS !== 33071 || sampler.wrapT !== 33071;
    const width = needsPowerOfTwo ? powerOfTwo(image.width) : image.width;
    const height = needsPowerOfTwo ? powerOfTwo(image.height) : image.height;
    texturePixels += Math.ceil(width * height * (mipmaps ? 4 / 3 : 1));
    requireValue(texturePixels <= MAX_TEXTURE_PIXELS, 'Expanded texture uploads exceed the 32 megapixel model budget.');
  }
  let vertexCount = 0, indexCount = 0, primitiveCount = 0;
  const meshes = list(doc.meshes, 'Meshes', 256).map((definition, meshIndex) => {
    record(definition, 'Mesh');
    requireValue(definition.weights === undefined, 'Morph target weights are unsupported.');
    const primitives = list(definition.primitives, 'Mesh primitives', 512).map(primitive => {
      record(primitive, 'Mesh primitive');
      primitiveCount++;
      requireValue(primitiveCount <= 512, 'Model contains more than 512 mesh primitives.');
      requireValue((primitive.mode ?? 4) === 4, 'Only triangle primitives are supported.');
      requireValue(!primitive.targets && !primitive.extensions?.KHR_draco_mesh_compression, 'Morph targets and compressed primitives are unsupported.');
      const attributes = record(primitive.attributes, 'Primitive attributes');
      requireValue(attributes.JOINTS_1 === undefined && attributes.WEIGHTS_1 === undefined, 'More than four skin weights per vertex are unsupported.');
      const positions = readAccessor(attributes.POSITION, 'VEC3', [5126], false);
      vertexCount += positions.count;
      requireValue(vertexCount <= MAX_VERTICES, 'Model exceeds the 250,000 vertex budget.');
      let indices;
      if (primitive.indices === undefined) indices = Uint32Array.from({ length: positions.count }, (_, index) => index);
      else indices = Uint32Array.from(readAccessor(primitive.indices, 'SCALAR', [5121, 5123, 5125], false).data);
      indexCount += indices.length;
      requireValue(indices.length > 0 && indices.length % 3 === 0 && indexCount <= MAX_INDICES && indices.every(index => index < positions.count),
        'Triangle indices are invalid or exceed the 750,000 index budget.');
      let normals;
      if (attributes.NORMAL === undefined) normals = generatedNormals(positions.data, indices);
      else {
        const source = readAccessor(attributes.NORMAL, 'VEC3', [5126], false);
        requireValue(source.count === positions.count, 'Normal count differs from position count.');
        normals = source.data;
        for (let i = 0; i < normals.length; i += 3) requireValue(Math.hypot(normals[i], normals[i + 1], normals[i + 2]) > 1e-8, 'Normals must be nonzero.');
      }
      const materialIndex = primitive.material ?? defaultMaterial;
      const surface = reference(materialIndex, materials, 'Primitive material');
      let uvs = new Float32Array(positions.count * 2);
      if (attributes.TEXCOORD_0 !== undefined) {
        const source = readAccessor(attributes.TEXCOORD_0, 'VEC2', [5126, 5121, 5123]);
        requireValue(source.count === positions.count && (source.definition.componentType === 5126 || source.definition.normalized), 'UV count or integer normalization is invalid.');
        uvs = source.data;
      } else requireValue(surface.texture === undefined, 'Textured primitives require TEXCOORD_0.');
      const result = { positions: positions.data, normals, uvs, indices, material: materialIndex };
      requireValue((attributes.JOINTS_0 === undefined) === (attributes.WEIGHTS_0 === undefined), 'Skin joints and weights must appear together.');
      if (attributes.JOINTS_0 !== undefined) {
        const joints = readAccessor(attributes.JOINTS_0, 'VEC4', [5121, 5123], false);
        const weights = readAccessor(attributes.WEIGHTS_0, 'VEC4', [5126, 5121, 5123]);
        requireValue(joints.count === positions.count && weights.count === positions.count &&
          (weights.definition.componentType === 5126 || weights.definition.normalized), 'Skin attribute count or normalization is invalid.');
        result.joints = Uint16Array.from(joints.data);
        result.weights = Float32Array.from(weights.data);
        for (let i = 0; i < result.weights.length; i += 4) {
          let sum = 0;
          for (let k = 0; k < 4; k++) { requireValue(result.weights[i + k] >= 0, 'Skin weights cannot be negative.'); sum += result.weights[i + k]; }
          requireValue(sum > 1e-8, 'Each skinned vertex needs nonzero weights.');
          for (let k = 0; k < 4; k++) result.weights[i + k] /= sum;
        }
      }
      return result;
    });
    requireValue(primitives.length > 0, 'Meshes must contain at least one primitive.');
    return { name: String(definition.name ?? 'Mesh ' + (meshIndex + 1)).slice(0, 128), primitives };
  });
  const nodeDefinitions = list(doc.nodes, 'Nodes', MAX_NODES);
  const nodes = nodeDefinitions.map((definition, index) => {
    record(definition, 'Node');
    requireValue(definition.weights === undefined, 'Node morph weights are unsupported.');
    const usesMatrix = definition.matrix !== undefined;
    requireValue(!usesMatrix || (definition.translation === undefined && definition.rotation === undefined && definition.scale === undefined), 'Node must use a matrix or TRS, not both.');
    const translation = vector(definition.translation, 3, [0, 0, 0], 'Node translation');
    const rotation = quaternion(definition.rotation, 'Node rotation');
    const scale = vector(definition.scale, 3, [1, 1, 1], 'Node scale');
    const matrix = usesMatrix ? vector(definition.matrix, 16, [], 'Node matrix') : compose(translation, rotation, scale);
    requireValue(matrix.every(Number.isFinite), 'Node matrix exceeds floating-point range.');
    requireValue(Math.abs(matrix[3]) < 1e-6 && Math.abs(matrix[7]) < 1e-6 && Math.abs(matrix[11]) < 1e-6 && Math.abs(matrix[15] - 1) < 1e-6, 'Node matrices must be affine.');
    const children = list(definition.children, 'Node children', MAX_NODES).map(child => {
      reference(child, nodeDefinitions, 'Child node');
      requireValue(child !== index, 'A node cannot be its own child.');
      return child;
    });
    requireValue(new Set(children).size === children.length, 'Node contains duplicate children.');
    const result = { name: String(definition.name ?? 'Node ' + (index + 1)).slice(0, 128), children, translation, rotation, scale, matrix, usesMatrix };
    if (definition.mesh !== undefined) { reference(definition.mesh, meshes, 'Node mesh'); result.mesh = definition.mesh; }
    if (definition.skin !== undefined) result.skin = definition.skin;
    return result;
  });
  for (let parent = 0; parent < nodes.length; parent++) for (const child of nodes[parent].children) {
    requireValue(nodes[child].parent === undefined, 'Nodes must have at most one parent.');
    nodes[child].parent = parent;
  }
  const visited = new Uint8Array(nodes.length);
  function world(index) {
    requireValue(visited[index] !== 1, 'Node hierarchy contains a cycle.');
    if (visited[index] === 2) return nodes[index].worldMatrix;
    visited[index] = 1;
    const node = nodes[index];
    node.worldMatrix = node.parent === undefined ? Float32Array.from(node.matrix) : multiply(world(node.parent), node.matrix);
    visited[index] = 2;
    return node.worldMatrix;
  }
  for (let index = 0; index < nodes.length; index++) world(index);
  const scenes = list(doc.scenes, 'Scenes', 64);
  let sceneRoots;
  if (scenes.length) {
    const scene = record(reference(doc.scene ?? 0, scenes, 'Default scene'), 'Scene');
    sceneRoots = list(scene.nodes, 'Scene roots', MAX_NODES).map(index => {
      reference(index, nodes, 'Scene root');
      requireValue(nodes[index].parent === undefined, 'Scene roots cannot also be child nodes.');
      return index;
    });
    requireValue(new Set(sceneRoots).size === sceneRoots.length, 'Scene roots must be unique.');
  } else {
    requireValue(doc.scene === undefined, 'Default scene references a missing scene.');
    sceneRoots = nodes.flatMap((node, index) => node.parent === undefined ? [index] : []);
  }
  let expandedVertices = 0, expandedIndices = 0, drawCount = 0;
  const activeNodes = new Set();
  const pendingNodes = [...sceneRoots];
  while (pendingNodes.length) {
    const index = pendingNodes.pop();
    if (activeNodes.has(index)) continue;
    activeNodes.add(index);
    const node = nodes[index];
    pendingNodes.push(...node.children);
    if (node.mesh === undefined) continue;
    for (const primitive of meshes[node.mesh].primitives) {
      expandedVertices += primitive.positions.length / 3;
      expandedIndices += primitive.indices.length;
      drawCount++;
      requireValue(expandedVertices <= 1_000_000 && expandedIndices <= 3_000_000 && drawCount <= 4096,
        'Instanced scene exceeds its 1,000,000 vertex, 3,000,000 index or 4096 draw budget.');
    }
  }
  const skins = list(doc.skins, 'Skins', 64).map(definition => {
    record(definition, 'Skin');
    const joints = list(definition.joints, 'Skin joints', 256).map(index => { reference(index, nodes, 'Joint node'); return index; });
    requireValue(joints.length > 0 && new Set(joints).size === joints.length, 'Skin joints must be nonempty and unique.');
    let inverseBindMatrices;
    if (definition.inverseBindMatrices === undefined) {
      inverseBindMatrices = new Float32Array(joints.length * 16);
      for (let i = 0; i < joints.length; i++) inverseBindMatrices.set(identity(), i * 16);
    } else {
      const source = readAccessor(definition.inverseBindMatrices, 'MAT4', [5126], false);
      requireValue(source.count === joints.length, 'Inverse bind matrix count must equal joint count.');
      inverseBindMatrices = source.data;
    }
    const result = { name: String(definition.name ?? 'Skin').slice(0, 128), joints, inverseBindMatrices };
    if (definition.skeleton !== undefined) { reference(definition.skeleton, nodes, 'Skeleton root'); result.skeleton = definition.skeleton; }
    return result;
  });
  for (const node of nodes) if (node.skin !== undefined) {
    const skin = reference(node.skin, skins, 'Node skin');
    requireValue(node.mesh !== undefined, 'Skinned nodes must reference a mesh.');
    for (const primitive of meshes[node.mesh].primitives) {
      requireValue(primitive.joints && primitive.weights, 'Every skinned primitive needs joints and weights.');
      requireValue(primitive.joints.every(joint => joint < skin.joints.length), 'Vertex joint index exceeds the skin joint palette.');
    }
  }
  let keyCount = 0;
  const animations = list(doc.animations, 'Animations', 64).map((definition, index) => {
    record(definition, 'Animation');
    const samplers = list(definition.samplers, 'Animation samplers', 2048);
    const targets = new Set();
    let duration = 0;
    const channels = list(definition.channels, 'Animation channels', 2048).map(channel => {
      record(channel, 'Animation channel');
      const target = record(channel.target, 'Animation target');
      const node = reference(target.node, nodes, 'Animated node');
      requireValue(['translation', 'rotation', 'scale'].includes(target.path), 'Only translation, rotation and scale animation channels are supported.');
      requireValue(!node.usesMatrix, 'Animated nodes must use TRS instead of a matrix.');
      const key = target.node + ':' + target.path;
      requireValue(!targets.has(key), 'An animation cannot target the same node property twice.');
      targets.add(key);
      const sampler = record(reference(channel.sampler, samplers, 'Animation sampler'), 'Animation sampler');
      const interpolation = sampler.interpolation ?? 'LINEAR';
      requireValue(['LINEAR', 'STEP', 'CUBICSPLINE'].includes(interpolation), 'Animation interpolation is unsupported.');
      const times = readAccessor(sampler.input, 'SCALAR', [5126], false);
      const values = readAccessor(sampler.output, target.path === 'rotation' ? 'VEC4' : 'VEC3', [5126], false);
      keyCount += times.count;
      const valuesPerKey = interpolation === 'CUBICSPLINE' ? 3 : 1;
      requireValue(keyCount <= MAX_KEYS && times.count * valuesPerKey === values.count, 'Animation key count differs or exceeds the 250,000 key budget.');
      for (let i = 0; i < times.count; i++) requireValue(times.data[i] >= 0 && (i === 0 || times.data[i] > times.data[i - 1]), 'Animation times must be nonnegative and strictly increasing.');
      let output = values.data;
      if (target.path === 'rotation') {
        output = Float32Array.from(values.data);
        // Cubic tangents are derivatives, not unit quaternions. Normalize only
        // each key's value, keeping the in/value/out layout intact for the sampler.
        for (let i = valuesPerKey === 3 ? 4 : 0; i < output.length; i += 4 * valuesPerKey) {
          const length = Math.hypot(output[i], output[i + 1], output[i + 2], output[i + 3]);
          requireValue(length > 1e-8, 'Animated rotation cannot contain zero quaternions.');
          for (let k = 0; k < 4; k++) output[i + k] /= length;
        }
      }
      duration = Math.max(duration, times.data[times.count - 1]);
      return { node: target.node, path: target.path, times: times.data, values: output, interpolation };
    });
    requireValue(channels.length > 0, 'Animations must contain channels.');
    return { name: String(definition.name ?? 'Animation ' + (index + 1)).slice(0, 128), duration, channels };
  });
  return { nodes, meshes, materials, images, skins, animations, sceneRoots,
    stats: { vertices: expandedVertices, indices: expandedIndices, draws: drawCount,
      texturePixels: Math.max(imagePixels, texturePixels) } };
}

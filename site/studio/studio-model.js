import { readProp } from '../graphics/prop-mesh.js';
import { validateImageBytes, MAX_IMAGE_BYTES } from '../graphics/image-format.js';
import { parseGltf, MAX_MODEL_BYTES } from '../graphics/gltf.js';
export {
  validateImageBytes, MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS,
  MAX_IMAGE_SOURCE_BYTES, MAX_IMAGE_SOURCE_DIMENSION, MAX_IMAGE_SOURCE_PIXELS,
} from '../graphics/image-format.js';
export { MAX_MODEL_BYTES } from '../graphics/gltf.js';

export const PROJECT_VERSION = 1;
export const MAX_PROJECTS = 20;
export const MAX_OBJECTS = 256;
export const MAX_PROJECT_ASSET_DATA = 16 * 1024 * 1024;
export const MAX_MESH_BYTES = 192 * 1024;
// Project edits repeatedly validate the same immutable embedded model. Bound
// this cache by encoded bytes so drag edits do not repeatedly parse large GLBs.
const modelValidationCache = new Map();
let modelValidationBytes = 0;
// Keep only validated dimensions, never decoded raster/byte buffers. Count two
// bytes per string code unit conservatively, including MIME metadata, and evict
// least-recently-used entries so abandoned projects cannot retain unbounded data.
const MAX_IMAGE_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_CACHE_ENTRIES = 32;
const imageValidationCache = new Map();
let imageValidationBytes = 0;
export const OBJECT_TYPES = Object.freeze({
  camera: { label: 'Camera', color: '#91a8ff' },
  light: { label: 'Sunlight', color: '#ffd36e' },
  player: { label: 'Player start', color: '#72d4c2' },
  cube: { label: 'Cube', color: '#ff7959' },
  sphere: { label: 'Sphere', color: '#65c9b4' },
  tree: { label: 'Tree', color: '#78ae72' },
  building: { label: 'Building', color: '#c58e69' },
  rig: { label: 'Semaphore rig', color: '#f1bf68' },
  mesh: { label: 'Static mesh', color: '#90a9e8' },
  image: { label: 'Image texture', color: '#c58bd8' },
  model: { label: 'glTF model', color: '#ffffff' },
});

export function createProject(name, template = 'blank') {
  const cleanName = String(name).trim();
  if (!cleanName || cleanName.length > 64) throw new RangeError('Project names must be 1–64 characters.');
  if (!['blank', 'top-down'].includes(template)) throw new TypeError('Choose a supported project template.');
  const project = {
    version: PROJECT_VERSION,
    id: makeId(),
    name: cleanName,
    template,
    nextObjectId: 4,
    objects: [
      makeObject(1, 'camera', 'Camera', [0, 6, 10]),
      makeObject(2, 'light', 'Sunlight', [-4, 8, -3]),
      makeObject(3, 'player', 'Player Start', [0, 0, 0]),
    ],
  };
  if (template === 'top-down') project.objects[0].position = [0, 18, 0];
  return project;
}

export function makeObject(id, type, name, position = [0, 0, 0], asset = null) {
  const definition = Object.hasOwn(OBJECT_TYPES, type) ? OBJECT_TYPES[type] : null;
  if (!definition) throw new TypeError(`Unsupported object type: ${type}`);
  return {
    id,
    type,
    name,
    position: [...position],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    color: definition.color,
    visible: true,
    ...(asset ? { asset } : {}),
  };
}

export function validateProject(value) {
  if (!value || typeof value !== 'object' || value.version !== PROJECT_VERSION) {
    throw new TypeError('This is not a supported Plitz Studio project.');
  }
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 64) {
    throw new TypeError('Project name must be 1–64 characters.');
  }
  if (!['blank', 'top-down'].includes(value.template) || !Array.isArray(value.objects) ||
      value.objects.length > MAX_OBJECTS) {
    throw new TypeError('Project scene is invalid or exceeds the object limit.');
  }
  const ids = new Set();
  let decodedTexturePixels = 0;
  let expandedModelVertices = 0;
  // Check the complete encoded budget before decoding even the first asset.
  // A small compressed file may still have an enormous decoded image size;
  // that independent budget is checked by validateImageBytes below.
  let totalAssetData = 0;
  for (const object of value.objects) {
    if (typeof object?.asset?.data === 'string') totalAssetData += object.asset.data.length;
    if (totalAssetData > MAX_PROJECT_ASSET_DATA) {
      throw new RangeError('Imported assets exceed the project size limit.');
    }
  }
  const objects = Array.from(value.objects, object => {
    if (!object || !Number.isSafeInteger(object.id) || object.id < 1 ||
        object.id >= Number.MAX_SAFE_INTEGER || ids.has(object.id)) {
      throw new TypeError('Scene object IDs must be unique positive integers.');
    }
    ids.add(object.id);
    if (!Object.hasOwn(OBJECT_TYPES, object.type) || typeof object.name !== 'string' ||
        !object.name.trim() || object.name.length > 64) {
      throw new TypeError('Scene object type or name is invalid.');
    }
    const vector = (items, scale = false) => {
      if (!Array.isArray(items) || items.length !== 3 ||
          ![0, 1, 2].every(axis => Number.isFinite(items[axis]) && Math.abs(items[axis]) <= 10000)) {
        throw new TypeError('Scene transforms must contain three finite, bounded numbers.');
      }
      if (scale && items.some(n => n < 0.01 || n > 1000)) {
        throw new TypeError('Object scale must be between 0.01 and 1000.');
      }
      return [...items];
    };
    if (typeof object.color !== 'string' || !/^#[\da-f]{6}$/i.test(object.color) ||
        typeof object.visible !== 'boolean') {
      throw new TypeError('Scene object appearance is invalid.');
    }
    const asset = validateAsset(object.type, object.asset);
    const rigOverrides = validateRigOverrides(object.type, object.rigOverrides, asset);
    if (object.type === 'model') {
      const model = parsedModel(asset.data);
      expandedModelVertices += model.stats.vertices;
      decodedTexturePixels += model.stats.texturePixels;
    } else if (object.type === 'image') {
      const size = validatedImageMetadata(asset);
      decodedTexturePixels += size.width * size.height;
    }
    if (expandedModelVertices > 2_000_000 || decodedTexturePixels > 64 * 1024 * 1024) {
      throw new RangeError('Project exceeds its 2,000,000 model vertex or 64 megapixel texture budget.');
    }
    return {
      id: object.id,
      type: object.type,
      name: object.name.trim(),
      position: vector(object.position),
      rotation: vector(object.rotation),
      scale: vector(object.scale, true),
      color: object.color,
      visible: object.visible,
      ...(asset ? { asset } : {}),
      ...(rigOverrides ? { rigOverrides } : {}),
    };
  });
  const nextObjectId = Number.isSafeInteger(value.nextObjectId) && value.nextObjectId > 0
    ? Math.max(value.nextObjectId, ...objects.map(object => object.id + 1), 1)
    : Math.max(...objects.map(object => object.id + 1), 1);
  if (nextObjectId >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Scene object IDs are exhausted.');
  }
  return {
    version: PROJECT_VERSION,
    id: typeof value.id === 'string' && value.id.trim() && value.id.length <= 100 ? value.id : makeId(),
    name: value.name.trim(),
    template: value.template,
    nextObjectId,
    objects,
  };
}

function validateAsset(type, asset) {
  if (type !== 'mesh' && type !== 'image' && type !== 'model') {
    if (asset !== undefined) throw new TypeError('Only imported assets may include asset data.');
    return null;
  }
  if (!asset || typeof asset !== 'object' || typeof asset.data !== 'string' ||
      asset.data.length === 0) {
    throw new TypeError('Imported asset data is invalid.');
  }
  const maxBytes = type === 'model' ? MAX_MODEL_BYTES : type === 'mesh' ? MAX_MESH_BYTES : MAX_IMAGE_BYTES;
  const sizeLimit = maxBytes >= 1024 * 1024 ? `${maxBytes / (1024 * 1024)} MiB` : `${maxBytes / 1024} KiB`;
  if (asset.data.length > Math.ceil(maxBytes / 3) * 4) {
    throw new RangeError(`Imported ${type} exceeds the ${sizeLimit} size limit.`);
  }
  if (asset.data.length % 4 !== 0) {
    throw new TypeError('Imported asset data is not valid base64.');
  }
  const padding = asset.data.endsWith('==') ? 2 : asset.data.endsWith('=') ? 1 : 0;
  if (asset.data.length / 4 * 3 - padding > maxBytes) {
    throw new RangeError(`Imported ${type} exceeds the ${sizeLimit} size limit.`);
  }
  if (type === 'image') {
    if (asset.kind !== 'image' || !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime)) {
      throw new TypeError('Image asset must be a PNG, JPEG, or WebP no larger than 8 MiB.');
    }
    // The identical immutable string and MIME already passed the full base64
    // and image-header checks. Avoid scanning megabytes again on each edit.
    // Type/byte limits above and aggregate project limits still run every time.
    if (imageValidationCache.get(asset.data)?.mime === asset.mime) {
      return { kind: 'image', mime: asset.mime, data: asset.data };
    }
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(asset.data)) {
    throw new TypeError('Imported asset data is not valid base64.');
  }
  if (type === 'model') {
    if (asset.kind !== 'gltf') throw new TypeError('Model asset must be a glTF or GLB file.');
    parsedModel(asset.data);
    return { kind: 'gltf', data: asset.data };
  }
  if (type === 'mesh') {
    if (asset.kind !== 'pmsh') {
      throw new TypeError('Static mesh asset must be a supported PM01 file smaller than 192 KiB.');
    }
    readProp(decodeBase64(asset.data));
    return { kind: 'pmsh', data: asset.data };
  }
  validatedImageMetadata(asset);
  return { kind: 'image', mime: asset.mime, data: asset.data };
}

// Called only after validateAsset has checked the type, byte budget and base64.
// A cache hit must match both immutable payload and MIME; project-wide budgets
// are still accumulated on every validation, including duplicate image objects.
function validatedImageMetadata(asset) {
  const existing = imageValidationCache.get(asset.data);
  if (existing?.mime === asset.mime) {
    imageValidationCache.delete(asset.data);
    imageValidationCache.set(asset.data, existing);
    return existing;
  }
  const metadata = validateImageBytes(decodeBase64(asset.data), asset.mime);
  const keyBytes = (asset.data.length + asset.mime.length) * 2;
  if (keyBytes > MAX_IMAGE_CACHE_BYTES) return metadata;
  if (existing) {
    imageValidationCache.delete(asset.data);
    imageValidationBytes -= existing.keyBytes;
  }
  while (imageValidationCache.size && (imageValidationCache.size >= MAX_IMAGE_CACHE_ENTRIES ||
      imageValidationBytes + keyBytes > MAX_IMAGE_CACHE_BYTES)) {
    const oldest = imageValidationCache.keys().next().value;
    imageValidationBytes -= imageValidationCache.get(oldest).keyBytes;
    imageValidationCache.delete(oldest);
  }
  const result = { ...metadata, mime: asset.mime, keyBytes };
  imageValidationCache.set(asset.data, result);
  imageValidationBytes += keyBytes;
  return result;
}

function parsedModel(data) {
  if (modelValidationCache.has(data)) return modelValidationCache.get(data);
  const model = parseGltf(decodeBase64(data));
  while (modelValidationCache.size &&
      (modelValidationBytes + data.length > MAX_PROJECT_ASSET_DATA || modelValidationCache.size >= 8)) {
    const oldest = modelValidationCache.keys().next().value;
    modelValidationCache.delete(oldest);
    modelValidationBytes -= oldest.length;
  }
  modelValidationCache.set(data, model);
  modelValidationBytes += data.length;
  return model;
}

function validateRigOverrides(type, overrides, asset) {
  if (overrides === undefined) return null;
  if (type !== 'model' || !Array.isArray(overrides)) {
    throw new TypeError('Only model assets may include a joint pose override array.');
  }
  const model = parsedModel(asset.data);
  const joints = new Set(model.skins.flatMap(skin => skin.joints));
  if (overrides.length > joints.size) throw new RangeError('Joint pose overrides exceed the model joint count.');
  const seen = new Set();
  return Array.from(overrides, override => {
    if (!override || !Number.isSafeInteger(override.node) || !joints.has(override.node) || seen.has(override.node)) {
      throw new TypeError('Joint pose overrides must reference unique skin joint nodes.');
    }
    seen.add(override.node);
    const bounded = (value, size, name, min, max) => {
      if (!Array.isArray(value) || value.length !== size ||
          !Array.from({ length: size }, (_, i) => value[i]).every(n => Number.isFinite(n) && n >= min && n <= max)) {
        throw new TypeError('Joint ' + name + ' contains invalid or out-of-range values.');
      }
      return [...value];
    };
    const rotation = bounded(override.rotation, 4, 'rotation', -10000, 10000);
    const length = Math.hypot(...rotation);
    if (length < 1e-8) throw new TypeError('Joint rotation cannot be a zero quaternion.');
    return {
      node: override.node,
      translation: bounded(override.translation, 3, 'translation', -10000, 10000),
      rotation: rotation.map(value => value / length),
      scale: bounded(override.scale, 3, 'scale', 0.01, 1000),
    };
  });
}


function decodeBase64(value) {
  try {
    const decoded = atob(value);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
    return bytes;
  } catch {
    throw new TypeError('Imported asset data is not valid base64.');
  }
}

export function validateProjectStore(value) {
  if (!value || typeof value !== 'object' || value.version !== PROJECT_VERSION ||
      !Array.isArray(value.projects) || value.projects.length > MAX_PROJECTS) {
    throw new TypeError('Saved project library is invalid.');
  }
  const projects = Array.from(value.projects, validateProject);
  if (new Set(projects.map(project => project.id)).size !== projects.length) {
    throw new TypeError('Saved project IDs must be unique.');
  }
  const activeId = projects.some(project => project.id === value.activeId)
    ? value.activeId
    : (projects[0]?.id ?? null);
  return { version: PROJECT_VERSION, activeId, projects };
}

function makeId() {
  return `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

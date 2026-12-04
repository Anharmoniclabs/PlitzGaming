import { readProp } from './graphics/prop-mesh.js';

export const PROJECT_VERSION = 1;
export const MAX_PROJECTS = 20;
export const MAX_OBJECTS = 256;
export const MAX_PROJECT_ASSET_DATA = 650_000;
const MAX_MESH_BYTES = 192 * 1024;
const MAX_IMAGE_BYTES = 256 * 1024;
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
  let totalAssetData = 0;
  const objects = value.objects.map(object => {
    if (!object || !Number.isSafeInteger(object.id) || object.id < 1 || ids.has(object.id)) {
      throw new TypeError('Scene object IDs must be unique positive integers.');
    }
    ids.add(object.id);
    if (!Object.hasOwn(OBJECT_TYPES, object.type) || typeof object.name !== 'string' ||
        !object.name.trim() || object.name.length > 64) {
      throw new TypeError('Scene object type or name is invalid.');
    }
    const vector = (items, scale = false) => {
      if (!Array.isArray(items) || items.length !== 3 ||
          !items.every(n => Number.isFinite(n) && Math.abs(n) <= 10000)) {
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
    if (asset) totalAssetData += asset.data.length;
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
    };
  });
  if (totalAssetData > MAX_PROJECT_ASSET_DATA) {
    throw new RangeError('Imported assets exceed the project size limit.');
  }
  const nextObjectId = Number.isSafeInteger(value.nextObjectId) && value.nextObjectId > 0
    ? Math.max(value.nextObjectId, ...objects.map(object => object.id + 1), 1)
    : Math.max(...objects.map(object => object.id + 1), 1);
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
  if (type !== 'mesh' && type !== 'image') {
    if (asset !== undefined) throw new TypeError('Only imported assets may include asset data.');
    return null;
  }
  if (!asset || typeof asset !== 'object' || typeof asset.data !== 'string' ||
      asset.data.length === 0 || asset.data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(asset.data)) {
    throw new TypeError('Imported asset data is invalid.');
  }
  const bytes = decodeBase64(asset.data);
  if (type === 'mesh') {
    if (asset.kind !== 'pmsh' || bytes.length > MAX_MESH_BYTES) {
      throw new TypeError('Static mesh asset must be a supported PM01 file smaller than 192 KiB.');
    }
    readProp(bytes);
    return { kind: 'pmsh', data: asset.data };
  }
  if (asset.kind !== 'image' || !['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime) ||
      bytes.length > MAX_IMAGE_BYTES) {
    throw new TypeError('Image asset must be a PNG, JPEG, or WebP smaller than 256 KiB.');
  }
  return { kind: 'image', mime: asset.mime, data: asset.data };
}

function decodeBase64(value) {
  try {
    const decoded = atob(value);
    return Uint8Array.from(decoded, character => character.charCodeAt(0));
  } catch {
    throw new TypeError('Imported asset data is not valid base64.');
  }
}

export function validateProjectStore(value) {
  if (!value || typeof value !== 'object' || value.version !== PROJECT_VERSION ||
      !Array.isArray(value.projects) || value.projects.length > MAX_PROJECTS) {
    throw new TypeError('Saved project library is invalid.');
  }
  const projects = value.projects.map(validateProject);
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

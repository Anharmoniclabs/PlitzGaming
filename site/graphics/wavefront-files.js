// Resolve Wavefront companions exclusively against the files the caller supplied.
// Wavefront's OBJ importer returns Plitz material meshes and top-origin image UVs.
import { parseMTL, parseOBJ } from './wavefront.js';

function normalizePath(path) {
  const segments = [];
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') segments.pop();
    else segments.push(part);
  }
  return segments.join('/');
}

const pathOf = file => normalizePath(file.webkitRelativePath || file.name);
const basename = path => path.slice(path.lastIndexOf('/') + 1);
const isImage = file => /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name);

function companion(reference, owner, candidates) {
  const path = pathOf(owner);
  const target = normalizePath(path.slice(0, path.lastIndexOf('/') + 1) + reference);
  const exact = candidates.filter(file => pathOf(file) === target);
  if (exact.length === 1) return exact[0];
  const name = basename(normalizePath(reference));
  const byName = candidates.filter(file => basename(pathOf(file)) === name);
  if (byName.length === 1) return byName[0];
  if (exact.length || byName.length) throw Error('Multiple selected files match "' + reference + '".');

  const folded = candidates.filter(file => basename(pathOf(file)).toLowerCase() === name.toLowerCase());
  if (folded.length > 1) throw Error('Multiple selected files match "' + reference + '".');
  return folded[0];
}

function imageTexture(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({source:image});
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(Error('Could not decode texture "' + file.name + '".'));
    };
    image.src = url;
  });
}

export async function loadObjFiles(input) {
  const files = Array.from(input);
  const objects = files.filter(file => /\.obj$/i.test(file.name));
  if (objects.length !== 1) throw Error('Choose one OBJ together with its material and texture files.');
  const obj = objects[0], geometry = parseOBJ(await obj.text());
  const available = files.filter(file => /\.mtl$/i.test(file.name));
  const images = files.filter(isImage);
  const warnings = new Set();
  const materialFiles = new Set();
  if (geometry.materialLibraries.length) {
    for (const ref of geometry.materialLibraries) {
      const file = companion(ref, obj, available);
      if (file) materialFiles.add(file);
      else warnings.add('Missing material library: ' + ref);
    }
  } else {
    available.forEach(file => materialFiles.add(file));
  }

  const materials = new Map();
  for (const file of materialFiles) {
    const parsed = parseMTL(await file.text());
    for (const [name, material] of parsed) {
      materials.set(name, {file, material});
    }
  }

  const textures = new Map();
  async function textureFor(name, owner) {
    const file = companion(name, owner, images);
    if (!file) {
      warnings.add('Missing color map: ' + name);
      return null;
    }
    if (!textures.has(file)) textures.set(file, imageTexture(file));
    return textures.get(file);
  }

  const parts = [];
  for (const part of geometry.parts) {
    const entry = materials.get(part.material);
    if (part.material && !entry) warnings.add('Missing material: ' + part.material);
    const color = entry ? entry.material.color : [1, 1, 1, 1];
    const singleImage = !geometry.materialLibraries.length && !materialFiles.size && images.length === 1;
    const mapName = entry ? entry.material.diffuseMap : singleImage ? images[0].name : null;
    const texture = mapName ? await textureFor(mapName, entry ? entry.file : obj) : null;
    parts.push({...part, color, texture, mapName:mapName || null, blend:color[3] < .999});
  }
  return {...geometry, parts, name:obj.name, textureCount:textures.size, warnings:[...warnings]};
}

// Cache by CPU geometry and texture handle, which remain stable across draw items.
const facetMeshes = new WeakMap();
const imagePixels = new WeakMap();
function samplePixels(texture) {
  if (imagePixels.has(texture)) return imagePixels.get(texture);
  const source = texture.source, canvas = document.createElement('canvas');
  const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
  const ratio = Math.min(1, 1024 / Math.max(w, h));
  canvas.width = Math.max(1, Math.round(w * ratio));
  canvas.height = Math.max(1, Math.round(h * ratio));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  imagePixels.set(texture, pixels);
  return pixels;
}

/** Bake each triangle's centroid albedo into Plitz vertex colors for the CPU
 * rasterizer. Callers apply the original MTL color once when drawing. */
export function facetColorMesh(part) {
  const {mesh, texture} = part;
  if (!texture) return mesh;
  let candidates = facetMeshes.get(mesh);
  if (!candidates) {
    candidates = new WeakMap();
    facetMeshes.set(mesh, candidates);
  }
  if (candidates.has(texture)) return candidates.get(texture);
  const image = samplePixels(texture), src = mesh.vertices;
  const vertices = new Float32Array(mesh.count * 11);
  let write = 0;
  for (let i = 0; i < mesh.count; i += 3) {
    const a = (mesh.indices ? mesh.indices[i] : i) * 11;
    const b = (mesh.indices ? mesh.indices[i+1] : i+1) * 11;
    const c = (mesh.indices ? mesh.indices[i+2] : i+2) * 11;
    const u = (src[a+9] + src[b+9] + src[c+9]) / 3;
    const v = (src[a+10] + src[b+10] + src[c+10]) / 3;
    const x = Math.min(image.width-1, Math.max(0, Math.floor(u * image.width)));
    const y = Math.min(image.height-1, Math.max(0, Math.floor(v * image.height)));
    const pixel = (y * image.width + x) * 4;
    if (image.data[pixel+3] < 32) continue;
    for (const id of [a,b,c]) {
      vertices.set(src.subarray(id,id+11),write);
      for (let channel = 0; channel < 3; channel++) {
        vertices[write + 6 + channel] *= image.data[pixel + channel] / 255;
      }
      write += 11;
    }
  }
  const baked = {vertices:vertices.subarray(0,write), indices:null, count:write/11};
  candidates.set(texture,baked);
  return baked;
}

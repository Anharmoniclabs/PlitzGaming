import { processImageToCutout } from './image-to-3d-orchestrator.js';

const VIEW_ORDER = ['front', 'left', 'back', 'right'];
const MAX_INPUT_SIDE = 512;
const MAX_MASK_SIDE = 128;

function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function context2d(canvas) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image processing canvas is unavailable.');
  return context;
}

// Keep disconnected details but drop isolated specks that would move the fitted subject.
function subjectBounds(rgba, width, height) {
  const active = new Uint8Array(width * height);
  for (let i = 0; i < active.length; i++) active[i] = Number(rgba[i * 4 + 3] >= 128);
  const queue = new Int32Array(active.length);
  const regions = [];
  let head = 0;
  let tail = 0;
  let largest = 0;
  for (let seed = 0; seed < active.length; seed++) {
    if (!active[seed]) continue;
    const start = tail;
    queue[tail++] = seed;
    active[seed] = 0;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    while (head < tail) {
      const index = queue[head++];
      const x = index % width, y = Math.floor(index / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const neighbor = ny * width + nx;
          if (!active[neighbor]) continue;
          active[neighbor] = 0;
          queue[tail++] = neighbor;
        }
      }
    }
    largest = Math.max(largest, tail - start);
    regions.push({ start, end: tail, minX, minY, maxX, maxY });
  }
  if (!regions.length) throw new Error('No visible foreground. Check the reference or lower the threshold.');
  const minimum = Math.min(largest, Math.max(2, Math.ceil(largest * 0.001)));
  let left = width, top = height, right = -1, bottom = -1;
  for (const region of regions) {
    if (region.end - region.start < minimum) continue;
    for (let i = region.start; i < region.end; i++) active[queue[i]] = 255;
    left = Math.min(left, region.minX);
    top = Math.min(top, region.minY);
    right = Math.max(right, region.maxX);
    bottom = Math.max(bottom, region.maxY);
  }
  return { mask: active, bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } };
}

// Light details inside a dark outline can match an opaque reference's background.
// Restore their original RGB for small enclosed regions; outside space stays empty.
function restoreEnclosedDetails(mask, width, bounds) {
  const maxArea = Math.floor(mask.reduce((sum, value) => sum + Number(value !== 0), 0) * 0.015);
  if (!maxArea) return;
  const queue = new Int32Array(bounds.width * bounds.height);
  const endX = bounds.x + bounds.width - 1;
  const endY = bounds.y + bounds.height - 1;
  let tail;
  const enqueue = index => {
    if (mask[index] !== 0) return;
    mask[index] = 1;
    queue[tail++] = index;
  };
  for (let y = bounds.y; y <= endY; y++) for (let x = bounds.x; x <= endX; x++) {
    const seed = y * width + x;
    if (mask[seed]) continue;
    tail = 0;
    enqueue(seed);
    let enclosed = true;
    for (let head = 0; head < tail; head++) {
      const index = queue[head], column = index % width, row = Math.floor(index / width);
      if (column === bounds.x || column === endX || row === bounds.y || row === endY) enclosed = false;
      if (column > bounds.x) enqueue(index - 1);
      if (column < endX) enqueue(index + 1);
      if (row > bounds.y) enqueue(index - width);
      if (row < endY) enqueue(index + width);
    }
    if (enclosed && tail <= maxArea) {
      for (let i = 0; i < tail; i++) mask[queue[i]] = 255;
    }
  }
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1) mask[i] = 0;
}

// The hull provides the outline. Fill texture space outside the silhouette with the
// nearest foreground color so filtered edges and slight view misalignments stay opaque.
function extendColors(image) {
  const { width, height, data } = image;
  const queue = new Int32Array(width * height);
  let tail = 0;
  for (let index = 0; index < queue.length; index++) {
    if (data[index * 4 + 3]) queue[tail++] = index;
  }
  const fill = (index, source) => {
    const offset = index * 4;
    if (data[offset + 3]) return;
    data[offset] = data[source];
    data[offset + 1] = data[source + 1];
    data[offset + 2] = data[source + 2];
    data[offset + 3] = 255;
    queue[tail++] = index;
  };
  for (let head = 0; head < tail; head++) {
    const index = queue[head], x = index % width, source = index * 4;
    if (x > 0) fill(index - 1, source);
    if (x + 1 < width) fill(index + 1, source);
    if (index >= width) fill(index - width, source);
    if (index + width < queue.length) fill(index + width, source);
  }
}

function prepareView(source, model, threshold) {
  const width = source?.width, height = source?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > MAX_INPUT_SIDE || height > MAX_INPUT_SIDE) {
    throw new Error('Supply a reference canvas between 1 and 512 pixels per side.');
  }
  const { data } = context2d(source).getImageData(0, 0, width, height);
  const { rgba } = processImageToCutout(data, width, height, model, threshold);
  const { mask, bounds } = subjectBounds(rgba, width, height);
  let opaque = true;
  for (let i = 3; i < data.length && opaque; i += 4) opaque = data[i] === 255;
  if (opaque) restoreEnclosedDetails(mask, width, bounds);
  const canvas = newCanvas(bounds.width, bounds.height);
  const context = context2d(canvas);
  const pixels = context.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    const start = (bounds.y + y) * width + bounds.x;
    const row = y * canvas.width;
    pixels.data.set(rgba.subarray(start * 4, (start + canvas.width) * 4), row * 4);
    for (let x = 0; x < canvas.width; x++) pixels.data[(row + x) * 4 + 3] = mask[start + x];
  }
  context.putImageData(pixels, 0, 0);
  const scale = Math.min(1, MAX_MASK_SIDE / Math.max(canvas.width, canvas.height));
  const grid = newCanvas(Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale)));
  const gridContext = context2d(grid);
  gridContext.imageSmoothingQuality = 'high';
  gridContext.drawImage(canvas, 0, 0, grid.width, grid.height);
  const small = gridContext.getImageData(0, 0, grid.width, grid.height).data;
  const gridMask = new Uint8Array(grid.width * grid.height);
  for (let i = 0; i < gridMask.length; i++) gridMask[i] = small[i * 4 + 3] >= 128 ? 255 : 0;
  if (!gridMask.some(Boolean)) throw new Error('The subject is too thin at mesh resolution.');
  extendColors(pixels);
  context.putImageData(pixels, 0, 0);
  return {
    tile: canvas,
    view: { width: grid.width, height: grid.height, mask: gridMask, bounds, sourceWidth: width, sourceHeight: height },
  };
}

export async function prepareMultiviewImages(canvases, model, threshold = 0.5) {
  const views = {};
  const tiles = [];
  for (const name of VIEW_ORDER) {
    try {
      const { tile, view } = prepareView(canvases?.[name], model, threshold);
      views[name] = view;
      tiles.push(tile);
    } catch (error) {
      throw new Error(`${name[0].toUpperCase() + name.slice(1)} view: ${error.message}`, { cause: error });
    }
  }
  const longest = Math.max(...tiles.map(tile => Math.max(tile.width, tile.height)));
  const tileSize = 2 ** Math.ceil(Math.log2(longest));
  const atlas = newCanvas(tileSize * 2, tileSize * 2);
  const context = context2d(atlas);
  for (const [i, tile] of tiles.entries()) {
    context.drawImage(tile, (i % 2) * tileSize, Math.floor(i / 2) * tileSize, tileSize, tileSize);
  }
  const imageDataUri = atlas.toDataURL('image/png');
  if (!imageDataUri.startsWith('data:image/png;base64,')) throw new Error('Could not encode the reference texture atlas.');
  return { views, imageDataUri };
}

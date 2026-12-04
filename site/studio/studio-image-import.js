import {
  validateImageBytes, MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_IMAGE_PIXELS,
  MAX_IMAGE_SOURCE_BYTES, MAX_IMAGE_SOURCE_DIMENSION, MAX_IMAGE_SOURCE_PIXELS,
} from '../graphics/image-format.js';

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const extensions = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

function base64(bytes) {
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(text);
}

function encodePng(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob?.type === 'image/png') resolve(blob);
    else reject(new Error('The browser could not encode this image as a PNG texture.'));
  }, 'image/png'));
}

// Source artwork and saved runtime textures have separate budgets. Preflight
// source headers before decoding; never embed a large original into the project.
export async function prepareImageImport(file) {
  const mime = file.type || extensions[file.name?.split('.').pop().toLowerCase()];
  if (!imageTypes.has(mime)) throw new TypeError('Choose a PNG, JPEG, or static WebP image.');
  if (!file.size || file.size > MAX_IMAGE_SOURCE_BYTES) {
    throw new RangeError('Source images must contain data and be no larger than 64 MiB.');
  }
  const source = new Uint8Array(await file.arrayBuffer());
  const metadata = validateImageBytes(source, mime, {
    maxBytes: MAX_IMAGE_SOURCE_BYTES,
    maxDimension: MAX_IMAGE_SOURCE_DIMENSION,
    maxPixels: MAX_IMAGE_SOURCE_PIXELS,
  });
  const url = URL.createObjectURL(new Blob([source], { type: mime }));
  const image = new Image();
  let canvas;
  try {
    image.src = url;
    try { await image.decode(); }
    catch { throw new TypeError('The image could not be decoded. Check that the file is a valid PNG, JPEG, or WebP.'); }
    // Browser decoding applies JPEG EXIF orientation, which may swap axes.
    const sourceWidth = image.naturalWidth;
    const sourceHeight = image.naturalHeight;
    if (!((sourceWidth === metadata.width && sourceHeight === metadata.height) ||
        (mime === 'image/jpeg' && sourceWidth === metadata.height && sourceHeight === metadata.width))) {
      throw new TypeError('Image dimensions do not match its header.');
    }
    const ratio = Math.min(1, MAX_IMAGE_DIMENSION / sourceWidth, MAX_IMAGE_DIMENSION / sourceHeight,
      Math.sqrt(MAX_IMAGE_PIXELS / (sourceWidth * sourceHeight)));
    let width = Math.max(1, Math.round(sourceWidth * ratio));
    let height = Math.max(1, Math.round(sourceHeight * ratio));
    let bytes = source;
    let textureMime = mime;
    const optimized = ratio < 1 || source.length > MAX_IMAGE_BYTES;
    if (optimized) {
      canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) throw new Error('This browser could not prepare an image texture.');
      let output;
      for (let attempt = 0; attempt < 8; attempt++) {
        canvas.width = width;
        canvas.height = height;
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, width, height);
        output = await encodePng(canvas);
        if (output.size <= MAX_IMAGE_BYTES) break;
        // High-entropy art can exceed the byte budget even at 4096px. Resize
        // again from the original decoded image, preserving alpha and aspect.
        const shrink = Math.min(0.8, Math.sqrt(MAX_IMAGE_BYTES / output.size) * 0.9);
        const nextRatio = Math.min(width / sourceWidth, height / sourceHeight) * shrink;
        width = Math.max(1, Math.floor(sourceWidth * nextRatio));
        height = Math.max(1, Math.floor(sourceHeight * nextRatio));
      }
      if (output.size > MAX_IMAGE_BYTES) throw new RangeError('The image could not fit the 8 MiB texture budget.');
      bytes = new Uint8Array(await output.arrayBuffer());
      textureMime = 'image/png';
    }
    validateImageBytes(bytes, textureMime);
    return {
      asset: { kind: 'image', mime: textureMime, data: base64(bytes) },
      width, height, sourceWidth, sourceHeight,
      sourceBytes: source.length, textureBytes: bytes.length, optimized,
    };
  } finally {
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
export const MAX_IMAGE_SOURCE_BYTES = 64 * 1024 * 1024;
export const MAX_IMAGE_SOURCE_DIMENSION = 16384;
export const MAX_IMAGE_SOURCE_PIXELS = 32 * 1024 * 1024;

// This is a bounded header preflight, not an image decoder. The host must still
// decode the image successfully before committing an import.
export function validateImageBytes(bytes, mime, {
  maxBytes = MAX_IMAGE_BYTES,
  maxDimension = MAX_IMAGE_DIMENSION,
  maxPixels = MAX_IMAGE_PIXELS,
} = {}) {
  if (![maxBytes, maxDimension, maxPixels].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError('Image validation limits must be positive safe integers.');
  }
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxBytes) {
    const limit = maxBytes >= 1024 * 1024 ? `${maxBytes / (1024 * 1024)} MiB` : `${maxBytes / 1024} KiB`;
    throw new RangeError(`Image asset must contain at most ${limit} of encoded image data.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textAt = (offset, text) => [...text].every((character, index) =>
    bytes[offset + index] === character.charCodeAt(0));
  const invalid = () => { throw new TypeError(`Invalid or truncated ${mime} image header.`); };
  const dimensions = (width, height) => {
    if (!width || !height || width > maxDimension || height > maxDimension ||
        width * height > maxPixels) {
      throw new RangeError(`Image dimensions must be 1–${maxDimension} pixels per side and at most ${maxPixels} pixels.`);
    }
    return { width, height };
  };

  if (mime === 'image/png') {
    if (bytes.length < 33 || !textAt(0, '\x89PNG\r\n\x1a\n') ||
        view.getUint32(8) !== 13 || !textAt(12, 'IHDR')) invalid();
    return dimensions(view.getUint32(16), view.getUint32(20));
  }

  if (mime === 'image/jpeg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) invalid();
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset++] !== 0xff) invalid();
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === undefined || marker === 0 || marker === 0xd8 || marker === 0xd9 || marker === 0xda) invalid();
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) invalid();
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) invalid();
      // SOF markers exclude Huffman tables (C4), JPG (C8), and arithmetic tables (CC).
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (length < 8 || !bytes[offset + 7] || length !== 8 + 3 * bytes[offset + 7]) invalid();
        return dimensions(view.getUint16(offset + 5), view.getUint16(offset + 3));
      }
      offset += length;
    }
    invalid();
  }

  if (mime === 'image/webp') {
    if (bytes.length < 20 || !textAt(0, 'RIFF') || !textAt(8, 'WEBP') ||
        view.getUint32(4, true) !== bytes.length - 8) invalid();
    let offset = 12;
    let canvasSize = null;
    let frameSize = null;
    const uint24 = at => bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16;
    while (offset + 8 <= bytes.length) {
      const length = view.getUint32(offset + 4, true);
      const start = offset + 8;
      const end = start + length;
      if (end + (length & 1) > bytes.length) invalid();
      if (textAt(offset, 'VP8X')) {
        if (length !== 10 || canvasSize) invalid();
        // Studio textures are static; animation introduces separate frame budgets.
        if (bytes[start] & 2) throw new TypeError('Animated WebP textures are not supported. Import a still image.');
        canvasSize = dimensions(uint24(start + 4) + 1, uint24(start + 7) + 1);
      } else if (textAt(offset, 'VP8 ')) {
        if (frameSize || length < 10 || (bytes[start] & 1) || !textAt(start + 3, '\x9d\x01\x2a')) invalid();
        frameSize = dimensions(view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff);
      } else if (textAt(offset, 'VP8L')) {
        if (frameSize || length < 5 || bytes[start] !== 0x2f || bytes[start + 4] >> 5) invalid();
        const bits = view.getUint32(start + 1, true);
        frameSize = dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      } else if (textAt(offset, 'ANIM') || textAt(offset, 'ANMF')) {
        throw new TypeError('Animated WebP textures are not supported. Import a still image.');
      }
      offset = end + (length & 1);
    }
    if (offset !== bytes.length || !frameSize || (canvasSize &&
        (canvasSize.width !== frameSize.width || canvasSize.height !== frameSize.height))) invalid();
    return frameSize;
  }

  throw new TypeError('Image asset must be a PNG, JPEG, or WebP.');
}


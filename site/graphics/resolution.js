// The host owns its canvas and supplies its CSS dimensions and current device
// limits. These policies only choose the drawing buffer, in physical pixels.
const UNLIMITED = [Infinity, Infinity];
const DEFAULT_PROFILE = {};

function pixelLimit(value) {
  if (!Number.isFinite(value)) return Infinity;
  return Math.max(1, Math.floor(value));
}

// Query once when a host acquires or restores a WebGL context. A renderbuffer
// has a single edge limit; the viewport can constrain each axis differently.
export function drawingBufferLimits(gl) {
  if (!gl) return [Infinity, Infinity];
  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const attachment = pixelLimit(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  return [
    Math.min(pixelLimit(viewport?.[0]), attachment),
    Math.min(pixelLimit(viewport?.[1]), attachment),
  ];
}

function fitBounds(width, height, longEdge, shortEdge) {
  return width >= height
    ? Math.min(longEdge / width, shortEdge / height)
    : Math.min(shortEdge / width, longEdge / height);
}

export function fitDrawingBuffer(width, height, dpr, mode, backend, adaptive = 1,
                                 limits = UNLIMITED, profile = DEFAULT_PROFILE) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
      Math.max(width, height) < 1) {
    return [1, 1];
  }

  const deviceScale = Math.min(pixelLimit(limits?.[0]) / width, pixelLimit(limits?.[1]) / height);
  const density = Number.isFinite(dpr) ? Math.max(1, Math.min(3, dpr)) : 1;
  const gpu = backend === 'webgl';
  let scale;
  if (mode === 'uhd') {
    // Explicit UHD can supersample, including on a sub-4K display.
    scale = Math.min(deviceScale, fitBounds(width, height, 3840, 2160));
  } else if (mode === 'perf') {
    const cap = gpu ? fitBounds(width, height, 1600, 900) : fitBounds(width, height, 860, 484);
    scale = Math.min(deviceScale, cap, density);
  } else {
    const cap = gpu ? fitBounds(width, height, 3840, 2160) : fitBounds(width, height, 1200, 675);
    const maxDpr = profile?.maxDpr;
    const dprLimit = Number.isFinite(maxDpr) && maxDpr > 0 ? maxDpr : density;
    const target = Math.min(deviceScale, cap, density, dprLimit,
      pixelLimit(profile?.maxWidth) / width, pixelLimit(profile?.maxHeight) / height);
    const factor = Number.isFinite(adaptive) ? Math.max(0, Math.min(1, adaptive)) : 1;
    scale = target * factor;
  }
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

export function createFrameBudget({slowMs = 35, fastMs = 21, minScale = 0.55} = {}) {
  if (!(Number.isFinite(fastMs) && Number.isFinite(slowMs) && fastMs > 0 && fastMs < slowMs)) {
    throw new RangeError('Frame budget requires 0 < fastMs < slowMs.');
  }
  if (!(Number.isFinite(minScale) && minScale > 0 && minScale <= 1)) {
    throw new RangeError('minScale must be above zero and at most one.');
  }

  let scale = 1, samples = 0, elapsed = 0, fastWindows = 0;
  function reset() {
    scale = 1;
    samples = elapsed = fastWindows = 0;
  }
  function record(frameMs) {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return;
    // A hidden tab or one-time upload has a bounded vote. Sustained, very
    // slow frames still reduce resolution instead of falling outside a cutoff.
    elapsed += Math.min(frameMs, slowMs * 2);
    if (++samples < 24) return;
    const mean = elapsed / samples;
    samples = elapsed = 0;
    if (mean > slowMs) {
      scale = Math.max(minScale, scale - 0.09);
      fastWindows = 0;
    } else if (mean < fastMs) {
      if (++fastWindows === 3) {
        scale = Math.min(1, scale + 0.05);
        fastWindows = 0;
      }
    } else {
      fastWindows = 0;
    }
  }
  return {record, reset, get scale() { return scale; }};
}

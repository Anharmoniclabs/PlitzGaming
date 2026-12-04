# WebGL material renderer

Import the browser graphics API from [`site/graphics/index.js`](../site/graphics/index.js). Games supply meshes, textures and camera transforms in their own world units. The renderer can draw a scene independently of WebAssembly and the game loop. The original [material module](../site/graphics/material-renderer.js) and [camera module](../site/graphics/camera.js) are also direct entry points.

## Draw a scene

This example draws a lit triangle in a canvas with a 320 × 240 drawing buffer. The light and camera both face the front of the triangle. Keep the renderer and mesh when drawing subsequent frames.

```js
import { MaterialRenderer, orthographicCameraMatrix, sunMatrix } from './graphics/index.js';

const canvas = document.querySelector('canvas');
canvas.width = 320;
canvas.height = 240;
const renderer = new MaterialRenderer(canvas, { shadowSize: 512 });
const mesh = renderer.mesh({
  positions: [-1, -1, 0, 1, -1, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
});
const camera = {
  focus: [0, 0, 0], eye: [0, 0, 5], look: [0, 0, -1],
  right: [1, 0, 0], up: [0, 1, 0], zoom: 70, cx: 160, cy: 120,
};
const lightDirection = [0.6, 0, 0.8];
renderer.render({
  viewProjection: orthographicCameraMatrix(camera, canvas.width, canvas.height),
  lightViewProjection: sunMatrix(camera.focus, lightDirection, 3),
  lightDirection,
  eye: camera.eye,
  items: [{ mesh, color: [0.15, 0.7, 0.9, 1] }],
});
```

A mesh can also supply vertex colors and UVs. Pass a decoded image or canvas to `renderer.texture(source)` and place the returned handle on an item's `texture` field. A numeric `cutout` sets the alpha threshold for illustrated planes and foliage. Use `specular` and `shininess` for highlights, `castShadow` and `receiveShadow` for directional shadows, and a column-major `model` matrix for placement. Submit blended surfaces in back-to-front order.

Use `projectOrthographic` and `unprojectOrthographicPlane` for screen-space picking with the drawing camera. Convert pointer coordinates into drawing-buffer pixels first. The inverse intersects a constant-Z plane and returns `null` if the view is parallel to it. Perspective hosts can use `perspectiveCameraMatrix` with their own view basis and clipping distances.

## Drawing resolution

The [public graphics API](../site/graphics/index.js) exports three functions for sizing a canvas. The host supplies CSS dimensions and performs the resize so that input coordinates and simulation units stay independent of drawing resolution.

```js
import { createFrameBudget, drawingBufferLimits, fitDrawingBuffer } from './graphics/index.js';

const budget = createFrameBudget();
let limits = drawingBufferLimits(gl);  // Refresh when WebGL restores the context.
function resizeForFrame(elapsedMs, mode) {
  if (mode === 'auto') budget.record(elapsedMs);
  const [width, height] = fitDrawingBuffer(
    canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio,
    mode, 'webgl', budget.scale, limits,
  );
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}
```

- **Adaptive** (`auto`) follows pixel density and lowers resolution after sustained slow frames. Its slower recovery avoids resizing the buffer repeatedly near the timing threshold. A host can supply its own `slowMs`, `fastMs` and `minScale` to the budget, and optional `maxWidth`, `maxHeight` and `maxDpr` to the fit function.
- **UHD** (`uhd`) fits a 3840 × 2160 box in landscape, or its transpose in portrait. A 16:9 view on a capable device draws 8.29 million pixels even on a smaller CSS canvas.
- **Performance** (`perf`) caps a WebGL view at 1600 × 900 and a CPU view at 860 × 484. Pass `canvas2d` for CPU rendering and `drawingBufferLimits(null)` when there is no GPU context.

All three modes preserve aspect ratio up to integer rounding and respect hardware limits. Reset the frame budget when the mode or backend changes. The browser reference player accepts `?quality=auto`, `?quality=uhd` and `?quality=perf`.

## Distant textures

Choose `renderer.texture(source, {mipmaps: true})` for images that shrink on screen. The renderer prepares successively smaller versions on first use and blends between levels to reduce distant shimmer. Raw material-pass callers can supply `{source, mipmaps: true}`. The optional item setting `sampleAtlas` overrides that choice for an individual draw, including when two items use the same texture. WebGL 1 uses linear filtering for textures with a non-power-of-two edge. In a packed atlas, pad tiles at bake time to prevent adjacent colors bleeding together at a distance.

## Resource ownership

Keep mesh and texture handles while their contents are in use. Call `renderer.updateTexture(handle, source)` after replacing a texture's pixels. Call `renderer.release(handle)` when evicting an asset, and `renderer.dispose()` when closing the scene. The canvas wrapper handles WebGL context restoration and uploads retained CPU handles again on the next draw. A host that already owns its WebGL context can instead construct a pass with `createMaterialPass(gl, options)` and recreate it when the host restores its context.

The pass renders to the default framebuffer. To compose over an earlier pass, call `pass.render(scene, {loadColor: true, loadDepth: true})` with the same projection and depth mapping. Bind the next pass's shader, buffers, attributes and texture units before drawing again.

## Verify pixels in a browser

Run `node scripts/check-material-scene.mjs` with Chrome installed. Set `CHROME_BIN` if the executable has a different name. For interactive inspection, serve the repository root and open `tests/browser/material-scene.html`. The scene creates its own textures and geometry, checks the color and shadow of an alpha cutout, and repeats the readback after WebGL context restoration.

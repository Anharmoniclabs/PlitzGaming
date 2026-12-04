import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_OBJECTS, MAX_PROJECTS, MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_PROJECT_ASSET_DATA,
  createProject, makeObject, validateImageBytes, validateProject, validateProjectStore,
} from '../site/studio/studio-model.js';
import { checksum } from '../site/graphics/prop-mesh.js';
import { STRIDE } from '../site/graphics/mesh.js';
import { createPlaytestState, stepPlaytest } from '../site/studio/studio-playtest.js';

// Real 2 × 3 still images, including progressive JPEG and all three WebP headers.
const images = {
  "png": {
    "mime": "image/png",
    "data": "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGMM6LnDwMDAxMDAgKAAIHABvlNtc+sAAAAASUVORK5CYII="
  },
  "jpeg": {
    "mime": "image/jpeg",
    "data": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwB9FFFfWHzx/9k="
  },
  "progressiveJpeg": {
    "mime": "image/jpeg",
    "data": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAH/xAAUAQEAAAAAAAAAAAAAAAAAAAAF/9oADAMBAAIQAxAAAAGhY7//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAn//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AX//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AX//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/An//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IX//2gAMAwEAAgADAAAAEPf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EH//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q=="
  },
  "webp": {
    "mime": "image/webp",
    "data": "UklGRjYAAABXRUJQVlA4ICoAAADwAQCdASoCAAMAAUAmJaACdLoB+AAGXYAAm//PTNeYP8nP/lKvBY3N8AA="
  },
  "losslessWebp": {
    "mime": "image/webp",
    "data": "UklGRh4AAABXRUJQVlA4TBEAAAAvAYAAAAdQxkKVu/+BiOh/AAA="
  },
  "alphaWebp": {
    "mime": "image/webp",
    "data": "UklGRlgAAABXRUJQVlA4WAoAAAAQAAAAAQAAAgAAQUxQSAcAAAAAgICAgICAAFZQOCAqAAAA8AEAnQEqAgADAAFAJiWgAnS6AfgABl2AAJv/z0zXmD/Jz/5SrwWNzfAA"
  }
};

function triangleMesh() {
  const payload = new Uint8Array(3 * STRIDE * 4);
  new Float32Array(payload.buffer).set([
    0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0,
    1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0,
    0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 0,
  ]);
  const bytes = new Uint8Array(16 + payload.length);
  const header = new DataView(bytes.buffer);
  header.setUint32(0, 0x504d3031);
  header.setUint16(4, 1, true);
  header.setUint16(6, STRIDE * 4, true);
  header.setUint32(8, 3, true);
  header.setUint32(12, checksum(payload), true);
  bytes.set(payload, 16);
  return Buffer.from(bytes).toString('base64');
}

test('new projects start with camera, light, and player spawn scene objects', () => {
  const project = createProject('My Game');
  assert.equal(project.version, 1);
  assert.equal(project.name, 'My Game');
  assert.deepEqual(project.objects.map(object => object.type), ['camera', 'light', 'player']);
  const cube = makeObject(project.nextObjectId++, 'cube', 'Cube 01', [2, 0, -3]);
  project.objects.push(cube);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
});

test('projects preserve validated cooked meshes and image texture data', () => {
  const project = createProject('Imported assets');
  project.objects.push(
    makeObject(4, 'mesh', 'Crate', [1, 0, 2], { kind: 'pmsh', data: triangleMesh() }),
    makeObject(5, 'image', 'Floor decal', [0, 0, 0], {
      kind: 'image', ...images.png,
    }),
  );
  project.nextObjectId = 6;
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);

  const invalidMesh = structuredClone(project);
  invalidMesh.objects[3].asset.data = 'AAAA';
  assert.throws(() => validateProject(invalidMesh), /PM01|mesh payload/);
  const invalidImage = structuredClone(project);
  invalidImage.objects[4].asset.mime = 'image/svg+xml';
  assert.throws(() => validateProject(invalidImage), /PNG, JPEG, or WebP/);
});

test('real PNG, baseline/progressive JPEG, and lossy/lossless/alpha WebP headers round-trip', () => {
  const project = createProject('Image formats');
  for (const [name, asset] of Object.entries(images)) {
    const bytes = Buffer.from(asset.data, 'base64');
    assert.deepEqual(validateImageBytes(bytes, asset.mime), { width: 2, height: 3 }, name);
    // Buffers can be subviews of a larger allocation; offsets must be respected.
    const padded = Buffer.concat([Buffer.alloc(7), bytes, Buffer.alloc(11)]);
    assert.deepEqual(validateImageBytes(padded.subarray(7, 7 + bytes.length), asset.mime),
      { width: 2, height: 3 }, `${name} subview`);
    project.objects.push(makeObject(project.nextObjectId++, 'image', name, [0, 0, 0],
      { kind: 'image', ...asset }));
  }
  assert.deepEqual(validateProject(project), project);
});

test('image preflight rejects MIME spoofing, truncated headers, and compressed oversized images', () => {
  assert.throws(() => validateImageBytes(Buffer.from('not an image'), 'image/png'), /image header/);
  assert.throws(() => validateImageBytes(Buffer.from(images.png.data, 'base64'), 'image/jpeg'), /image header/);
  for (const { data, mime } of Object.values(images)) {
    const bytes = Buffer.from(data, 'base64');
    for (let end = 0; end < 20; end++) {
      assert.throws(() => validateImageBytes(bytes.subarray(0, end), mime), /image header|encoded image/);
    }
  }
  const png = Buffer.from(images.png.data, 'base64');
  png.writeUInt32BE(MAX_IMAGE_DIMENSION + 1, 16);
  assert.throws(() => validateImageBytes(png, 'image/png'), /Image dimensions/);
  png.writeUInt32BE(0, 16);
  assert.throws(() => validateImageBytes(png, 'image/png'), /Image dimensions/);

  const jpeg = Buffer.from(images.progressiveJpeg.data, 'base64');
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc2]));
  jpeg.writeUInt16BE(MAX_IMAGE_DIMENSION + 1, frame + 7);
  assert.throws(() => validateImageBytes(jpeg, 'image/jpeg'), /Image dimensions/);
  const badSegment = Buffer.from(images.jpeg.data, 'base64');
  badSegment.writeUInt16BE(0xffff, 4);
  assert.throws(() => validateImageBytes(badSegment, 'image/jpeg'), /image header/);

  const webp = Buffer.from(images.losslessWebp.data, 'base64');
  webp.writeUInt32LE(MAX_IMAGE_DIMENSION | 2 << 14, 21);
  assert.throws(() => validateImageBytes(webp, 'image/webp'), /Image dimensions/);
  const extended = Buffer.from(images.alphaWebp.data, 'base64');
  extended[24] = 2; // Canvas claims width 3 while the VP8 frame is width 2.
  assert.throws(() => validateImageBytes(extended, 'image/webp'), /image header/);
  extended[20] |= 2;
  assert.throws(() => validateImageBytes(extended, 'image/webp'), /Animated WebP/);
});

test('asset byte and aggregate limits reject data before base64 decoding', () => {
  const originalAtob = globalThis.atob;
  let decoded = 0;
  globalThis.atob = value => { decoded++; return originalAtob(value); };
  try {
    const project = createProject('Encoded budgets');
    project.objects.push(makeObject(4, 'image', 'Oversized', [0, 0, 0], {
      kind: 'image', mime: 'image/png', data: Buffer.alloc(MAX_IMAGE_BYTES + 1).toString('base64'),
    }));
    assert.throws(() => validateProject(project), /8 MiB size limit/);
    assert.equal(decoded, 0);
    project.objects[3].asset = { kind: 'pmsh', data: 'A'.repeat(300_000) };
    project.objects[3].type = 'mesh';
    assert.throws(() => validateProject(project), /192 KiB size limit/);
    assert.equal(decoded, 0);

    project.objects = Array.from({ length: 4 }, (_, index) => makeObject(index + 1, 'image',
      `Image ${index}`, [0, 0, 0], { kind: 'image', mime: 'image/png', data: 'A'.repeat(Math.ceil(MAX_PROJECT_ASSET_DATA / 4) + 4) }));
    assert.ok(project.objects.reduce((sum, object) => sum + object.asset.data.length, 0) > MAX_PROJECT_ASSET_DATA);
    assert.throws(() => validateProject(project), /project size limit/);
    assert.equal(decoded, 0, 'aggregate check must precede validation of the first image');
  } finally {
    globalThis.atob = originalAtob;
  }
});

test('invalid base64 and forged image payloads cannot become validated project assets', () => {
  const project = createProject('Rejected images');
  const image = makeObject(4, 'image', 'Texture', [0, 0, 0], { kind: 'image', ...images.png });
  project.objects.push(image);
  for (const data of ['A', '=AAA', 'AA=A', 'AA?=', 'AA==']) {
    image.asset.data = data;
    const before = structuredClone(project);
    assert.throws(() => validateProject(project), /base64|image header/);
    assert.deepEqual(project, before, 'validation must not mutate a rejected project');
  }
});

test('project IDs retain a safe allocation counter and cannot overflow on the next object', () => {
  const project = createProject('Safe IDs');
  project.objects[0].id = Number.MAX_SAFE_INTEGER;
  assert.throws(() => validateProject(project), /unique positive integers/);
  project.objects[0].id = Number.MAX_SAFE_INTEGER - 1;
  assert.throws(() => validateProject(project), /IDs are exhausted/);
  project.objects[0].id = 100;
  project.nextObjectId = Number.MAX_SAFE_INTEGER;
  assert.throws(() => validateProject(project), /IDs are exhausted/);
  project.nextObjectId = 2;
  assert.equal(validateProject(project).nextObjectId, 101);
  assert.equal(project.nextObjectId, 2, 'validation does not alter the input counter');
});

test('project validation rejects invalid scenes and unsafe transform ranges', () => {
  assert.throws(() => createProject('  '), /Project names/);
  assert.throws(() => createProject('Game', 'unsupported'), /supported project template/);

  const project = createProject('Bounded');
  const duplicate = structuredClone(project);
  duplicate.objects[1].id = duplicate.objects[0].id;
  assert.throws(() => validateProject(duplicate), /unique positive integers/);

  const oversized = structuredClone(project);
  oversized.objects[0].position[0] = 10001;
  assert.throws(() => validateProject(oversized), /finite, bounded numbers/);

  const invalidScale = structuredClone(project);
  invalidScale.objects[0].scale[1] = 0;
  assert.throws(() => validateProject(invalidScale), /scale must be between/);

  const sparse = structuredClone(project);
  sparse.objects[0].position = Array(3);
  assert.throws(() => validateProject(sparse), /finite, bounded numbers/);
  sparse.objects = Array(1);
  assert.throws(() => validateProject(sparse), /unique positive integers/);

  const tooManyObjects = structuredClone(project);
  tooManyObjects.objects = Array.from({ length: MAX_OBJECTS + 1 }, (_, index) =>
    makeObject(index + 1, 'cube', `Cube ${index}`));
  assert.throws(() => validateProject(tooManyObjects), /exceeds the object limit/);
});

test('project library enforces unique project IDs and selects a valid active project', () => {
  const first = createProject('First');
  const second = createProject('Second', 'top-down');
  const library = validateProjectStore({ version: 1, activeId: 'missing', projects: [first, second] });
  assert.equal(library.activeId, first.id);
  assert.equal(library.projects[1].template, 'top-down');
  assert.throws(() => validateProjectStore({
    version: 1,
    activeId: first.id,
    projects: [first, { ...second, id: first.id }],
  }), /unique/);
  assert.throws(() => validateProjectStore({
    version: 1,
    activeId: null,
    projects: Array.from({ length: MAX_PROJECTS + 1 }, (_, index) => createProject(`Game ${index}`)),
  }), /invalid/);
});

test('playtest movement normalizes diagonals, blocks solid assets, and supports a jump arc', () => {
  const project = createProject('Playtest');
  const player = createPlaytestState(project);
  stepPlaytest(player, project, new Set(['w', 'd']), 0.05);
  assert.ok(Math.abs(Math.hypot(player.position[0], player.position[2]) - 0.2) < 1e-9);

  player.position = [0, 0, 0];
  project.objects.push(makeObject(project.nextObjectId++, 'building', 'Wall', [0, 0, -1]));
  for (let i = 0; i < 20; i++) stepPlaytest(player, project, new Set(['w']), 0.05);
  assert.ok(player.position[2] > -0.33, 'player stops before the building collider');

  stepPlaytest(player, project, new Set(), 0.05, true);
  assert.ok(player.height > 0);
  for (let i = 0; i < 40; i++) stepPlaytest(player, project, new Set(), 0.05);
  assert.equal(player.height, 0);
});

test('playtest treats animation rigs and imported image planes as non-colliding', () => {
  const project = createProject('Imported scene');
  project.objects.push(
    makeObject(project.nextObjectId++, 'rig', 'Semaphore', [0, 0, -1]),
    makeObject(project.nextObjectId++, 'image', 'Texture plane', [0, 0, -3]),
  );
  const player = createPlaytestState(project);
  for (let i = 0; i < 20; i++) stepPlaytest(player, project, new Set(['w']), 0.05);
  assert.ok(player.position[2] < -3.5);
});

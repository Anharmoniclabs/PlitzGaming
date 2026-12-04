import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_OBJECTS, MAX_PROJECTS, createProject, makeObject, validateProject, validateProjectStore,
} from '../site/studio-model.js';
import { checksum } from '../site/graphics/prop-mesh.js';
import { STRIDE } from '../site/graphics/mesh.js';
import { createPlaytestState, stepPlaytest } from '../site/studio-playtest.js';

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
      kind: 'image', mime: 'image/png', data: 'AA==',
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

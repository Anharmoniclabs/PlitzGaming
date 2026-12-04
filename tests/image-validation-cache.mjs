import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, makeObject, validateProject } from '../site/studio/studio-model.js';

// Header preflight fixtures; raster decoding is covered by the browser tests.
function imageAsset(width, height = 1, byteLength = 33) {
  const bytes = Buffer.alloc(byteLength);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  bytes[24] = 8; bytes[25] = 6;
  return { kind: 'image', mime: 'image/png', data: bytes.toString('base64') };
}
function projectWith(asset) {
  const project = createProject('Cached texture');
  project.objects.push(makeObject(project.nextObjectId++, 'image', 'Texture', [0, 0, 0], asset));
  return project;
}
function countDecodes(work) {
  const original = globalThis.atob;
  let calls = 0;
  globalThis.atob = value => { calls++; return original(value); };
  try { work(() => calls); }
  finally { globalThis.atob = original; }
}

test('transform edits reuse successful image preflight without decoding the embedded bytes again', () => {
  const project = projectWith(imageAsset(101));
  countDecodes(count => {
    validateProject(project);
    assert.equal(count(), 1, 'the first validation should decode only once');
    project.objects[3].position[0] = 2;
    const result = validateProject(project);
    assert.equal(result.objects[3].position[0], 2);
    assert.equal(count(), 1, 'transform changes should reuse exact payload metadata');
  });
});

test('cached metadata cannot validate mutated MIME, kind, malformed base64 or changed headers', () => {
  const project = projectWith(imageAsset(102));
  const asset = project.objects[3].asset;
  validateProject(project);
  const originalData = asset.data;
  asset.mime = 'image/jpeg';
  assert.throws(() => validateProject(project), /image header/);
  asset.mime = 'image/png';
  asset.kind = 'unexpected';
  assert.throws(() => validateProject(project), /PNG, JPEG, or WebP/);
  asset.kind = 'image';
  asset.data = '?'.repeat(originalData.length);
  assert.throws(() => validateProject(project), /base64/);
  asset.data = imageAsset(4097).data;
  assert.throws(() => validateProject(project), /Image dimensions/);
  asset.data = originalData;
  countDecodes(count => {
    validateProject(project);
    assert.equal(count(), 0, 'failed alternatives must not corrupt the valid cached entry');
  });
});

test('aggregate image pixels and project payload limits apply on every cache hit', () => {
  const asset = imageAsset(4096, 4096);
  const project = projectWith(asset);
  validateProject(project);
  for (let i = 0; i < 4; i++) project.objects.push(makeObject(project.nextObjectId++, 'image', 'Copy', [0, 0, 0], asset));
  countDecodes(count => {
    assert.throws(() => validateProject(project), /64 megapixel/);
    assert.equal(count(), 0, 'pixel budget must count every instance using cached dimensions');
  });

  const large = imageAsset(103, 1, 5 * 1024 * 1024);
  const oversized = projectWith(large);
  validateProject(oversized);
  for (let i = 0; i < 2; i++) oversized.objects.push(makeObject(oversized.nextObjectId++, 'image', 'Copy', [0, 0, 0], large));
  countDecodes(count => {
    assert.throws(() => validateProject(oversized), /project size limit/);
    assert.equal(count(), 0);
  });
});

test('image metadata cache bounds retained payload bytes and evicts least recently used entries', () => {
  // Three 5 MiB images retain about 40 MiB of UTF-16 base64 keys; the cache may
  // retain at most 32 MiB. A touched entry must survive ahead of an older one.
  const first = projectWith(imageAsset(201, 1, 5 * 1024 * 1024));
  const second = projectWith(imageAsset(202, 1, 5 * 1024 * 1024));
  const third = projectWith(imageAsset(203, 1, 5 * 1024 * 1024));
  validateProject(first); validateProject(second); validateProject(first); validateProject(third);
  countDecodes(count => {
    validateProject(first);
    assert.equal(count(), 0, 'recently used metadata must remain cached');
    validateProject(second);
    assert.equal(count(), 1, 'byte budget must evict the older image');
  });
});

test('image metadata cache also bounds the number of small retained entries', () => {
  const projects = Array.from({ length: 33 }, (_, index) => projectWith(imageAsset(1000 + index)));
  for (const project of projects) validateProject(project);
  countDecodes(count => {
    validateProject(projects[32]);
    assert.equal(count(), 0);
    validateProject(projects[0]);
    assert.equal(count(), 1, 'the oldest entry must be evicted when more than32 images are seen');
  });
});

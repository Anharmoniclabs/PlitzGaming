import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseGltf, MAX_MODEL_BYTES } from '../site/graphics/gltf.js';
import { createProject, makeObject, validateProject } from '../site/studio/studio-model.js';
import { makeGltfDocument, makeGltfFixture, encodeGlb } from '../scripts/create-studio-sample.mjs';

function changed(edit, options = {}) {
  const fixture = makeGltfDocument(options);
  edit(fixture.document, fixture.binary);
  return encodeGlb(fixture.document, fixture.binary);
}
function accessorOffset(document, index) {
  const accessor = document.accessors[index];
  return document.bufferViews[accessor.bufferView].byteOffset + (accessor.byteOffset ?? 0);
}

test('GLB and embedded glTF preserve textured geometry, hierarchy, skin and clips identically', () => {
  const glb = parseGltf(makeGltfFixture());
  const gltf = parseGltf(makeGltfFixture({ glb: false }));
  assert.deepEqual(gltf, glb);
  assert.equal(glb.nodes.length, 4);
  assert.deepEqual(glb.sceneRoots, [0, 1]);
  assert.deepEqual(glb.nodes[1].children, [2]);
  assert.equal(glb.nodes[3].parent, 2);
  assert.equal(glb.nodes[3].matrix[13], 1);
  assert.equal(glb.nodes[3].worldMatrix[13], 2);
  assert.equal(glb.nodes[3].usesMatrix, false);
  const primitive = glb.meshes[0].primitives[0];
  assert.ok(primitive.positions instanceof Float32Array);
  assert.ok(primitive.indices instanceof Uint32Array);
  assert.ok(primitive.joints instanceof Uint16Array);
  assert.equal(primitive.positions.length, 24);
  assert.equal(primitive.indices.length, 18);
  assert.equal(glb.materials[primitive.material].texture, 0);
  assert.equal(glb.materials[primitive.material].doubleSided, true);
  assert.deepEqual([glb.images[0].width, glb.images[0].height], [16, 16]);
  assert.deepEqual(glb.skins[0].joints, [1, 2, 3]);
  assert.equal(glb.skins[0].inverseBindMatrices[2 * 16 + 13], -2);
  assert.equal(glb.animations[0].duration, 2);
  assert.equal(glb.animations[0].channels.length, 3);
  assert.equal(glb.animations[0].channels[0].path, 'rotation');
});

test('the shipped three-joint sample is reproducible from its authored generator', async () => {
  const expected = makeGltfFixture();
  for (const path of ['../studio/assets/skinned-banner.glb', '../site/studio/assets/skinned-banner.glb']) {
    assert.deepEqual(await readFile(new URL(path, import.meta.url)), expected);
  }
});

test('static models get normals and default materials without a rig or textures', () => {
  const model = parseGltf(changed(doc => {
    delete doc.meshes[0].primitives[0].attributes.NORMAL;
    delete doc.meshes[0].primitives[0].attributes.TEXCOORD_0;
    delete doc.meshes[0].primitives[0].material;
  }, { skinned: false, textured: false }));
  const primitive = model.meshes[0].primitives[0];
  assert.equal(model.skins.length, 0);
  assert.equal(model.animations.length, 0);
  assert.deepEqual(Array.from(primitive.normals.slice(0, 3)), [0, 0, 1]);
  assert.ok(primitive.uvs.every(value => value === 0));
  assert.deepEqual(Array.from(model.materials[primitive.material].color), [1, 1, 1, 1]);
});

test('node matrices compose in column-major parent order and explicit matrix state is retained', () => {
  const model = parseGltf(changed(doc => {
    doc.nodes[1].translation = [4, 0, 0];
    doc.nodes[1].rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    doc.nodes[0].matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 8, 9, 10, 1];
  }));
  assert.ok(Math.abs(model.nodes[3].worldMatrix[12] - 2) < 1e-5);
  assert.ok(Math.abs(model.nodes[3].worldMatrix[13]) < 1e-5);
  assert.equal(model.nodes[0].usesMatrix, true);
  assert.deepEqual(Array.from(model.nodes[0].worldMatrix.slice(12, 15)), [8, 9, 10]);
});

test('missing inverse bind matrices become identities and skin weights are normalized', () => {
  const model = parseGltf(changed((doc, binary) => {
    delete doc.skins[0].inverseBindMatrices;
    const weights = doc.meshes[0].primitives[0].attributes.WEIGHTS_0;
    binary.writeFloatLE(2, accessorOffset(doc, weights));
  }));
  const weights = model.meshes[0].primitives[0].weights;
  assert.equal(weights[0], 1);
  for (let joint = 0; joint < 3; joint++) {
    const matrix = model.skins[0].inverseBindMatrices.subarray(joint * 16, (joint + 1) * 16);
    assert.deepEqual(Array.from(matrix), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
});

test('CUBICSPLINE retains derivative tangents and STEP is passed through to the sampler', () => {
  const model = parseGltf(changed((doc, binary) => {
    // Reuse three existing quaternion keys as in/value/out for a single cubic key.
    const animation = doc.animations[0];
    animation.channels = [animation.channels[0]];
    animation.samplers[0].interpolation = 'CUBICSPLINE';
    doc.accessors[animation.samplers[0].input].count = 1;
    const at = accessorOffset(doc, animation.samplers[0].output);
    binary.writeFloatLE(3, at); // Incoming derivative remains length 3, not normalized.
    binary.writeFloatLE(0, at + 12);
  }));
  const channel = model.animations[0].channels[0];
  assert.equal(channel.interpolation, 'CUBICSPLINE');
  assert.equal(channel.times.length, 1);
  assert.equal(channel.values.length, 12);
  assert.equal(channel.values[0], 3);
  assert.ok(Math.abs(Math.hypot(...channel.values.slice(4, 8)) - 1) < 1e-6);
  const stepped = parseGltf(changed(doc => { doc.animations[0].samplers[0].interpolation = 'STEP'; }));
  assert.equal(stepped.animations[0].channels[0].interpolation, 'STEP');
});

test('invalid containers, external resources and compressed formats fail before scene creation', () => {
  assert.throws(() => parseGltf(new Uint8Array(MAX_MODEL_BYTES + 1)), /8 MiB/);
  assert.throws(() => parseGltf(new TextEncoder().encode('{broken')), /valid UTF-8 JSON/);
  const truncated = makeGltfFixture().subarray(0, -1);
  assert.throws(() => parseGltf(truncated), /GLB header/);
  const badChunk = Buffer.from(makeGltfFixture());
  badChunk.writeUInt32LE(0xffffffff, 12);
  assert.throws(() => parseGltf(badChunk), /chunk length/);
  assert.throws(() => parseGltf(changed(doc => { doc.buffers[0].uri = '../../secret.bin'; })), /External resources/);
  assert.throws(() => parseGltf(changed(doc => { doc.extensionsRequired = ['KHR_draco_mesh_compression']; })), /Required extensions/);
  assert.throws(() => parseGltf(changed(doc => { doc.meshes[0].primitives[0].targets = [{}]; })), /Morph targets/);
  assert.throws(() => parseGltf(changed(doc => { doc.accessors[0].sparse = { count: 1 }; })), /Sparse/);
});

test('malformed accessors, texture attributes and node cycles are rejected', () => {
  const cases = [
    [doc => { doc.accessors[0].count = 700000; }, /Accessor exceeds/],
    [doc => { doc.bufferViews[0].byteStride = 8; }, /alignment or stride/],
    [doc => { doc.accessors[0].byteOffset = 2; }, /alignment or stride/],
    [(doc, bytes) => { bytes.writeFloatLE(Infinity, 0); }, /non-finite/],
    [(doc, bytes) => { bytes.writeUInt16LE(900, accessorOffset(doc, doc.meshes[0].primitives[0].indices)); }, /Triangle indices/],
    [doc => { delete doc.meshes[0].primitives[0].attributes.TEXCOORD_0; }, /TEXCOORD_0/],
    [doc => { doc.textures[0].source = 80; }, /Texture source/],
    [doc => { doc.nodes[3].children = [1]; }, /cycle/],
    [doc => { doc.nodes[0].children = [2]; }, /at most one parent/],
    [doc => { doc.nodes[0].mesh = 100; }, /Node mesh/],
  ];
  for (const [mutate, error] of cases) assert.throws(() => parseGltf(changed(mutate)), error);
});

test('invalid skin palettes, weights, animation targets and key sequences are rejected', () => {
  const cases = [
    [doc => { doc.skins[0].joints = [1, 1, 3]; }, /nonempty and unique/],
    [(doc, bytes) => { bytes.writeUInt16LE(3, accessorOffset(doc, doc.meshes[0].primitives[0].attributes.JOINTS_0)); }, /joint palette/],
    [(doc, bytes) => { bytes.writeFloatLE(0, accessorOffset(doc, doc.meshes[0].primitives[0].attributes.WEIGHTS_0)); }, /nonzero weights/],
    [(doc, bytes) => { bytes.writeFloatLE(-1, accessorOffset(doc, doc.meshes[0].primitives[0].attributes.WEIGHTS_0)); }, /negative/],
    [doc => { doc.accessors[doc.skins[0].inverseBindMatrices].count = 2; }, /matrix count/],
    [(doc, bytes) => { bytes.writeFloatLE(0, accessorOffset(doc, doc.animations[0].samplers[0].input) + 4); }, /strictly increasing/],
    [doc => { doc.animations[0].channels[0].target.node = 50; }, /Animated node/],
    [doc => { doc.animations[0].channels.push(doc.animations[0].channels[0]); }, /same node property twice/],
    [doc => { doc.animations[0].samplers[0].interpolation = 'CATMULLROM'; }, /interpolation/],
    [doc => { doc.animations[0].samplers[0].interpolation = 'CUBICSPLINE'; }, /key count/],
  ];
  for (const [mutate, error] of cases) assert.throws(() => parseGltf(changed(mutate)), error);
});

test('small source files cannot expand into unbounded instanced scenes or texture uploads', () => {
  const positions = Buffer.alloc(3000 * 3 * 4);
  const document = {
    asset: { version: '2.0' }, buffers: [{ byteLength: positions.length }],
    bufferViews: [{ buffer: 0, byteLength: positions.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3000, type: 'VEC3' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: Array.from({ length: 334 }, () => ({ mesh: 0 })),
  };
  assert.throws(() => parseGltf(encodeGlb(document, positions)), /Instanced scene/);
  document.nodes.length = 3;
  const bounded = parseGltf(encodeGlb(document, positions));
  assert.equal(bounded.stats.vertices, 9000);

  assert.throws(() => parseGltf(changed(doc => {
    const primitive = doc.meshes[0].primitives[0];
    doc.meshes[0].primitives = Array.from({ length: 512 }, () => ({ ...primitive }));
    doc.nodes = Array.from({ length: 10 }, () => ({ mesh: 0 }));
    doc.scenes[0].nodes = doc.nodes.map((_, index) => index);
  }, { skinned: false })), /Instanced scene/);

  assert.throws(() => parseGltf(changed((doc, bytes) => {
    // Header preflight must reject the upload budget before decoding image data.
    const image = doc.bufferViews[doc.images[0].bufferView].byteOffset;
    bytes.writeUInt32BE(4096, image + 16);
    bytes.writeUInt32BE(4096, image + 20);
    doc.samplers.push({ minFilter: 9987 });
    doc.textures.push({ source: 0, sampler: 1 });
    doc.materials.push({ pbrMetallicRoughness: { baseColorTexture: { index: 1 } } });
  })), /Expanded texture uploads/);
});

test('model projects preserve embedded bytes and validated joint rest-pose edits', () => {
  const project = createProject('Animated banner');
  const model = makeObject(project.nextObjectId++, 'model', 'Banner', [0, 0, 0], {
    kind: 'gltf', data: makeGltfFixture().toString('base64'),
  });
  model.rigOverrides = [{ node: 2, translation: [0, 1.2, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }];
  project.objects.push(model);
  assert.deepEqual(validateProject(JSON.parse(JSON.stringify(project))), project);
  model.rigOverrides[0].rotation[3] = 2;
  assert.deepEqual(validateProject(project).objects[3].rigOverrides[0].rotation, [0, 0, 0, 1]);
  assert.equal(model.rigOverrides[0].rotation[3], 2, 'validation leaves input intact');
  for (const node of [0, -1, 100, 1.5]) {
    model.rigOverrides[0].node = node;
    assert.throws(() => validateProject(project), /unique skin joint nodes/);
  }
  model.rigOverrides[0].node = 2;
  model.rigOverrides[0].rotation = [0, 0, 0, 0];
  assert.throws(() => validateProject(project), /zero quaternion/);
  model.rigOverrides[0].rotation = [0, 0, 0, 1];
  model.rigOverrides.push(structuredClone(model.rigOverrides[0]));
  assert.throws(() => validateProject(project), /unique skin joint nodes/);
  delete model.rigOverrides;
  model.asset.data = Buffer.from('not a model').toString('base64');
  assert.throws(() => validateProject(project), /glTF/);
});

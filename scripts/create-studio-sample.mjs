import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Authored procedural sample: a textured banner with a three-joint skin. The
// fixture exercises the same glTF path as user imports; it has no special renderer.
const texture = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAL0lEQVR4nGPUWDqPAQbOym2Hs40feWIVZ2IgEdBeAwsx7kYWH4x+IMbdo/FAcw0AdyoYM033gdgAAAAASUVORK5CYII=';

export function makeGltfDocument({ textured = true, skinned = true } = {}) {
  const bufferViews = [], accessors = [], chunks = [];
  let byteLength = 0;
  function add(data, type, componentType = 5126, normalized = false) {
    const padding = (4 - byteLength % 4) % 4;
    if (padding) { chunks.push(Buffer.alloc(padding)); byteLength += padding; }
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const view = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length });
    chunks.push(bytes); byteLength += bytes.length;
    if (type === null) return view;
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
    const accessor = accessors.length;
    accessors.push({ bufferView: view, componentType, count: data.length / width, type, ...(normalized ? { normalized } : {}) });
    return accessor;
  }
  const positions = [], normals = [], uv = [], joints = [], weights = [], indices = [];
  for (let row = 0; row < 4; row++) for (let side = 0; side < 2; side++) {
    positions.push(side ? 0.55 : -0.55, row, 0);
    normals.push(0, 0, 1);
    uv.push(side, 1 - row / 3);
    joints.push(Math.min(row, 2), 0, 0, 0);
    weights.push(1, 0, 0, 0);
  }
  for (let row = 0; row < 3; row++) {
    const base = row * 2;
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  const attributes = {
    POSITION: add(Float32Array.from(positions), 'VEC3'),
    NORMAL: add(Float32Array.from(normals), 'VEC3'),
    TEXCOORD_0: add(Float32Array.from(uv), 'VEC2'),
  };
  const indexAccessor = add(Uint16Array.from(indices), 'SCALAR', 5123);
  let skin, animation;
  if (skinned) {
    attributes.JOINTS_0 = add(Uint16Array.from(joints), 'VEC4', 5123);
    attributes.WEIGHTS_0 = add(Float32Array.from(weights), 'VEC4');
    const inverse = [];
    for (let joint = 0; joint < 3; joint++) inverse.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -joint, 0, 1);
    skin = { name: 'Banner skeleton', joints: [1, 2, 3], skeleton: 1,
      inverseBindMatrices: add(Float32Array.from(inverse), 'MAT4') };
    const times = add(Float32Array.from([0, 1, 2]), 'SCALAR');
    const angle = Math.PI / 7;
    const rotations = add(Float32Array.from([0, 0, 0, 1, 0, 0, Math.sin(angle / 2), Math.cos(angle / 2), 0, 0, 0, 1]), 'VEC4');
    const tipRotations = add(Float32Array.from([0, 0, 0, 1, 0, 0, -Math.sin(angle / 2), Math.cos(angle / 2), 0, 0, 0, 1]), 'VEC4');
    const translation = add(Float32Array.from([0, 1, 0, 0.12, 1, 0, 0, 1, 0]), 'VEC3');
    animation = { name: 'Banner sway', samplers: [
      { input: times, output: rotations, interpolation: 'LINEAR' },
      { input: times, output: tipRotations, interpolation: 'LINEAR' },
      { input: times, output: translation, interpolation: 'LINEAR' },
    ], channels: [
      { sampler: 0, target: { node: 2, path: 'rotation' } },
      { sampler: 1, target: { node: 3, path: 'rotation' } },
      { sampler: 2, target: { node: 3, path: 'translation' } },
    ] };
  }
  const imageView = textured ? add(Buffer.from(texture, 'base64'), null) : null;
  const document = {
    asset: { version: '2.0', generator: 'Plitz Studio procedural banner fixture' },
    scene: 0,
    scenes: [{ name: 'Textured banner', nodes: skinned ? [0, 1] : [0] }],
    nodes: [
      { name: 'Banner mesh', mesh: 0, ...(skinned ? { skin: 0 } : {}) },
      ...(skinned ? [
        { name: 'Root joint', children: [2] },
        { name: 'Middle joint', translation: [0, 1, 0], children: [3] },
        { name: 'Tip joint', translation: [0, 1, 0] },
      ] : []),
    ],
    buffers: [{ byteLength }], bufferViews, accessors,
    meshes: [{ name: 'Banner', primitives: [{ attributes, indices: indexAccessor, material: 0 }] }],
    materials: [{ name: 'Teal and gold checks', doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 0.8,
        ...(textured ? { baseColorTexture: { index: 0 } } : {}) } }],
    ...(textured ? { images: [{ bufferView: imageView, mimeType: 'image/png' }],
      textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }] } : {}),
    ...(skinned ? { skins: [skin], animations: [animation] } : {}),
  };
  return { document, binary: Buffer.concat(chunks) };
}

export function encodeGlb(document, binary) {
  const json = Buffer.from(JSON.stringify(document));
  const jsonLength = (json.length + 3) & ~3;
  const binaryLength = (binary.length + 3) & ~3;
  const output = Buffer.alloc(12 + 8 + jsonLength + 8 + binaryLength);
  output.writeUInt32LE(0x46546c67, 0); output.writeUInt32LE(2, 4); output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(jsonLength, 12); output.writeUInt32LE(0x4e4f534a, 16);
  output.fill(0x20, 20, 20 + jsonLength); json.copy(output, 20);
  output.writeUInt32LE(binaryLength, 20 + jsonLength); output.writeUInt32LE(0x004e4942, 24 + jsonLength);
  binary.copy(output, 28 + jsonLength);
  return output;
}

export function makeGltfFixture({ glb = true, ...options } = {}) {
  const { document, binary } = makeGltfDocument(options);
  if (glb) return encodeGlb(document, binary);
  document.buffers[0].uri = 'data:application/octet-stream;base64,' + binary.toString('base64');
  return Buffer.from(JSON.stringify(document));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const destination = new URL('../assets/studio/skinned-banner.glb', import.meta.url);
  await mkdir(new URL('.', destination), { recursive: true });
  const bytes = makeGltfFixture();
  await writeFile(destination, bytes);
  // The hosted Studio serves from site/; keep its sample synchronized.
  const deployed = new URL('../site/assets/studio/skinned-banner.glb', import.meta.url);
  await mkdir(new URL('.', deployed), { recursive: true });
  await writeFile(deployed, bytes);
  console.log('Wrote ' + bytes.length + ' bytes to ' + fileURLToPath(destination) + ' and site/assets/studio/skinned-banner.glb');
}

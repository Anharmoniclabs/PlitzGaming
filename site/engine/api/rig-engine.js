/** General 3D animation evaluated by the Rust engine. glTF column-major matrices, XYZW quaternions. */
const MAX_NODES = 2048;
const MAX_KEYS = 262144;
const PATHS = ['translation', 'rotation', 'scale'];
const INTERPOLATIONS = ['LINEAR', 'STEP', 'CUBICSPLINE'];

function vector(input, size, label) {
  if ((!Array.isArray(input) && !ArrayBuffer.isView(input)) || input.length !== size ||
      !Array.from(input).every(value => Number.isFinite(value) && Number.isFinite(Math.fround(value)))) {
    throw new Error(`Invalid ${label}.`);
  }
  return input;
}

/** Encode one complete rig/clip replacement. The WASM side independently validates it. */
export function encodeRig(nodes, animation = null) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > MAX_NODES) {
    throw new Error(`A rig requires 1–${MAX_NODES} nodes.`);
  }
  const channels = animation?.channels ?? [];
  if (!Array.isArray(channels) || channels.length > nodes.length * 3) throw new Error('Invalid animation channels.');
  const parents = nodes.map(node => node.parent ?? -1);
  for (let i = 0; i < nodes.length; i++) {
    if (!Number.isInteger(parents[i]) || parents[i] < -1 || parents[i] >= nodes.length || parents[i] === i) {
      throw new Error('Invalid node parent.');
    }
    for (const child of nodes[i].children ?? []) {
      if (!Number.isInteger(child) || child < 0 || child >= nodes.length || child === i ||
          (parents[child] !== -1 && parents[child] !== i)) throw new Error('Invalid node hierarchy.');
      parents[child] = i;
    }
  }
  let bytes = 12 + nodes.length * 72, keys = 0;
  for (const channel of channels) {
    const width = channel.path === 'rotation' ? 4 : 3;
    const interpolation = channel.interpolation ?? 'LINEAR';
    if (!Number.isInteger(channel.node) || channel.node < 0 || channel.node >= nodes.length ||
        !PATHS.includes(channel.path) || !INTERPOLATIONS.includes(interpolation)) throw new Error('Invalid animation channel target.');
    const count = channel.times?.length;
    if (!Number.isSafeInteger(count) || count < 1 || (keys += count) > MAX_KEYS) throw new Error('Animation key budget exceeded.');
    vector(channel.times, count, 'key times');
    vector(channel.values, count * width * (interpolation === 'CUBICSPLINE' ? 3 : 1), 'key values');
    bytes += 16 + 4 * (count + channel.values.length);
  }
  if (bytes > 16 * 1024 * 1024) throw new Error('Rig import exceeds the 16 MiB transfer budget.');
  const output = new Uint8Array(bytes), view = new DataView(output.buffer);
  let offset = 0;
  const u32 = value => { view.setUint32(offset, value, true); offset += 4; };
  const floats = values => { for (const value of values) { view.setFloat32(offset, value, true); offset += 4; } };
  u32(0x33475250); u32(nodes.length); u32(channels.length);
  nodes.forEach((node, index) => {
    const usesMatrix = node.usesMatrix ?? (node.matrix != null && node.translation == null && node.rotation == null && node.scale == null);
    u32(parents[index] === -1 ? 0xffffffff : parents[index]); u32(usesMatrix ? 1 : 0);
    if (usesMatrix) floats(vector(node.matrix, 16, 'node matrix'));
    else {
      floats(vector(node.translation ?? [0, 0, 0], 3, 'translation'));
      floats(vector(node.rotation ?? [0, 0, 0, 1], 4, 'rotation'));
      floats(vector(node.scale ?? [1, 1, 1], 3, 'scale'));
      floats([0, 0, 0, 0, 0, 0]);
    }
  });
  for (const channel of channels) {
    u32(channel.node); u32(PATHS.indexOf(channel.path));
    u32(INTERPOLATIONS.indexOf(channel.interpolation ?? 'LINEAR')); u32(channel.times.length);
    floats(channel.times); floats(channel.values);
  }
  return output;
}

export async function createRigEngine({ bytes, instance } = {}) {
  if (!instance) {
    if (!bytes) {
      const response = await fetch(new URL('../../engine.wasm', import.meta.url));
      if (!response.ok) throw new Error(`Engine download failed (HTTP ${response.status}).`);
      bytes = await response.arrayBuffer();
    }
    instance = (await WebAssembly.instantiate(bytes, {})).instance;
  }
  const api = instance.exports;
  if (api.pg_rig3_abi_version?.() !== 1) throw new Error('This engine build does not include the general 3D rig ABI. Rebuild engine.wasm.');
  let nodes = null;
  function replace(nextNodes, animation) {
    const encoded = encodeRig(nextNodes, animation);
    if (encoded.length > api.pg_rig3_transfer_capacity()) throw new Error('Rig transfer capacity exceeded.');
    const pointer = api.pg_rig3_transfer_ptr();
    new Uint8Array(api.memory.buffer, pointer, encoded.length).set(encoded);
    if (api.pg_rig3_load(encoded.length) !== 1) throw new Error('Invalid 3D rig or animation; the previous pose was retained.');
  }
  return {
    backend: 'rust-wasm',
    get nodeCount() { return api.pg_rig3_node_count(); },
    setRig(nextNodes) { replace(nextNodes, null); nodes = structuredClone(nextNodes); },
    setAnimation(animation = null) {
      if (!nodes) throw new Error('Load a rig before assigning an animation.');
      replace(nodes, animation);
    },
    sample(seconds, { blend = 1, loop = true } = {}) {
      if (!nodes) throw new Error('Load a rig before sampling.');
      if (!Number.isFinite(seconds) || !Number.isFinite(Math.fround(seconds)) || !Number.isFinite(blend)) {
        throw new Error('Animation time and blend must be finite.');
      }
      const pointer = api.pg_rig3_sample(seconds, blend, loop ? 1 : 0);
      if (!pointer) throw new Error('Animation transform overflow; the previous valid frame was retained.');
      return new Float32Array(api.memory.buffer, pointer, api.pg_rig3_node_count() * 16).slice();
    },
  };
}

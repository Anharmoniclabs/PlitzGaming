# General 3D animation

`site/engine/api/rig-engine.js` evaluates imported node hierarchies and animation clips through
the Rust `engine-animation::spatial` module compiled into `site/engine.wasm`.
It does not use the older fixed semaphore sampler and has no JavaScript animation
fallback. The existing semaphore ABI and racing simulation remain available.

```js
import {parseGltf} from './graphics/gltf.js';
import {createRigEngine} from './engine/api/rig-engine.js';

const model = parseGltf(await file.arrayBuffer());
const rig = await createRigEngine();
rig.setRig(model.nodes);
rig.setAnimation(model.animations[0] ?? null);
const worldMatrices = rig.sample(0.5, {blend: 1, loop: true});
// worldMatrices.subarray(nodeIndex * 16, nodeIndex * 16 + 16)
```

Matrices are column-major. Rotations are XYZW unit quaternions. `setRig` accepts
nodes with `parent` and/or `children`, translation, rotation, and scale. Nodes
authored with a matrix set `usesMatrix: true`; their original matrix is retained.
Node order can differ from hierarchy order. Cycles, invalid parents, nonfinite
values and invalid quaternions are rejected.

`setAnimation` accepts channels containing `node`, `path`, `times`, `values`, and
`interpolation`. Paths are translation, rotation, and scale. Rotation uses
shortest-path spherical interpolation. Missing channels retain the bind transform.
`blend: 0` gives the bind pose; `blend: 1` gives the animated pose. Looping wraps at
the last key; disable looping to inspect the exact final key.

The importer, Rust core and binary ABI support LINEAR, STEP, and glTF CUBICSPLINE tracks. Matrix
nodes cannot receive TRS animation channels. Morph targets, animation retargeting,
inverse kinematics and skeleton authoring are not implemented by this module.

For skinning, each joint's world matrix is multiplied by its inverse bind matrix.
The viewport uses these palettes to transform weighted positions into world space,
then applies the Studio object's transform. A renderer keeping geometry in mesh
local space must additionally multiply by the inverse mesh world matrix.
`Rig::skin_palette` implements the world-space palette operation in Rust.

Each sampler owns a WASM instance unless an instance is explicitly passed. Calls
return a copy of the frame, so a later sample cannot change earlier results.
Imports are bounded at 2,048 nodes, 262,144 total keys, three channels per node, and
a 16 MiB transfer buffer. A rejected replacement retains the last working rig and
clip. Overflow while sampling returns an error and preserves the last valid frame.

Rebuild and verify with the repository's pinned Rust toolchain:

```sh
cargo test --locked -p engine-animation -p engine-web --release
node scripts/build-web.mjs
node --test tests/rig-engine.mjs tests/engine-web.mjs
```

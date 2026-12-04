# File index

The native engine builds from the root Cargo workspace. The deployable browser tree starts at `site/`. Each table groups the files used together for one job.

[Native engine](#native-engine) · [Browser API and graphics](#browser-api-and-graphics) · [Studio frontend](#studio-frontend) · [Image-to-3D model](#image-to-3d-model) · [Slipstream](#slipstream) · [Benchmarks](#benchmarks) · [Build and tests](#build-and-tests) · [Repository and licenses](#repository-and-licenses)

## Native engine

The package name at the left is the Cargo package name. Slipstream’s `engine-core` package is listed under [Slipstream](#slipstream).

| Responsibility | Files |
| --- | --- |
| `engine-animation` · Planar and 3D skeletal poses, transforms, sampling and blending | [Cargo.toml](../engine/crates/engine-animation/Cargo.toml) · [src/lib.rs](../engine/crates/engine-animation/src/lib.rs) · [src/spatial.rs](../engine/crates/engine-animation/src/spatial.rs) |
| `engine-kernels` · Portable and x86 visibility kernels and microbenchmark | [Cargo.toml](../engine/crates/engine-kernels/Cargo.toml) · [examples/visibility_bench.rs](../engine/crates/engine-kernels/examples/visibility_bench.rs) · [src/lib.rs](../engine/crates/engine-kernels/src/lib.rs) |
| `engine-physics` · Rapier rigid bodies, joints, contacts and queries | [Cargo.toml](../engine/crates/engine-physics/Cargo.toml) · [src/lib.rs](../engine/crates/engine-physics/src/lib.rs) |
| `engine-platform` · SDL device probe, surface readback and native reference player | [Cargo.toml](../engine/crates/engine-platform/Cargo.toml) · [README.md](../engine/crates/engine-platform/README.md) · [src/main.rs](../engine/crates/engine-platform/src/main.rs) · [src/sdl.rs](../engine/crates/engine-platform/src/sdl.rs) |
| `engine-runtime` · Course pack format, build-time cooking and course compiler | [Cargo.toml](../engine/crates/engine-runtime/Cargo.toml) · [build.rs](../engine/crates/engine-runtime/build.rs) · [src/lib.rs](../engine/crates/engine-runtime/src/lib.rs) · [src/format.rs](../engine/crates/engine-runtime/src/format.rs) · [src/bin/coursec.rs](../engine/crates/engine-runtime/src/bin/coursec.rs) |
| `engine-runtime` · Data-driven missions and the survey example | [src/mission.rs](../engine/crates/engine-runtime/src/mission.rs) · [examples/survey.rs](../engine/crates/engine-runtime/examples/survey.rs) · [examples/survey.mission](../engine/crates/engine-runtime/examples/survey.mission) |
| `engine-script` · Compilation and execution of event rules | [Cargo.toml](../engine/crates/engine-script/Cargo.toml) · [src/lib.rs](../engine/crates/engine-script/src/lib.rs) |
| `engine-server` · UDP session, datagram protocol, server and probe CLI | [Cargo.toml](../engine/crates/engine-server/Cargo.toml) · [README.md](../engine/crates/engine-server/README.md) · [src/lib.rs](../engine/crates/engine-server/src/lib.rs) · [src/protocol.rs](../engine/crates/engine-server/src/protocol.rs) · [src/main.rs](../engine/crates/engine-server/src/main.rs) · [tests/session.rs](../engine/crates/engine-server/tests/session.rs) |
| `engine-server` · Client prediction and reconciliation | [src/prediction.rs](../engine/crates/engine-server/src/prediction.rs) · [tests/prediction.rs](../engine/crates/engine-server/tests/prediction.rs) |
| `engine-web` · WebAssembly entry point, race sessions and replay parity example | [Cargo.toml](../engine/crates/engine-web/Cargo.toml) · [src/lib.rs](../engine/crates/engine-web/src/lib.rs) · [src/session_host.rs](../engine/crates/engine-web/src/session_host.rs) · [examples/replay_bytes.rs](../engine/crates/engine-web/examples/replay_bytes.rs) |
| `engine-web` · Animation, rigging, navigation, physics and script interfaces | [src/animation.rs](../engine/crates/engine-web/src/animation.rs) · [src/rig_host.rs](../engine/crates/engine-web/src/rig_host.rs) · [src/nav_host.rs](../engine/crates/engine-web/src/nav_host.rs) · [src/physics_lab.rs](../engine/crates/engine-web/src/physics_lab.rs) · [src/script_host.rs](../engine/crates/engine-web/src/script_host.rs) |
| `engine-world` · Chunk streaming, entity handles, pooling and streaming example | [Cargo.toml](../engine/crates/engine-world/Cargo.toml) · [README.md](../engine/crates/engine-world/README.md) · [src/lib.rs](../engine/crates/engine-world/src/lib.rs) · [src/chunk.rs](../engine/crates/engine-world/src/chunk.rs) · [src/entities.rs](../engine/crates/engine-world/src/entities.rs) · [src/pool.rs](../engine/crates/engine-world/src/pool.rs) · [examples/stream_city.rs](../engine/crates/engine-world/examples/stream_city.rs) · [tests/stream.rs](../engine/crates/engine-world/tests/stream.rs) |
| `engine-world` · Grid navigation and route example | [src/navigation.rs](../engine/crates/engine-world/src/navigation.rs) · [examples/route_city.rs](../engine/crates/engine-world/examples/route_city.rs) |

## Browser API and graphics

| Responsibility | Files |
| --- | --- |
| Engine API · JavaScript adapters for simulation, rigs and course packs | [engine.js](../site/engine/api/engine.js) · [rig-engine.js](../site/engine/api/rig-engine.js) · [course-pack.js](../site/engine/api/course-pack.js) |
| Compiled Rust runtime served to browsers | [engine.wasm](../site/engine.wasm) |
| Compatibility exports for existing browser API imports | [engine.js](../site/engine.js) · [rig-engine.js](../site/rig-engine.js) · [course-pack.js](../site/course-pack.js) |
| Reusable graphics · WebGL material pass, shader program linking and camera projections | [material-renderer.js](../site/graphics/material-renderer.js) · [gl-program.js](../site/graphics/gl-program.js) · [camera.js](../site/graphics/camera.js) |
| Reusable graphics · Geometry buffers, prop formats and chunk residency | [mesh.js](../site/graphics/mesh.js) · [prop-mesh.js](../site/graphics/prop-mesh.js) · [chunk-stream.js](../site/graphics/chunk-stream.js) |
| Reusable graphics · glTF import and image format validation | [gltf.js](../site/graphics/gltf.js) · [image-format.js](../site/graphics/image-format.js) |

## Studio frontend

Open Navigation lab or Physics lab from the editor’s Tools menu. They use the native engine’s navigation and physics services.

| Responsibility | Files |
| --- | --- |
| Editor entry page, controls and layout | [index.html](../site/studio/index.html) · [studio.js](../site/studio/studio.js) · [studio.css](../site/studio/studio.css) |
| WebGL viewport and in-editor playtest | [studio-viewport.js](../site/studio/studio-viewport.js) · [studio-playtest.js](../site/studio/studio-playtest.js) |
| Scene schema, validation and undo history | [studio-model.js](../site/studio/studio-model.js) · [studio-history.js](../site/studio/studio-history.js) |
| Project database, recovery and local storage | [studio-project-db.js](../site/studio/studio-project-db.js) · [studio-storage.js](../site/studio/studio-storage.js) |
| Prepare imported images for the editor | [studio-image-import.js](../site/studio/studio-image-import.js) |
| Sample rig · authoring fixture | [skinned-banner.glb](../studio/assets/skinned-banner.glb) |
| Sample rig · browser asset | [skinned-banner.glb](../site/studio/assets/skinned-banner.glb) |
| Studio visual reference | [bronx-block-concept.png](../studio/references/bronx-block-concept.png) |
| Public Studio page redirect | [studio.html](../site/studio.html) |
| Studio route planner · street closures and A* paths | [index.html](../site/studio/labs/navigation/index.html) · [nav.js](../site/studio/labs/navigation/nav.js) · [nav.css](../site/studio/labs/navigation/nav.css) |
| Studio physics lab · rigid bodies, gravity and picking | [index.html](../site/studio/labs/physics/index.html) · [physics.js](../site/studio/labs/physics/physics.js) · [physics.css](../site/studio/labs/physics/physics.css) |
| Public Studio tool page redirects | [nav.html](../site/nav.html) · [physics.html](../site/physics.html) |

## Image-to-3D model

Studio loads the inference code and weights from `site/models/image-to-3d/`. Training, reference artwork and exported examples live in `models/image-to-3d/`.

| Responsibility | Files |
| --- | --- |
| Foreground and depth networks · inference code and learned weights | [background-segmenter.js](../site/models/image-to-3d/background-segmenter.js) · [background-segmenter.json](../site/models/image-to-3d/background-segmenter.json) |
| Image cutout, single-view relief and GLB packing | [image-to-3d-orchestrator.js](../site/models/image-to-3d/image-to-3d-orchestrator.js) |
| Four-view image alignment, texture atlas and mesh reconstruction | [multiview-images.js](../site/models/image-to-3d/multiview-images.js) · [multiview-mesh.js](../site/models/image-to-3d/multiview-mesh.js) |
| One-cell Colab training and model guide | [train-colab.ipynb](../models/image-to-3d/train-colab.ipynb) · [TRAINING.md](../models/image-to-3d/TRAINING.md) |
| Python training dependencies | [requirements.txt](../models/image-to-3d/training/requirements.txt) |
| Dataset preparation, revision pinning and bounded file reads | [prepare.py](../models/image-to-3d/training/prepare.py) · [hub.py](../models/image-to-3d/training/hub.py) |
| Objaverse variants, TRELLIS and ShapeNet sources | [large_sources.py](../models/image-to-3d/training/large_sources.py) |
| Scenario, Google, Smithsonian and NASA object sources | [scan_sources.py](../models/image-to-3d/training/scan_sources.py) |
| 3D-FRONT and USDCraft scene sources | [scene_sources.py](../models/image-to-3d/training/scene_sources.py) |
| Registered color, mask and depth rendering and OpenUSD conversion | [render_asset.py](../models/image-to-3d/training/render_asset.py) · [usd_mesh.py](../models/image-to-3d/training/usd_mesh.py) |
| Foreground and depth fine-tuning, validation and browser weights export | [train_native.py](../models/image-to-3d/training/train_native.py) |
| Dataset preparation and rendered depth regression tests | [test_prepare.py](../models/image-to-3d/training/test_prepare.py) · [test_render_asset.py](../models/image-to-3d/training/test_render_asset.py) |
| Python and Studio JavaScript feature and prediction parity | [native-training-parity.py](../tests/native-training-parity.py) |
| Pilot Studio character evaluation | [character-check.mjs](../models/image-to-3d/training/character-check.mjs) · [character-check.json](../models/image-to-3d/training/pilot/character-check.json) |
| Pilot training comparison, candidate weights and measured results | [README.md](../models/image-to-3d/training/pilot/README.md) · [candidate.json](../models/image-to-3d/training/pilot/candidate.json) · [metrics.json](../models/image-to-3d/training/pilot/metrics.json) |
| Pilot object manifest and pinned dataset revisions | [manifest.jsonl](../models/image-to-3d/training/pilot/manifest.jsonl) · [revisions.json](../models/image-to-3d/training/pilot/revisions.json) |
| Synthetic training, evaluation and example generation | [train.mjs](../models/image-to-3d/train.mjs) |
| Compatibility entry point for the training CLI | [train-background-segmenter.mjs](../scripts/train-background-segmenter.mjs) |
| Held-out synthetic example 1 · input, mask, cutout, extrusion and depth mesh | [01-input.png](../models/image-to-3d/examples/01-input.png) · [01-ground-truth-mask.png](../models/image-to-3d/examples/01-ground-truth-mask.png) · [01-predicted-cutout.png](../models/image-to-3d/examples/01-predicted-cutout.png) · [01-extruded.glb](../models/image-to-3d/examples/01-extruded.glb) · [01-full3d.glb](../models/image-to-3d/examples/01-full3d.glb) |
| Held-out synthetic example 2 · input, mask, cutout, extrusion and depth mesh | [02-input.png](../models/image-to-3d/examples/02-input.png) · [02-ground-truth-mask.png](../models/image-to-3d/examples/02-ground-truth-mask.png) · [02-predicted-cutout.png](../models/image-to-3d/examples/02-predicted-cutout.png) · [02-extruded.glb](../models/image-to-3d/examples/02-extruded.glb) · [02-full3d.glb](../models/image-to-3d/examples/02-full3d.glb) |
| Held-out synthetic example 3 · input, mask, cutout, extrusion and depth mesh | [03-input.png](../models/image-to-3d/examples/03-input.png) · [03-ground-truth-mask.png](../models/image-to-3d/examples/03-ground-truth-mask.png) · [03-predicted-cutout.png](../models/image-to-3d/examples/03-predicted-cutout.png) · [03-extruded.glb](../models/image-to-3d/examples/03-extruded.glb) · [03-full3d.glb](../models/image-to-3d/examples/03-full3d.glb) |
| Held-out synthetic example 4 · input, mask, cutout, extrusion and depth mesh | [04-input.png](../models/image-to-3d/examples/04-input.png) · [04-ground-truth-mask.png](../models/image-to-3d/examples/04-ground-truth-mask.png) · [04-predicted-cutout.png](../models/image-to-3d/examples/04-predicted-cutout.png) · [04-extruded.glb](../models/image-to-3d/examples/04-extruded.glb) · [04-full3d.glb](../models/image-to-3d/examples/04-full3d.glb) |
| Held-out synthetic example 5 · input, mask, cutout, extrusion and depth mesh | [05-input.png](../models/image-to-3d/examples/05-input.png) · [05-ground-truth-mask.png](../models/image-to-3d/examples/05-ground-truth-mask.png) · [05-predicted-cutout.png](../models/image-to-3d/examples/05-predicted-cutout.png) · [05-extruded.glb](../models/image-to-3d/examples/05-extruded.glb) · [05-full3d.glb](../models/image-to-3d/examples/05-full3d.glb) |
| Wavefront export for synthetic example 1 | [01-extruded.obj](../models/image-to-3d/examples/01-extruded.obj) · [01-extruded.mtl](../models/image-to-3d/examples/01-extruded.mtl) · [01-extruded-texture.png](../models/image-to-3d/examples/01-extruded-texture.png) |
| JC four-view mesh · source turnaround, textured model and preview | [a62cab0c-2fb0-4dfb-af58-5516695a6785.png](../models/image-to-3d/examples/a62cab0c-2fb0-4dfb-af58-5516695a6785.png) · [jc-four-view.glb](../models/image-to-3d/examples/jc-four-view.glb) · [jc-four-view-preview.png](../models/image-to-3d/examples/jc-four-view-preview.png) |
| JC single-image fixture · cutout and extruded mesh exports | [input-cutout.png](../models/image-to-3d/examples/download-4/input-cutout.png) · [download-4-extruded.glb](../models/image-to-3d/examples/download-4/download-4-extruded.glb) · [download-4-extruded.obj](../models/image-to-3d/examples/download-4/download-4-extruded.obj) · [download-4-extruded.mtl](../models/image-to-3d/examples/download-4/download-4-extruded.mtl) · [download-4-extruded-texture.png](../models/image-to-3d/examples/download-4/download-4-extruded-texture.png) |
| JC single-image fixture · depth mesh, material, texture and cutout | [download-4-full3d.glb](../models/image-to-3d/examples/download-4/download-4-full3d.glb) · [download-4-full3d.obj](../models/image-to-3d/examples/download-4/download-4-full3d.obj) · [download-4-full3d.mtl](../models/image-to-3d/examples/download-4/download-4-full3d.mtl) · [download-4-full3d-texture.png](../models/image-to-3d/examples/download-4/download-4-full3d-texture.png) · [download-4-full3d-cutout.png](../models/image-to-3d/examples/download-4/download-4-full3d-cutout.png) |
| Original JC front illustration and earlier single-view mesh | [jc-front.png](../models/image-to-3d/references/jc-front.png) · [jc-single-view.glb](../models/image-to-3d/references/jc-single-view.glb) |
| Screenshots of the earlier distorted mesh | [2026-12-04-134334.png](../models/image-to-3d/references/screenshots/2026-12-04-134334.png) · [2026-12-04-134529.png](../models/image-to-3d/references/screenshots/2026-12-04-134529.png) |

## Slipstream

The Rust package `engine-core` owns the fixed-tick racing simulation. The browser game lives in `site/games/slipstream/`.

| Responsibility | Files |
| --- | --- |
| Simulation loop, vehicle handling, race sessions, tracks and saves | [Cargo.toml](../games/slipstream/simulation/Cargo.toml) · [src/lib.rs](../games/slipstream/simulation/src/lib.rs) · [src/session.rs](../games/slipstream/simulation/src/session.rs) · [src/track.rs](../games/slipstream/simulation/src/track.rs) · [src/save.rs](../games/slipstream/simulation/src/save.rs) · [src/tests.rs](../games/slipstream/simulation/src/tests.rs) |
| Authored game inputs · course, mission, prop, event rules and handling profiles | [course/meridian.course](../games/slipstream/assets/course/meridian.course) · [missions/midnight-relay.mission](../games/slipstream/assets/missions/midnight-relay.mission) · [props/pit-marker.gltf](../games/slipstream/assets/props/pit-marker.gltf) · [scripts/meridian.rules](../games/slipstream/assets/scripts/meridian.rules) · [vehicles/handling.csv](../games/slipstream/assets/vehicles/handling.csv) |
| Reference menu screenshot | [2026-12-04-menu.png](../games/slipstream/references/2026-12-04-menu.png) |
| Race entry page, main loop, styles and player input | [index.html](../site/games/slipstream/index.html) · [game.js](../site/games/slipstream/game.js) · [ui.css](../site/games/slipstream/ui.css) · [input.js](../site/games/slipstream/input.js) |
| Sound, adaptive music, language and performance overlays | [audio.js](../site/games/slipstream/audio.js) · [music.js](../site/games/slipstream/music.js) · [locale.js](../site/games/slipstream/locale.js) · [diagnostics.js](../site/games/slipstream/diagnostics.js) |
| Track workshop · course editing and import/export | [workshop.html](../site/games/slipstream/workshop.html) · [workshop.js](../site/games/slipstream/workshop.js) · [workshop.css](../site/games/slipstream/workshop.css) |
| Rendering · orchestration, GPU and software paths, shaders and sky | [renderer.js](../site/games/slipstream/renderer.js) · [gpu.js](../site/games/slipstream/graphics/gpu.js) · [software.js](../site/games/slipstream/graphics/software.js) · [shaders.js](../site/games/slipstream/graphics/shaders.js) · [sky-image.js](../site/games/slipstream/graphics/sky-image.js) |
| Rendering · course geometry, materials, scenery and relay gates | [track.js](../site/games/slipstream/graphics/track.js) · [course-materials.js](../site/games/slipstream/graphics/course-materials.js) · [scene.js](../site/games/slipstream/graphics/scene.js) · [relay-gate.js](../site/games/slipstream/graphics/relay-gate.js) |
| Rendering · vehicles and rival detail levels | [vehicle.js](../site/games/slipstream/graphics/vehicle.js) · [rival-lod.js](../site/games/slipstream/graphics/rival-lod.js) |
| Browser assets · sky panorama and cooked trackside marker | [meridian-sky.webp](../site/games/slipstream/assets/meridian-sky.webp) · [pit-marker.pmsh](../site/games/slipstream/assets/pit-marker.pmsh) |
| Public race and workshop page redirects | [index.html](../site/index.html) · [workshop.html](../site/workshop.html) |

## Benchmarks

| Responsibility | Files |
| --- | --- |
| Archived Python benchmark launchers | [plitz-bench-main.zip](../benchmarks/archives/plitz-bench-main.zip) · [plitz-bench.zip](../benchmarks/archives/plitz-bench.zip) |
| Unity source archive for the comparison fixture | [plitz-unity-source.zip](../benchmarks/archives/plitz-unity-source.zip) |
| Saved baseline and Plitz run reports | [baseline-20261204-151150-bab5.txt](../benchmarks/results/baseline-20261204-151150-bab5.txt) · [plitz-20261204-152037-fd082c.json](../benchmarks/results/plitz-20261204-152037-fd082c.json) · [plitz-20261204-153325-a94760.json](../benchmarks/results/plitz-20261204-153325-a94760.json) |

## Build and tests

| Responsibility | Files |
| --- | --- |
| Rust workspace manifest, dependency lock and compiler version | [Cargo.toml](../Cargo.toml) · [Cargo.lock](../Cargo.lock) · [rust-toolchain.toml](../rust-toolchain.toml) |
| GitHub Actions build and test workflow | [engine.yml](../.github/workflows/engine.yml) |
| Build the browser runtime and run the static site smoke check | [build-web.mjs](../scripts/build-web.mjs) · [smoke-web.mjs](../scripts/smoke-web.mjs) |
| Launch Studio or Slipstream locally | [launch-studio.sh](../scripts/launch-studio.sh) · [launch-slipstream.sh](../scripts/launch-slipstream.sh) |
| Cook props and generate Studio’s sample rig | [cook-gltf.mjs](../scripts/cook-gltf.mjs) · [create-studio-sample.mjs](../scripts/create-studio-sample.mjs) |
| Editor workflow and viewport verification | [check-studio-workflow.mjs](../scripts/check-studio-workflow.mjs) · [check-studio-viewport.mjs](../scripts/check-studio-viewport.mjs) |
| Rendering, residency, physics and replay verification | [check-material-scene.mjs](../scripts/check-material-scene.mjs) · [check-stream-residency.mjs](../scripts/check-stream-residency.mjs) · [check-physics-lab.mjs](../scripts/check-physics-lab.mjs) · [check-replay-parity.mjs](../scripts/check-replay-parity.mjs) |
| Third-party notice generation and verification | [third-party-notices.py](../scripts/third-party-notices.py) |
| Browser acceptance fixtures · materials, racing and Studio | [material-scene.html](../tests/browser/material-scene.html) · [slipstream-materials.html](../tests/browser/slipstream-materials.html) · [studio-viewport.html](../tests/browser/studio-viewport.html) · [studio-workflow.html](../tests/browser/studio-workflow.html) |
| Engine API, rigs and Slipstream controls and audio | [engine-web.mjs](../tests/engine-web.mjs) · [rig-engine.mjs](../tests/rig-engine.mjs) · [game-ui.mjs](../tests/game-ui.mjs) |
| Studio tool entry points and route planning | [studio-labs.mjs](../tests/studio-labs.mjs) |
| Graphics, material cameras, renderer and chunk residency | [graphics.mjs](../tests/graphics.mjs) · [material-camera.mjs](../tests/material-camera.mjs) · [renderer-streaming.mjs](../tests/renderer-streaming.mjs) · [chunk-stream.mjs](../tests/chunk-stream.mjs) |
| glTF ingestion, cooking, image format and validation cache | [gltf-import.mjs](../tests/gltf-import.mjs) · [gltf-cooker.mjs](../tests/gltf-cooker.mjs) · [image-format.mjs](../tests/image-format.mjs) · [image-validation-cache.mjs](../tests/image-validation-cache.mjs) |
| Image-to-3D pipelines, alpha handling and four-view geometry | [image-to-3d.mjs](../tests/image-to-3d.mjs) · [image-cutout-alpha.mjs](../tests/image-cutout-alpha.mjs) · [multiview-mesh.mjs](../tests/multiview-mesh.mjs) |
| Editor state, history, storage, imports and viewport | [studio-model.mjs](../tests/studio-model.mjs) · [studio-history.mjs](../tests/studio-history.mjs) · [studio-storage.mjs](../tests/studio-storage.mjs) · [studio-image-import.mjs](../tests/studio-image-import.mjs) · [studio-viewport.mjs](../tests/studio-viewport.mjs) |

## Repository and licenses

| Responsibility | Files |
| --- | --- |
| Project introduction and engine checkpoint | [README.md](../README.md) · [ENGINE-STATUS.md](../ENGINE-STATUS.md) |
| File catalogue, Studio guide and engine API guides | [file-index.md](file-index.md) · [studio.md](studio.md) · [3d-animation.md](3d-animation.md) · [material-renderer.md](material-renderer.md) |
| Slipstream starting-grid illustration | [slipstream-grid.webp](slipstream-grid.webp) |
| Version control ignore rules | [.gitignore](../.gitignore) |
| Component license texts | [profiling-MIT.txt](../licenses/profiling-MIT.txt) · [rstar-MIT.txt](../licenses/rstar-MIT.txt) |
| Notices distributed with the browser build | [third-party-notices.txt](../site/third-party-notices.txt) · [rust-stdlib-notices.zip](../site/rust-stdlib-notices.zip) |

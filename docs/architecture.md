# Where the engine code lives

PlitzGaming has three kinds of code. **Engine services** perform jobs that games can share. **Platform adapters** get data into and out of the engine on a particular device. A **game** chooses its rules, art and camera shots. Start in the row that describes what you want to change.

## Shared engine services

| To understand or change | Start here | What it does |
| --- | --- | --- |
| How a scene gets drawn | [Public browser graphics API](../site/graphics/index.js) · [draw a triangle](material-renderer.md) | Accepts a mesh, material, light and camera from any browser game. |
| Lighting, textures and shadows | [Material renderer](../site/graphics/material-renderer.js) | Uploads meshes and textures, draws directional shadows and draws the scene. The game owns its asset handles and releases them when finished. |
| View resolution | [Display policy](../site/graphics/resolution.js) | Fits a drawing buffer to the device and adjusts pixel count from measured frame time. Games supply their own timing and quality preferences. |
| Cameras and picking | [Camera math](../site/graphics/camera.js) · [picking test](../tests/material-camera.mjs) | Projects world points onto the screen and maps a screen position back onto a plane. A game chooses the actual camera position. |
| Contacts, joints or ray picking | [Rigid-body physics](../crates/engine-physics/src/lib.rs) | Wraps Rapier for 3D bodies. The browser physics lab exercises this service. |
| World loading and routes | [World](../crates/engine-world/src/lib.rs) · [navigation](../crates/engine-world/src/navigation.rs) | Loads chunks on native workers, tracks their lifetime, and finds routes through an occupancy grid. |
| Objectives and event rules | [Missions](../crates/engine-runtime/src/mission.rs) · [rule interpreter](../crates/engine-script/src/lib.rs) | Tracks ordered objectives and evaluates small event-to-cue programs. The runtime crate also contains the race course format and its cooker. |
| Animation | [Rig and clip sampling](../crates/engine-animation/src/lib.rs) | Evaluates and blends planar joint poses. The circuit's starting gantry is one consumer. |
| Low-level optimization | [Kernels](../crates/engine-kernels/src/lib.rs) | Performs visibility-mask operations in portable Rust, with optional native x86-64 AVX2 dispatch. |

## Platform adapters

| Boundary | Entry point | Responsibility |
| --- | --- | --- |
| JavaScript ↔ WebAssembly | [Browser adapter](../site/engine.js) · [Rust exports](../crates/engine-web/src/lib.rs) | Turns JavaScript method calls into Rust calls and decodes snapshots from Wasm memory. These entry points host the reference game and labs. |
| Rust ↔ desktop OS | [SDL2 host](../crates/engine-platform/src/main.rs) | Opens the native window, probes the display and runs the reference player. |

## Slipstream and its tools

| To change | Start here |
| --- | --- |
| A race frame, including input, time and HUD updates | [Browser game loop](../site/games/slipstream/game.js) |
| Driving, laps, charge, rivals and collisions with the track | [Rust racing simulation](../crates/engine-core/src/slipstream/mod.rs). The Cargo package retains the name `engine-core`. |
| The chase camera, visible rivals, craft or track geometry | [Race renderer](../site/games/slipstream/renderer.js) · [race source directory](../site/games/slipstream/) |
| Game input, sound, music and instrumentation | [Controls](../site/input.js) · [audio](../site/audio.js) · [music](../site/music.js) · [frame profiler](../site/diagnostics.js) |
| The native time-trial server | [Race server](../crates/engine-server/README.md). It predicts and reconciles racers against a fixed-time authority. |
| Assets and level editing | [Authored assets](../assets/) · [course workshop](../site/workshop.js) · [static prop cooker](../scripts/cook-gltf.mjs) |

**Follow one steering input.** Open `frame()` in the browser game loop. It reads `input.poll()` and passes steering to `engine.step()`. The browser adapter calls `pg_step` in Rust. `slipstream::Game::step` updates steering and resolves contacts. JavaScript then reads the snapshot and the race renderer places the craft and camera. Change how the craft turns in Rust. Change how a turn looks on screen in the race renderer.

**What another game inherits.** It gets the engine services that it imports. Race rules, chase-camera tuning and art belong to Slipstream. Existing pinned copies in other projects receive shared changes when those projects update their engine revision. The reference racer's GPU and software backends also contain course-specific shading. The public graphics index exposes the reusable material and camera APIs.

**Which file to edit.** The canonical race code lives in `site/games/slipstream/` and `crates/engine-core/src/slipstream/`. Older browser entry points forward to it. The material, camera and shader-program modules in `site/graphics/` remain directly importable for offline bundlers. Edit Rust source to change the simulation, then rebuild the deployed `site/engine.wasm` with [the build script](../scripts/build-web.mjs).

For executable examples, see the [headless mission](../crates/engine-runtime/examples/survey.rs), the [browser graphics fixture](../tests/browser/material-scene.html) and the [CI workflow](../.github/workflows/engine.yml). The [engine checkpoint](../ENGINE-STATUS.md) records measurements and the limits of the tested revision.

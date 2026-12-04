# Engine checkpoint

The first release powers **Slipstream — Meridian Run**, a three-lap hover race on a 3.6 km circuit. The playable release uses a browser GPU renderer or a CPU rasterizer and the Rust engine compiled to WebAssembly. The race, track workshop, dynamics bay and route planner share the same compiled module.

## Implemented boundaries

| Department | Normal entry point | Evidence |
| --- | --- | --- |
| Platform, math and kernels | SDL2 native probe and reference player, feature-selected x86-64 visibility kernel, checked portable Rust | Native mask edge/tail and memory bounds tests. Linux software-device readback verifies 57,600 pixels. Windows calling convention cross-compiled. |
| Gameplay, memory and world | Fixed 60 Hz racer with four AI opponents and replayable saves. Native generational world storage, bounded events and jobs, cancellable procedural chunk loading | Race completion, save integrity and deterministic replay. Independent streamed-city example compares identical neighboring chunks with one and four workers, including stale job and failed asset replacement. |
| Graphics, VFX and animation | Browser WebGL renderer with a software depth-buffered fallback, chunk selection, material shaders, procedural geometry, horizon texture, exhaust and collision effects. A two-joint planar signal rig appears on the gantry. | Tests cover circuit closure, normals/geometry, visibility and fallback depth. The browser renders the surface driven by Rust snapshots. |
| Physics and navigation | Rust hover handling models suspension, bank, walls and rival contact. Dynamics bay demonstrates Rapier rigid bodies, joints, contacts and ray impulses. The route planner computes A* over building footprints from the native world generator. | Browser tests exercise rigid-body contacts, impulses, changed gravity and reset. Navigation matches a breadth-first oracle and distinguishes blocked, unreachable and budget-exhausted paths. |
| Audio, inputs and UI | Spatial rival audio, throttle and event cues, keyboard, controller and touch mappings. English and Spanish racing UI, pause, save, best times and rematch. | End-to-end UI test drives the real WebAssembly simulation through a full race and restore. Frame profiler opens with F3 or the profile query option. |
| Tools and scripts | Static glTF/GLB prop cooker, authored trackside pit marker, course cooker, track workshop with undo/redo and pack import/export, bounded event rules with atomic live replacement | The marker recooks to the shipped bytes from its embedded glTF asset. An editor-authored course is accepted by the Rust decoder and preserved on reset. Invalid packs and rules retain the last valid state. |
| Online | Native UDP time-trial server, controllable clients, fixed-time authority and shared snapshots, prediction and reconciliation | Two real UDP clients exercised the v2 protocol with simulated 100 ms RTT, jitter and 5% packet loss. Both recovered exact authoritative state after the impairment cleared. The hosted game runs a local single-player simulation. |

## Reusable systems exercised in this revision

| System | Engine interface and measured behavior |
| --- | --- |
| Timed objectives | `engine_runtime::Mission` consumes ordered trigger IDs each simulation tick. Two independent consumers load the same versioned mission format. The headless survey completes three beacons in six ticks, and the race adapter feeds swept vehicle crossings to the runtime. |
| Renderer residency | The browser renderer prioritizes visible chunks, prefetches ahead of motion and releases evicted buffers. A three-lap sweep at 116 m/s retained at most 11 of 36 track chunks. Peak CPU mesh arrays occupied 1,578,456 bytes, compared with 4,981,152 bytes for the entire track. The sweep recorded eight cold visible loads, zero subsequent visible misses and 107 evictions. F3 displays live residency. These figures measure track arrays only. |
| Model detail | Rivals switch between full meshes, distant lights and culling. Separate distance thresholds for entering and leaving a detail level reduce flicker. Renderer tests cross lap seams and verify draw and release calls. |
| Vehicle tuning and persistence | Five physical handling parameters configure the hovercraft controller. Session saves restore profile, objective order, elapsed ticks and progression. The loader also accepts the original race format. |
| Adaptive audio | An intensity-driven Web Audio transport schedules the original score in sync. The test consumer derives intensity from vehicle speed, boost and mission urgency. |

## Release acceptance

Run the following from the repository root using the pinned Rust toolchain with the wasm32-unknown-unknown target and Node 22 or newer.

```sh
cargo test --locked --workspace --release
cargo test --locked --release -p engine-kernels --features asm-dispatch
node scripts/build-web.mjs
node --test tests/*.mjs
node scripts/smoke-web.mjs
node scripts/check-replay-parity.mjs
node scripts/check-physics-lab.mjs
node scripts/check-stream-residency.mjs
cargo run --locked --release -p engine-runtime --example survey
python scripts/third-party-notices.py --check
```

The recorded parity fixture used seed 237 and changing input for 10,000 ticks. The 2,320,000 concatenated version-2 session bytes from Linux x86-64 release and WebAssembly produced SHA-256 `27562ad3dc0554ef3d6fc170c0d357ec42af44acda47f544487ac2b7d8f73f94`. The Linux offscreen native presentation test used Mesa llvmpipe. The backend is software. The benchmark led to optimized Rust as the default visibility path and explicit opt-in for AVX2 assembly.

## Continuing from this revision

Start from the commit containing this file and its Cargo.lock. Recheck the acceptance commands, record the actual adapter, device and build, and link new evidence to the tested commit. For a failed change, retain its input/seed and last passing scene. Keep the compiled site/engine.wasm in sync with Rust changes.

The next hardware gate is a real Windows PC and the NVS 510 running the native probe and race. The browser and SDL player use different presentation backends. Advanced renderer work includes GPU occlusion and general scene LOD, deferred lighting and ray tracing. Studio now imports textured glTF/GLB scenes and skins, samples arbitrary 3D node hierarchies and clips in Rust/WASM, and supports imported joint rest-pose edits; see [Studio](docs/studio.md). IK, weight painting, new skeleton construction, soft-body gameplay, game packaging, console/mobile-native packages and internet matchmaking remain later milestones. The procedural city runtime and the racing circuit are separate scenes.

## Studio authoring checkpoint

The scene editor now uses the shared WebGL material renderer with depth, textures, shadows where supported, and context restoration. The 3D rig ABI preserves the original semaphore and racing interfaces. Browser acceptance covers real-pointer transforms, undo/redo, project switching, recoverable IndexedDB drafts, conflict handling, and imported textured animation. See [the workflow](docs/studio.md) for formats, controls, limits and reproduction commands. This checkpoint is not a production certification or a hardware performance qualification.

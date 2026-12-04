# PlitzGaming

[Plitz Studio](site/studio/index.html) · [Play Slipstream on ChatGPT Sites](https://plitz-slipstream.tamoencherchatv.chatgpt.site) · [Engine checkpoint](ENGINE-STATUS.md)

PlitzGaming is a Rust game engine with native and browser hosts. Slipstream is its playable racing game. Plitz Studio is the scene editor and hosts the local image-to-3D model.

## Repository map

| Area | Where to work | What it contains |
| --- | --- | --- |
| Engine | [Native crates](engine/crates/) | Runtime, math and assembly kernels, animation, physics, world streaming, scripting, networking, platform and WebAssembly hosts |
| Browser APIs | [JavaScript adapters](site/engine/api/) · [compiled engine](site/engine.wasm) | Simulation API, rig and animation API, and the binary course format |
| Graphics | [Shared graphics](site/graphics/) · [renderer guide](docs/material-renderer.md) | WebGL materials, cameras, meshes, glTF and image loading, and chunk residency |
| Studio frontend | [Editor](site/studio/) · [source assets and design references](studio/) | Editor HTML, CSS, viewport, inspector, project storage, history, import and playtest |
| Studio labs | [Navigation lab](site/studio/labs/navigation/) · [physics lab](site/studio/labs/physics/) | Editor tools for testing navigation and rigid-body physics |
| Image-to-3D model | [Inference and weights](site/models/image-to-3d/) · [Colab training](models/image-to-3d/train-colab.ipynb) · [references and examples](models/image-to-3d/) | Foreground and depth networks, single-view and four-view mesh generation, and JC exports |
| Games | [Slipstream browser game](site/games/slipstream/) · [simulation and authored content](games/slipstream/) | Race UI, audio, track workshop, racing graphics, fixed-tick Rust simulation, course, missions and vehicle handling |
| Verification | [Tests](tests/) · [build and check scripts](scripts/) · [benchmarks](benchmarks/) | Automated checks, launchers, archived benchmark packages and recorded runs |

The [complete file index](docs/file-index.md) lists individual files by subsystem. The `site/` directory is the static web root. The Cargo workspace, model trainer and authoring assets live outside it.

![Meridian Run starting grid rendered by PlitzGaming](docs/slipstream-grid.webp)

## Plitz Studio

Open [Plitz Studio](site/studio/index.html) to build scenes in the WebGL viewport. Import self-contained textured **glTF/GLB** directly, including skinned meshes and animation clips, or load the included three-joint banner with **Load rig sample**. Select a model to play, scrub, loop, and blend its clips through the general Rust/WASM 3D sampler. The skeleton inspector edits imported joint rest transforms and saves those edits with the project.

Slipstream and Studio are separate entry points: the arcade game does not embed a Studio tab. Launch either page independently from the repository root:

```sh
./scripts/launch-slipstream.sh
./scripts/launch-studio.sh
```

The launchers serve the same static assets on different ports; Studio opens directly at `/studio.html`, while Slipstream opens at `/`. The Plitz Engine is the underlying Rust/WebAssembly runtime, not another page inside the arcade game.

The editor includes object search, per-axis transforms, snapping, duplication, focus/pan/zoom, and undo/redo. Projects and recovery drafts use IndexedDB, with migration of existing localStorage saves. A failed import preserves the current scene; another tab cannot overwrite an observed newer checkpoint. Export `.plitz.json` files for portable backups.

Import PNG, JPEG or static WebP artwork up to 64 MiB. Studio prepares large images as textures of up to 4096 pixels per side and 8 MiB, preserving aspect ratio and transparency. The original file stays unchanged; the prepared texture is saved with the project.

See [the Studio workflow and supported formats](docs/studio.md) and [the 3D animation engine](docs/3d-animation.md). This is an evolving editor: skin weights are imported, joint creation/weight painting and IK are not included, and its walk-around playtest is not a game packaging pipeline. The older static PM01 cooker remains available independently.

### Studio labs

In Plitz Studio, open **Tools** in the editor viewport and choose a lab. The [Navigation lab](site/studio/labs/navigation/index.html) computes bounded A* paths through a generated city block. Close a street or move a waypoint to see the route change. The [Physics lab](site/studio/labs/physics/index.html) runs a Rapier 3D scene where you can spawn bodies, change gravity, and apply impulses.

### Local image-to-3D prototype

In **Image to 3D**, use **Create single-view relief** for a front illustration.
For a character turnaround, select the front image, supply matching left, back,
and right images, and select **Create four-view mesh**. Studio fits the four
silhouettes and projects the corresponding artwork onto one closed surface.
Select the resulting model and use **Download model** to save its textured GLB.
The [JC example](models/image-to-3d/examples/jc-four-view.glb) uses the first four
orthographic panels of the [bundled turnaround](models/image-to-3d/examples/a62cab0c-2fb0-4dfb-af58-5516695a6785.png).

![JC mesh viewed from four camera angles in Blender](models/image-to-3d/examples/jc-four-view-preview.png)

Processing runs in the browser. Existing cutouts use their alpha channel.
For opaque artwork, a 157-parameter pixel classifier estimates the foreground.
The single-view path adds relief using a separate 205-parameter depth model.

To fine-tune these 362 parameters on real objects, open the notebook in Google Colab, select a GPU runtime and run its single cell. The cell detects the available GPU, downloads the selected objects, renders aligned color, mask and depth views, and exports weights in Studio’s JSON format. The guide covers dataset access, checkpoint recovery and evaluation. [Training notebook](models/image-to-3d/train-colab.ipynb) · [Training guide](models/image-to-3d/TRAINING.md) · [Four-source pilot and measured results](models/image-to-3d/training/pilot/README.md)

Studio’s default weights were trained for this prototype on generated
shape/background/depth pairs. Recreate the 320-pair train/validation/test set and
models locally with Node.js 22 or newer:

```sh
node models/image-to-3d/train.mjs
```

The generated dataset is written to the ignored `target/background-removal-data/`;
the deterministic model weights and five held-out demonstrations are exported to
`site/models/image-to-3d/background-segmenter.json` and `models/image-to-3d/examples/`. On sampled
synthetic test pixels, segmentation reports 98.86% balanced accuracy and 97.73%
foreground IoU; depth has 0.0282 RMSE on synthetic targets. The samples now
include human-like silhouettes, but these scores do **not** measure real-photo
performance: the prototype may fail on photos, shadows, hair, or low-contrast
subjects. Single-view depth follows a smooth silhouette profile with a restrained
learned correction to avoid the noisy relief seen in the prior render. It is
still a coarse single-view approximation, not the hidden geometry of the object
or a 1:1 reconstruction. Inspect real-image outputs before relying on them.

| Demo | Input | Ground-truth mask | Model cutout | Full-depth mesh |
| --- | --- | --- | --- | --- |
| 1 | <img src="models/image-to-3d/examples/01-input.png" width="72" alt="Example 1 synthetic input"> | <img src="models/image-to-3d/examples/01-ground-truth-mask.png" width="72" alt="Example 1 ground-truth mask"> | <img src="models/image-to-3d/examples/01-predicted-cutout.png" width="72" alt="Example 1 model cutout"> | [GLB](models/image-to-3d/examples/01-full3d.glb) |
| 2 | <img src="models/image-to-3d/examples/02-input.png" width="72" alt="Example 2 synthetic input"> | <img src="models/image-to-3d/examples/02-ground-truth-mask.png" width="72" alt="Example 2 ground-truth mask"> | <img src="models/image-to-3d/examples/02-predicted-cutout.png" width="72" alt="Example 2 model cutout"> | [GLB](models/image-to-3d/examples/02-full3d.glb) |
| 3 | <img src="models/image-to-3d/examples/03-input.png" width="72" alt="Example 3 synthetic input"> | <img src="models/image-to-3d/examples/03-ground-truth-mask.png" width="72" alt="Example 3 ground-truth mask"> | <img src="models/image-to-3d/examples/03-predicted-cutout.png" width="72" alt="Example 3 model cutout"> | [GLB](models/image-to-3d/examples/03-full3d.glb) |
| 4 | <img src="models/image-to-3d/examples/04-input.png" width="72" alt="Example 4 synthetic input"> | <img src="models/image-to-3d/examples/04-ground-truth-mask.png" width="72" alt="Example 4 ground-truth mask"> | <img src="models/image-to-3d/examples/04-predicted-cutout.png" width="72" alt="Example 4 model cutout"> | [GLB](models/image-to-3d/examples/04-full3d.glb) |
| 5 | <img src="models/image-to-3d/examples/05-input.png" width="72" alt="Example 5 synthetic input"> | <img src="models/image-to-3d/examples/05-ground-truth-mask.png" width="72" alt="Example 5 ground-truth mask"> | <img src="models/image-to-3d/examples/05-predicted-cutout.png" width="72" alt="Example 5 model cutout"> | [GLB](models/image-to-3d/examples/05-full3d.glb) |

## Use an engine system independently

A browser game can import the [WebGL material renderer](docs/material-renderer.md) directly. It accepts a camera, light, meshes and textures without loading the racing simulation. The material renderer also works as a pass inside an existing WebGL renderer.

The survey example runs an authored timed objective without loading a vehicle, course, game loop or graphics device. Change the trigger IDs and deadline in `engine/crates/engine-runtime/examples/survey.mission` to define another scenario. The second command measures the browser renderer’s CPU mesh residency without a GPU.

```sh
cargo run --locked -p engine-runtime --example survey
node scripts/check-stream-residency.mjs
```

The racing fixture reads its mission from `games/slipstream/assets/missions/midnight-relay.mission` and its hovercraft tuning from `games/slipstream/assets/vehicles/handling.csv`. Its physics adapter supplies trigger IDs to the same mission runtime that the survey uses.

## Play locally

Use Python 3 to serve the game from the repository root.

```sh
python3 -m http.server 8080 --directory site
```

Open [localhost:8080](http://localhost:8080). Select Circuit or Midnight Relay and a vehicle handling profile, then press Enter to start. Use W to accelerate, A/D to steer, S to brake, Space to boost and Esc to pause. The browser player also exposes gamepad and touch controls. Press F3 or open `/?profile=1` to inspect frame timings during play.

## Build and test

Install Rust 1.100.1 with rustup, Node.js 22 or newer, and the WebAssembly standard library. From the repository root, run these commands.

```sh
rustup toolchain install 1.100.1 --profile minimal --target wasm32-unknown-unknown
cargo test --locked --workspace --release
node scripts/build-web.mjs
node scripts/smoke-web.mjs
node --test tests/*.mjs
node scripts/check-studio-workflow.mjs
node scripts/check-physics-lab.mjs
node scripts/check-replay-parity.mjs
```

Optimized Rust is the default visibility-mask implementation. On x86-64, the `asm-dispatch` feature selects the hand-written AVX2 kernel for batches of four or more words on capable CPUs. Slipstream’s four rivals fit in one mask word. WebAssembly uses the portable Rust path.

To compare warm-buffer timings on an AVX2-capable Linux machine, run the command below. Both implementations compile for the same x86-64-v3 target. The benchmark checks output parity and reports the median of nine interleaved samples.

```sh
RUSTFLAGS="-C target-cpu=x86-64-v3" cargo run --locked --release -p engine-kernels --features asm-dispatch --example visibility_bench
```

The workspace pins Rust 1.100.1 in `rust-toolchain.toml`. The build script compiles the same Rust engine used in the native tests and writes the browser module to `site/engine.wasm`. It respects `CARGO` and `CARGO_TARGET_DIR`. Rebuild after changing the Rust code.

## Edit or cook a course

Open **Track workshop** from the race menu to move, add or remove recharge pads, undo an edit, and test the resulting layout. The workshop can also export and import binary course packs.

Edit `games/slipstream/assets/course/meridian.course` and rebuild the browser module to embed the revised boost pads. To export a separate pack, choose a new output path.

```sh
cargo run --locked --release -p engine-runtime --bin coursec -- games/slipstream/assets/course/meridian.course meridian.pack
```

## Native window and device probe

Install the SDL2 runtime for your platform (`libsdl2-2.0-0` on Debian/Ubuntu, or the matching `SDL2.dll` alongside the Windows executable). Run the probe on your desktop to open a real window, draw a verified color pattern and record the selected driver. The headless CI fixture uses a software dummy window; physical GPU qualification requires testing the actual display.

```sh
cargo run --locked --release -p engine-platform -- --probe
cargo run --locked --release -p engine-platform -- --play
```

## Native authority and profiling

Start a local server in one terminal, then run a probe in a second terminal. The probe drives a client and checks for authoritative progress. Start additional probes to exercise simultaneous sessions. The hosted browser race runs locally against four AI rivals.

```sh
cargo run --locked --release -p engine-server -- serve 127.0.0.1:41730
```

```sh
cargo run --locked --release -p engine-server -- probe 127.0.0.1:41730 180
cargo run --locked --release -p engine-server -- profile 10000
```

The profile command reports the running time of a simulation tick plus snapshot extraction in nanoseconds. To exercise the independent native city-streaming example, run the following command.

```sh
cargo run --locked --release -p engine-world --example stream_city
```

The example streams neighboring blocks with multiple worker counts and checks shared seams, tick order and failed reload recovery.

## Native crates

| Cargo package | Responsibility |
| --- | --- |
| [engine-kernels](engine/crates/engine-kernels/) | Rust reference operations, native assembly and target dispatch |
| [engine-core](games/slipstream/simulation/) | Slipstream’s authoritative fixed-tick simulation and hovercraft handling |
| [engine-runtime](engine/crates/engine-runtime/) | Timed mission rules, course validation, binary interchange, build-time cooking and runtime asset loading |
| [engine-physics](engine/crates/engine-physics/) | Rapier-based 3D rigid-body physics lab |
| [engine-world](engine/crates/engine-world/) | Native procedural chunk generation, generational entities and tick-ordered streaming jobs |
| [engine-server](engine/crates/engine-server/) | Native server for multiplayer sessions |
| [engine-script](engine/crates/engine-script/) | Compiler and bounded evaluation of gameplay cue rules |
| [engine-animation](engine/crates/engine-animation/) | General 3D node hierarchies, quaternion clip sampling, pose blending and the original planar gantry rig |
| [engine-platform](engine/crates/engine-platform/) | Native adapter probe and window presentation test |
| [engine-web](engine/crates/engine-web/) | Rust exports consumed by the WebAssembly adapter |

## Author race cues

Edit `games/slipstream/assets/scripts/meridian.rules` to map a combination of race events to a localized message, duration and priority. The Rust interpreter compiles at most 32 instructions from up to 4 KiB of source. The browser adapter exposes `setRules(source)` for a checked live reload.

## Third-party notices

The static distribution includes [the WASM dependency notices](site/third-party-notices.txt) and [the Rust standard library notices](site/rust-stdlib-notices.zip). Regenerate them from the pinned Rust toolchain and locked dependencies with `python scripts/third-party-notices.py`. CI compares the shipped files to the upstream texts.

# PlitzGaming — Next-Level Integration Roadmap

> Scope: external libraries, techniques, and architectural changes worth integrating
> into the PlitzGaming engine, mapped to the existing crate structure and the
> milestones already declared in `ENGINE-STATUS.md` (GPU occlusion, general scene
> LOD, deferred lighting, skeletal skinning/IK, soft bodies, 3D scene editor,
> console/mobile packages, internet matchmaking).
>
> Rule of thumb inherited from the checkpoint: every integration must land with a
> locked build, a parity or benchmark fixture, and evidence linked to the tested
> commit. Nothing here replaces the acceptance suite — everything extends it.

---

## 0. Current Baseline (what integrations must respect)

| Property | Current state | Constraint on new work |
| --- | --- | --- |
| Toolchain | Rust 1.100.1, `rust-toolchain.toml`, `--locked` everywhere | Pin every new dependency in `Cargo.lock`; no floating versions |
| Determinism | 10,000-tick seed-237 parity fixture, identical SHA-256 native/WASM | No integration may break cross-platform bit-exact simulation |
| Shared core | Race, workshop, dynamics bay, route planner all use one WASM module | Integrations must work in BOTH native and wasm32 targets, or be feature-gated |
| Renderer | Browser WebGL + software depth fallback; SDL2 native probe | Two presentation paths exist today; unification is a first-class goal |
| Physics | Fixed-tick hovercraft model (race) + Rapier 3D lab | Keep race physics deterministic; new physics stays in the lab first |
| Streaming | Visible-chunk residency, 11/36 chunks peak, hysteresis LOD | All streaming work extends the eviction/prefetch budget system |

---

## 1. Build Pipeline Hardening (do first, zero-risk)

### 1.1 Binaryen `wasm-opt` pass

- **What:** run Binaryen's optimizer on `site/engine.wasm` after the Rust build.
  Passes such as MemoryPacking, MergeBlocks, MergeLocals, CoalesceLocals, and
  MinifyImportsAndExports shrink and speed up WASM without source changes.
- **How:** extend `scripts/build-web.mjs` with a `wasm-opt` step (or shell out to
  the binary from Node). Record before/after `.wasm` size in the build log.
- **Acceptance:**
  - Parity fixture still passes (`check-replay-parity.mjs`) on the optimized binary.
  - Report median of nine interleaved load-time samples vs unoptimized.
  - CI fails if `wasm-opt` is unavailable on a required runner.
- **Why first:** pure post-processing — no API changes, immediate download-size
  win for the hosted site, and it establishes the "measure the binary" habit.

### 1.2 Asset pipeline: meshoptimizer

- **What:** integrate mesh optimization into the static glTF/GLB prop cooker and
  the `coursec` binary.
- **Crate options (all MIT):**
  - `meshopt` — official FFI bindings + idiomatic Rust wrappers for the C++
    library (vertex cache, overdraw, vertex fetch, simplification, meshlets,
    codecs, quantization, analyzers).
  - `meshopt-pure` / `meshopt-rs` — pure-Rust ports; no C toolchain, clean
    `cargo`-only builds, cross-compile and WASM-friendly.
- **Recommended:** start with `meshopt-pure` for pipeline tools (no cc/bindgen in
  CI), keep the FFI crate as the fallback if a needed pass is missing.
- **Pipeline order to implement:**
  1. `optimize_vertex_cache` (FIFO/LRU tipsify)
  2. `optimize_overdraw`
  3. `optimize_vertex_fetch` (reorder for fetch locality)
  4. `simplify` → generate discrete LOD chain for trackside props
  5. `build_meshlets` + `partition_clusters` → meshlet data for Phase 3
  6. `encode_vertex` / `simplifyPoints` quantization → smaller packs
- **Acceptance:**
  - The pit-marker recook test must still reproduce the shipped bytes when the
    optimizer is OFF; a new test checks the optimized variant byte-for-byte.
  - Report vertex-cache/overdraw/fetch statistics before and after for the
    Meridian track meshes; commit the numbers next to the cooker.
  - Binary pack size delta reported by `coursec` (target: measurable shrink with
    zero visual regression on the fallback renderer).

---

## 2. Unified GPU Backend: wgpu (highest-leverage architectural integration)

- **What:** adopt `wgpu` as the shared graphics backend. wgpu runs natively on
  Vulkan, Metal, D3D12, and OpenGL, and on WebGL2/WebGPU from the same Rust code.
- **Why for PlitzGaming specifically:** it collapses the current dual
  presentation-path maintenance (browser WebGL renderer vs SDL2 native player)
  into one renderer with two surface backends. It also unlocks compute shaders —
  the prerequisite for every GPU-driven milestone in the checkpoint.
- **Integration plan:**
  1. New crate `engine-render` (or extend `engine-web`) exposing a
     backend-agnostic `Renderer` trait; keep the existing WebGL renderer as the
     reference implementation until parity.
  2. Port the chunk residency system first — snapshot-driven chunk upload/
     eviction maps cleanly onto wgpu buffers and `mapAsync` reads.
  3. Port the depth-buffered software fallback LAST; it is the correctness oracle
     for GPU path comparisons (keep it, it is a strength).
  4. Add a WebGPU-with-WebGL2-fallback detection in `site/`; ship both.
- **Acceptance:**
  - Same snapshot sequence renders byte-comparable depth output between wgpu
    WebGL2 path and the current renderer (tolerance documented, differences
    enumerated).
  - `check-stream-residency.mjs` extended: same residency statistics on wgpu path.
  - F3 profile overlay reports backend name, adapter, and video memory estimates.
  - NVS 510 hardware gate re-run: native probe must record the actual adapter.
- **Risks:** adapter/driver variance (the checkpoint already anticipates
  recording the real device); WebGL2 compute absence means GPU-driven culling
  needs the WebGPU path only, with the current CPU mask as fallback.

---

## 3. GPU-Driven Rendering (occlusion + LOD, the declared next renderer work)

### 3.1 Two-pass Hi-Z occlusion culling

- **What:** GPU-driven culling using the previous frame's hierarchical-Z buffer.
  Pass 1 tests last-frame-visible objects against old Hi-Z, renders survivors,
  builds fresh Hi-Z. Pass 2 re-tests the culled set against the new depth so
  newly-visible objects get a same-frame second chance. Latency-free because
  first-pass visibility comes from temporal coherence.
- **Where:** extends the existing per-chunk visibility mask kernel. The mask word
  becomes a GPU compute buffer; the AVX2 path stays as the portable/low-end
  fallback, selected by the existing feature dispatch.
- **References to implement against:** NVIDIA GPU Gems ch. 29 (batched queries,
  occluder-first ordering); the batched multi-draw-indirect OpenGL sample
  (culls many boxes in one shader instead of per-object queries); WebGPU
  Hi-Z compute culling write-ups (Hi-Z build + workgroup occlusion test).
- **Acceptance:**
  - Reuse the benchmark methodology of the visibility bench: output parity vs
    the portable Rust path, median of nine interleaved samples, same
    `target-cpu` pinning for native.
  - New fixture: three-lap sweep reports visible-chunk counts with occlusion ON
    vs OFF; wall-times recorded per adapter.
  - Zero popping allowed: culling must respect the existing enter/leave
    hysteresis thresholds.

### 3.2 Meshlet/cluster LOD (Nanite-lite)

- **What:** replace hand-authored discrete LODs with a meshlet hierarchy selected
  by screen-space error, generated offline by the meshopt pipeline (§1.2).
- **Where:** `engine-runtime` cooker emits meshlets into course packs;
  `engine-render` selects clusters by projected error and streams them under the
  same residency budget as chunks.
- **Scope discipline:** do NOT attempt Nanite's software rasterizer path. Target
  the simpler cluster-LOD graph: meshlets selected, streamed, and culled on GPU
  by error metric — proven sufficient at PlitzGaming's scale.
- **Acceptance:**
  - Route-planner-style oracle: a deterministic LOD selection test where the
    chosen meshlet set per frame is a pure function of camera state (seeded).
  - Track-wide peak mesh-array bytes must not exceed the current 1,578,456-byte
    figure for the same sweep (residency budget is a hard cap).
  - Visual diff harness: render N fixed camera positions before/after; report
    per-pixel error bounds.

### 3.3 Deferred lighting

- **What:** G-buffer pass + light pass, enabling many lights at small overhead.
- **Sequencing:** AFTER wgpu (§2) and compute culling (§3.1), since deferred
  wants the depth buffer anyway (reuse the Hi-Z). Keep forward+ as the fallback
  for translucent geometry (exhaust/collision VFX).
- **Acceptance:** fixed-lighting scene renders identically on both backends;
  frame profiler reports a deferred pass breakdown (F3 extension).

---

## 4. ECS: `bevy_ecs` standalone (world-storage evolution)

- **What:** adopt the `bevy_ecs` crate (explicitly designed to be usable
  standalone, without the rest of Bevy) as the entity storage layer for the
  general-purpose scene editor milestone.
- **What it gives you now:** archetype-based storage, systems as parallel
  queries, deterministic scheduling with explicit ordering, entities+components
  without engine baggage.
- **Migration path (keep the generational idea):**
  1. Wrap `bevy_ecs` behind an `engine-core` storage trait so the race sim keeps
     its current fixed-tick iteration semantics.
  2. Migrate the streamed-city example first (it is already the independent
     streaming testbed: 1-worker vs 4-worker, stale-job and failed-asset cases).
  3. Race sim migrates last and only if the parity fixture holds bit-exact —
     otherwise the race keeps its bespoke storage (that is an acceptable end
     state: deterministic sims often justify custom storage).
- **Acceptance:**
  - Parity fixture seed 237 / 10,000 ticks unchanged after migration, or race
    stays on the old path (decision gate, not a default).
  - Streamed-city chunk-identity test re-run on ECS storage: identical
    neighboring chunks, same worker-count comparison.
  - New benchmark: tick + snapshot extraction time (same ns-reporting as
    `engine-server profile`) before/after.

---

## 5. Animation & IK (gantry rig → full skeletal)

- **Phase A — skinning:** transform the two-joint planar signal rig into a full
  skinned-mesh pipeline in `engine-animation`: joint hierarchy, inverse bind
  poses, per-joint animation sampling, joint-matrix upload as a GPU buffer.
  Reference: Bevy's animation crate (skinned meshes, per-joint sampling,
  WebGL2/WebGPU-capable) for the data layout, not as a dependency.
- **Phase B — blending:** clip sampling + crossfade pose blending; the mission
  runtime already orders triggers — drive animation clips from the same trigger
  stream so cinematics inherit determinism.
- **Phase C — IK:** FABRIK solver chain (the published Rust implementations are
  small, MIT, and easy to port): foot/footpeg planting for hovercraft banking
  visuals, gantry cable sag, later humanoid limbs.
- **Acceptance:**
  - Animated-gantry fixture: seeded pose at tick N must be reproducible across
    native and WASM (extend the replay-parity harness to animation state).
  - Blender-style visual test in the dynamics bay: spawn skinned body, apply
    impulse, skeleton must follow the rigid body.

---

## 6. Netcode: rollback + interpolation refinements

- **What you have:** fixed-time authority, prediction/reconciliation, v2 UDP
  protocol proven at 100 ms RTT / jitter / 5% loss with exact recovery.
- **Integration 1 — snapshot interpolation buffer:** render remote entities
  ~100 ms in the past so two valid snapshots always bracket the render time;
  linear extrapolation only as buffer-starvation fallback (Source-engine model).
  Removes visible snapping under jitter without touching authority.
- **Integration 2 — rollback (GGPO-style):** because the sim is already
  deterministic and checksummed, save predicted input frames, compare checksums
  against authoritative state, rewind and resimulate on mismatch instead of
  snapping to server state.
- **Integration 3 — time-trial matchmaking:** keep the authoritative server;
  add session discovery + relayed rooms later. Matchmaking is a systems problem
  (lobbies, NAT) — recommend a thin WebRTC data-channel relay before native
  internet matchmaking, since the browser already hosts the game.
- **Acceptance:**
  - Extend the impairment harness: 200 ms RTT, 10% loss, burst loss patterns;
  rollback must still converge to exact authoritative state.
  - New metric: input-to-photon latency distribution reported by the profiler.

---

## 7. Editor & Tools (Fyrox-inspired)

- **What:** the general-purpose 3D scene editor milestone. Study Fyrox (MIT,
  Rust): scene editor with hot reloading, prefab system, gizmos, property
  inspector — the closest architectural reference to "engine + editor in one
  workspace".
- **Integration path:**
  1. The track workshop already has undo/redo, pack import/export, atomic live
     replacement — generalize its command-stack into a reusable editor-command
     crate.
  2. Reuse `engine-script` bounded rules as the editor's scripting surface
     (32-instruction / 4 KiB limits are a feature for tool safety).
  3. Editor shares the compiled engine module like every other tool — no
     separate editor build.
- **Acceptance:** an editor-authored scene must round-trip: authored → packed →
  decoded by the Rust loader → identical on reset (same rule as courses today).

---

## 8. Consolidated Integration Order

| # | Integration | Crate touched | Depends on | Risk | Payoff |
| --- | --- | --- | --- | --- | --- |
| 1 | `wasm-opt` post-pass | scripts | none | very low | smaller/faster binary |
| 2 | meshopt asset pipeline | engine-runtime | none | low | smaller packs, faster meshes |
| 3 | wgpu backend | new engine-render | none | medium | one GPU path, unlocks compute |
| 4 | compute culling + Hi-Z | engine-render, kernels | 3 | medium | declared milestone |
| 5 | meshlet LOD | runtime, render | 2, 3 | medium | declared milestone |
| 6 | deferred lighting | engine-render | 3, 4 | medium | declared milestone |
| 7 | bevy_ecs storage (city first) | engine-world, core | none | medium | editor + scale |
| 8 | skinning + blending | engine-animation | none | low | declared milestone |
| 9 | FABRIK IK | engine-animation | 8 | low | gameplay polish |
| 10 | snapshot interp buffer | engine-server | none | low | smoother remote view |
| 11 | rollback | engine-server, core | determinism (have) | medium | competitive feel |
| 12 | editor framework | new | 7 | high | declared milestone |

Rules for every row:

1. Run the full acceptance suite from a clean checkout at the integration commit.
2. New dependencies: MIT/Apache-2.0 only; licenses appended by
   `scripts/third-party-notices.py` and checked in CI.
3. For a failed integration, retain the input/seed and last passing scene.
4. Keep `site/engine.wasm` in sync with every Rust change — no stale binaries.

---

## 9. Decision Gates (kill-criteria, to stay honest)

- **wgpu:** if the WebGL2 wgpu path cannot match current renderer residency
  statistics on the reference machine, keep dual paths and reassess after
  WebGPU adoption grows.
- **bevy_ecs:** if the race parity fixture breaks bit-exactness after migration
  and cannot be restored within one sprint, the race keeps bespoke storage;
  ECS is then editor-and-city only. Not negotiable: the parity fixture.
- **Meshlets:** if peak mesh-array bytes exceed the current 1.58 MB sweep figure
  at equivalent visual quality, discrete LODs from meshopt simplify remain.
- **Rollback:** if input-to-photon under the 200 ms/10% harness regresses versus
  current reconciliation, ship interpolation first, revisit rollback later.

---

## 10. Quick Reference — External Projects Named in This Document

| Project | License | Role here |
| --- | --- | --- |
| wgpu | MIT/Apache-2.0 | unified native + web GPU backend |
| meshopt (FFI crate) | MIT | full C++ meshoptimizer feature set |
| meshopt-pure / meshopt-rs | MIT | pure-Rust meshopt for cargo-only/WASM pipelines |
| bevy_ecs (standalone) | MIT/Apache-2.0 | entity storage for editor + city scenes |
| Binaryen / wasm-opt | Apache-2.0 | post-build WASM optimization |
| Rapier | Apache-2.0 | already integrated (dynamics bay) |
| Fyrox | MIT | editor architecture reference (study, not depend) |
| Bevy animation | MIT/Apache-2.0 | skinning data-layout reference (study, not depend) |
| GGPO model / FABRIK solvers | open | rollback + IK technique references |

# wgpu depth comparison

The proposed renderer remains experimental. A Vulkan offscreen pass using wgpu 30.0.2 ran on Mesa llvmpipe and rendered two overlapping instances of the engine's cooked pit marker. The existing JavaScript software rasterizer supplied the reference depth buffer. This fixture tests depth and coverage on the submitted triangles.

| Four 128 × 128 frames | Result |
| --- | ---: |
| Samples compared | 65,536 |
| Matching foreground/background decisions | 65,536 |
| Exact 16-bit depth matches | 65,531 |
| Differences above the allowed one depth unit | 5 |
| Largest deviation in 16-bit depth units | 25 |

| Frame | Pixel (x, y) | Software reference | Vulkan |
| ---: | ---: | ---: | ---: |
| 0 | 82, 38 | 1,986 | 1,998 |
| 1 | 47, 43 | 3,096 | 3,104 |
| 2 | 70, 33 | 2,628 | 2,653 |
| 2 | 39, 60 | 2,671 | 2,676 |
| 3 | 82, 38 | 1,986 | 1,998 |

Frame 3 repeats frame 0 with the two instances submitted in reverse order. The strict comparison returned exit code 1. The browser WebGPU library compiled for wasm32. Browser execution, wgpu chunk residency and physical NVS 510 measurements remain open. FLKR and Slipstream continue to use the existing rendering paths.

## Dependency selection

The detached patch selects Vulkan on native targets and WebGPU on wasm32, with default features disabled. Against the starting engine lockfile, each of the 79 added registry package versions offers an MIT or Apache-2.0 license option in its package metadata. The existing browser WebGL implementation supplies the fallback. The candidate with wgpu's own WebGL support added Zlib-only `slotmap 1.1.1` through `glow 0.17.0`. An earlier wgpu 24.0.5 candidate added CC0-only `hexf-parse 0.2.1`. Both fall outside the roadmap's new-dependency license rule.

## Reproduce

Use a separate worktree, Rust 1.100.1, the wasm32-unknown-unknown target, Node.js 22 or later and a Vulkan-capable adapter or software implementation. Run from the root of a checkout containing this document. Keep the detached patch outside the shipping build.

```sh
git worktree add --detach ../plitz-wgpu-probe 8f9fee62078fe9d09ca576e2d165b46676f9d7cf
git -C ../plitz-wgpu-probe apply "$(pwd)/docs/research/wgpu-depth-probe.patch"
cd ../plitz-wgpu-probe
cargo build --locked -p engine-render --features gpu --example depth-readback
cargo build --locked -p engine-render --features gpu --target wasm32-unknown-unknown --lib
node --test tests/graphics.mjs tests/renderer-streaming.mjs
node scripts/check-wgpu-depth.mjs
```

The final command emits per-frame differences. It exits 1 when any pixel differs in coverage or exceeds one depth unit. Record the adapter and actual output when comparing other systems. The patch SHA-256 is `72aa89a00aa75bab8d5cdc020d3029e3a4def96f746ec81a0973e39484a7f8e8`.

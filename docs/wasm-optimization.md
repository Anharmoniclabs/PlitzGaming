# WebAssembly release optimization

The browser build runs Binaryen 120 after Cargo emits the locked release module. `-Os --strip-debug --strip-producers` leaves feature detection enabled. The build verifies the import/export names and kinds, then atomically installs the optimized artifact. The web workflow downloads the pinned Linux release, verifies its SHA-256 and fails if the tool or its required version is unavailable. Binaryen is an Apache-2.0 build tool distributed separately from the engine. [Upstream release and source](https://github.com/WebAssembly/binaryen/releases/tag/version_120)

## Reference measurement

The reference input was the Rust 1.100.1 `engine-web` release build from the roadmap branch based on `8f9fee62078fe9d09ca576e2d165b46676f9d7cf`. The nine-pair fixture ran with Node v24.22.3 on a Linux AMD EPYC 9V74 worker. Each sample starts a fresh Node process, reads the module, then measures in-memory compile and instantiate. File reads, network transfer, process startup, and gameplay are outside the timed interval. The fixture alternates run order. Timings depend on the host and are reported rather than used as a pass threshold.

| Metric | Rust release | After Binaryen 120 |
| --- | ---: | ---: |
| Module bytes | 1,164,874 | 918,106 |
| Median local compile + instantiate | 3.114 ms | 2.674 ms |
| SHA-256 | `4202eaa76cb03e5ebbd873c011dba099ced9aca97c41574f3006a6b5ffdbee59` | `63e3ec43648c7282f8313ed18617028c2d7ad2a84d5b0ae8f3163e309f298e73` |

The seed-237 replay compared 2,320,000 bytes across 10,000 successive native and optimized WebAssembly snapshots. The save-stream SHA-256 remained `27562ad3dc0554ef3d6fc170c0d357ec42af44acda47f544487ac2b7d8f73f94`. The Rust release tests passed. The ABI gate also checks the normal page entry points before replacing `site/engine.wasm`.

## Reproduce

Run the commands from the repository root with the prerequisites in the README. If Cargo uses a custom target directory, substitute the actual unoptimized artifact path in the benchmark command.

```sh
node scripts/build-web.mjs
node scripts/bench-wasm-load.mjs target/wasm32-unknown-unknown/release/engine_web.wasm site/engine.wasm
node scripts/check-replay-parity.mjs
node scripts/smoke-web.mjs
node scripts/check-physics-lab.mjs
```

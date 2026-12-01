# Native platform probe and player

The executable dynamically loads SDL2 on Windows or Linux. The probe enumerates render backends, creates a window and rendering context, draws four color fields, reads every RGB pixel back and calls SDL_RenderPresent. It reports the selected video driver, renderer, flags and CPU instruction features. When an OpenGL context is available it also prints the GL vendor, renderer and version.

## Install the SDL2 runtime

- **Windows x86-64.** Download the x64 SDL2 runtime package from the official SDL releases, extract `SDL2.dll` and place it next to `engine-platform.exe` in `target/release`. Build once to create this directory. Choose a release whose version starts with 2. [SDL2 downloads](https://libsdl.org/download-2.0.php)
- **Linux x86-64.** Install your distribution's SDL2 runtime. Debian and Ubuntu package the shared library as `libsdl2-2.0-0`. The native executable searches for `libSDL2-2.0.so.0`. [SDL Linux installation notes](https://wiki.libsdl.org/SDL2/Installation)

## Probe a desktop

Run from the repository root. By default the probe displays a 320 × 180 pattern for 1.2 seconds. The process exits with an error if initialization, rendering or readback fails.

```sh
cargo run --release -p engine-platform -- --probe --duration-ms 2500
```

Run a CI smoke test on a machine with SDL2 and no display using:

```sh
cargo run --release -p engine-platform -- --probe --dummy
```

A dummy result records software rendering. The name of an accelerated graphics API can also appear on a software device. The probe reports recognized CPU renderers, including llvmpipe, as software. A backend without an adapter identity is marked unverified. Record the OS, driver version, adapter and visible pattern on the physical machine when qualifying a hardware target.

## Play the native reference race

```sh
cargo run --release -p engine-platform -- --play
```

Use W or Up to accelerate, S or Down to brake, A/D or Left/Right to steer and Space to boost. P pauses, R restarts and Escape exits. The window title shows lap, place, speed and elapsed time. The perspective road, opponents and recharge pads consume the same fixed-tick Rust world as the browser game. The desktop player uses an SDL reference renderer. The Sites game uses its own WebGL presentation.

For an unattended smoke run use:

```sh
cargo run --release -p engine-platform -- --play --dummy --demo --duration-ms 500
```

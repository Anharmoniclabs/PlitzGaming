# Lossless static prop storage

The static glTF/GLB cooker accepts an optional PM02 output. Both the WebGL and software renderers receive the same expanded Float32 vertices as PM01, down to the order of equal-depth triangles. PM02 deduplicates all eleven float attributes by their original bits, remaps vertex fetch order using meshoptimizer, encodes the vertices and encodes the index sequence without rotating triangles.

```sh
node scripts/cook-gltf.mjs assets/props/pit-marker.gltf legacy.pmsh
node scripts/cook-gltf.mjs --meshopt assets/props/pit-marker.gltf packed.pmsh
node --test tests/gltf-cooker.mjs
node scripts/check-prop-packs.mjs
```

Open the browser player with `?propPack=meshopt` to fetch the checked-in PM02 pit marker. The default fetches PM01. The Meridian figures below use the existing `makeChunk` function on the checked-in Wasm module and round-trip each of its 36 chunks independently. They are an offline storage experiment. The live course still generates these chunks and `coursec` still cooks recharge-pad records.

| Fixture | Original bytes | PM02 bytes | Original gzip | PM02 gzip | Original Brotli | PM02 Brotli |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pit marker, 1,860 triangles | 245,536 | 52,457 | 21,292 | 24,036 | 16,019 | 21,893 |
| Meridian, 37,736 triangles | 4,981,152 | 1,566,229 | 750,991 | 880,153 | 618,844 | 797,916 |

The pit marker uses 3,472 distinct vertices for 5,580 indices. The GL vertex-fetch count and triangle submission order match the baseline because loading expands the pack before either renderer sees it. Overdraw is consequently identical for the same camera and state. PM02 saves raw storage but costs more on compressed transfers, and its on-demand decoder adds 29,638 raw bytes (7,543 gzip; 6,683 Brotli). These measurements keep PM02 opt-in. Direct indexed rendering, cache/overdraw reordering, meshlets and simplified LODs need separate render and timing fixtures.

The encoder and decoder are the unchanged ES modules from the MIT-licensed npm release `meshoptimizer@0.23.0`. The distribution tarball SHA-512 (Base64) is `zAZcfhHE3wBbwEN8MfCMI9PKRyOpz8491wcR2dxkv3IlNwDZrq2hEs5JZVtzfBrmjWhBZZtZZUO0OBSNFq5iUQ==`. Its license is in `site/graphics/vendor/meshoptimizer-LICENSE.md` and the generated distribution notices. No npm installation or Rust dependency change is required.

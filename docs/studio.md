# Plitz Studio workflow

Run `./scripts/launch-studio.sh` from the repository root, then open
`http://localhost:41731/studio.html`. Slipstream has its own launcher,
`./scripts/launch-slipstream.sh`, and runs independently at `http://localhost:41732/`.
Studio uses the engine's WebGL material renderer; its scene view is an isometric
3D camera and Map is an overhead camera.

## Studio labs

In the editor viewport, open **Tools** and select **Navigation lab** or **Physics lab**. Each opens in a new tab so your scene stays open.

| Tool | What you can test |
| --- | --- |
| [Navigation lab](../site/studio/labs/navigation/index.html) | Move the start and goal, close streets, and inspect the route returned by the engine’s A* planner. |
| [Physics lab](../site/studio/labs/physics/index.html) | Spawn rigid bodies, change gravity, and click a body to apply an impulse in the engine’s Rapier simulation. |

## Build and edit a scene

Create a project, add primitives from the shelf, or choose **Import asset**.
Select objects in the hierarchy or viewport. Search filters the hierarchy without
changing selection. Inspector changes, adding/deleting objects, duplication,
project rename and joint rest-pose edits share the undo history. Each pointer drag
is one undo step; Esc, pointer cancellation and window blur cancel the preview.
History is limited to 64 edits per project and is not persisted across reloads.

| Control | Action |
| --- | --- |
| Q / W / E / R | Select / move / rotate / scale |
| X / Y / Z | Constrain an axis; press again to release |
| Shift while dragging | Snap position to selected grid, rotation to 15°, scale to 0.1 |
| Snap button | Keep snapping enabled |
| Alt, right or middle drag | Pan |
| Scroll / F | Zoom / focus selected object |
| Ctrl/Cmd+D | Duplicate |
| Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z | Undo / redo |
| Ctrl/Cmd+S | Save all open projects |
| Delete / Esc | Delete selection / cancel drag |

Shortcuts do not intercept ordinary text-field editing. Playtest locks authoring
and restores the editor camera and selection when stopped. Its current player
simulation supports primitive collisions, walking and jumping; imported models
have no generated colliders.

## Image planes

Import PNG, JPEG or static WebP artwork up to **64 MiB**, **16384 pixels per side**
and **33,554,432 pixels total**. Studio checks the source header before decoding.
Images that already fit the texture limits retain their original encoded bytes.
Larger images are resized with their aspect ratio and transparency preserved,
then encoded as PNG. If the PNG still exceeds 8 MiB, Studio reduces its dimensions
further. The status bar reports the resulting texture dimensions and size.

For example, a 3072 × 4608 uncompressed PNG is accepted and resized to at most
2731 × 4096 for the scene. The original file on disk is unchanged. Projects save
the prepared texture, so exporting or reopening a project does not need the
original source file. Image planes still count toward the project asset budget.

## Textured glTF and general 3D animation

**Load rig sample** adds a textured three-joint banner to the current scene. It is
a real GLB with weighted vertices, inverse bind matrices and a two-second rotation
and translation clip. Generate the checked-in sample with
`node scripts/create-studio-sample.mjs`.

Import `.glb`, or `.gltf` whose buffers and images are embedded as data URIs. No
static cooking step is needed for these Studio imports. Package external textures
and buffers into a GLB before importing. The original `.pmsh` path still works.

| Feature | Supported behavior |
| --- | --- |
| Geometry | Indexed or nonindexed triangle primitives, node hierarchies and local transforms |
| Textures | Embedded PNG, JPEG and static WebP; base color factor/map, UVs and sampler settings |
| Transparency | OPAQUE, MASK and BLEND; double-sided materials |
| Skins | Arbitrary 3D joint hierarchies, inverse bind matrices, up to four weights per vertex |
| Clips | Translation, quaternion rotation and scale; LINEAR, STEP and CUBICSPLINE |
| Playback | Clip selection, scrubbing, play/pause, loop toggle, rest/clip blending |
| Joint editing | Select an imported joint; edit rest position, Euler rotation and scale; undo/reset/save |

Animation sampling runs in Rust through `site/engine/api/rig-engine.js` and the rebuilt
`site/engine.wasm`. The viewport applies skinning to retained mesh buffers and
renders the resulting geometry in WebGL. The clip sampler does not fall back to
JavaScript. Rest-pose edits retain the imported weights and inverse bind matrices;
this intentionally changes the deformation. They do not rebind the mesh. Editing
a joint switches the preview blend to its rest pose so the edit is visible.

The importer explicitly rejects unsupported features rather than displaying a
silently altered model. External URIs, compressed meshes/textures, morph targets,
additional weight sets and required unsupported extensions are not supported.
Normal, roughness/metalness and other PBR texture maps are outside this material
path. New-bone construction, weight painting, retargeting, IK and clip keyframe
authoring are not implemented.

## Experimental image-to-3D

Select an imported PNG, JPEG or WebP image and open **Image to 3D · prototype**.

- **Remove background** applies the foreground threshold and replaces the selected image. An existing cutout with a transparent border keeps its alpha at the default 50% threshold.
- **Create single-view relief** adds a shallow, textured mesh using the selected image and a smooth estimate of its depth.
- **Create four-view mesh** uses the selected image as the front. Choose three separate images of the same subject and pose, with the left profile facing left, the back facing away, and the right profile facing right. Crop out labels and other figures. Studio fits the foreground in each image to a common height, estimates the volume from the four silhouettes, and maps the matching artwork to each side. The front and profiles determine width and thickness. Detail hidden in every view, including spaces between overlapping limbs, requires manual modeling.

Mesh creation is undoable. Select the model and choose **Download model** under
**Asset details** to save its GLB with the texture embedded. The generated mesh
is an unrigged base for further modeling. The [JC sample](../models/image-to-3d/examples/jc-four-view.glb)
was generated from the first four panels of the [turnaround sheet](../models/image-to-3d/examples/a62cab0c-2fb0-4dfb-af58-5516695a6785.png).

The browser downloads the checked-in
[`background-segmenter.json`](../site/models/image-to-3d/background-segmenter.json) from this
site and runs it locally. The segmentation MLP has 157 parameters; the depth MLP
has 205. Both are trained on procedural shapes (including human-like silhouettes),
synthetic backgrounds and depth profiles. JavaScript orchestrates
bounded image resizing, per-pixel inference, alpha masking and closed mesh
generation. This is not a general-purpose photo/depth model, and synthetic test
scores do not predict performance on real photographs. Processing is limited to
512 pixels per side per view. Geometry uses silhouettes of up to 128 pixels per side. Four-view meshes store the artwork separately in a texture atlas of up to 1024 × 1024 pixels.

Regenerate the segmentation/depth training/validation/test pairs, models and five
held-out synthetic demonstrations with:

```sh
node models/image-to-3d/train.mjs
```

Generated pairs are written to the ignored `target/background-removal-data/`.
The checked-in model and demonstration inputs, masks, cutouts and GLBs are under
`site/models/image-to-3d/` and [`models/image-to-3d/examples/`](../models/image-to-3d/examples/). These five
examples are procedural illustrations, not real-photo benchmarks.

## Saving and recovery

Save writes a validated project library to IndexedDB. Existing localStorage
projects migrate on first use; the original bytes remain intact as a backup.
Browsers without IndexedDB use the previous localStorage path and its smaller
quota. An IndexedDB permission/open failure is shown instead of silently changing
storage backends.

Edits create a separate recovery draft after a short idle period. Reload offers
**Restore draft** or **Discard draft** before overwriting a checkpoint. A manual
save supersedes its older draft. Corrupt checkpoints, quota failures and stale-tab
writes leave the prior stored data intact. IndexedDB writes compare revisions
inside a transaction, so concurrent tabs cannot both replace the same observed
checkpoint. A conflicting tab can export its work before reloading.

Browser storage is local to this origin and device, and may be cleared by browser
settings. Export `.plitz.json` for a portable copy containing the scene, imported
assets and joint overrides. Import validates the entire candidate and decodes its
images before changing the active project.

Current bounded inputs: 20 projects, 256 scene objects per project, 8 MiB per glTF
file, 16 MiB of base64-encoded assets per project, 192 KiB per PM01 mesh, 8 MiB per
prepared image plane, and 4096 pixels per texture side. The larger source-image
limits above apply only while preparing an import. These are validation limits, not a promise
of interactive performance at every maximum. The general rig engine and importer
also bound node, joint, keyframe and geometry counts.

## Verification

```sh
cargo test --locked -p engine-animation -p engine-web --release
node scripts/build-web.mjs
node --test tests/*.mjs
node scripts/smoke-web.mjs
node scripts/check-studio-workflow.mjs
node scripts/check-studio-viewport.mjs
node scripts/check-material-scene.mjs
node scripts/check-material-scene.mjs --slipstream
```

The Studio browser fixture uses a fresh profile and real mouse/touch input. Set
`CHROME_BIN` when Chrome is not on PATH. Its checks cover inspector operations,
grouped transform undo, cancelled drags, save/edit/switch, playtest isolation,
malformed imports, draft recovery, legacy migration, concurrent saves and projects
larger than localStorage's usual quota. Large-image coverage imports a generated
3072 × 4608, 42.5 MB PNG, saves and reloads its prepared texture, and checks source
size/pixel limits. Model/rig tests cover actual Rust/WASM
sampling and weighted deformation. Software-GPU checks do not qualify the user's
physical GPU or establish a large-scene frame-rate claim.

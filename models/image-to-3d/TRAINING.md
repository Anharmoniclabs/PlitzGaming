# Train the Plitz Studio image-to-3D model

[Open the one-cell notebook in Google Colab](https://colab.research.google.com/github/Anharmoniclabs/PlitzGaming/blob/codex/image-to-3d-hub-training/models/image-to-3d/train-colab.ipynb)

Select **Runtime → Change runtime type → GPU**, run the cell and connect your Google Drive. The cell prepares a small sample of licensed meshes, renders registered RGB, foreground masks and depth, then fine-tunes the two networks already used by Studio. The default is four objects per source, four 96 × 96 views per object and six epochs. An accepted source can contribute fewer objects. The source report records what happened to each one.

On a fresh Colab VM the cell checks that Blender can start with Cycles. When needed it downloads and verifies the official 352 MiB Linux build of Blender 4.3.2, then installs it in the VM cache. Allow 2 GiB of free VM disk for setup. If an earlier run stopped at `apt-get update`, run the updated notebook with the same settings to reuse its Drive folder and recorded training commit. A checkpoint with a saved manifest resumes without renderer setup.

## Notebook controls

| Control | Effect |
| --- | --- |
| `SOURCES` | `all` surveys the twelve adapters below. For a shorter first run try `scenario,gso`. |
| `LOCAL_MANIFEST` | Optional Drive path to a JSONL file of your own licensed meshes. Use `SOURCES = "local"` for local files only or keep `all` to add them to the Hub sources. |
| `OBJECTS_PER_SOURCE`, `VIEWS`, `IMAGE_SIZE` | Change the number of objects requested from each source, the cameras per object and the square render size. Four views cover the cardinal directions. |
| `MAX_FILE_MIB`, `MAX_DISK_GIB` | Bound the size of an input file or selected asset range and the preparation disk budget. Package installation and model checkpoints also need space. |
| `EPOCHS` | Total epochs, including completed epochs. Increase it to continue training on the same data. |
| `FROM_SCRATCH` | Defaults to false, which initializes both networks from the shipped weights. Select true for a newly initialized experiment with the same architecture. |
| `INCLUDE_NONCOMMERCIAL`, `INCLUDE_CUSTOM_TERMS` | Enable sources with those conditions when your intended use permits them. ShapeNet also requires approved access on the Hub. |
| `RUN_NAME`, `GIT_REF` | Choose a Drive folder and the branch, tag or commit to run. The first run records the resolved commit in `run.json`. Reconnecting to the same run uses that commit. A new run name picks up later branch changes. If the default training branch has been removed after merge, a fresh run checks main. |

The trainer detects the assigned CUDA device and available memory, chooses its pixel batch size and retries smaller batches if it runs out of GPU memory. T4, L4 and A100 use FP32 for these small networks. CPU training also works. Blender renders on CPU, so changing GPUs primarily affects the optimization step. Public sources work without a token. To use an approved gated dataset, grant the notebook access to a Colab secret named `HF_TOKEN`, or set that environment variable in the runtime.

## What the weights do

| Network | Inputs per pixel | Trainable parameters | Output |
| --- | --- | ---: | --- |
| Foreground | Normalized RGB, mean RGB on the image border, three absolute differences from that mean, normalized x and y | 157 | Probability the pixel belongs to the subject |
| Depth | The eleven foreground features, three signed differences from the mean foreground RGB, and the smooth normalized distance to the silhouette boundary | 205 | Relative front-surface depth for a foreground pixel |

Both heads compute `sigmoid(W2 × ReLU(W1 × x + b1) + b2)` with 12 hidden units. A hidden unit stores one row of input weights. The 362 parameters and the default foreground threshold of 0.5 fit in one browser-readable JSON file. Studio uses existing alpha on transparent cutouts. For opaque images it runs the foreground classifier and cleans the resulting silhouette.

The checked-in Node trainer generates 320 procedural images by default, split into 256 training, 32 validation and 32 test images. It trains for 22 epochs at 64 × 64 pixels with seed 20260612. Its subjects are ellipses, rotated rectangles, polygons and human silhouettes. Its depth target is the same silhouette-distance function that enters the depth network as a feature. On 6,144 sampled synthetic test pixels the shipped foreground head scored 98.86% balanced accuracy and 0.9773 foreground IoU. Synthetic depth RMSE was 0.0282. The geometry trainer measures visibility and camera-space depth on a 3D asset. On visible pixels, its target is `(far − camera_depth) / (far − near)`, clipped to [0, 1] with near surfaces at 1. Distances use the normalized asset's bounds in each camera. Rendered RGB uses varied backgrounds so the foreground classifier sees both classes. For training it samples foreground and background pixels, optimizes binary cross-entropy for segmentation and mean squared error on foreground depth, and updates both heads with Adam. The trainer defaults to a learning rate of 0.001 and up to 8,192 sampled pixels per view.

**Single-view relief** combines 85% silhouette depth and 15% learned depth, then builds a textured surface from the input. That weighting limits how much a new depth head can change the mesh. **Four-view mesh** fits a surface to front, left, back and right silhouettes and projects the matching artwork. On that path better segmentation can change geometry on opaque turnarounds. Reconstructing hidden anatomy and rigging require additional information. Compare cutouts and side/rear views separately when investigating a character shape.

| Implementation | Location |
| --- | --- |
| Browser feature extraction, segmentation and depth | [background-segmenter.js](../../site/models/image-to-3d/background-segmenter.js) |
| Current browser weights | [background-segmenter.json](../../site/models/image-to-3d/background-segmenter.json) |
| Image cleanup, relief geometry and GLB export | [image-to-3d-orchestrator.js](../../site/models/image-to-3d/image-to-3d-orchestrator.js) |
| Four-view image preparation and mesh fitting | [multiview-images.js](../../site/models/image-to-3d/multiview-images.js) · [multiview-mesh.js](../../site/models/image-to-3d/multiview-mesh.js) |
| Original synthetic training procedure | [train.mjs](train.mjs) |
| Real geometry labels and native training | [render_asset.py](training/render_asset.py) · [train_native.py](training/train_native.py) |

## Dataset adapters

Each adapter resolves a Hub revision and requests a bounded part of its catalog. Objaverse derivatives can name the same original GLB, so those records share an object grouping. Training uses camera-aligned geometry labels. Uncalibrated product images, scene renders and text prompts serve as references even when a dataset distributes them alongside a mesh.

| Source name | What preparation reads | Source and conditions |
| --- | --- | --- |
| `objaverse` | Joins original annotations to individual Sketchfab GLBs in a bounded selection of shards. | Asset-level CC0 or CC BY, with creator attribution for CC BY. [Objaverse](https://huggingface.co/datasets/allenai/objaverse) |
| `objaverse-xl` | Reads selected columns from the Sketchfab Parquet index, then joins IDs back to original Objaverse GLBs. Coverage is the eligible intersection. | Catalog and original object licenses must match. [Objaverse-XL](https://huggingface.co/datasets/allenai/objaverse-xl) |
| `objaverse-plusplus` | Uses the published quality, single-object and scene annotations to select original GLBs. | Per-object Objaverse license. [Objaverse++](https://huggingface.co/datasets/cindyxl/ObjaversePlusPlus) |
| `objaverse-rand6view` | Uses the six-view collection's published object list and re-renders eligible original GLBs with depth. | Per-object Objaverse license. [Objaverse-Rand6View](https://huggingface.co/datasets/huanngzh/Objaverse-Rand6View) |
| `trellis-500k` | Reads the fork's Sketchfab CSV and joins selected entries to original meshes. | Per-object Objaverse license. [TRELLIS-500K fork](https://huggingface.co/datasets/gqk/TRELLIS-500K-fork) |
| `shapenet` | Reads GLBs from individual CAD categories using a token approved by the dataset owner. | ShapeNet terms and custom-terms opt-in. [ShapeNetCore GLB](https://huggingface.co/datasets/ShapeNet/shapenetcore-glb) |
| `scenario` | Reads the paired input-image reference, prompt and GLB metadata. Training views and labels are rendered from the GLB. | Rows marked CC BY 4.0. [Scenario 3D Collection](https://huggingface.co/datasets/scenario-labs/3d-collection) |
| `gso` | Uses byte ranges to read individual Google Scanned Objects GLBs in uncompressed WebDataset TAR shards and records the thumbnail member. | CC BY 4.0 with attribution. [Google Scanned Objects](https://huggingface.co/datasets/hugging-3d/google-scanned-objects) |
| `smithsonian` | Selects GLB records in the metadata and retrieves the listed Smithsonian mesh with its hash. | Rows must identify both CC0 media access and CC0-1.0 licensing. [Smithsonian Open Access 3D](https://huggingface.co/datasets/hugging-3d/smithsonian-open-access-3d) |
| `nasa` | Reads NASA-hosted geometry identified by catalog records, selecting matching titles, skipping identified third-party contributors and repeated subject slugs. | NASA media usage guidelines and custom-terms opt-in. [NASA 3D Resources](https://huggingface.co/datasets/hugging-3d/nasa-3d-resources) |
| `3d-front` | Extracts complete furniture GLBs from a bounded prefix of the first split archive. The adapter filters eligible furniture by room and excludes the published MIDI test rooms. | Noncommercial opt-in, CC BY-NC 4.0. [3D-FRONT repack](https://huggingface.co/datasets/huanngzh/3D-Front) |
| `usdcraft` | Reads the NVIDIA manifest, accesses the selected PhysX OpenUSD stage and stages its package dependencies. | Apache 2.0. OpenUSD-enabled Blender or the `usd-core` mesh fallback. [USDCraft-10K](https://huggingface.co/datasets/nvidia/USDCraft-10K) |

Catalog coverage varies with network access, per-asset terms, selected byte ranges and file size. A small pilot is a test of the pipeline. Any accuracy claim needs a representative held-out set, ideally including opaque character art and backgrounds like the user's actual inputs.

## Run locally

Use Python 3.11 or newer, PyTorch with CPU or CUDA support, Git, and Blender 3.x or 4.x with Cycles available as `blender` on your path. From the repository root, install the dependencies and run the two stages. [PyTorch installation options](https://pytorch.org/get-started/locally/)

```sh
python -m pip install torch -r models/image-to-3d/training/requirements.txt
python models/image-to-3d/training/prepare.py \
  --work-dir target/plitz-data --cache-dir target/plitz-cache \
  --sources scenario,gso --objects-per-source 4 --max-file-mib 96 \
  --max-disk-gib 4 --size 96 --views 4
python models/image-to-3d/training/train_native.py \
  --manifest target/plitz-data/manifest.jsonl \
  --weights site/models/image-to-3d/background-segmenter.json \
  --run-dir target/plitz-run --epochs 6
```

### Include your own meshes

Make a UTF-8 JSONL manifest with one object per line. Give each mesh a unique identifier and its actual license and attribution. Mesh paths resolve relative to the manifest. The importer accepts GLB, glTF, OBJ, PLY, STL, FBX and USD variants as supported by the installed Blender build. Use a shared `group_id` for variants of the same object or related items from one scene. Optional `repo` and `revision` fields identify your original collection and version. This example describes a self-authored mesh released under CC0.

```json
{"mesh":"meshes/vase.glb","object_id":"vase-01","group_id":"vase-family","license":"cc0-1.0","attribution":"Model created by the collection author"}
```

Supply the manifest with `--sources local --local-manifest /path/to/objects.jsonl` or the equivalent notebook controls. Training needs at least three distinct groups for training, validation and test, with visible foreground and background. Prepared storage contains one compressed file per object. The `rgb` array is uint8 with shape `[V,H,W,3]`, `mask` is uint8 0 or 255 and `depth` is float32 in [0,1], both with shape `[V,H,W]`. For a local file with sidecar textures, keep them where the asset references them. A self-contained GLB travels most easily between Colab and Studio.

## Inspect the run and try it in Studio

The notebook prints its full Drive path under `MyDrive/PlitzGaming/image-to-3d/<run-name>/<settings-key>/`. Source choices and data settings select the experiment folder automatically. Repeating it resumes using the prepared arrays, recorded split and latest matching checkpoint. Source downloads, transient Blender renders and the Git checkout use VM-local storage.

| File under the run folder | What to inspect |
| --- | --- |
| `run.json` | Exact repository commit and notebook configuration. |
| `data/sources.json`, `data/revisions.json` | Source coverage, skips and errors, plus the Hub commits resolved for this run. A local-only run has no Hub revisions to record. |
| `data/manifest.jsonl`, `data/attribution.jsonl` | Object identifiers, provenance, splits and credit records. |
| `data/objects/*.npz` | Matched RGB, binary masks and normalized depth for one object. Mesh renders also store camera matrices and depth bounds. |
| `training/checkpoint.pt` | Native parameters, optimizer state and current training position. |
| `training/metrics.json` | Before/after measurements, object and view counts for each held-out split, and GPU/CPU settings. |
| `training/background-segmenter.json` | Final candidate in Studio's version-1 format. |

Compare **validation** foreground IoU and balanced pixel accuracy with their starting values. Compare depth RMSE for the raw network, the silhouette-only estimate and Studio's actual 85/15 blend. Lower depth RMSE is better. Evaluation uses the predicted opaque-image silhouette and scores visible ground-truth pixels, so missed foreground also affects the depth result. Keep the test split for a final check after choosing settings. The number of independent objects matters more than the number of pixels in a tiny pilot.

To preview a candidate, copy its JSON to `site/models/image-to-3d/background-segmenter.json` in a **separate checkout**, launch `./scripts/launch-studio.sh` and reload Studio. In **Image to 3D**, compare the original and candidate cutouts on the same opaque character, create a single-view relief and inspect its side profile. For a turnaround, use the same four aligned references with both candidates, rotate each exported GLB and check gaps between limbs and texture alignment. The bundled [JC reference](references/) and [four-view example](examples/jc-four-view.glb) provide a repeatable starting point.

# Four-source training pilot

This run fine-tuned both Studio pixel networks on 12 assets. Scenario, Google Scanned Objects, Smithsonian Open Access 3D and NVIDIA USDCraft each contributed three assets. Blender rendered four aligned RGB, silhouette and depth views of each asset at 64 × 64 pixels. The split used nine independent objects or scenes for training, two for validation and one for testing.

## Measured results

The shipped weights and the candidate were scored on the same held-out views. Higher foreground intersection-over-union (IoU) and lower depth root-mean-square error (RMSE) are better. Studio depth uses its shipped blend of 85% silhouette-based depth and 15% learned depth.

| Held-out set | Views | Foreground IoU, shipped → candidate | Studio depth RMSE, shipped → candidate |
| --- | ---: | ---: | ---: |
| Validation | 8 | 0.8258 → 0.9364 | 0.5197 → 0.4544 |
| Test | 4 | 0.8806 → 0.9686 | 0.6750 → 0.6337 |

The test set contains one USDCraft scene. These measurements describe this small rendered sample. Performance on real character photographs and full character meshes remains unmeasured. In a Chromium smoke test, Studio fetched the candidate weights, accepted the repository's opaque `01-input.png` and exported `01-input-3d.glb` (229,908 bytes).

## Character silhouette

Studio also processed the same bundled 341 × 512 character on four opaque backgrounds. Its alpha mask supplied the reference silhouette. The candidate lost silhouette accuracy on all three solid backgrounds and gained accuracy on the checkerboard. This check measures the 2D silhouette on one character.

| Background | Studio silhouette IoU, shipped → candidate |
| --- | ---: |
| White | 0.9994 → 0.9971 |
| Black | 0.9695 → 0.9252 |
| Gray | 0.9949 → 0.9907 |
| Gray checkerboard, 32 px squares | 0.3227 → 0.3723 |

Run `node models/image-to-3d/training/character-check.mjs` from the repository root with Python and Pillow installed to repeat the comparison.

## Files

| File | Contents |
| --- | --- |
| [candidate.json](candidate.json) | Browser-readable version-1 weights from this run. Studio continues to ship its existing weights. |
| [character-check.json](character-check.json) | Reference pixel counts and raw and repaired silhouette IoU on all four backgrounds. |
| [metrics.json](metrics.json) | Before/after accuracy, IoU and depth errors for each split, trainer configuration and hardware. |
| [manifest.jsonl](manifest.jsonl) | Twelve object records with dataset revisions, licenses, object IDs, source geometry hashes, render hashes and split assignments. |
| [revisions.json](revisions.json) | The four immutable Hugging Face dataset commits used for preparation. |

## Reproduce the run

From the repository root, use an empty work directory with Blender and the [training dependencies](../../TRAINING.md) installed. The measured run used Blender 4.3.2, PyTorch 2.9.1 on CPU, OpenUSD 26.11, seed 42, FP32, and four epochs. Rendering platforms and library versions can affect exact floating-point results.

```bash
TRAINING=models/image-to-3d/training
WORK=plitz-training-pilot
mkdir -p "$WORK/data"
cp "$TRAINING/pilot/revisions.json" "$WORK/data/revisions.json"
python "$TRAINING/prepare.py" --work-dir "$WORK/data" --cache-dir "$WORK/cache" \
  --sources scenario,gso,smithsonian,usdcraft --objects-per-source 3 --views 4 \
  --size 64 --max-file-mib 64 --max-disk-gib 2
OMP_NUM_THREADS=2 MKL_NUM_THREADS=2 python "$TRAINING/train_native.py" \
  --manifest "$WORK/data/manifest.jsonl" --weights site/models/image-to-3d/background-segmenter.json \
  --run-dir "$WORK/run" --epochs 4
```

Preparation creates the `objects/*.npz` paths in the manifest. The repository contains the records and hashes for those generated files. The trainer writes the resulting weights to `$WORK/run/background-segmenter.json`.

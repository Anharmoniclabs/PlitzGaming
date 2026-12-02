#!/usr/bin/env python3
"""Reconstruct a colored Plitz mesh locally. Setup downloads only public model data."""
import argparse
import gc
import json
import os
from pathlib import Path
import sys
import tempfile
import time

from setup_triposr import DINO_REV, MODEL_REV, TSR_COMMIT, WEIGHTS, sha256


def model_input(path, mask_path, prepared):
    from PIL import Image, ImageOps

    with Image.open(path) as source:
        original = ImageOps.exif_transpose(source).copy()
    if prepared:
        if mask_path or original.mode != "RGB" or original.width != original.height:
            raise ValueError("--prepared expects a reviewed square RGB image and no --mask.")
        return original, {"method": "prepared RGB", "size": list(original.size)}
    image = original.convert("RGBA")
    if mask_path:
        with Image.open(mask_path) as supplied:
            mask = ImageOps.exif_transpose(supplied).convert("L")
        if mask.size != image.size:
            raise ValueError("Mask dimensions must match the EXIF-oriented image.")
        image.putalpha(mask)
    alpha = image.getchannel("A")
    bounds = alpha.getbbox()
    if not bounds:
        raise ValueError("The supplied foreground is entirely transparent.")
    masked = alpha.getextrema()[0] < 255
    crop = image.crop(bounds) if masked else image
    size = max(2, round(max(crop.size) / 0.85))
    canvas = Image.new("RGB", (size, size), (128, 128, 128))
    canvas.paste(crop, ((size - crop.width) // 2, (size - crop.height) // 2), crop.getchannel("A"))
    return canvas, {
        "method": "alpha foreground" if masked else "complete opaque frame",
        "crop_xyxy_exclusive": list(bounds),
        "prepared_size": size,
    }


def grounded_arrays(mesh):
    import numpy as np

    native = np.asarray(mesh.vertices, dtype=np.float32)
    faces = np.asarray(mesh.faces)
    if native.ndim != 2 or native.shape[1] != 3 or len(native) < 3 or not np.isfinite(native).all():
        raise ValueError("Model produced no finite surface. Check the mask, density threshold and scale.")
    if (
        faces.ndim != 2
        or faces.shape[1] != 3
        or not len(faces)
        or faces.min() < 0
        or faces.max() >= len(native)
    ):
        raise ValueError("Model returned invalid triangle indices.")
    if mesh.visual.kind != "vertex":
        raise ValueError("Model did not supply sampled vertex colors.")
    # +X forward / +Z up in TripoSR becomes +Z forward / +Y up in Plitz.
    vertices = np.ascontiguousarray(native[:, [1, 2, 0]])
    low, high = vertices.min(axis=0), vertices.max(axis=0)
    offset = np.array([(high[0] + low[0]) / 2, low[1], (high[2] + low[2]) / 2], dtype=np.float32)
    vertices -= offset
    rgb = np.asarray(mesh.visual.vertex_colors)
    if rgb.dtype != np.uint8 or rgb.shape[0] != len(vertices) or rgb.shape[1] < 3:
        raise ValueError("Expected one upstream 8-bit display color per vertex.")
    colors = np.ascontiguousarray(rgb[:, :3], dtype=np.float32) / 255
    return vertices, np.ascontiguousarray(faces, dtype=np.int32), colors, offset


def atomic_array(path, save):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        tmp = Path(handle.name)
        try:
            save(handle)
            handle.flush()
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)


def extract_surface(model, code, resolution, threshold, chunk_size, report):
    """Sample upstream density in native (x,y,z) order; the extractor uses these array axes."""
    import numpy as np
    import torch
    import trimesh
    from skimage.measure import marching_cubes

    radius = float(model.renderer.cfg.radius)
    spacing = 2 * radius / (resolution - 1)
    total = resolution**3
    field = np.empty(total, dtype=np.float32)
    axis = torch.linspace(-radius, radius, resolution, dtype=torch.float32, device=code.device)
    for i in range(0, total, chunk_size):
        ijk = torch.arange(i, min(i + chunk_size, total), device=code.device)
        pos = torch.stack(
            (
                axis[ijk // (resolution * resolution)],
                axis[(ijk // resolution) % resolution],
                axis[ijk % resolution],
            ),
            dim=1,
        )
        density = model.renderer.query_triplane(model.decoder, pos, code[0])["density_act"]
        field[i : i + len(ijk)] = density.reshape(-1).detach().cpu().numpy()
    field = field.reshape((resolution,) * 3)
    if not np.isfinite(field).all() or not field.min() < threshold < field.max():
        raise ValueError(
            "No finite surface crosses the density threshold; inspect saved input and latent."
        )
    border = np.zeros(field.shape, dtype=bool)
    border[[0, -1], :, :] = True
    border[:, [0, -1], :] = True
    border[:, :, [0, -1]] = True
    report["above_threshold_boundary_samples"] = int(np.sum(field[border] >= threshold))
    # A measured crossing at the outermost sample requires one exterior voxel for a closed contour.
    pad = int(report["above_threshold_boundary_samples"] > 0)
    if pad:
        field = np.pad(field, 1, constant_values=0)
    positions, faces, _, _ = marching_cubes(
        field, level=threshold, method="lewiner", allow_degenerate=False, gradient_direction="ascent"
    )
    vertices = ((positions - pad) * spacing - radius).astype(np.float32)
    rgba = []
    for i in range(0, len(vertices), chunk_size):
        points = torch.from_numpy(vertices[i : i + chunk_size]).to(code.device)
        colors = model.renderer.query_triplane(model.decoder, points, code[0])["color"]
        rgba.append(colors.detach().cpu().numpy())
    report["exterior_padding_voxels"] = pad
    # process=False retains the extractor's topology and the exact vertex-to-color association.
    return trimesh.Trimesh(
        vertices=vertices, faces=faces, vertex_colors=np.concatenate(rgba), process=False
    )


def run(args):
    cache = args.cache.expanduser().resolve()
    source = cache / "runtime-source"
    if not (source / "tsr/system.py").is_file():
        raise ValueError("Run setup_triposr.py --cache with the same cache first.")
    os.environ.update(
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        HF_HUB_DISABLE_TELEMETRY="1",
        OPENBLAS_NUM_THREADS="1",
        OMP_NUM_THREADS=str(args.threads),
        MKL_NUM_THREADS=str(args.threads),
    )
    sys.path[:0] = [str(cache / "python"), str(source)]
    import numpy as np
    import torch
    from omegaconf import OmegaConf
    from tsr.system import TSR
    from tsr.utils import find_class

    checkpoint = cache / "weights/model.ckpt"
    for name, spec in WEIGHTS.items():
        if sha256(checkpoint.parent / name) != spec[-1]:
            raise ValueError(f"Untrusted or damaged cached {name}; rerun setup.")
    device = "cuda" if args.device == "auto" and torch.cuda.is_available() else args.device
    device = "cpu" if device == "auto" else device
    if device == "cuda" and not torch.cuda.is_available():
        raise ValueError("CUDA was requested but is unavailable in this PyTorch interpreter.")
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(0)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    info_path = args.out.with_suffix(".run.json")
    latent_path = args.out.with_suffix(".latent.npy")
    input_path = args.out.with_suffix(".input.png")
    if args.out.exists() or (not args.scene_code and (latent_path.exists() or input_path.exists())):
        raise ValueError(
            "Output already exists. Choose a new name, or recover the saved latent with --scene-code."
        )
    if not args.scene_code:
        lock_path = args.out.with_suffix(".forward.lock")
        try:
            with lock_path.open("x") as lock:
                lock.write(
                    "One local forward reserved for this output. Use the saved latent for additional meshes.\n"
                )
        except FileExistsError:
            raise ValueError(
                "A forward already reserved this output. Choose a new name or use --scene-code."
            )
    start = time.monotonic()
    report = {
        "model_commit": MODEL_REV,
        "source_commit": TSR_COMMIT,
        "extractor": "scikit-image 0.24.0 Lewiner (CPU)",
        "dino_config_commit": DINO_REV,
        "checkpoint_sha256": WEIGHTS["model.ckpt"][-1],
        "torch": torch.__version__,
        "device": device,
        "resolution": args.resolution,
        "threshold": args.threshold,
        "chunk_size": args.chunk_size,
        "forward_passes": 0,
        "stages": [],
    }

    def stage(name):
        report["stages"].append({"name": name, "elapsed_seconds": round(time.monotonic() - start, 3)})
        info_path.write_text(json.dumps(report, indent=2))
        print(name, flush=True)

    cfg = OmegaConf.load(checkpoint.parent / "config.yaml")
    OmegaConf.resolve(cfg)
    cfg.image_tokenizer.pretrained_model_name_or_path = str(checkpoint.parent / "dino_config.json")
    stage("loading checkpoint")
    # All parameters are supplied by the strict checkpoint. Avoid a duplicate 1.56 GiB
    # initialized CPU copy while installing those tensors into the model.
    with torch.device("meta"):
        if args.scene_code:
            model = torch.nn.Module()
            model.decoder = find_class(cfg.decoder_cls)(cfg.decoder)
            model.renderer = find_class(cfg.renderer_cls)(cfg.renderer)
        else:
            model = TSR(cfg)
    state = torch.load(checkpoint, map_location="cpu", weights_only=True, mmap=True)
    if not isinstance(state, dict) or not all(isinstance(v, torch.Tensor) for v in state.values()):
        raise TypeError("Expected the official tensor-only checkpoint.")
    report["checkpoint_tensors"] = len(state)
    if args.scene_code:
        state = {k: v for k, v in state.items() if k.startswith(("decoder.", "renderer."))}
    model.load_state_dict(state, strict=True, assign=True)
    report["loaded_tensors"] = len(state)
    del state
    if not args.scene_code:
        # The upstream tokenizer's ImageNet normalization buffers are nonpersistent.
        for key, values in [("image_mean", [0.485, 0.456, 0.406]), ("image_std", [0.229, 0.224, 0.225])]:
            setattr(model.image_tokenizer, key, torch.tensor(values).reshape(1, 1, 3, 1, 1))
    if any(v.is_meta for v in model.buffers()) or any(v.is_meta for v in model.parameters()):
        raise RuntimeError("Unexpected unmaterialized model weights or buffers.")
    model.eval().to(device)
    model.renderer.set_chunk_size(args.chunk_size)
    with torch.inference_mode():
        if args.scene_code:
            if args.mask or args.prepared:
                raise ValueError("--prepared and --mask apply to image input only.")
            array = np.load(args.scene_code, allow_pickle=False)
            if (
                array.dtype != np.float32
                or array.shape != (1, 3, 40, 64, 64)
                or not np.isfinite(array).all()
            ):
                raise ValueError("Expected a finite TripoSR float32 latent shaped (1,3,40,64,64).")
            code = torch.from_numpy(array).to(device)
            report["latent_sha256"] = sha256(args.scene_code)
            stage("latent recovered")
        else:
            image, framing = model_input(args.image, args.mask, args.prepared)
            image.save(input_path)
            report.update(
                framing=framing, source_sha256=sha256(args.image), input_sha256=sha256(input_path)
            )
            if args.mask:
                report["mask_sha256"] = sha256(args.mask)
            stage("running image encoder")
            code = model([image], device=device)
            atomic_array(
                latent_path, lambda f: np.save(f, code.detach().cpu().numpy(), allow_pickle=False)
            )
            report["latent_sha256"] = sha256(latent_path)
            report["forward_passes"] = 1
            stage("latent saved")
        # Extraction uses the neural decoder & renderer only; release the transformer.
        if not args.scene_code:
            for key in ("image_tokenizer", "tokenizer", "backbone", "post_processor"):
                delattr(model, key)
        gc.collect()
        if device == "cuda":
            torch.cuda.empty_cache()
        stage("extracting colored surface")
        mesh = extract_surface(model, code, args.resolution, args.threshold, args.chunk_size, report)
    vertices, faces, colors, origin = grounded_arrays(mesh)
    atomic_array(
        args.out, lambda f: np.savez_compressed(f, vertices=vertices, faces=faces, colors=colors)
    )
    edges = np.sort(faces[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    signed_volume = float(
        np.einsum(
            "ij,ij->",
            vertices[faces[:, 0]].astype(np.float64),
            np.cross(vertices[faces[:, 1]].astype(np.float64), vertices[faces[:, 2]].astype(np.float64)),
        )
        / 6
    )
    triangles = vertices[faces].astype(np.float64)
    cross = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    report.update(
        vertices=len(vertices),
        triangles=len(faces),
        boundary_edges=int(np.count_nonzero(counts == 1)),
        zero_area_faces=int(np.count_nonzero(~np.any(cross, axis=1))),
        signed_volume=signed_volume,
        nonmanifold_edges=int(np.count_nonzero(counts > 2)),
        file_sha256=sha256(args.out),
        native_to_y_up="(y,z,x) minus origin; original triangle winding",
        origin=origin.tolist(),
        bounds=[vertices.min(0).tolist(), vertices.max(0).tolist()],
        colors="upstream display RGB, uint8 / 255",
        units="model units",
    )
    stage("complete")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cache", type=Path, required=True)
    inputs = p.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--image", type=Path)
    inputs.add_argument(
        "--scene-code", type=Path, help="Reuse a local saved latent without another forward pass."
    )
    p.add_argument(
        "--out",
        type=Path,
        required=True,
        help="Output raw .npz; a forward also saves .input.png and .latent.npy.",
    )
    p.add_argument(
        "--prepared", action="store_true", help="Pass square reviewed RGB pixels directly to TripoSR."
    )
    p.add_argument("--mask", type=Path, help="Optional matching grayscale matte, white is foreground.")
    p.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
    p.add_argument("--resolution", type=int, default=128)
    p.add_argument("--threshold", type=float, default=25.0)
    p.add_argument("--chunk-size", type=int, default=8192)
    p.add_argument("--threads", type=int, default=4)
    a = p.parse_args()
    if (
        a.out.suffix.lower() != ".npz"
        or not 32 <= a.resolution <= 256
        or not 0 < a.threshold < 10000
        or a.threads < 1
        or a.chunk_size < 1
    ):
        p.error(
            "Use a .npz output, resolution 32..256, positive finite threshold, chunk size and thread count."
        )
    try:
        run(a)
    except (ValueError, FileNotFoundError) as exc:
        p.exit(1, f"{exc}\n")

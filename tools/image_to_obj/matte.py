#!/usr/bin/env python3
"""Create a foreground RGBA PNG locally, preserving the source RGB and useful alpha."""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import sysconfig
import tempfile
import time
import urllib.error
import urllib.request


MODEL_URL = "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx"
MODEL_SHA256 = "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8"
MODEL_BYTES = 4_574_861
PACKAGES = (
    "onnxruntime==1.20.1", "numpy==1.26.4", "Pillow==10.4.0",
    "coloredlogs==15.0.1", "flatbuffers==24.3.25", "packaging==24.2",
    "protobuf==5.29.5", "sympy==1.13.3", "humanfriendly==10.0", "mpmath==1.3.0",
)


def runtime_packages(cache):
    root = cache / "matte-python"
    digest = hashlib.sha256("\n".join(PACKAGES).encode()).hexdigest()[:12]
    target = root / f"{sys.implementation.cache_tag}-{sysconfig.get_platform()}-{digest}"
    if not (target / ".complete").is_file():
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as work:
            stage = Path(work) / "packages"
            subprocess.run([
                sys.executable, "-m", "pip", "--disable-pip-version-check", "install",
                "--only-binary=:all:", "--no-deps", "--target", str(stage), *PACKAGES,
            ], check=True)
            (stage / ".complete").touch()
            try:
                stage.rename(target)
            except OSError:
                if not (target / ".complete").is_file():
                    raise
    return target


def valid_model(path):
    if not path.is_file() or path.stat().st_size != MODEL_BYTES:
        return False
    checksum = hashlib.sha256()
    with path.open("rb") as data:
        for block in iter(lambda: data.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest() == MODEL_SHA256


def model_path(cache):
    directory = cache / "weights"
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "u2netp.onnx"
    if valid_model(path):
        return path
    for attempt in range(3):
        try:
            with tempfile.TemporaryDirectory(dir=directory) as staging:
                partial = Path(staging) / path.name
                with urllib.request.urlopen(MODEL_URL, timeout=60) as remote, partial.open("wb") as out:
                    shutil.copyfileobj(remote, out)
                if not valid_model(partial):
                    raise ValueError("Downloaded U2NETP weights failed the pinned SHA-256 check.")
                os.replace(partial, path)
                return path
        except (OSError, ValueError, urllib.error.URLError) as exc:
            if attempt == 2:
                raise RuntimeError(f"Could not obtain verified U2NETP weights from {MODEL_URL}: {exc}") from exc
            time.sleep(2 ** attempt)


def predict_alpha(image, path):
    # Input/output convention from rembg/sessions/{base,u2netp}.py.
    import numpy as np
    import onnxruntime as ort
    from PIL import Image

    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    # This process handles a single image. Retaining an arena for future frames
    # increases peak memory when it shares a machine with reconstruction.
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    net = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
    rgb = image.convert("RGB").resize((320, 320), Image.Resampling.LANCZOS)
    values = np.array(rgb, dtype=np.float32)
    values /= max(float(values.max()), 1e-6)
    values -= np.array([.485, .456, .406], dtype=np.float32)
    values /= np.array([.229, .224, .225], dtype=np.float32)
    tensor = np.ascontiguousarray(values.transpose(2, 0, 1)[None, ...])
    prediction = net.run([net.get_outputs()[0].name], {net.get_inputs()[0].name: tensor})[0][0, 0]
    low, high = float(prediction.min()), float(prediction.max())
    if not np.isfinite([low, high]).all() or high - low <= 1e-6:
        raise ValueError("U2NETP could not distinguish a foreground subject. Supply a tighter crop or an RGBA cutout.")
    alpha = ((prediction - low) * (255 / (high - low))).clip(0, 255).astype(np.uint8)
    return Image.fromarray(alpha).resize(image.size, Image.Resampling.LANCZOS)


def convert(source, output, cache):
    if source.resolve() == output.resolve():
        raise ValueError("Choose an output PNG path distinct from the source image.")
    if output.suffix.lower() != ".png":
        raise ValueError("Choose a .png output to preserve the alpha channel.")
    # Reuse Pillow from the reconstruction environment when available. Transparent
    # cutouts take this path without installing ONNX or fetching any model.
    if (cache / "python" / "PIL").is_dir():
        sys.path.insert(0, str(cache / "python"))
    try:
        from PIL import Image, ImageOps
    except ImportError:
        sys.path.insert(0, str(runtime_packages(cache)))
        from PIL import Image, ImageOps

    with Image.open(source) as original:
        image = ImageOps.exif_transpose(original).convert("RGBA")
        profile = original.info.get("icc_profile")
    minimum, maximum = image.getchannel("A").getextrema()
    if maximum == 0:
        raise ValueError("The source is fully transparent.")
    inferred = minimum == 255
    if inferred:
        sys.path.insert(0, str(runtime_packages(cache)))
        image.putalpha(predict_alpha(image, model_path(cache)))
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        partial = Path(work) / "result.png"
        image.save(partial, format="PNG", icc_profile=profile)
        os.replace(partial, output)
    return inferred


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()
    try:
        inferred = convert(args.source, args.output, args.cache.expanduser().resolve())
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Background removal failed: {exc}\n")
    print(f"{'Predicted foreground' if inferred else 'Preserved source alpha'}: {args.output}")


if __name__ == "__main__":
    main()

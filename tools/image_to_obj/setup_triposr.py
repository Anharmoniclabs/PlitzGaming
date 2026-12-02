#!/usr/bin/env python3
"""Fetch public TripoSR data and install its inference dependencies into a private cache."""
import argparse
import hashlib
from importlib.metadata import PackageNotFoundError, version
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request

TSR_COMMIT = "107cefdc244c39106fa830359024f6a2f1c78871"
MODEL_REV = "5b521936b01fbe1890f6f9baed0254ab6351c04a"
DINO_REV = "f205d5d8e640a89a2b8ef0369670dfc37cc07fc2"
WEIGHTS = {
    "model.ckpt": (
        "stabilityai/TripoSR",
        MODEL_REV,
        "model.ckpt",
        "429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee",
    ),
    "config.yaml": (
        "stabilityai/TripoSR",
        MODEL_REV,
        "config.yaml",
        "74ca708ce086bf68e97709ea6b3d91f14717921c04691e84043f0eb8fcc68e62",
    ),
    "dino_config.json": (
        "facebook/dino-vitb16",
        DINO_REV,
        "config.json",
        "b87c0270b97db085fd82cf114a761fd0f62ae7914fbd407c752a2260646b689c",
    ),
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checkout(directory, repository, commit):
    if not (directory / ".git").exists():
        subprocess.run(["git", "init", "--quiet", str(directory)], check=True)
    head = subprocess.run(
        ["git", "-C", str(directory), "rev-parse", "--verify", "HEAD"], text=True, capture_output=True
    )
    if head.stdout.strip() != commit:
        subprocess.run(
            ["git", "-C", str(directory), "fetch", "--quiet", "--depth", "1", repository, commit],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(directory), "checkout", "--quiet", "--detach", commit], check=True
        )
    subprocess.run(["git", "-C", str(directory), "diff", "--quiet", commit, "--"], check=True)


def fetch(path, spec):
    repo, rev, remote_name, expected = spec
    if path.exists() and sha256(path) == expected:
        return
    url = f"https://huggingface.co/{repo}/resolve/{rev}/{remote_name}"
    print(f"Fetching {repo}/{remote_name} at {rev[:12]}", flush=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as target:
        partial = Path(target.name)
        try:
            with urllib.request.urlopen(url, timeout=120) as source:
                shutil.copyfileobj(source, target, 4 * 1024 * 1024)
            target.flush()
            if sha256(partial) != expected:
                raise RuntimeError(f"SHA-256 mismatch for {path.name}")
            os.replace(partial, path)
        finally:
            partial.unlink(missing_ok=True)


def replace_once(path, before, after):
    content = path.read_text()
    if content.count(before) != 1:
        raise RuntimeError(f"Pinned source context changed in {path.name}")
    path.write_text(content.replace(before, after, 1))


def prepare_source(source, destination):
    # Copy only tracked Python files from the exact commit. Leave original checkout untouched.
    files = subprocess.check_output(
        ["git", "-C", str(source), "ls-tree", "-r", "--name-only", TSR_COMMIT, "tsr"], text=True
    ).splitlines()
    for filename in files:
        if filename.endswith(".py"):
            path = destination / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(
                subprocess.check_output(["git", "-C", str(source), "show", TSR_COMMIT + ":" + filename])
            )
    utils = destination / "tsr/utils.py"
    replace_once(utils, "\nimport rembg\n", "\n")
    replace_once(
        utils, "        image = rembg.remove(", "        import rembg\n        image = rembg.remove("
    )
    image = destination / "tsr/models/tokenizers/image.py"
    replace_once(
        image,
        """hf_hub_download(
                    repo_id=self.cfg.pretrained_model_name_or_path,
                    filename="config.json",
                )""",
        "self.cfg.pretrained_model_name_or_path, local_files_only=True",
    )
    # Keep GPU encoder/decoder unchanged. The CLI extracts the sampled density field
    # with a separately identified CPU Lewiner backend and does not import the native extension.
    system = destination / "tsr/system.py"
    replace_once(system, "from .models.isosurface import MarchingCubeHelper\n", "")
    replace_once(
        system,
        "        self.isosurface_helper = MarchingCubeHelper(resolution)",
        "        from .models.isosurface import MarchingCubeHelper\n"
        "        self.isosurface_helper = MarchingCubeHelper(resolution)",
    )
    shutil.copyfile(source / "LICENSE", destination / "TRIPOSR-LICENSE")


def setup(cache):
    if sys.version_info[:2] not in {(3, 11), (3, 12)}:
        raise SystemExit("Select Python 3.11 or 3.12 for these pinned wheels.")
    try:
        torch_version = version("torch")
    except PackageNotFoundError:
        raise SystemExit("Install PyTorch >=2.6 for your CPU/CUDA platform in this interpreter first.")
    if tuple(int(x) for x in torch_version.split(".")[:2]) < (2, 6):
        raise SystemExit("This tool requires PyTorch >=2.6.")
    cache.mkdir(parents=True, exist_ok=True)
    source = cache / "TripoSR"
    checkout(source, "https://github.com/VAST-AI-Research/TripoSR.git", TSR_COMMIT)
    prepare_source(source, cache / "runtime-source")
    weights = cache / "weights"
    weights.mkdir(exist_ok=True)
    for name, spec in WEIGHTS.items():
        fetch(weights / name, spec)
    packages = cache / "python"
    requirements = Path(__file__).with_name("requirements-triposr.txt")
    stamp = {
        "python": sys.version.split()[0],
        "torch": torch_version,
        "extractor": "scikit-image 0.24.0 Lewiner",
        "source": TSR_COMMIT,
        "requirements": sha256(requirements),
    }
    manifest = cache / "setup.json"
    if (
        manifest.exists()
        and json.loads(manifest.read_text()) == stamp
        and (packages / "skimage").is_dir()
    ):
        print(f"Verified local cache: {cache}")
        return
    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(packages), env.get("PYTHONPATH")]))
    env["PATH"] = str(packages / "bin") + os.pathsep + env["PATH"]
    cmd = [
        sys.executable,
        "-m",
        "pip",
        "--disable-pip-version-check",
        "install",
        "--upgrade",
        "--no-cache-dir",
        "--target",
        str(packages),
    ]
    work = cache / "pip-work"
    work.mkdir(exist_ok=True)
    install_env = {**os.environ, "TMPDIR": str(work)}
    subprocess.run(cmd + ["-r", str(requirements)], check=True, env=install_env)
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import torch,transformers,omegaconf,trimesh;" "from skimage.measure import marching_cubes",
        ],
        check=True,
        env=env,
    )
    manifest.write_text(json.dumps(stamp, indent=2))
    print(f"Data and inference dependencies ready: {cache}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    setup(parser.parse_args().cache.expanduser().resolve())

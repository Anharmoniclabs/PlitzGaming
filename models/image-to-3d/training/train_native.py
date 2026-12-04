"""Train Plitz Studio's two pixel MLPs on object-level RGB, silhouette and camera depth."""
import argparse
from collections import deque
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


FORMAT = 1
SPLITS = ("train", "validation", "test")


def file_hash(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def manifest_rows(path):
    rows, seen, groups, rendered_splits, mesh_splits = [], set(), {}, {}, {}
    fingerprint = hashlib.sha256()
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        for key in ("object_id", "group_id", "source", "repo", "revision", "license", "npz", "split"):
            if not isinstance(row.get(key), str) or not row[key].strip():
                raise ValueError(f"Manifest row lacks a nonempty {key}: {row.get('object_id')}")
        obj, group, split = row["object_id"], row["group_id"], row["split"]
        if obj in seen or split not in SPLITS or groups.setdefault(group, split) != split:
            raise ValueError(f"Duplicate object, invalid split, or group leakage at {obj}")
        seen.add(obj)
        npz = (path.parent / row["npz"]).resolve()
        checksum = file_hash(npz)
        if row.get("views_sha256") and row["views_sha256"] != checksum:
            raise ValueError(f"Prepared view checksum mismatch for {obj}")
        if rendered_splits.setdefault(checksum, split) != split:
            raise ValueError(f"Identical rendered data occurs in multiple splits at {obj}")
        mesh_hash = row.get("mesh_sha256")
        if mesh_hash and mesh_splits.setdefault(mesh_hash, split) != split:
            raise ValueError(f"Identical source geometry occurs in multiple splits at {obj}")
        rows.append(({**row, "npz": str(npz)}, checksum))
    rows.sort(key=lambda pair: pair[0]["object_id"])
    for row, checksum in rows:
        provenance = {key: value for key, value in row.items() if key != "npz"}
        fingerprint.update(json.dumps([provenance, checksum], sort_keys=True).encode() + b"\n")
    if set(groups.values()) != set(SPLITS):
        raise ValueError("Training needs prepared objects in train, validation and test with disjoint groups.")
    return [row for row, _ in rows], fingerprint.hexdigest()


def load_views(row):
    with np.load(row["npz"], allow_pickle=False) as data:
        rgb, mask, depth = (data[key] for key in ("rgb", "mask", "depth"))
    if (rgb.dtype != np.uint8 or rgb.ndim != 4 or rgb.shape[-1] != 3 or
            min(rgb.shape[:3]) < 1 or mask.dtype != np.uint8 or depth.dtype != np.float32 or
            mask.shape != rgb.shape[:-1] or depth.shape != mask.shape or
            not np.all((mask == 0) | (mask == 255)) or
            not np.isfinite(depth).all() or depth.min() < 0 or depth.max() > 1):
        raise ValueError(f"Invalid rendered arrays for {row['object_id']}")
    active = mask != 0
    usable = active.any(axis=(1, 2)) & (~active).any(axis=(1, 2))
    if not usable.any():
        raise ValueError(f"No rendered view contains both foreground and background for {row['object_id']}")
    # A planar mesh can be edge-on and invisible in one of its profile views.
    return ((rgb[i], active[i], depth[i]) for i in np.flatnonzero(usable))


def silhouette_depth(mask):
    """Studio's two directional chamfer sweeps, including its one-pixel-wide case."""
    h, w = mask.shape
    interior = np.zeros_like(mask)
    interior[1:-1, 1:-1] = (mask[1:-1, 1:-1] & mask[:-2, 1:-1] &
                              mask[2:, 1:-1] & mask[1:-1, :-2] & mask[1:-1, 2:])
    d = np.where(mask & ~interior, 1.0, np.inf).astype(np.float32)
    x = np.arange(w, dtype=np.float32)
    for grid in (d, d[::-1, ::-1]):
        for y, row in enumerate(grid):
            if y:
                prev = grid[y - 1]
                np.minimum(row, prev + 1, out=row)
                np.minimum(row[1:], prev[:-1] + math.sqrt(2), out=row[1:])
                np.minimum(row[:-1], prev[1:] + math.sqrt(2), out=row[:-1])
            # A horizontal sweep propagates min(seed[i] + x - i) from every i <= x.
            # Exterior pixels cannot shorten distances because every boundary is a seed.
            row[:] = np.minimum.accumulate(row - x) + x
    d[~mask] = 0
    maximum = d.max()
    if maximum <= 1:
        return mask.astype(np.float32)
    n = np.clip((d - 1) / (maximum - 1), 0, 1)
    return n * n * (3 - 2 * n)


def foreground_features(rgb):
    h, w, _ = rgb.shape
    border = np.concatenate((rgb[0], rgb[-1], rgb[1:-1, 0], rgb[1:-1, -1]))
    edge = border.mean(axis=0) / 255
    pixels = rgb.astype(np.float64) / 255
    features = np.empty((h, w, 11), dtype=np.float32)
    features[..., :3] = pixels
    features[..., 3:6] = edge
    features[..., 6:9] = np.abs(pixels - edge)
    features[..., 9] = np.linspace(0, 1, w) if w > 1 else 0.5
    features[..., 10] = np.linspace(0, 1, h)[:, None] if h > 1 else 0.5
    return features


def depth_features(rgb, mask, features):
    result = np.empty((*mask.shape, 15), dtype=np.float32)
    result[..., :11] = features
    result[..., 11:14] = (rgb.astype(np.float64) - rgb[mask].mean(axis=0)) / 255
    result[..., 14] = silhouette_depth(mask)
    return result


def studio_mask(probabilities, threshold):
    """Opaque RGB input: Studio's cutout alpha, then its diagonal repair for mesh depth."""
    alpha = np.floor(np.clip((probabilities.astype(np.float64) - threshold + .08) / .16, 0, 1) * 255 + .5)
    active = alpha >= 128
    h, w = active.shape
    if min(h, w) == 1:
        return active
    tl, tr, bl, br = active[:-1, :-1], active[:-1, 1:], active[1:, :-1], active[1:, 1:]
    diagonal = ((tl & br & ~tr & ~bl) | (tr & bl & ~tl & ~br))
    if not diagonal.any():
        return active
    # Mirror the browser's scan order and requeue neighboring blocks after a repair.
    queue = deque(range((h - 1) * (w - 1)))
    queued = np.ones((h - 1, w - 1), dtype=bool)
    while queue:
        y, x = divmod(queue.popleft(), w - 1)
        queued[y, x] = False
        a, b = (y, x), (y, x + 1)
        c, d = (y + 1, x), (y + 1, x + 1)
        if active[a] and active[d] and not active[b] and not active[c]:
            fill = b if alpha[b] >= alpha[c] else c
        elif active[b] and active[c] and not active[a] and not active[d]:
            fill = a if alpha[a] >= alpha[d] else d
        else:
            continue
        active[fill] = True
        for yy in range(max(0, fill[0] - 1), min(fill[0] + 1, h - 1)):
            for xx in range(max(0, fill[1] - 1), min(fill[1] + 1, w - 1)):
                if not queued[yy, xx]:
                    queue.append(yy * (w - 1) + xx)
                    queued[yy, xx] = True
    return active


class PixelMLP(nn.Module):
    def __init__(self, spec, inputs):
        super().__init__()
        if spec["inputSize"] != inputs or spec["hiddenSize"] != 12:
            raise ValueError(f"Expected the Plitz {inputs} → 12 → 1 network.")
        self.hidden = nn.Linear(inputs, 12)
        self.output = nn.Linear(12, 1)
        with torch.no_grad():
            for param, field in ((self.hidden.weight, "weightsInputHidden"), (self.hidden.bias, "biasHidden"),
                                 (self.output.weight, "weightsHiddenOutput"), (self.output.bias, "biasOutput")):
                values = torch.tensor(spec[field], dtype=torch.float32).reshape_as(param)
                if not torch.isfinite(values).all():
                    raise ValueError(f"Invalid {field}")
                param.copy_(values)

    def forward(self, x):
        return self.output(self.hidden(x).relu()).squeeze(-1)

    def export(self):
        def numbers(value):
            return value.detach().flatten().cpu().tolist()
        return dict(inputSize=self.hidden.in_features, hiddenSize=self.hidden.out_features,
                    weightsInputHidden=numbers(self.hidden.weight), biasHidden=numbers(self.hidden.bias),
                    weightsHiddenOutput=numbers(self.output.weight), biasOutput=self.output.bias.item())


class Runtime:
    def __init__(self):
        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        if self.device.type == "cuda":
            free_gib = torch.cuda.mem_get_info()[0] / (1024 ** 3)
            self.microbatch = 512
            for minimum, pixels in ((8, 2048), (16, 4096), (30, 8192)):
                if free_gib >= minimum:
                    self.microbatch = pixels
            self.hardware = torch.cuda.get_device_name()
        else:
            self.microbatch, self.hardware = 8192, "CPU"
            torch.set_num_threads(min(torch.get_num_threads(), 4))
        # Studio executes the MLP in FP32/JS doubles. These small matrices fit on
        # every Colab GPU; FP32 avoids T4 FP16 underflow and preserves export parity.
        torch.set_float32_matmul_precision("highest")

    def retry(self, operation):
        while True:
            try:
                return operation(self.microbatch)
            except torch.cuda.OutOfMemoryError:
                if self.device.type != "cuda" or self.microbatch == 1:
                    raise
            self.microbatch = max(1, self.microbatch // 2)
            torch.cuda.empty_cache()
            print(f"CUDA memory pressure; retrying with {self.microbatch} pixels per microbatch", flush=True)

    @torch.no_grad()
    def infer(self, model, features):
        flat = features.reshape(-1, features.shape[-1])
        def run(batch):
            out = np.empty(len(flat), np.float32)
            for i in range(0, len(flat), batch):
                x = torch.from_numpy(flat[i:i+batch]).to(self.device)
                out[i:i+batch] = model(x).sigmoid().cpu().numpy()
            return out.reshape(features.shape[:-1])
        return self.retry(run)


def evaluate(models, rows, runtime, threshold):
    tp = tn = fp = fn = views = misses = 0
    error = np.zeros(3, dtype=np.float64)
    for row in rows:
        for rgb, truth, target in load_views(row):
            views += 1
            features = foreground_features(rgb)
            p = runtime.infer(models["foreground"], features)
            pred = p >= threshold
            tp += int(np.count_nonzero(pred & truth))
            tn += int(np.count_nonzero(~pred & ~truth))
            fp += int(np.count_nonzero(pred & ~truth))
            fn += int(np.count_nonzero(~pred & truth))
            active = studio_mask(p, threshold)
            shape, raw = np.zeros(truth.shape, np.float32), np.zeros(truth.shape, np.float32)
            if active.any():
                dx = depth_features(rgb, active, features)
                shape = dx[..., -1]
                raw[active] = runtime.infer(models["depth"], dx[active])
            else:
                misses += 1
            for i, prediction in enumerate((raw, .85 * shape + .15 * raw, shape)):
                residual = prediction[truth].astype(np.float64) - target[truth]
                error[i] += np.dot(residual, residual)
    fg = tp + fn
    return {"objects": len(rows), "groups": len({r["group_id"] for r in rows}), "views": views,
            "emptyPredictedViews": misses, "foregroundPixels": fg,
            "balancedPixelAccuracy": .5 * (tp / fg + tn / (tn + fp)),
            "foregroundIoU": tp / (tp + fp + fn),
            "depthRMSE": dict(zip(("rawLearned", "studio85Shape15Learned", "shapeOnly"),
                                  np.sqrt(error / fg).tolist()))}


def sample_rng(seed, *labels):
    key = json.dumps([seed, *labels]).encode()
    return np.random.default_rng(int.from_bytes(hashlib.sha256(key).digest()[:16], "big"))


def train_view(models, optimizer, runtime, rgb, mask, depth, pixels, rng):
    f = foreground_features(rgb)
    dx = depth_features(rgb, mask, f)
    # Uniform samples within each class preserve foreground supervision for small meshes.
    pos = np.flatnonzero(mask)
    neg = np.flatnonzero(~mask)
    pos = rng.choice(pos, min(len(pos), pixels // 2), replace=False)
    neg = rng.choice(neg, min(len(neg), pixels // 2), replace=False)
    indices = np.concatenate((pos, neg))
    x = torch.from_numpy(dx.reshape(-1, 15)[indices])
    tags = torch.from_numpy(mask.ravel()[indices].astype(np.float32))
    targets = torch.from_numpy(depth.ravel()[indices])
    def backward(batch):
        optimizer.zero_grad(set_to_none=True)
        for i in range(0, len(x), batch):
            part = x[i:i+batch].to(runtime.device)
            y = tags[i:i+batch].to(runtime.device)
            z = targets[i:i+batch].to(runtime.device)
            fg_loss = F.binary_cross_entropy_with_logits(models["foreground"](part[:, :11]), y, reduction="sum")
            depth_loss = ((models["depth"](part).sigmoid() - z).square() * y).sum()
            (fg_loss / len(x) + depth_loss / len(pos)).backward()
    runtime.retry(backward)
    optimizer.step()


def atomic_file(path, writer):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            writer(handle)
            handle.flush()
            os.fsync(handle.fileno())
            handle.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def write_json(path, value):
    payload = (json.dumps(value, indent=2, allow_nan=False) + "\n").encode()
    atomic_file(path, lambda handle: handle.write(payload))


def train(args):
    if args.epochs < 1 or args.pixels_per_view < 2 or not math.isfinite(args.learning_rate) or args.learning_rate <= 0:
        raise ValueError("Use positive epochs and learning rate, and at least two pixels per view.")
    run = args.run_dir.resolve()
    run.mkdir(parents=True, exist_ok=True)
    output = run / "background-segmenter.json"
    if output == args.weights.resolve():
        raise ValueError("Use a run directory separate from the input Studio weights.")
    rows, manifest_hash = manifest_rows(args.manifest)
    splits = {s: [r for r in rows if r["split"] == s] for s in SPLITS}
    split_ids = {s: [[r["object_id"], r["group_id"]] for r in subset] for s, subset in splits.items()}
    config = {"format": FORMAT, "manifestSHA256": manifest_hash, "weightsSHA256": file_hash(args.weights),
              "seed": args.seed, "pixelsPerView": args.pixels_per_view, "learningRate": args.learning_rate,
              "initialization": "scratch" if args.from_scratch else "shipped"}
    checkpoint = run / "checkpoint.pt"
    torch.manual_seed(args.seed)
    runtime = Runtime()
    print(f"Training on {runtime.hardware} using float32, microbatch {runtime.microbatch}", flush=True)
    spec = json.loads(args.weights.read_text())
    threshold = spec.get("defaultThreshold", .5)
    if spec.get("version") != 1 or not .1 <= threshold <= .9:
        raise ValueError("Invalid Studio weights version or threshold.")
    models = nn.ModuleDict({"foreground": PixelMLP(spec, 11), "depth": PixelMLP(spec["depth"], 15)}).to(runtime.device)
    def holdouts():
        return {s: evaluate(models, splits[s], runtime, threshold) for s in ("validation", "test")}

    epoch, next_object = 0, 0
    scored = None
    if checkpoint.exists():
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        if state["config"] != config or state["splitIDs"] != split_ids:
            raise ValueError("Checkpoint provenance or settings changed. Use a new run directory for these inputs.")
        epoch, next_object = state["epoch"], state["nextObject"]
        if args.epochs < epoch or (args.epochs == epoch and next_object):
            raise ValueError("Requested epoch count precedes the saved training position.")
        models.load_state_dict(state["model"])
        before = state["before"]
        scratch_scores = state["scratchScores"]
        scored = state.get("scored")
    else:
        before = holdouts()
        scratch_scores = None
        if args.from_scratch:
            # Seed initialization on CPU so the same starting model can be used across devices.
            models.cpu()
            for head in models.values():
                head.hidden.reset_parameters()
                head.output.reset_parameters()
            models.to(runtime.device)
            scratch_scores = holdouts()
    optimizer = torch.optim.Adam(models.parameters(), lr=args.learning_rate)
    if checkpoint.exists():
        optimizer.load_state_dict(state["optimizer"])

    def save():
        state = dict(config=config, splitIDs=split_ids, epoch=epoch, nextObject=next_object,
                     model=models.state_dict(), optimizer=optimizer.state_dict(), before=before, scratchScores=scratch_scores, scored=scored)
        atomic_file(checkpoint, lambda handle: torch.save(state, handle))

    while epoch < args.epochs:
        scored = None
        order = sample_rng(args.seed, "order", epoch).permutation(len(splits["train"]))
        for index in range(next_object, len(order)):
            row = splits["train"][order[index]]
            for view, (rgb, mask, depth) in enumerate(load_views(row)):
                rng = sample_rng(args.seed, epoch, row["object_id"], view)
                train_view(models, optimizer, runtime, rgb, mask, depth, args.pixels_per_view, rng)
            next_object = index + 1
            if next_object % 16 == 0 and next_object < len(order):
                save()
        epoch, next_object = epoch + 1, 0
        save()
        print(f"Completed epoch {epoch}/{args.epochs}", flush=True)

    if scored is None:
        scored = {"after": holdouts(), "hardware": runtime.hardware, "microbatch": runtime.microbatch}
        save()
    after = scored["after"]
    metrics = {"before": before, "after": after, "epochs": epoch, "config": config,
               "hardware": scored["hardware"], "precision": "float32", "microbatch": scored["microbatch"],
               "depthEvaluation": "Per-view normalized geometric camera depth at every true foreground pixel. "
                                 "Studio's opaque RGB predicted cutout and repaired silhouette drive all three "
                                 "estimates. Missed foreground has predicted depth zero."}
    if scratch_scores is not None:
        metrics["scratchInitialization"] = scratch_scores
    training = {"method": "Adam on rendered geometry", "initialization": config["initialization"], "seed": args.seed, "epochs": epoch,
                "manifestSHA256": manifest_hash, "initialWeightsSHA256": config["weightsSHA256"]}
    for split in ("validation", "test"):
        training[split] = {k: after[split][k] for k in ("balancedPixelAccuracy", "foregroundIoU")}
        training["depth" + split.title()] = {
            "rootMeanSquaredError": after[split]["depthRMSE"]["studio85Shape15Learned"], **after[split]["depthRMSE"]}
    candidate = {"version": 1, **models["foreground"].export(), "defaultThreshold": threshold,
                 "training": training, "depth": models["depth"].export()}
    write_json(run / "metrics.json", metrics)
    write_json(output, candidate)
    print(json.dumps({"candidate": str(output), "metrics": str(run / "metrics.json"), "after": after}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True, help="Prepared object-level JSONL manifest")
    parser.add_argument("--weights", type=Path, required=True, help="Studio's native version-1 background-segmenter.json")
    parser.add_argument("--run-dir", type=Path, required=True, help="Candidate weights, metrics and resumable checkpoint")
    parser.add_argument("--epochs", type=int, default=3, help="Total epochs including resumed work")
    parser.add_argument("--from-scratch", action="store_true", help="Initialize both heads from seed; before metrics still score the shipped model")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--pixels-per-view", type=int, default=8192, help="Maximum class-stratified pixels for one update")
    parser.add_argument("--learning-rate", type=float, default=.001)
    train(parser.parse_args())


if __name__ == "__main__":
    main()

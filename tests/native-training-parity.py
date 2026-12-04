"""Compare native training math to Studio JS. Pass a candidate JSON to check an export."""
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "models/image-to-3d/training"))
import train_native as trainer


JS_REFERENCE = """
import fs from 'node:fs';
import {averageForegroundColor, edgeColor, predictDepth, predictForeground,
        silhouetteDepth, writeDepthFeatures} from './site/models/image-to-3d/background-segmenter.js';
import {createMeshSilhouette} from './site/models/image-to-3d/image-to-3d-orchestrator.js';
const {pixels, mask, scores, width, height, weights} = JSON.parse(fs.readFileSync(0, 'utf8'));
const rgba = Uint8Array.from(pixels);
const active = Uint8Array.from(mask);
const edge = edgeColor(rgba, width, height);
const color = averageForegroundColor(rgba, active);
const shape = silhouetteDepth(active, width, height);
const features = Array.from(shape, (value, i) => Array.from(writeDepthFeatures(
    rgba, width, height, i % width, Math.floor(i / width), edge, color, value, new Float32Array(15))));
const alpha = Uint8Array.from(scores, p => Math.round(255 * Math.max(0, Math.min(1, (p - .5 + .08) / .16))));
console.log(JSON.stringify({
    features, mask: [...createMeshSilhouette(alpha, width, height)],
    foreground: [...predictForeground(rgba, width, height, weights)],
    depth: [...predictDepth(rgba, width, height, weights, active)],
}));
"""


def check(weights):
    runtime = trainer.Runtime()
    foreground = trainer.PixelMLP(weights, 11).to(runtime.device)
    depth = trainer.PixelMLP(weights["depth"], 15).to(runtime.device)
    examples = ROOT / "models/image-to-3d/examples"
    rgb = np.array(Image.open(examples / "01-input.png").convert("RGB").resize((64, 64)))
    active = np.array(Image.open(examples / "01-ground-truth-mask.png").convert("L").resize((64, 64))) >= 128
    rng = np.random.default_rng(123)
    # Include a one-pixel-wide input and randomized diagonal islands to catch mask-repair drift.
    for pixels, mask in ((rgb, active), (rgb[:, :1], np.ones((64, 1), dtype=bool)),
                         (rgb, rng.random(active.shape) > .5)):
        h, w = mask.shape
        rgba = np.concatenate([pixels, np.full((h, w, 1), 255, np.uint8)], axis=-1)
        scores = rng.uniform(.4, .6, mask.shape).astype(np.float32)
        case = dict(pixels=rgba.ravel().tolist(), mask=(mask.ravel() * 255).tolist(),
                    scores=scores.ravel().tolist(), width=w, height=h, weights=weights)
        result = subprocess.run(["node", "--input-type=module", "-e", JS_REFERENCE], cwd=ROOT,
                                input=json.dumps(case), capture_output=True, text=True, check=True)
        js = json.loads(result.stdout)
        features = trainer.foreground_features(pixels)
        dx = trainer.depth_features(pixels, mask, features)
        pred = runtime.infer(foreground, features)
        blend = (.85 * dx[..., -1] + .15 * runtime.infer(depth, dx)) * mask
        for actual, reference in ((dx.reshape(-1, 15), js["features"]),
                                  (pred.ravel(), js["foreground"]), (blend.ravel(), js["depth"])):
            np.testing.assert_allclose(actual, reference, atol=1e-5, rtol=0)
        np.testing.assert_array_equal(trainer.studio_mask(scores, .5).ravel() * 255, js["mask"])


if __name__ == "__main__":
    model = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "site/models/image-to-3d/background-segmenter.json"
    check(json.loads(model.read_text()))
    print("Studio and native trainer features, probabilities, repaired masks and depth match.")

// Run from any directory with Node and Python/Pillow. An optional argument selects another candidate.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { processImageToCutout, createMeshSilhouette } from '../../../site/models/image-to-3d/image-to-3d-orchestrator.js';

const root = new URL('../../../', import.meta.url);
const reference = 'models/image-to-3d/examples/download-4/input-cutout.png';
const image = fileURLToPath(new URL(reference, root));
const shipped = new URL('site/models/image-to-3d/background-segmenter.json', root);
const candidate = process.argv[2] ?? new URL('pilot/candidate.json', import.meta.url);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const png = execFileSync('python', ['-c', [
  'import struct, sys', 'from PIL import Image', 'im = Image.open(sys.argv[1]).convert("RGBA")',
  'sys.stdout.buffer.write(struct.pack("<II", *im.size) + im.tobytes())',
].join('\n'), image]);
const width = png.readUInt32LE(0), height = png.readUInt32LE(4);
const source = png.subarray(8);
const truth = Uint8Array.from({ length: width * height }, (_, i) => Number(source[4 * i + 3] >= 128));
const foreground = truth.reduce((a, b) => a + b, 0);
const backgrounds = { white: [255], black: [0], gray: [128], checker: [96, 192] };
const threshold = 0.5;

function intersectOverUnion(predicted) {
  let intersection = 0, union = 0;
  for (let i = 0; i < truth.length; i++) {
    if (predicted[i] && truth[i]) intersection++;
    if (predicted[i] || truth[i]) union++;
  }
  return { intersection, union, iou: intersection / union };
}

function evaluate(path) {
  const bytes = readFileSync(path);
  const model = JSON.parse(bytes);
  const scores = {};
  for (const [name, grays] of Object.entries(backgrounds)) {
    const rgba = new Uint8ClampedArray(source.length);
    for (let i = 0; i < truth.length; i++) {
      const x = i % width, y = Math.floor(i / width), alpha = source[4 * i + 3];
      const tile = (Math.floor(x / 32) + Math.floor(y / 32)) % grays.length;
      for (let c = 0; c < 3; c++) {
        rgba[4 * i + c] = Math.round((alpha * source[4 * i + c] + (255 - alpha) * grays[tile]) / 255);
      }
      rgba[4 * i + 3] = 255;
    }
    const cutout = processImageToCutout(rgba, width, height, model, threshold);
    const raw = Uint8Array.from(cutout.probabilities, value => Number(value >= threshold));
    const alpha = Uint8Array.from(truth, (_, i) => cutout.rgba[4 * i + 3]);
    const repaired = createMeshSilhouette(alpha, width, height);
    scores[name] = { raw: intersectOverUnion(raw), repaired: intersectOverUnion(repaired) };
  }
  return { sha256: sha256(bytes), scores };
}

const result = {
  reference, referenceSHA256: sha256(readFileSync(image)), characters: 1, width, height,
  referenceForegroundPixels: foreground, backgroundVariants: 4, threshold,
  method: 'Use the bundled cutout alpha >= 128 as the silhouette reference. Composite straight source RGB over each background in sRGB byte space with round-to-nearest and set input alpha to 255. At native resolution, compare Studio foreground probabilities >= threshold and the repaired cutout alpha silhouette against that reference. IoU is foreground intersection pixels divided by union pixels.',
  backgrounds: { grayscaleLevels: backgrounds, checker: '32 by 32 pixel tiles starting with level 96 at the upper left.' },
  shipped: evaluate(shipped), candidate: evaluate(candidate),
};
console.log(JSON.stringify(result, null, 2));

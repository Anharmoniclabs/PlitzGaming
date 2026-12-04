// Feed an identical 10,000-tick control recording to native Rust and the shipped browser WASM.
// Check the full saved state on every tick so transient divergence cannot disappear at the finish.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../site/engine/api/engine.js';

const ticks = 10_000;
const controls = Buffer.alloc(ticks * 4);
for (let t = 0; t < ticks; t++) {
  controls[t * 4] = t % 43 < 4 ? 4 : 8;
  controls.writeInt8(t % 160 < 80 ? 2 : -2, t * 4 + 1);
  controls[t * 4 + 2] = t % 91 < 9 ? 1 : 0;
  controls[t * 4 + 3] = t % 217 < 43 ? 1 : 0;
}
const native = spawnSync('cargo', [
  'run', '--quiet', '--locked', '--release', '-p', 'engine-web', '--example', 'replay_bytes',
], {
  cwd: fileURLToPath(new URL('../', import.meta.url)), input: controls, maxBuffer: 16 * 1024 * 1024,
});
if (native.error) throw native.error;
if (native.status !== 0) throw new Error(native.stderr.toString() || 'Native fixture failed.');
const game = await createEngine({
  bytes: await readFile(new URL('../site/engine.wasm', import.meta.url)), seed: 237, storage: null,
});
const bytesPerTick = game.save().length;
assert.equal(native.stdout.byteLength, ticks * bytesPerTick);
for (let t = 0; t < ticks; t++) {
  const i = t * 4;
  game.step(controls[i] / 8, controls.readInt8(i + 1) / 8, controls[i + 2] / 8, controls[i + 3] !== 0);
  const actual = Buffer.from(game.save());
  const reference = native.stdout.subarray(t * bytesPerTick, (t + 1) * bytesPerTick);
  if (!actual.equals(reference)) {
    const offset = actual.findIndex((b, j) => b !== reference[j]);
    throw new Error(`Replay diverged at tick ${t + 1}, save byte ${offset}.`);
  }
}
const digest = createHash('sha256').update(native.stdout).digest('hex');
console.log(`Matched ${ticks} native/WASM snapshots (${native.stdout.byteLength} bytes), SHA-256 ${digest}`);

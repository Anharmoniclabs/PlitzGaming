// Nine alternating pairs. An independent Node process avoids compiled-module
// caches. Read first, then time compile + instantiate; this excludes file I/O,
// process startup, network fetch, the JS adapter and the first game tick.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {availableParallelism, cpus} from 'node:os';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';

const [before, after] = process.argv.slice(2);
if (before === '--sample') {
  const bytes = readFileSync(after);
  const start = performance.now();
  await WebAssembly.instantiate(bytes, {});
  console.log(performance.now() - start);
} else {
  if (!before || !after) throw new Error('Usage: node scripts/bench-wasm-load.mjs <before.wasm> <after.wasm>');
  const samples = [[], []],files = [before, after];
  const script = fileURLToPath(import.meta.url);
  for (let i = 0; i < 9; i++) {
    for (const index of i % 2 ? [1, 0] : [0, 1]) {
      const child = spawnSync(process.execPath, [script, '--sample', files[index]], {encoding:'utf8'});
      if (child.error) throw child.error;
      if (child.status !== 0) throw new Error(child.stderr || 'Load sample failed');
      const ms = Number(child.stdout.trim());
      assert.ok(Number.isFinite(ms) && ms > 0, 'Invalid load time');
      samples[index].push(ms);
    }
  }
  console.log(JSON.stringify({node:process.version, cpu:cpus()[0]?.model, parallelism:availableParallelism(),
    samples_ms:samples, median_ms:samples.map(values => [...values].sort((a,b)=>a-b)[4])},null,2));
}

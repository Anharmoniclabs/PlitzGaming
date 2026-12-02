// Binaryen is a build-time dependency. Preserve the browser ABI (including the
// exported memory) and leave the last working site artifact intact on failure.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const version = 120;
function run(executable, args) {
  const process = spawnSync(executable, args, {encoding: 'utf8'});
  if (process.error) throw process.error;
  if (process.status !== 0) throw Error(process.stderr || `wasm-opt exited with status ${process.status}`);
  return process.stdout.trim();
}
function abi(file) {
  const module = new WebAssembly.Module(readFileSync(file));
  return [WebAssembly.Module.imports(module), WebAssembly.Module.exports(module)]
    .map(list => list.map(x => JSON.stringify(x)).sort());
}
export function optimizeWeb(input, output, executable = process.env.WASM_OPT || 'wasm-opt') {
  const actual = run(executable, ['--version']);
  if (!new RegExp(`^wasm-opt version ${version}(?:\\s|$)`).test(actual))
    throw Error(`Expected Binaryen wasm-opt ${version}, got "${actual}"`);
  run(executable, ['-Os', '--strip-debug', '--strip-producers', input, '-o', output]);
  assert.deepEqual(abi(output), abi(input), 'wasm-opt changed the engine import/export contract');
  console.log(`${actual}: ${statSync(input).size} bytes -> ${statSync(output).size} bytes`);
}

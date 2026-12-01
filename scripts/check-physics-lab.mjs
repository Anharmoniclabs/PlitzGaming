// Run the shipped module in a real WebAssembly VM without a display.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const bytes = await readFile(new URL('../site/engine.wasm', import.meta.url));
const { instance } = await WebAssembly.instantiate(bytes);
const lab = instance.exports;
const bodyWords = 13;

function bodies() {
  const ptr = lab.pg_lab_ptr();
  const count = lab.pg_lab_count();
  const frame = new Float32Array(lab.memory.buffer, ptr, count * bodyWords);
  return Array.from({ length: count }, (_, i) =>
    Array.from(frame.subarray(i * bodyWords, (i + 1) * bodyWords)));
}

lab.pg_lab_reset();
const initial = bodies();
assert.equal(initial.length, 15);
let hadContacts = false;
for (let i = 0; i < 240; i++) {
  lab.pg_lab_step();
  hadContacts ||= lab.pg_lab_contacts() > 0;
}
assert.ok(hadContacts, 'Crates must settle onto colliders');
const settled = bodies();
const picked = lab.pg_lab_push(-1.2, 4.7, 0, 0, -1, 0);
assert.ok(picked > 0, 'A ray directed at the stack must hit a dynamic body');

lab.pg_lab_spawn(2);
let moved = false;
for (let i = 0; i < 120; i++) {
  lab.pg_lab_step();
  moved ||= bodies().slice(1, 11).some((body, j) =>
    Math.abs(body[3] - settled[j + 1][3]) > 0.2 ||
    Math.abs(body[5] - settled[j + 1][5]) > 0.2);
}
assert.ok(moved, 'An impulse/launch must move the stack');
assert.equal(bodies().length, initial.length + 1);

lab.pg_lab_gravity(0);
lab.pg_lab_spawn(1);
const startY = bodies().at(-1)[4];
for (let i = 0; i < 8; i++) lab.pg_lab_step();
assert.ok(Math.abs(bodies().at(-1)[4] - startY) < 0.015);
for (let i = 0; i < 60; i++) lab.pg_lab_spawn(i % 2);
assert.equal(bodies().length, initial.length + 48);
lab.pg_lab_reset();
assert.deepEqual(bodies(), initial);
console.log(`Physics lab verified in ${bytes.length} bytes of Wasm: contacts, ray-picking, impulses, gravity, bounded spawns and reset.`);

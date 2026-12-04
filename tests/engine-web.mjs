// Run against the WebAssembly shipped to the browser, using the exact same adapter.
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createEngine } from '../site/engine/api/engine.js';
import { encodeCourse } from '../site/engine/api/course-pack.js';

const bytes = await readFile(new URL('../site/engine.wasm', import.meta.url));

test('browser ABI steps the race, preserves snapshots and reproduces a saved run', async () => {
  const engine = await createEngine({ bytes, seed: 237, storage: null });
  const start = engine.snapshot();
  assert.equal(start.opponents.length, 4);
  assert.ok(start.pads.length > 0);
  for (let n = 0; n < 120; n++) engine.step(1, 0, 0, false);
  const checkpoint = engine.save();
  assert.ok(checkpoint instanceof Uint8Array);
  const mid = engine.snapshot();
  assert.ok(mid.distance > 0 && mid.speed > 0);
  engine.setPaused(true);
  engine.step(1, 0, 0, true);
  assert.equal(engine.snapshot().ticks, 120);
  engine.setPaused(false);
  for (let n = 0; n < 300; n++) engine.step(0.9, 0.3, 0, true);
  const later = engine.snapshot();
  assert.ok(engine.restore(checkpoint));
  assert.deepEqual(engine.snapshot(), mid);
  for (let n = 0; n < 300; n++) engine.step(0.9, 0.3, 0, true);
  assert.deepEqual(engine.snapshot(), later);
  assert.equal(start.distance, 0);
  assert.ok(!engine.setCourse(new Uint8Array(4097)));
  assert.ok(!engine.setCourse(new Uint8Array([1, 2, 3])));
  assert.ok(!engine.restore(new Uint8Array(0)));
  assert.deepEqual(engine.snapshot(), later);
});

test('two independently instantiated games retain separate memory and state', async () => {
  const first = await createEngine({ bytes, seed: 7 });
  const second = await createEngine({ bytes, seed: 7 });
  first.step(1, 0, 0, false);
  assert.equal(first.snapshot().ticks, 1);
  assert.equal(second.snapshot().ticks, 0);
  const reload = await createEngine({ bytes, storage: {getItem() { return 'bad-cached-bytes'; }} });
  assert.ok(reload.pads().length > 0);
});

test('edited course is atomic, survives resets and can be loaded from browser storage', async () => {
  // A cooked course with one pad at s=42m. Its 32-bit ID requires an integer field.
  const pack = encodeCourse([{ id: 0x7f802301, s: 42, lateral: -3, halfWidth: 1.2, charge: 0.5 }]);
  const engine = await createEngine({bytes, seed: 4, storage: null});
  const otherCourseSave = engine.save();
  assert.ok(engine.setCourse(pack));
  const expected = engine.pads();
  assert.equal(expected.length, 1);
  assert.equal(expected[0].id, 0x7f802301);
  assert.equal(expected[0].s, 42);
  assert.equal(expected[0].lateral, -3);
  engine.step(1, 0, 0, false);
  assert.equal(engine.restore(otherCourseSave), false);
  assert.equal(engine.snapshot().ticks, 1);
  engine.reset(8);
  assert.deepEqual(engine.snapshot().pads, expected);
  assert.equal(engine.snapshot().ticks, 0);
  const damaged = Uint8Array.from(pack);
  damaged[0] ^= 0xff;
  assert.equal(engine.setCourse(damaged), false);
  assert.deepEqual(engine.pads(), expected);
  const reload = await createEngine({bytes, storage: {
    getItem(key) { assert.equal(key,'plitz.course.v1'); return Buffer.from(pack).toString('base64'); }
  }});
  assert.deepEqual(reload.pads(), expected);
});

test('authored rules drive announcements and failed reload retains the last good program', async () => {
  const engine = await createEngine({bytes, storage: null});
  assert.equal(engine.describeEvent(0), null);
  assert.equal(engine.describeEvent(2 | 4).key, 'eventFinish');
  engine.step(1, 0, 0, true);
  const boosted = engine.snapshot();
  assert.equal(boosted.events & 8, 8);
  assert.equal(engine.describeEvent(boosted.events).key, 'eventBoost');
  const rules = 'PLITZ-RULES 1\non boost unless finish emit customBoost 1250 27';
  assert.ok(engine.setRules(rules));
  const expected = { key: 'customBoost', duration: 1.25, priority: 27 };
  assert.deepEqual(engine.describeEvent(8), expected);
  assert.equal(engine.setRules('PLITZ-RULES 1\non unknown emit missed 1200 1'), false);
  assert.equal(engine.setRules('x'.repeat(4097)), false);
  assert.deepEqual(engine.describeEvent(8), expected);
  assert.equal(engine.describeEvent(8 | 4), null);
  engine.reset(1);
  assert.deepEqual(engine.describeEvent(8), expected);
});

test('Rust rig returns independent poses for visible flag animation', async () => {
  const engine = await createEngine({ bytes, storage: null });
  const bindPose = engine.rigPose(0, 0);
  assert.equal(bindPose.length, 6);
  assert.deepEqual(bindPose, engine.rigPose(0.35, 0));
  const animated = engine.rigPose(0.35, 1);
  assert.ok(animated.every(Number.isFinite));
  assert.notDeepEqual(bindPose, animated);
  assert.deepEqual(animated, engine.rigPose(0.35, 1));
});

test('validated source missions and custom handling round-trip in v2 while legacy saves load', async () => {
  const e = await createEngine({ bytes, seed: 12, storage: null });
  assert.equal(e.setProfile({ thrust: 28, boostThrust: 18, brake: 57, steering: 1.18, drag: 0.0038 }), true);
  assert.equal(e.profile().key, 'custom');
  assert.equal(e.setProfile({ thrust: NaN, boostThrust: 12, brake: 50, steering: 1, drag: 0.003 }), false);
  assert.equal(e.startMission('PLITZ-MISSION 1\nlimit_ticks=5\ntargets=1,2'), true);
  e.step(1, 0, 0, false);
  e.setPaused(true);
  const session = e.save();
  const expected = e.mission();
  const handling = e.profile();
  assert.equal(expected.deadlineTicks, 5);
  assert.equal(expected.elapsed, 1 / 60);
  assert.equal(e.startMission({ targetIds:[2, 2], seconds:5 }), false);
  assert.deepEqual(e.mission(), expected);
  e.reset(99);
  assert.equal(e.restore(session), true);
  assert.deepEqual(e.mission(), expected);
  assert.deepEqual(e.profile(), handling);
  const legacy = session.slice(4, 4 + 176);
  assert.equal(e.restore(legacy), true);
  assert.equal(e.profile().key,'balanced');
  assert.equal(e.mission().status, 'idle');
  assert.equal(e.snapshot().ticks, 1);
});

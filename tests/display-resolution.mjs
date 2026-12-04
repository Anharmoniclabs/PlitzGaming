import assert from 'node:assert/strict';
import test from 'node:test';
import {createFrameBudget, drawingBufferLimits, fitDrawingBuffer} from '../site/graphics/resolution.js';

test('hardware cap intersects both viewport dimensions with the renderbuffer edge limit', () => {
  const viewport = new Int32Array([8192, 1536]);
  let attachment = 4096;
  const calls = [];
  const gl = {MAX_VIEWPORT_DIMS: 0x0d3a, MAX_RENDERBUFFER_SIZE: 0x84e8, getParameter(key) {
    calls.push(key);
    if (key === this.MAX_VIEWPORT_DIMS) return viewport;
    if (key === this.MAX_RENDERBUFFER_SIZE) return attachment;
    throw new Error('Unexpected capability query');
  }};
  assert.deepEqual(drawingBufferLimits(null), [Infinity, Infinity]);
  const limits = drawingBufferLimits(gl);
  assert.deepEqual(limits, [4096, 1536]);
  assert.deepEqual(calls, [gl.MAX_VIEWPORT_DIMS, gl.MAX_RENDERBUFFER_SIZE]);
  for (let frame = 0; frame < 5; ++frame)
    assert.deepEqual(fitDrawingBuffer(1280, 720, 1, 'uhd', 'webgl', 1, limits), [2731, 1536]);
  assert.equal(calls.length, 2);
  attachment = 1024;
  assert.deepEqual(drawingBufferLimits(gl), [1024, 1024]);
});

test('UHD fits a real drawing buffer to the viewport aspect and hardware limits', () => {
  for (const backend of ['webgl', 'canvas2d']) {
    assert.deepEqual(fitDrawingBuffer(1280, 720, 1, 'uhd', backend, 0.55), [3840, 2160]);
    assert.deepEqual(fitDrawingBuffer(720, 1280, 3, 'uhd', backend), [2160, 3840]);
    assert.deepEqual(fitDrawingBuffer(2560, 1080, 2, 'uhd', backend), [3840, 1620]);
    assert.deepEqual(fitDrawingBuffer(1920, 1080, 1, 'uhd', backend, 1, [1024.8, 2048]), [1024, 576]);
    assert.deepEqual(fitDrawingBuffer(1920, 1080, 1, 'uhd', backend, 1, [4096, 801.8]), [1424, 801]);
  }
});

test('adaptive and performance budgets respect physical limits and per-game adaptive targets', () => {
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'auto', 'webgl'), [3840, 2160]);
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'perf', 'webgl', 0.1), [1600, 900]);
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'perf', 'canvas2d'), [860, 484]);
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'auto', 'canvas2d'), [1200, 675]);
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'auto', 'webgl', 0.5, [1024, 1024]), [512, 288]);
  const city = {maxDpr: 1.4, maxWidth: 1520};
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'auto', 'webgl', 1, undefined, city), [1520, 855]);
  assert.deepEqual(fitDrawingBuffer(400, 800, 3, 'auto', 'webgl', 1, undefined, city), [560, 1120]);
  assert.deepEqual(fitDrawingBuffer(1200, 800, 3, 'auto', 'webgl', 1, undefined, {maxHeight: 600}), [900, 600]);
  assert.deepEqual(fitDrawingBuffer(1920, 1080, 2, 'uhd', 'webgl', 0.5, undefined, city), [3840, 2160]);
});

test('zero sized or invalid viewports always return a safe finite buffer', () => {
  for (const value of [0, -3, NaN, Infinity]) {
    assert.deepEqual(fitDrawingBuffer(value, 1000, 1, 'uhd', 'webgl'), [1, 1]);
    assert.deepEqual(fitDrawingBuffer(1000, value, 1, 'auto', 'webgl'), [1, 1]);
  }
  assert.deepEqual(fitDrawingBuffer(Number.MIN_VALUE, Number.MIN_VALUE, 3, 'uhd', 'webgl'), [1, 1]);
  assert.deepEqual(fitDrawingBuffer(256, 128, Infinity, 'auto', 'webgl', NaN, null, null), [256, 128]);
  assert.deepEqual(fitDrawingBuffer(256, 128, 2, 'auto', 'webgl', -0.5), [1, 1]);
  assert.deepEqual(fitDrawingBuffer(256, 128, 2, 'auto', 'webgl', 10), [512, 256]);
  assert.deepEqual(fitDrawingBuffer(128, 64, 2, 'uhd', 'webgl', 1, [-2, 2]), [1, 1]);
});

function record(budget, frames, duration) {
  for (let i = 0; i < frames; i++) budget.record(duration);
}

test('adaptive resolution drops for sustained overload and recovers only with repeated headroom', () => {
  const budget = createFrameBudget();
  record(budget, 23, 16);
  budget.record(10000);
  assert.equal(budget.scale, 1);
  record(budget, 240, 1000);
  assert.equal(budget.scale, 0.55);
  record(budget, 48, 15);
  record(budget, 24, 30);
  record(budget, 71, 15);
  assert.equal(budget.scale, 0.55);
  budget.record(15);
  assert.ok(Math.abs(budget.scale - 0.60) < 1e-9);
  record(budget, 1500, 15);
  assert.equal(budget.scale, 1);
  record(budget, 23, 50);
  budget.reset();
  budget.record(50);
  assert.equal(budget.scale, 1);
});

test('a slower software target can tune timing without penalizing invalid samples', () => {
  const budget = createFrameBudget({fastMs: 70, slowMs: 100, minScale: 0.65});
  for (const ms of [NaN, Infinity, -1, 0]) record(budget, 24, ms);
  record(budget, 240, 66);
  assert.equal(budget.scale, 1);
  record(budget, 240, 999);
  assert.equal(budget.scale, 0.65);
  for (const config of [{slowMs: 0}, {fastMs: Infinity}, {fastMs: 40}, {minScale: NaN}, {minScale: 2}]) {
    assert.throws(() => createFrameBudget(config), RangeError);
  }
});

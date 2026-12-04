import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMultiviewSurface } from '../site/models/image-to-3d/multiview-mesh.js';

const height = 40;

function silhouette(width, inside = () => true) {
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (inside(x, y)) mask[y * width + x] = 255;
    }
  }
  return { width, height, mask };
}

function boxViews(frontWidth = 32, sideWidth = 24) {
  return {
    front: silhouette(frontWidth),
    left: silhouette(sideWidth),
    back: silhouette(frontWidth),
    right: silhouette(sideWidth),
  };
}

function bounds(mesh, axis, include = () => true) {
  let low = Infinity;
  let high = -Infinity;
  for (let offset = 0; offset < mesh.positions.length; offset += 3) {
    if (!include(mesh.positions[offset + 1])) continue;
    low = Math.min(low, mesh.positions[offset + axis]);
    high = Math.max(high, mesh.positions[offset + axis]);
  }
  assert.ok(Number.isFinite(low) && Number.isFinite(high), 'expected vertices in the selected region');
  return { low, high, span: high - low };
}

function close(actual, expected, tolerance, message) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    `${message} (expected ${expected} ± ${tolerance}, got ${actual})`);
}

function* triangles(mesh) {
  for (let offset = 0; offset < mesh.indices.length; offset += 3) {
    const ids = Array.from(mesh.indices.slice(offset, offset + 3));
    const points = ids.map(id => mesh.positions.slice(id * 3, id * 3 + 3));
    const [a, b, c] = points;
    const ab = b.map((value, axis) => value - a[axis]);
    const ac = c.map((value, axis) => value - a[axis]);
    const normal = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0],
    ];
    yield { ids, points, normal };
  }
}

test('front and profile widths independently determine the two horizontal mesh dimensions', () => {
  const baseline = buildMultiviewSurface(boxViews());
  const widerFront = buildMultiviewSurface(boxViews(42, 24));
  const widerSide = buildMultiviewSurface(boxViews(32, 34));
  const width = mesh => bounds(mesh, 0).span;
  const depth = mesh => bounds(mesh, 2).span;
  assert.ok(width(widerFront) > width(baseline) * 1.15);
  assert.ok(depth(widerSide) > depth(baseline) * 1.22);
  close(width(widerSide), width(baseline), 0.06, 'profile width should preserve X extent');
  close(depth(widerFront), depth(baseline), 0.06, 'front width should preserve Z extent');
  for (const mesh of [baseline, widerFront, widerSide]) {
    close(bounds(mesh, 1).span, 1, 0.07, 'common reference height');
  }
});

test('asymmetric cuts stay on the correct world side when projected from each camera', () => {
  const baseline = buildMultiviewSurface(boxViews());
  const middle = y => Math.abs(y) < 0.09;
  for (const [view, axis, cutAtLowEnd] of [
    ['front', 0, true], ['back', 0, false], ['left', 2, false], ['right', 2, true],
  ]) {
    const views = boxViews();
    const width = views[view].width;
    views[view] = silhouette(width, (x, y) => y < 10 || y >= 30 || x >= width * 0.35);
    const mesh = buildMultiviewSurface(views);
    const before = bounds(baseline, axis, middle);
    const after = bounds(mesh, axis, middle);
    if (cutAtLowEnd) {
      assert.ok(after.low - before.low > before.span * 0.2, `${view} should carve the low end`);
      close(after.high, before.high, 0.08, `${view} should preserve the high end`);
    } else {
      assert.ok(before.high - after.high > before.span * 0.2, `${view} should carve the high end`);
      close(after.low, before.low, 0.08, `${view} should preserve the low end`);
    }
    close(bounds(mesh, axis).span, bounds(baseline, axis).span, 0.08,
      `${view} should preserve the full width outside the cut`);
  }
});

test('the surface around an opening is closed and consistently wound across UV seams', () => {
  const views = boxViews();
  views.front = silhouette(32, (x, y) => x < 11 || x > 20 || y < 13 || y > 26);
  const mesh = buildMultiviewSurface(views);
  assert.ok(mesh.indices.length > 0);
  assert.equal(mesh.indices.length % 3, 0);
  assert.equal(mesh.normals.length, mesh.positions.length);
  assert.equal(mesh.uvs.length / 2, mesh.positions.length / 3);

  const edges = new Map();
  let signedVolume = 0;
  let facesCrossingOpening = 0;
  for (const { points, normal } of triangles(mesh)) {
    assert.ok(Math.hypot(...normal) > 1e-10, 'triangles must have nonzero finite area');
    signedVolume += points[0].reduce((sum, value, axis) => sum + value * normal[axis], 0) / 6;
    // A ray through the opening must miss every triangle, including a cap
    // whose corners all lie outside the opening.
    if (Math.abs(normal[2]) > 1e-10) {
      const x = 0.013;
      const y = 0.017;
      const sides = points.map((a, i) => {
        const b = points[(i + 1) % 3];
        return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
      });
      if (sides.every(value => value >= -1e-10) || sides.every(value => value <= 1e-10)) {
        facesCrossingOpening++;
      }
    }
    const keys = points.map(point => Array.from(point, value => Math.round(value * 1e7)).join(','));
    for (let i = 0; i < 3; i++) {
      const a = keys[i];
      const b = keys[(i + 1) % 3];
      const key = a < b ? `${a}/${b}` : `${b}/${a}`;
      const edge = edges.get(key) ?? { count: 0, balance: 0 };
      edge.count++;
      edge.balance += a < b ? 1 : -1;
      edges.set(key, edge);
    }
  }
  assert.equal(facesCrossingOpening, 0, 'the hull filled the reference opening');
  assert.ok(signedVolume > 0, 'outside-facing triangles enclose positive signed volume');
  for (const [key, edge] of edges) {
    assert.equal(edge.count, 2, `expected two incident triangles at ${key}`);
    assert.equal(edge.balance, 0, `adjacent triangles used the same direction at ${key}`);
  }
});

test('atlas projections use the facing reference with upright and correctly oriented UVs', () => {
  const views = boxViews();
  const mesh = buildMultiviewSurface(views);
  const cameras = [
    { name: 'front', axis: 2, facing: 1, horizontal: 0, sign: 1, tileX: 0, tileY: 0 },
    { name: 'left', axis: 0, facing: 1, horizontal: 2, sign: -1, tileX: 1, tileY: 0 },
    { name: 'back', axis: 2, facing: -1, horizontal: 0, sign: -1, tileX: 0, tileY: 1 },
    { name: 'right', axis: 0, facing: -1, horizontal: 2, sign: 1, tileX: 1, tileY: 1 },
  ];
  for (const camera of cameras) {
    const { width, height } = views[camera.name];
    let samples = 0;
    for (const { ids, points, normal } of triangles(mesh)) {
      if (camera.facing * normal[camera.axis] < Math.hypot(...normal) * 0.98) continue;
      for (let i = 0; i < 3; i++) {
        const u = mesh.uvs[ids[i] * 2] * 2 - camera.tileX;
        const v = mesh.uvs[ids[i] * 2 + 1] * 2 - camera.tileY;
        assert.ok(u >= -1e-6 && u <= 1 + 1e-6 && v >= -1e-6 && v <= 1 + 1e-6,
          `${camera.name} surface samples a different atlas tile`);
        const imageX = 0.5 + camera.sign * points[i][camera.horizontal] * height / width;
        const imageY = 0.5 - points[i][1];
        // Permit the half-texel inset that prevents sampling an adjacent tile.
        close(u, imageX, 0.51 / width, `${camera.name} horizontal projection`);
        close(v, imageY, 0.51 / height, `${camera.name} vertical projection`);
        samples++;
      }
    }
    assert.ok(samples > 0, `expected ${camera.name}-facing triangles`);
  }
});

test('inner limbs do not copy the nearer limb from an occluded profile', () => {
  const views = boxViews();
  views.front = views.back = silhouette(32, x => x < 10 || x >= 22);
  const mesh = buildMultiviewSurface(views);
  let hiddenProfileFaces = 0;
  for (const { ids, points, normal } of triangles(mesh)) {
    const x = points.reduce((sum, p) => sum + p[0] / 3, 0);
    const y = points.reduce((sum, p) => sum + p[1] / 3, 0);
    if (Math.abs(y) > 0.2 || -Math.sign(x) * normal[0] <= 0.8 * Math.hypot(...normal)) continue;
    // Each profile sees only the outside limb. The inward-facing parts of both
    // limbs remain visible from front/back, which occupy the left atlas column.
    assert.ok(ids.every(index => mesh.uvs[index * 2] < 0.5));
    hiddenProfileFaces++;
  }
  assert.ok(hiddenProfileFaces > 0);
});

test('a narrow limb has its own thickness while the torso preserves the profile', () => {
  const views = boxViews(40, 20);
  views.front = views.back = silhouette(40, x => x < 4 || x >= 36 || (x >= 11 && x < 29));
  const mesh = buildMultiviewSurface(views);
  let armDepth = 0;
  let torsoDepth = 0;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const [x, y, z] = mesh.positions.slice(i, i + 3);
    if (Math.abs(y) > 0.2) continue;
    if (Math.abs(x) > 0.35) armDepth = Math.max(armDepth, Math.abs(z));
    if (Math.abs(x) < 0.15) torsoDepth = Math.max(torsoDepth, Math.abs(z));
  }
  close(torsoDepth, 0.25, 0.015, 'side reference width');
  assert.ok(armDepth > 0 && armDepth < torsoDepth * 0.5);
});

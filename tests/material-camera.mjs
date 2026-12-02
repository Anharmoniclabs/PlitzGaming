import assert from 'node:assert/strict';
import test from 'node:test';
import {
  modelMatrix, orthographicCameraMatrix, perspectiveCameraMatrix,
  projectOrthographic, sunMatrix, unprojectOrthographicPlane,
} from '../site/graphics/camera.js';
import {makeMaterialMesh} from '../site/graphics/material-renderer.js';

function clip(matrix, point) {
  return [0, 1, 2, 3].map(row =>
    matrix[row] * point[0] + matrix[4 + row] * point[1] +
    matrix[8 + row] * point[2] + matrix[12 + row]);
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-5, `expected ${actual} to be near ${expected}`);
}

test('orthographic projection and picking agree on a rolled, translated camera', () => {
  const s = Math.SQRT1_2;
  const camera = {
    right: [s, 0, s], up: [0, 1, 0], look: [s, 0, -s],
    eye: [4 - 10*s, -2, 3 + 10*s], focus: [4, -2, 3], zoom: 21, cx: 142, cy: 97,
  };
  const width = 455, height = 217;
  const projection = orthographicCameraMatrix(camera, width, height, 60);
  for (const point of [[0, 0, 0], [5, -3, 5], [9, -5, -2]]) {
    const [x, y, distance] = projectOrthographic(camera, point);
    const ndc = clip(projection, point);
    close(x, (ndc[0] + 1) * width/2);
    close(y, (1 - ndc[1]) * height/2);
    close(distance, 10 + ndc[2] * 60);
    const pick = unprojectOrthographicPlane(camera, x, y, point[2]);
    point.forEach((v, i) => close(pick[i], v));
  }
  const levelCamera = {...camera, right: [1, 0, 0], up: [0, 0, 1], look: [0, 1, 0]};
  assert.equal(unprojectOrthographicPlane(levelCamera, 55, 70, 0), null);
});

test('camera depth limits and light-space transforms preserve world orientation', () => {
  const camera = {eye: [3, 2, 4], right: [1,0,0], up: [0,1,0], forward: [0,0,1], lensX: 2, lensY: 3};
  const p = perspectiveCameraMatrix(camera, 1, 20);
  for (const [z, expected] of [[5,-1],[24,1]]) {
    const [x, y, depth, w] = clip(p, [3, 2, z]);
    close(x, 0); close(y, 0); close(depth/w, expected);
  }
  const center = [3, -4, 8];
  const light = sunMatrix(center, [0, 0, 1], 4);
  const middle = clip(light, center);
  middle.forEach((v, i) => close(v, [0,0,0,1][i]));
  assert.ok(clip(light, [3, -4, 9])[2] < middle[2]);
  const model = modelMatrix([3,2,1], [0,2,0], [-1,0,0], [0,0,3]);
  assert.deepEqual(clip(model, [1,2,1]), [1,4,4,1]);
});

test('material mesh keeps indexed UV seams and switches width at index 65536', () => {
  const quad = makeMaterialMesh({
    positions: [0,0,0, 1,0,0, 0,1,0, 0,0,0],
    uvs: [0,0, 1,0, 0,1, 1,1], indices: [0,1,2, 3,2,1],
  });
  assert.equal(quad.count, 6);
  assert.deepEqual(quad.indices, Uint16Array.of(0,1,2,3,2,1));
  assert.deepEqual([...quad.vertices.slice(9,11)], [0,0]);
  assert.deepEqual([...quad.vertices.slice(42,44)], [1,1]);
  const positions = new Float32Array(65537 * 3);
  assert.ok(makeMaterialMesh({positions, indices:[0,1,65535]}).indices instanceof Uint16Array);
  assert.ok(makeMaterialMesh({positions, indices:[0,1,65536]}).indices instanceof Uint32Array);
  assert.throws(() => makeMaterialMesh({positions:[0,0,0], indices:[0,1,0]}), /index/i);
  assert.throws(() => makeMaterialMesh({positions:[0,0,0], uvs:[1]}));
});

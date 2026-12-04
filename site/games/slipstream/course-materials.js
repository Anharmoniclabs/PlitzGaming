import {makeMaterialMesh} from '../../graphics/material-renderer.js';
import {modelMatrix} from '../../graphics/camera.js';
import {padHalfWidth, padPaint} from './scene.js';
import {roadPoint} from './track.js';
import {STRIDE, cross, norm, sub} from '../../graphics/mesh.js';

// Each edited width has its own UV decal so that the thin side stripes stay
// seven centimeters wide. All pads of that width share one texture.
function padTexture(owner, width) {
  const source = owner ? owner.createElement('canvas') : new OffscreenCanvas(128, 256);
  source.width = 128;
  source.height = 256;
  const brush = source.getContext('2d');
  for (const face of padPaint(width)) {
    brush.fillStyle = '#' + face.color;
    brush.beginPath();
    for (const [i, [x, z]] of face.points.entries()) {
      const u = (x / width + 1) * .5 * source.width;
      const v = (z / 6.4 + .5) * source.height;
      if (i === 0) brush.moveTo(u, v);
      else brush.lineTo(u, v);
    }
    brush.closePath();
    brush.fill();
  }
  return {source, mipmaps: true};
}

function padMesh(track, pad, halfWidth) {
  const positions = [], normals = [], uvs = [], indices = [];
  // Follow the curvature and banking instead of floating a plane over the road.
  for (let row = 0; row <= 4; row++) {
    const frame = track.frame(pad.s - 3.2 + 1.6 * row);
    const left = roadPoint(frame, pad.lateral - halfWidth, .05);
    const right = roadPoint(frame, pad.lateral + halfWidth, .05);
    const normal = norm(cross([frame.fx, frame.slope, frame.fz], sub(right, left)));
    positions.push(...left, ...right);
    normals.push(...normal, ...normal);
    uvs.push(0, row / 4, 1, row / 4);
    if (row) {
      const i = row * 2;
      indices.push(i-2, i, i-1, i-1, i, i+1);
    }
  }
  return makeMaterialMesh({positions, normals, uvs, indices});
}

export function makeCourseMaterials(track, pads, owner) {
  const textures = new Map(), surfaces = [];
  for (const pad of pads) {
    if (!Number.isFinite(pad.s) || !Number.isFinite(pad.lateral)) continue;
    const width = padHalfWidth(pad);
    if (!textures.has(width)) textures.set(width, padTexture(owner, width));
    surfaces.push({
      s: pad.s,
      item: {mesh: padMesh(track, pad, width), texture: textures.get(width), castShadow: false},
    });
  }
  return {
    surfaces,
    release(backend) {
      for (const {item} of surfaces) backend.release(item.mesh);
      for (const texture of textures.values()) backend.release(texture);
    },
  };
}

export function makePitMaterial(vertices, pose) {
  // Both vertex formats start with position, normal and color. The packed
  // prop's last two floats are unused by a material without a UV texture.
  return {
    mesh: {vertices, indices: null, count: vertices.length / STRIDE},
    model: modelMatrix(pose.origin, pose.x, pose.y, pose.z),
    specular: .16,
    shininess: 32,
  };
}

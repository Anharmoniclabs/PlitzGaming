// Opposed orthographic views share a horizontal world axis, with one image mirrored.
const directions = ['front', 'left', 'back', 'right'];
const mirror = [false, true, true, false];
const targetResolution = 64;
const tetrahedra = [
  [0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7],
  [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7],
];

function readViews(views) {
  return directions.map(name => {
    const { width, height, mask } = views?.[name] ?? {};
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
        width < 1 || height < 1 || width > 1024 || height > 1024 ||
        !(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray || mask instanceof Float32Array) ||
        mask.length !== width * height) {
      throw new TypeError(`Invalid ${name} silhouette. Each view needs a cropped mask up to 1024 pixels per side.`);
    }
    const threshold = mask instanceof Float32Array ? 0.5 : 128;
    if (!mask.some(value => value >= threshold)) throw new Error(`The ${name} view has an empty silhouette.`);
    return { width, height, mask, threshold, aspect: width / height };
  });
}

// Return the foreground runs at this height in common (height = 1) world units.
function scanRow(view, y, mirrored) {
  const { width, height, mask, threshold } = view;
  const row = Math.max(0, Math.min(height - 1, Math.floor((0.5 - y) * height)));
  const runs = [];
  let start = -1;
  for (let x = 0; x <= width; x++) {
    const offset = row * width + (mirrored ? width - 1 - x : x);
    if (x < width && mask[offset] >= threshold) {
      if (start < 0) start = x;
    } else if (start >= 0) {
      runs.push([(start - width / 2) / height, (x - width / 2) / height]);
      start = -1;
    }
  }
  return runs;
}

function intersectRuns(a, b) {
  const result = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const low = Math.max(a[i][0], b[j][0]);
    const high = Math.min(a[i][1], b[j][1]);
    if (low < high) result.push({ center: (low + high) / 2, radius: (high - low) / 2 });
    if (a[i][1] <= b[j][1]) i++;
    else j++;
  }
  return result;
}

function sampleRuns(runs, axis) {
  let i = 0;
  return axis.map(coordinate => {
    while (i + 1 < runs.length &&
      coordinate > (runs[i].center + runs[i].radius + runs[i + 1].center - runs[i + 1].radius) / 2) i++;
    const { center, radius } = runs[i];
    return { radius, distance: (coordinate - center) / radius };
  });
}

// Cell centers extend beyond both silhouette edges so every volume closes at the border.
function gridAxis(extent, resolution) {
  const intervals = Math.max(2, Math.ceil(extent * resolution));
  const step = extent / intervals;
  return Array.from({ length: intervals + 2 }, (_, i) => (i - 0.5) * step - extent / 2);
}

function largestRadius(runs) {
  return runs.reduce((max, run) => Math.max(max, run.radius), 0);
}

function profileScale(radius, largest) {
  return Math.min(1, 1.3 * radius / largest);
}

function createVolume(views, resolution) {
  const width = Math.min(views[0].aspect, views[2].aspect);
  const depth = Math.min(views[1].aspect, views[3].aspect);
  const x = gridAxis(width, resolution / Math.max(1, width));
  const y = gridAxis(1, resolution);
  const z = gridAxis(depth, resolution / Math.max(1, depth));
  const slice = x.length * y.length;
  const field = new Float32Array(slice * z.length);
  const step = 1 / resolution;
  const sections = [];
  field.fill(-step);
  for (let iy = 0; iy < y.length; iy++) {
    const runs = views.map((view, i) => scanRow(view, y[iy], mirror[i]));
    const horizontal = intersectRuns(runs[0], runs[2]);
    const lateral = intersectRuns(runs[1], runs[3]);
    const widest = largestRadius(horizontal);
    const deepest = largestRadius(lateral);
    sections.push({ horizontal, lateral, widest, deepest });
    if (!horizontal.length || !lateral.length) continue;
    const xs = sampleRuns(horizontal, x);
    const zs = sampleRuns(lateral, z);
    const cap = 0.5 - Math.abs(y[iy]);
    for (let iz = 0; iz < z.length; iz++) {
      for (let ix = 0; ix < x.length; ix++) {
        // An ellipse touches all four silhouette limits. Split runs keep gaps between limbs open.
        // A narrow limb should not inherit all of the torso's depth. The widest
        // opposing run still touches the full profile, preserving both silhouettes.
        const xScale = profileScale(zs[iz].radius, deepest);
        const zScale = profileScale(xs[ix].radius, widest);
        const radius = Math.min(xs[ix].radius * xScale, zs[iz].radius * zScale);
        const side = (1 - Math.hypot(xs[ix].distance / xScale, zs[iz].distance / zScale)) * radius;
        const distance = Math.min(side, cap);
        // Keep the isosurface off lattice vertices so triangles have distinct intersections.
        const value = Math.max(step * 0.0001, Math.min(Math.abs(distance), step));
        field[ix + iy * x.length + iz * slice] = distance > 0 ? value : -value;
      }
    }
  }
  return { x, y, z, field, sections };
}

function nearestRun(runs, coordinate) {
  let nearest = 0;
  let best = Infinity;
  for (let i = 0; i < runs.length; i++) {
    const distance = Math.abs(coordinate - runs[i].center) - runs[i].radius;
    if (distance <= 0) return i;
    if (distance < best) { nearest = i; best = distance; }
  }
  return nearest;
}

function textureProjection(points, ids, normals, volume, headOn) {
  let x = 0, y = 0, z = 0, nx = 0, nz = 0;
  for (const index of ids) {
    x += points[index][0] / 3;
    y += points[index][1] / 3;
    z += points[index][2] / 3;
    nx += normals[index][0];
    nz += normals[index][2];
  }
  const row = Math.max(0, Math.min(volume.y.length - 1, Math.round((y - volume.y[0]) / (volume.y[1] - volume.y[0]))));
  const { horizontal, lateral, widest, deepest } = volume.sections[row];
  if (!horizontal.length || !lateral.length) {
    if (headOn !== null) return headOn;
    if (Math.abs(nx) > Math.abs(nz)) return nx > 0 ? 1 : 3;
    return nz < 0 ? 2 : 0;
  }
  const ix = nearestRun(horizontal, x);
  const iz = nearestRun(lateral, z);
  const xScale = profileScale(lateral[iz].radius, deepest);
  const zScale = profileScale(horizontal[ix].radius, widest);
  const xDirection = (x - horizontal[ix].center) / (horizontal[ix].radius * xScale);
  const zDirection = (z - lateral[iz].center) / (lateral[iz].radius * zScale);
  const side = xDirection >= 0 ? 1 : 3;
  const face = zDirection >= 0 ? 0 : 2;
  // Prefer an unobstructed projection on inner surfaces so a part behind a
  // separate silhouette run does not copy the outermost hand or leg.
  const sideVisible = side === 1 ? ix === horizontal.length - 1 : ix === 0;
  const faceVisible = face === 0 ? iz === lateral.length - 1 : iz === 0;
  if (sideVisible !== faceVisible) return sideVisible ? side : face;
  if (sideVisible && (headOn === side || headOn === face)) return headOn;
  // Normal and local surface direction together stabilize seams at necks, fingers
  // and nearly horizontal caps. Retain more frontal artwork on oblique surfaces.
  const sideScore = Math.abs(xDirection) + Math.max(0, nx * (side === 1 ? 1 : -1)) / 3;
  const faceScore = Math.abs(zDirection) + Math.max(0, nz * (face === 0 ? 1 : -1)) / 3;
  return sideScore > 1.45 * faceScore ? side : face;
}

function textureUv(point, view, index) {
  const [x, y, z] = point;
  const horizontal = [x, -z, -x, z][index];
  const clampTexel = (value, pixels) => Math.max(0.5 / pixels, Math.min(1 - 0.5 / pixels, value));
  return [
    ((index % 2) + clampTexel(0.5 + horizontal / view.aspect, view.width)) / 2,
    (Math.floor(index / 2) + clampTexel(0.5 - y, view.height)) / 2,
  ];
}

function extractSurface(volume, views) {
  const { x, y, z, field } = volume;
  const row = x.length;
  const slice = row * y.length;
  const points = [];
  const faces = [];
  const accumulated = [];
  const edgeVertices = new Map();
  const offsets = [0, 1, row, row + 1, slice, slice + 1, slice + row, slice + row + 1];
  const coordinates = index => [x[index % row], y[Math.floor(index / row) % y.length], z[Math.floor(index / slice)]];

  function crossing(a, b) {
    // Sorted grid edge IDs fit exactly in a JavaScript integer at these grid dimensions.
    const key = Math.min(a, b) * field.length + Math.max(a, b);
    const known = edgeVertices.get(key);
    if (known !== undefined) return known;
    const start = coordinates(a);
    const end = coordinates(b);
    const t = field[a] / (field[a] - field[b]);
    const index = points.length;
    points.push(start.map((value, axis) => value + t * (end[axis] - value)));
    accumulated.push([0, 0, 0]);
    edgeVertices.set(key, index);
    return index;
  }

  function triangle(a, b, c, outward) {
    const p = points[a], q = points[b], r = points[c];
    const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
    const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * outward[0] + ny * outward[1] + nz * outward[2] < 0) {
      [b, c] = [c, b];
      nx = -nx; ny = -ny; nz = -nz;
    }
    for (const index of [a, b, c]) {
      accumulated[index][0] += nx;
      accumulated[index][1] += ny;
      accumulated[index][2] += nz;
    }
    const headOn = 0.97 * Math.hypot(nx, ny, nz);
    let projection = null;
    if (Math.abs(nx) > headOn) projection = nx > 0 ? 1 : 3;
    if (Math.abs(nz) > headOn) projection = nz > 0 ? 0 : 2;
    faces.push({ indices: [a, b, c], headOn: projection });
  }

  // Every cube uses the same face diagonals. Adjacent tetrahedra reuse edge vertices,
  // including across cube boundaries and around concave or disconnected silhouettes.
  for (let iz = 0; iz + 1 < z.length; iz++) for (let iy = 0; iy + 1 < y.length; iy++) {
    for (let ix = 0; ix + 1 < x.length; ix++) {
      const base = ix + iy * row + iz * slice;
      const inside = field[base] > 0;
      if (offsets.every(offset => (field[base + offset] > 0) === inside)) continue;
      for (const tetrahedron of tetrahedra) {
        const inner = [], outer = [];
        for (const corner of tetrahedron) {
          const vertex = base + offsets[corner];
          (field[vertex] > 0 ? inner : outer).push(vertex);
        }
        if (!inner.length || !outer.length) continue;
        const from = coordinates(inner[0]);
        const to = coordinates(outer[0]);
        const outward = to.map((value, axis) => value - from[axis]);
        if (inner.length === 2) {
          const a = crossing(inner[0], outer[0]), b = crossing(inner[0], outer[1]);
          const c = crossing(inner[1], outer[1]), d = crossing(inner[1], outer[0]);
          triangle(a, b, c, outward);
          triangle(a, c, d, outward);
        } else {
          const [single, others] = inner.length === 1 ? [inner[0], outer] : [outer[0], inner];
          const [a, b, c] = others.map(vertex => crossing(vertex, single));
          triangle(a, b, c, outward);
        }
      }
      // A jagged mask may contain a very large number of small components. Retry
      // it on a coarser lattice before allocating a mesh beyond Studio's GLB budget.
      if (faces.length > 90000) return null;
    }
  }
  if (!faces.length) throw new Error('The four silhouettes have no shared volume at this resolution. Check the views and their alignment.');
  const positions = [], normals = [], uvs = [], indices = [];
  const atlasVertices = new Map();
  for (const normal of accumulated) {
    const length = Math.hypot(...normal);
    for (let axis = 0; axis < 3; axis++) normal[axis] /= length;
  }
  for (const face of faces) {
    const projection = textureProjection(points, face.indices, accumulated, volume, face.headOn);
    for (const point of face.indices) {
      const key = point * 4 + projection;
      let index = atlasVertices.get(key);
      if (index === undefined) {
        const normal = accumulated[point];
        index = positions.length / 3;
        atlasVertices.set(key, index);
        positions.push(...points[point]);
        normals.push(...normal);
        uvs.push(...textureUv(points[point], views[projection], projection));
      }
      indices.push(index);
    }
  }
  // Leave room in the 8 MiB GLB for the four-view texture atlas and metadata.
  if (positions.length / 3 * 32 + indices.length * 4 > 5 * 1024 * 1024) return null;
  return { positions, normals, uvs, indices };
}

/** Build a closed textured surface from aligned, tightly cropped front/left/back/right silhouettes. */
export function buildMultiviewSurface(input) {
  const views = readViews(input);
  for (let resolution = targetResolution; resolution >= 16; resolution /= 2) {
    const surface = extractSurface(createVolume(views, resolution), views);
    if (surface) return surface;
  }
  throw new Error('The combined silhouettes are too detailed for the Studio mesh budget.');
}

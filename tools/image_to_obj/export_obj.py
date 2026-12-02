"""Condition a Y-up triangle mesh and bake source vertex colors into a UV OBJ."""
import argparse
from contextlib import contextmanager
import json
import math
from pathlib import Path
import re
import shutil
import tempfile

import numpy as np
from PIL import Image, PngImagePlugin


class Groups:
    def __init__(self, n):
        self.parent = list(range(n))
        self.rank = [0] * n

    def find(self, a):
        while self.parent[a] != a:
            self.parent[a] = self.parent[self.parent[a]]
            a = self.parent[a]
        return a

    def join(self, a, b):
        a, b = self.find(a), self.find(b)
        if a == b:
            return
        if self.rank[a] < self.rank[b]:
            a, b = b, a
        self.parent[b] = a
        if self.rank[a] == self.rank[b]:
            self.rank[a] += 1


def _finite_array(a, label, columns):
    a = np.asarray(a)
    if a.ndim != 2 or a.shape[1] not in columns or not len(a) or a.dtype.kind not in "ifu":
        raise ValueError(f"{label} must be a nonempty numeric array with {columns} columns")
    a = np.asarray(a, dtype=np.float64)
    if not np.isfinite(a).all():
        raise ValueError(f"{label} contains nonfinite values")
    return a


def _clean(vertices, faces, colors):
    v = _finite_array(vertices, "vertices", (3,))
    c = _finite_array(colors, "colors", (3, 4))
    if len(c) != len(v) or np.min(c) < 0 or np.max(c) > 1:
        raise ValueError("colors must supply one unit-sRGB value in [0,1] per vertex")
    if c.shape[1] == 4 and np.any(c[:, 3] != 1):
        raise ValueError("nonopaque vertex colors require an opacity material")
    f = np.asarray(faces)
    if f.ndim != 2 or f.shape[1] != 3 or not len(f) or f.dtype.kind not in "iu":
        raise ValueError("faces must be a nonempty integer triangle index array")
    if f.min() < 0 or f.max() >= len(v):
        raise ValueError("face vertex index is out of bounds")
    f = f.astype(np.int64, copy=False)
    # Coincident positions share topology even when the source duplicates a
    # vertex for a color seam. Distinct positions are never tolerance-welded.
    unique, inverse = np.unique(v, axis=0, return_inverse=True)
    geometric = inverse.reshape(-1)[f]
    points = unique[geometric]
    with np.errstate(over="ignore", invalid="ignore"):
        a, b = points[:, 1] - points[:, 0], points[:, 2] - points[:, 0]
        extent = np.max(np.abs(np.stack([a, b])), axis=(0, 2))
    if not np.isfinite(extent).all():
        raise ValueError("mesh exceeds numerical coordinate range")
    norm = np.where(extent > 0, extent, 1)[:, None]
    cross = np.cross(a/norm, b/norm)
    keep = np.max(np.abs(cross), axis=1) > 32*np.finfo(np.float64).eps
    if not keep.any():
        raise ValueError("mesh has no nondegenerate triangles")
    used, compact = np.unique(geometric[keep], return_inverse=True)
    report = {
        "source_vertices": len(v), "source_faces": len(f),
        "removed_degenerate_faces": int((~keep).sum()),
        "unused_source_vertices": len(v) - len(np.unique(f[keep])),
        "coincident_source_vertices": len(v) - len(unique),
    }
    return unique[used], compact.reshape(-1, 3), c[f[keep], :3].copy(), report


def _topology(vertices, faces, face_colors):
    """Use shared geometric edges and complete vertex fans, independent of UVs."""
    count = len(faces)
    owners = {}
    for i, triangle in enumerate(faces.tolist()):
        for corner, a in enumerate(triangle):
            b = triangle[(corner+1) % 3]
            edge = (a, b) if a < b else (b, a)
            owners.setdefault(edge, []).append((i, corner, a < b))

    components, corners = Groups(count), Groups(3*count)
    neighbors = [[] for _ in faces]
    boundary_degree = np.zeros(len(vertices), dtype=np.int64)
    bad_vertices = set()
    boundary_count = bad_edges = source_winding_conflicts = 0
    regular = []
    for (lo, hi), incidence in owners.items():
        i, ic, forward = incidence[0]
        if len(incidence) == 1:
            boundary_count += 1
            boundary_degree[[lo, hi]] += 1
            continue
        for j, _, _ in incidence[1:]:
            components.join(i, j)
        if len(incidence) != 2:
            bad_edges += 1
            bad_vertices.update((lo, hi))
            continue
        j, jc, j_forward = incidence[1]
        flip_difference = forward == j_forward
        source_winding_conflicts += int(flip_difference)
        neighbors[i].append((j, flip_difference))
        neighbors[j].append((i, flip_difference))
        # Both endpoints need a single connected fan for a manifold vertex.
        ci = 3*i + ic
        di = 3*i + (ic+1) % 3
        cj = 3*j + jc
        dj = 3*j + (jc+1) % 3
        if flip_difference:
            corners.join(ci, cj)
            corners.join(di, dj)
        else:
            corners.join(ci, dj)
            corners.join(di, cj)
        regular.append((i, j, lo, hi, flip_difference))

    fan = {}
    for corner, vertex in enumerate(faces.ravel().tolist()):
        root = corners.find(corner)
        if fan.setdefault(vertex, root) != root:
            bad_vertices.add(vertex)
    bad_vertices.update(np.flatnonzero((boundary_degree != 0) & (boundary_degree != 2)).tolist())

    labels = np.array([components.find(i) for i in range(count)])
    _, labels = np.unique(labels, return_inverse=True)
    groups = int(labels.max()) + 1
    counts = np.bincount(labels)
    flips = np.full(count, -1, dtype=np.int8)
    conflicting = set()
    for i in range(count):
        if flips[i] >= 0:
            continue
        stack, region = [i], []
        flips[i] = 0
        while stack:
            j = stack.pop()
            region.append(j)
            for k, difference in neighbors[j]:
                expected = int(flips[j]) ^ difference
                if flips[k] < 0:
                    flips[k] = expected
                    stack.append(k)
                elif flips[k] != expected:
                    conflicting.add(int(labels[j]))
        # Preserve the source's global orientation, including internal cavity
        # shells. Only flip the minority necessary to repair local inconsistencies.
        if flips[region].sum() > len(region)/2:
            flips[region] ^= 1
    reverse = flips.astype(bool)
    faces[reverse] = faces[reverse][:, [0, 2, 1]]
    face_colors[reverse] = face_colors[reverse][:, [0, 2, 1]]
    conflicts_after = sum(bool(reverse[i] ^ reverse[j]) != diff for i, j, _, _, diff in regular)
    duplicate_count = count - len(np.unique(np.sort(faces, axis=1), axis=0))
    manifold = not (bad_edges or bad_vertices or duplicate_count)
    orientable = not conflicting
    topology = {
        "vertices": len(vertices), "faces": count, "edges": len(owners),
        "components": groups, "component_face_counts": counts.tolist(),
        "boundary_edges": boundary_count, "nonmanifold_edges": bad_edges,
        "nonmanifold_vertices": len(bad_vertices), "duplicate_faces": duplicate_count,
        "manifold": manifold, "orientable": orientable if manifold else None,
        "watertight": bool(manifold and orientable and boundary_count == 0),
        "source_winding_conflicts": source_winding_conflicts, "flipped_faces": int(reverse.sum()),
        "remaining_winding_conflicts": conflicts_after,
        "analysis": "Exact shared positions, edge incidence and vertex fans. Components use edge adjacency. Self-intersections are not evaluated.",
    }
    return topology, regular, labels


def _compact(v, f):
    used, indices = np.unique(f, return_inverse=True)
    return v[used], indices.reshape(-1, 3)


def _remove_specks(v, f, colors, labels, repairs):
    counts = np.bincount(labels)
    if len(counts) < 2:
        return v, f, colors
    anchor = int(counts.argmax())
    anchor_span = np.linalg.norm(np.ptp(v[f[labels == anchor]].reshape(-1, 3), axis=0))
    # Components are defined by edge adjacency; a shell touching the main
    # surface at a vertex is a pinch, not a detached speck.
    vertex_labels = np.repeat(labels, 3)
    first = np.full(len(v), int(labels.max())+1)
    last = np.zeros(len(v), dtype=first.dtype)
    np.minimum.at(first, f.ravel(), vertex_labels)
    np.maximum.at(last, f.ravel(), vertex_labels)
    shared = first != last
    keep = np.ones(len(f), dtype=bool)
    for group in np.flatnonzero(counts <= 12):
        if group == anchor:
            continue
        mask = labels == group
        if np.any(shared[f[mask]]):
            continue
        span = np.linalg.norm(np.ptp(v[f[mask]].reshape(-1, 3), axis=0))
        if span <= .01*anchor_span and counts[group] <= .01*counts[anchor]:
            keep[mask] = False
            repairs["removed_speck_components"] += 1
            repairs["removed_speck_faces"] += int(mask.sum())
    if not keep.all():
        v, f = _compact(v, f[keep])
        colors = colors[keep]
    return v, f, colors


def _boundary_data(f):
    edges, adjacency = {}, {}
    for i, tri in enumerate(f.tolist()):
        for corner, a in enumerate(tri):
            b = tri[(corner+1) % 3]
            edges.setdefault((min(a,b),max(a,b)), []).append((a,b,i,corner))
            adjacency.setdefault(a,set()).add(b)
            adjacency.setdefault(b,set()).add(a)
    # Reverse the source halfedge, so the cap travels each boundary edge in
    # the direction opposite the face already incident on it.
    walk = {inc[0][1]:inc[0][0] for inc in edges.values() if len(inc) == 1}
    loops = []
    while walk:
        start = next(iter(walk))
        loop = [start]
        vertex = walk.pop(start)
        while vertex != start:
            if vertex not in walk:
                raise ValueError("branched or inconsistently directed boundary")
            loop.append(vertex)
            vertex = walk.pop(vertex)
        loops.append(loop)
    return edges, adjacency, loops


def _cross2(a, b):
    return a[0]*b[1]-a[1]*b[0]


def _triangulate_loop(p):
    # Work in a tangent frame fitted to the entire loop, scaled to unit span.
    q = p-p.mean(axis=0)
    scale = np.linalg.norm(np.ptp(p, axis=0))
    q /= scale
    _, singular, axes = np.linalg.svd(q, full_matrices=False)
    if singular[1] < 1e-6 or np.max(np.abs(q@axes[2])) > .0125:
        raise ValueError("boundary is narrow or nonplanar")
    plane = q@axes[:2].T
    area = sum(_cross2(a,b) for a,b in zip(plane,np.roll(plane,-1,axis=0)))
    eps = 1.e-12
    if abs(area) < eps:
        raise ValueError("boundary has zero projected area")
    winding = 1 if area > 0 else -1

    def orientation(a,b,p):
        return _cross2(b-a,p-a)

    def meets(a,b,c,d):
        if np.any(np.maximum(np.minimum(a,b),np.minimum(c,d)) >
                  np.minimum(np.maximum(a,b),np.maximum(c,d))+eps):
            return False
        s, t = orientation(a,b,c), orientation(a,b,d)
        u, v = orientation(c,d,a), orientation(c,d,b)
        return min(s,t) <= eps and max(s,t) >= -eps and min(u,v) <= eps and max(u,v) >= -eps

    n = len(plane)
    for i in range(n):
        for j in range(i+1,n):
            if (i+1)%n == j or (j+1)%n == i:
                continue
            if meets(plane[i],plane[(i+1)%n],plane[j],plane[(j+1)%n]):
                raise ValueError("boundary crosses itself in the fitted plane")

    ring = list(range(n))
    triangles = []
    while len(ring) >= 3:
        for j,b in enumerate(ring):
            a,c = ring[j-1],ring[(j+1)%len(ring)]
            abc = (a,b,c)
            if winding*orientation(plane[a],plane[b],plane[c]) <= eps:
                continue
            if any(all(winding*orientation(plane[h],plane[k],plane[t]) >= -eps
                       for h,k in ((a,b),(b,c),(c,a))) for t in ring if t not in abc):
                continue
            triangles.append(abc)
            del ring[j]
            break
        else:
            raise ValueError("no nondegenerate ear preserves every boundary segment")
    return triangles


def _intersects(a, b, span):
    # Triangle/triangle separating axes include the coplanar edge normals.
    # Test slightly inset interiors: touching along existing shared vertices or
    # diagonals is expected and contributes no overlapping interior.
    a, b = a/span, b/span
    a += (a.mean(axis=0)-a)*1.e-7
    b += (b.mean(axis=0)-b)*1.e-7
    ea, eb = np.roll(a,-1,axis=0)-a, np.roll(b,-1,axis=0)-b
    na, nb = np.cross(ea[0],ea[1]), np.cross(eb[0],eb[1])
    axes = np.vstack((na, nb, np.cross(ea[:,None,:],eb).reshape(-1,3),
                      np.cross(ea,na),np.cross(eb,nb)))
    sizes = np.linalg.norm(axes,axis=1)
    axes = axes[sizes>1.e-15]/sizes[sizes>1.e-15,None]
    projections, other = a@axes.T, b@axes.T
    gap = np.maximum(projections.min(axis=0)-other.max(axis=0),
                     other.min(axis=0)-projections.max(axis=0))
    return not np.any(gap > 1.e-12)


def _close_boundaries(v, f, colors, labels, topology, repairs):
    if not topology["boundary_edges"]:
        return v, f, colors
    if not topology["manifold"] or not topology["orientable"] or topology["remaining_winding_conflicts"]:
        repairs["skipped"].append({"reason":"source boundary is nonmanifold or inconsistently orientable"})
        return v, f, colors
    edges, adj, loops = _boundary_data(f)
    bounds = {}
    weld = np.arange(len(v))
    v = v.copy()
    aperture = []
    for loop in loops:
        e = (min(loop[:2]),max(loop[:2]))
        component = int(labels[edges[e][0][2]])
        if component not in bounds:
            bounds[component] = np.linalg.norm(np.ptp(v[f[labels == component]].reshape(-1,3),axis=0))
        max_span = bounds[component]
        xyz = v[loop]
        span = np.linalg.norm(np.ptp(xyz,axis=0))
        if len(loop)>24 or span > .12*max_span:
            repairs["skipped"].append({"vertices":len(loop),"reason":"exceeds small-hole span or edge-count limit"})
            continue
        # A common meshing crack is a four-edge slit whose two tips are a few
        # floating-point ulps apart. Restrict welding to opposite vertices of
        # that one cycle and require the shared neighbor link to match exactly.
        zipped = False
        if len(loop)==4:
            for k in (0,1):
                a,b = loop[k],loop[k+2]
                other = {loop[(k+1)%4],loop[(k+3)%4]}
                edge_scale = min(np.linalg.norm(v[h]-v[t]) for h in (a,b) for t in other)
                gap = float(np.linalg.norm(v[a]-v[b]))
                if (gap <= min(max_span*1.e-6,edge_scale*2.e-4)
                        and b not in adj[a] and adj[a]&adj[b] == other):
                    v[a] += (v[b]-v[a])*.5
                    weld[b] = a
                    repairs["max_weld_displacement"] = max(repairs["max_weld_displacement"], gap*.5)
                    repairs["welded_seams"] += 1
                    zipped = True
                    break
        if not zipped:
            aperture.append((loop,span))

    f = weld[f]
    occupied = {tuple(sorted(int(weld[h]) for h in edge)) for edge in edges}
    triangles = v[f]
    bbox_min, bbox_max = triangles.min(axis=1), triangles.max(axis=1)
    additions, patch_colors = [], []
    # At a color seam, the cap corners inherit the color on the corresponding
    # boundary face; existing per-corner colors are never averaged or changed.
    for loop,span in aperture:
        try:
            patch = [[loop[i] for i in tri] for tri in _triangulate_loop(v[loop])]
            rim = {tuple(sorted((a,b))) for a,b in zip(loop,loop[1:]+loop[:1])}
            color_at = {}
            for a,b in zip(loop,loop[1:]+loop[:1]):
                _,_,face,corner = edges[(min(a,b),max(a,b))][0]
                color_at[a] = colors[face,(corner+1)%3]
            for tri in patch:
                for i,a in enumerate(tri):
                    edge = tuple(sorted((a,tri[(i+1)%3])))
                    if edge in occupied and edge not in rim:
                        raise ValueError("internal diagonal is already occupied")
                xyz = v[tri]
                low, high = xyz.min(axis=0),xyz.max(axis=0)
                near = np.all((bbox_max >= low)&(bbox_min <= high),axis=1)
                if any(_intersects(xyz-xyz[0],other-xyz[0],span) for other in triangles[near]):
                    raise ValueError("cap intersects the existing surface")
                if any(_intersects(xyz-xyz[0],v[item]-xyz[0],span) for item in additions):
                    raise ValueError("cap intersects another repair")
        except ValueError as error:
            repairs["skipped"].append({"vertices":len(loop),"reason":str(error)})
            continue
        additions.extend(patch)
        patch_colors.extend([[color_at[h] for h in tri] for tri in patch])
        repairs["capped_loops"] += 1
        repairs["added_faces"] += len(patch)
    if additions:
        f = np.vstack((f,additions))
        colors = np.concatenate((colors,patch_colors))
    v, f = _compact(v,f)
    return v, f, colors


def _normals(v, f, regular):
    # Scale coordinates relative to the mesh to keep area weighting well-behaved.
    delta = v - v[0]
    size = np.abs(delta).max()
    p = (delta/size)[f]
    area = np.cross(p[:, 1]-p[:, 0], p[:, 2]-p[:, 0])
    lengths = np.linalg.norm(area, axis=1)
    if not np.isfinite(lengths).all() or np.any(lengths <= 0):
        raise ValueError("mesh dynamic range is too large to compute face normals")
    normal = area/lengths[:, None]
    groups = Groups(3*len(f))
    # Average adjacent faces below the crease angle, never across disconnected
    # fans, a hard geometric crease or an ambiguous nonmanifold edge.
    crease = math.cos(math.radians(55))
    for i, j, a, b, _ in regular:
        if float(normal[i] @ normal[j]) < crease:
            continue
        for vertex in (a, b):
            ci = 0 if f[i, 0] == vertex else 1 if f[i, 1] == vertex else 2
            cj = 0 if f[j, 0] == vertex else 1 if f[j, 1] == vertex else 2
            groups.join(3*i+ci, 3*j+cj)
    _, ids = np.unique([groups.find(i) for i in range(3*len(f))], return_inverse=True)
    sums = np.zeros((int(ids.max())+1, 3))
    np.add.at(sums, ids, np.repeat(area, 3, axis=0))
    lengths = np.linalg.norm(sums, axis=1)
    zero = lengths <= 1e-300
    if zero.any():
        for corner in np.flatnonzero(zero[ids]):
            sums[ids[corner]] = normal[corner//3]
        lengths = np.linalg.norm(sums, axis=1)
    return sums/lengths[:, None], ids.reshape(-1, 3)


def _atlas(face_colors, requested, path):
    count = len(face_colors)
    grid = math.isqrt(count-1) + 1
    required = grid * 8  # 2-pixel padding and four interior texel centers per edge.
    size = max(requested, 1 << (required-1).bit_length()) if requested < required else requested
    if size > 8192:
        raise ValueError("mesh exceeds the 8192-pixel single-atlas budget at two pixels of padding")
    tile = size//grid
    pad = 2
    span = tile - 2*pad - 1
    y, x = np.mgrid[0:tile, 0:tile].astype(np.float32)
    u = np.maximum((x-pad)/span, 0)
    v = np.maximum((y-pad)/span, 0)
    outside = u+v > 1
    edge = np.clip((u-v+1)*.5, 0, 1)
    u[outside], v[outside] = edge[outside], 1-edge[outside]
    weight = np.stack((1-u-v, u, v), axis=-1).reshape(-1, 3)
    # Blend vertex colors in linear light and encode the result as sRGB PNG.
    srgb = face_colors.astype(np.float32)
    linear = np.where(srgb <= .04045, srgb/12.92, ((srgb+.055)/1.055)**2.4)
    pixels = np.zeros((size, size, 3), dtype=np.uint8)
    batch = max(1, 220000//(tile*tile))
    for row in range((count+grid-1)//grid):
        row_start = row*grid
        row_end = min(row_start+grid, count)
        for start in range(row_start, row_end, batch):
            stop = min(row_end, start+batch)
            # Explicit per-channel blending avoids dispatching a tiny dense
            # matrix multiplication per triangle to a threaded BLAS.
            value = np.einsum('pc,nck->npk', weight, linear[start:stop], optimize=False)
            value = np.clip(value, 0, 1)
            encoded = np.where(value <= .0031308, 12.92*value, 1.055*value**(1/2.4)-.055)
            rgb = np.rint(255*encoded).astype(np.uint8)
            stripe = rgb.reshape(stop-start, tile, tile, 3).transpose(1, 0, 2, 3)
            col = (start-row_start)*tile
            pixels[row*tile:(row+1)*tile, col:col+(stop-start)*tile] = stripe.reshape(tile, -1, 3)
    profile = PngImagePlugin.PngInfo()
    profile.add(b"sRGB", b"\x00")
    Image.fromarray(pixels).save(path, pnginfo=profile)
    cell = np.arange(count)
    origin_x = (cell % grid)*tile + pad + .5
    origin_y = (cell // grid)*tile + pad + .5
    uv = np.empty((count, 3, 2))
    uv[:, :, 0] = (origin_x[:, None] + [0, span, 0])/size
    uv[:, :, 1] = 1 - (origin_y[:, None] + [0, 0, span])/size
    return uv, {"width": size, "height": size, "requested_size": requested, "islands": count,
                "padding_pixels": pad, "encoding": "sRGB", "source": "supplied vertex colors",
                "mapping": "One padded UV island per face. Interior colors interpolate in linear light."}


@contextmanager
def _directory_lock(path):
    # Serialize publication on POSIX without adding a permanent file to the bundle.
    try:
        import fcntl
    except ImportError:  # Windows advisory locking uses lock-file byte ranges.
        import hashlib
        import msvcrt
        key = hashlib.sha256(str(path.resolve()).casefold().encode()).hexdigest()
        with (Path(tempfile.gettempdir())/("obj-export-"+key+".lock")).open("a+b") as handle:
            if handle.tell() == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            try:
                yield
            finally:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import os
        fd = os.open(path, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)


def _publish(stage, output, names):
    # Stage every byte first and keep the previous files until the whole change
    # succeeds. The JSON report is published last as the completion marker.
    with _directory_lock(output):
        replacements = []
        for name in names:
            target = output/name
            if target.exists():
                if not target.is_file():
                    raise ValueError(f"output target is not a file: {target}")
                shutil.copy2(target, stage/(name+".bak"))
        try:
            for name in names:
                (stage/name).replace(output/name)
                replacements.append(name)
        except OSError:
            for name in reversed(replacements):
                backup = stage/(name+".bak")
                if backup.exists():
                    backup.replace(output/name)
                else:
                    (output/name).unlink(missing_ok=True)
            raise


def export_mesh(vertices, faces, colors, output_dir, name, *, height=None, texture_size=1024, require_closed=False,
                repair_small_holes=False, drop_specks=False):
    """Write OBJ, MTL, baked sRGB albedo and topology report. Source arrays stay unchanged."""
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}", name):
        raise ValueError("name must be a portable filename stem containing letters, numbers, dots, dashes or underscores")
    if not isinstance(texture_size, (int, np.integer)) or isinstance(texture_size, bool) or not 8 <= texture_size <= 8192:
        raise ValueError("texture_size must be an integer between 8 and 8192")
    if height is not None and (not math.isfinite(height) or height <= 0):
        raise ValueError("target height must be finite and positive")
    v, f, face_colors, conditioning = _clean(vertices, faces, colors)
    topology, regular, labels = _topology(v, f, face_colors)
    source_topology = topology.copy()
    repairs = {"repair_small_holes": bool(repair_small_holes), "drop_specks": bool(drop_specks),
               "removed_speck_components": 0, "removed_speck_faces": 0, "welded_seams": 0,
               "max_weld_displacement": 0., "capped_loops": 0, "added_faces": 0, "skipped": []}
    if drop_specks:
        v, f, face_colors = _remove_specks(v, f, face_colors, labels, repairs)
        if repairs["removed_speck_components"]:
            topology, regular, labels = _topology(v, f, face_colors)
    if repair_small_holes:
        before = topology
        v, f, face_colors = _close_boundaries(v, f, face_colors, labels, topology, repairs)
        if repairs["welded_seams"] or repairs["capped_loops"]:
            topology, regular, labels = _topology(v, f, face_colors)
            if (not topology["manifold"] or not topology["orientable"] or topology["remaining_winding_conflicts"]
                    or topology["components"] != before["components"] or topology["boundary_edges"] >= before["boundary_edges"]):
                raise ValueError("repair failed topology verification; output withheld")
    if require_closed and not topology["watertight"]:
        raise ValueError("closed manifold required: "+json.dumps(topology, sort_keys=True))

    lo, hi = v.min(axis=0), v.max(axis=0)
    origin = np.array([lo[0]*.5 + hi[0]*.5, lo[1], lo[2]*.5 + hi[2]*.5])
    source_height = float(hi[1]-lo[1])
    if height is not None and source_height <= 0:
        raise ValueError("cannot scale a zero-height mesh to a target height")
    scale = float(height)/source_height if height is not None else 1.
    v = (v-origin)*scale
    if not math.isfinite(scale) or not np.isfinite(v).all():
        raise ValueError("scaled mesh exceeds numerical range")
    normals, normal_ids = _normals(v, f, regular)
    output = Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    names = [name+".obj", name+".mtl", name+"-albedo.png", name+"-report.json"]
    with tempfile.TemporaryDirectory(prefix=".mesh-stage-", dir=output) as tmp:
        stage = Path(tmp)
        uv, atlas = _atlas(face_colors, int(texture_size), stage/names[2])
        with (stage/names[0]).open("w", encoding="ascii", newline="\n") as obj:
            obj.write(f"# Y-up geometry; UV origin bottom left\nmtllib {names[1]}\no {name}\n")
            for point in v:
                obj.write("v %.17g %.17g %.17g\n" % tuple(point))
            for point in uv.reshape(-1, 2):
                obj.write("vt %.12g %.12g\n" % tuple(point))
            for normal in normals:
                obj.write("vn %.12g %.12g %.12g\n" % tuple(normal))
            obj.write("usemtl source_color\n")
            for i, triangle in enumerate(f):
                corners = [f"{triangle[j]+1}/{3*i+j+1}/{normal_ids[i,j]+1}" for j in range(3)]
                obj.write("f "+" ".join(corners)+"\n")
        (stage/names[1]).write_text(
            f"newmtl source_color\nKd 1 1 1\nKs 0 0 0\nd 1\nillum 1\nmap_Kd {names[2]}\n",
            encoding="ascii")
        report = {
            "schema": 1, "name": name, "files": dict(zip(("obj","mtl","albedo","report"), names)),
            "conditioning": conditioning, "topology": topology, "source_topology": source_topology,
            "repairs": repairs, "texture": atlas,
            "transform": {"up_axis": "+Y", "pivot": "bottom center of retained geometric bounds",
                          "source_pivot": origin.tolist(), "scale": scale, "target_height_m": float(height) if height is not None else None,
                          "units": "meters" if height is not None else "source units",
                          "bounds_min": v.min(axis=0).tolist(), "bounds_max": v.max(axis=0).tolist()},
            "normals": {"count": len(normals), "crease_degrees": 55, "winding": "Consistent source orientation preserved; local flips propagated across regular edges."},
        }
        (stage/names[3]).write_text(json.dumps(report, indent=2, allow_nan=False)+"\n", encoding="utf-8")
        _publish(stage, output, names)
    return report


def export_npz(input_path, output_dir, name, **options):
    source = Path(input_path).resolve()
    if source.suffix.lower() != ".npz":
        raise ValueError("input must be an NPZ file")
    with np.load(source, allow_pickle=False) as bundle:
        if not {"vertices", "faces", "colors"}.issubset(bundle.files):
            raise ValueError("NPZ must contain vertices, faces and colors")
        return export_mesh(bundle["vertices"], bundle["faces"], bundle["colors"], output_dir, name, **options)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--height", type=float, help="target Y height in meters; default preserves source units")
    parser.add_argument("--texture-size", type=int, default=1024, help="preferred size; grows to retain island padding")
    parser.add_argument("--require-closed", action="store_true", help="reject open or nonmanifold candidates")
    parser.add_argument("--repair-small-holes", action="store_true",
                        help="weld paired microscopic slit tips and triangulate small simple near-planar apertures")
    parser.add_argument("--drop-specks", action="store_true",
                        help="discard secondary components of at most 12 triangles, 1%% of the main face count and 1%% of its span")
    args = parser.parse_args()
    try:
        report = export_npz(args.input, args.out, args.name, height=args.height,
                            texture_size=args.texture_size, require_closed=args.require_closed,
                            repair_small_holes=args.repair_small_holes, drop_specks=args.drop_specks)
    except (ValueError, OSError, TypeError) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

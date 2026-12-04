"""Render registered RGB, binary silhouettes and camera-space depth from a real mesh.

    python render_asset.py model.glb object.npz --size 96 --views 6 --seed 123

The first four orthographic cameras see Blender -Y, +X, +Y and -X (front,
left profile, back and right profile after glTF import). Depth is normalized
within the projected bounds of the object per view, with larger values closer.
Camera transforms and depth bounds are in the normalized Blender world frame.
"""
import argparse
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

FORMATS = {'.glb', '.gltf', '.obj', '.ply', '.stl', '.fbx', '.usd', '.usda', '.usdc', '.usdz'}
USD_FORMATS = {'.usd', '.usda', '.usdc', '.usdz'}
MAX_TRIANGLES = 2_000_000
MAX_DIMENSION = 256
MAX_VIEWS = 24


def render_asset(input_path, output_path, *, size=96, views=6, seed=0, timeout=240):
    """Write a complete, atomically replaced NPZ. Requires a local Blender executable."""
    source = Path(input_path).resolve(strict=True)
    destination = Path(output_path).resolve()
    if source.suffix.lower() not in FORMATS or destination.suffix.lower() != '.npz':
        raise ValueError('Choose a supported mesh input and an .npz output.')
    if not (24 <= size <= MAX_DIMENSION and 4 <= views <= MAX_VIEWS and timeout > 0):
        raise ValueError('Rendering supports 24–256 pixels, 4–24 views, and a positive timeout.')
    binary = shutil.which(os.environ.get('BLENDER_BIN', 'blender'))
    if not binary:
        raise RuntimeError('Install Blender with Cycles or set BLENDER_BIN to its executable.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='plitz-render-') as work:
        work = Path(work)
        staged = work / 'object.npz'

        deadline = time.monotonic() + timeout

        def remaining():
            return max(0.01, deadline - time.monotonic())

        def invoke(asset):
            command = [binary, '--background', '--factory-startup', '--disable-autoexec',
                       '--threads', str(min(4, os.cpu_count() or 1)), '--python-exit-code', '3',
                       '--python', str(Path(__file__).resolve()), '--', str(asset), str(staged),
                       '--size', str(size), '--views', str(views), '--seed', str(seed)]
            log = work / 'blender.log'
            with log.open('wb') as handle:
                result = subprocess.run(command, stdout=handle, stderr=subprocess.STDOUT, timeout=remaining())
            if result.returncode:
                with log.open('rb') as handle:
                    handle.seek(max(0, log.stat().st_size - 4000))
                    return handle.read().decode(errors='replace')
            if not staged.is_file():
                raise RuntimeError('Blender exited without producing the object training views.')
            return None

        log = invoke(source)
        if log and source.suffix.lower() in USD_FORMATS and 'PLITZ_USD_IMPORTER_MISSING' in log:
            converter = Path(__file__).with_name('usd_mesh.py')
            subprocess.run([sys.executable, str(converter), str(source), str(work)],
                           check=True, timeout=remaining())
            log = invoke(work / 'converted.obj')
        if log:
            raise RuntimeError(f'Could not render {source.name}:\n{log}')
        # Network-mounted outputs receive only the completed archive. A sibling
        # temporary file permits atomic publication even across filesystems.
        with tempfile.TemporaryDirectory(prefix='.plitz-save-', dir=destination.parent) as publish:
            complete = Path(publish) / destination.name
            shutil.copyfile(staged, complete)
            os.replace(complete, destination)
    return destination


def import_asset(bpy, source):
    extension = source.suffix.lower()
    if extension in {'.glb', '.gltf'}:
        result = bpy.ops.import_scene.gltf(filepath=str(source))
    elif extension == '.obj':
        if 'obj_import' in dir(bpy.ops.wm):
            result = bpy.ops.wm.obj_import(filepath=str(source))
        else:
            result = bpy.ops.import_scene.obj(filepath=str(source))
    elif extension == '.ply':
        if 'ply_import' in dir(bpy.ops.wm):
            result = bpy.ops.wm.ply_import(filepath=str(source))
        else:
            result = bpy.ops.import_mesh.ply(filepath=str(source))
    elif extension == '.stl':
        if 'stl_import' in dir(bpy.ops.wm):
            result = bpy.ops.wm.stl_import(filepath=str(source))
        else:
            result = bpy.ops.import_mesh.stl(filepath=str(source))
    elif extension == '.fbx':
        result = bpy.ops.import_scene.fbx(filepath=str(source), use_anim=False)
    elif extension in USD_FORMATS:
        if not getattr(bpy.app.build_options, 'usd', False):
            raise RuntimeError('PLITZ_USD_IMPORTER_MISSING')
        op = bpy.ops.wm.usd_import
        options = {k: False for k in ('import_guide', 'import_proxy', 'import_cameras', 'import_lights')
                   if k in op.get_rna_type().properties}
        result = op(filepath=str(source), **options)
    else:
        raise ValueError(f'Unsupported geometry format {extension}')
    if 'FINISHED' not in result:
        raise RuntimeError(f'Blender could not import {source.name}')


def scene_bounds(bpy, np, Vector):
    corners = []
    triangles = 0
    graph = bpy.context.evaluated_depsgraph_get()
    for instance in graph.object_instances:
        obj = instance.object
        if obj.type != 'MESH' or obj.hide_render or not obj.data.polygons:
            continue
        triangles += len(obj.data.loops) - 2 * len(obj.data.polygons)
        if triangles > MAX_TRIANGLES or len(corners) >= 8 * 100_000:
            raise ValueError('Imported scene exceeds the mesh rendering budget.')
        corners.extend(tuple(instance.matrix_world @ Vector(p)) for p in obj.bound_box)
    values = np.asarray(corners, dtype=np.float64)
    if not triangles or not np.isfinite(values).all():
        raise ValueError('No finite, visible mesh in the imported asset.')
    minimum, maximum = values.min(axis=0), values.max(axis=0)
    center = (minimum + maximum) / 2
    radius = float(np.linalg.norm((maximum - minimum) / 2))
    if not math.isfinite(radius) or radius <= 1e-12:
        raise ValueError('Mesh bounds have zero extent.')
    return (values - center) / radius, center, radius


def setup_scene(bpy, size, world_transform):
    scene = bpy.context.scene
    for obj in list(scene.objects):
        if obj.type in ('CAMERA', 'LIGHT'):
            bpy.data.objects.remove(obj, do_unlink=True)
    roots = [obj for obj in scene.objects if obj.parent is None]
    group = bpy.data.objects.new('Plitz normalized geometry', None)
    scene.collection.objects.link(group)
    for obj in roots:
        obj.parent = group
    group.matrix_world = world_transform
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 3
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 2
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.view_settings.view_transform = 'Standard'
    scene.world = bpy.data.worlds.new('Diffuse environment')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (0.8, 0.8, 0.8, 1)
    light = bpy.data.lights.new('Key', 'SUN')
    light.energy = 1.6
    sun = bpy.data.objects.new('Key', light)
    scene.collection.objects.link(sun)
    sun.rotation_euler = (0.5, -0.6, -0.4)
    camera = bpy.data.cameras.new('Orthographic labels')
    camera.type = 'ORTHO'
    camera.clip_start, camera.clip_end = 0.05, 8
    scene.camera = bpy.data.objects.new('Orthographic labels', camera)
    scene.collection.objects.link(scene.camera)
    scene.view_layers[0].use_pass_z = True
    scene.use_nodes = True
    nodes = scene.node_tree.nodes
    nodes.clear()
    layers = nodes.new('CompositorNodeRLayers')
    color = nodes.new('CompositorNodeComposite')
    output = nodes.new('CompositorNodeOutputFile')
    output.format.file_format = 'OPEN_EXR'
    output.format.color_depth = '32'
    output.format.color_mode = 'RGB'
    output.file_slots[0].path = 'depth'
    scene.node_tree.links.new(layers.outputs['Image'], color.inputs[0])
    scene.node_tree.links.new(layers.outputs['Depth'], output.inputs[0])
    return scene, output


def read_pixels(bpy, np, path, size, raw=False):
    image = bpy.data.images.load(str(path), check_existing=False)
    try:
        if raw:
            image.colorspace_settings.name = 'Non-Color'
        values = np.empty(size * size * 4, np.float32)
        image.pixels.foreach_get(values)
        return values.reshape(size, size, 4)[::-1]
    finally:
        bpy.data.images.remove(image)


def background(np, rng, size, index):
    first, second = rng.uniform(0.05, 0.9, size=(2, 3)).astype(np.float32)
    if index % 4 == 0:
        return np.broadcast_to(first, (size, size, 3))
    y, x = np.mgrid[0:size, 0:size]
    if index % 4 == 1:
        weights = ((x + y) / (2 * (size - 1)))[..., None]
    elif index % 4 == 2:
        tile = max(4, size // 7)
        weights = ((x // tile + y // tile) % 2)[..., None]
    else:
        weights = (0.5 + 0.25 * np.cos(x * 0.13) + 0.25 * np.sin(y * 0.19))[..., None]
    return (1 - weights) * first + weights * second


def generate(args):
    import bpy
    import numpy as np
    from mathutils import Matrix, Vector

    source, dest = Path(args.input), Path(args.output)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import_asset(bpy, source)
    corners, center, radius = scene_bounds(bpy, np, Vector)
    transform = Matrix.Scale(1 / radius, 4) @ Matrix.Translation(Vector(-center))
    scene, z_output = setup_scene(bpy, args.size, transform)
    z_output.base_path = str(dest.parent)
    scene.render.filepath = str(dest.parent / 'rgb.png')
    rng = np.random.default_rng(args.seed)
    cameras = [(i * math.pi / 2, 0.0) for i in range(4)]
    for i in range(args.views - 4):
        cameras.append((math.pi * (0.25 + i * (3 - math.sqrt(5))),
                        math.radians(float(rng.uniform(-18, 32)))))
    # Use the same framing on every camera so scale stays comparable across views.
    poses = []
    max_extent = 0.0
    for azimuth, elevation in cameras:
        axis = Vector((math.sin(azimuth) * math.cos(elevation),
                       -math.cos(azimuth) * math.cos(elevation), math.sin(elevation)))
        orientation = (-axis).to_track_quat('-Z', 'Y')
        rotation = np.asarray(orientation.to_matrix())
        projected = corners @ rotation
        max_extent = max(max_extent, float(np.abs(projected[:, :2]).max()))
        poses.append((axis, orientation, projected))
    scene.camera.data.ortho_scale = max(1e-5, 2.18 * max_extent)
    colors, masks, depths, ranges, matrices = [], [], [], [], []
    for i, (axis, orientation, projected) in enumerate(poses):
        scene.camera.location = axis * 3
        scene.camera.rotation_euler = orientation.to_euler()
        bpy.context.view_layer.update()
        scene.cycles.seed = int(args.seed % (2**30)) + i
        bpy.ops.render.render(write_still=True)
        rgba = read_pixels(bpy, np, scene.render.filepath, args.size)
        z = read_pixels(bpy, np, dest.parent / 'depth0001.exr', args.size, raw=True)[:, :, 0]
        near, far = 3 - float(projected[:, 2].max()), 3 - float(projected[:, 2].min())
        inside = (rgba[:, :, 3] >= 0.5) & np.isfinite(z) & (z >= near - 0.02) & (z <= far + 0.02)
        normalized = np.zeros(z.shape, dtype=np.float32)
        if far - near > 1e-5:
            normalized[inside] = np.clip((far - z[inside]) / (far - near), 0, 1)
        else:
            normalized[inside] = 0.5
        foreground = np.clip(rgba[:, :, :3], 0, 1)
        foreground = np.where(foreground <= 0.0031308, 12.92 * foreground,
                              1.055 * foreground ** (1 / 2.4) - 0.055)
        alpha = rgba[:, :, 3:4]
        composite = foreground * alpha + background(np, rng, args.size, i) * (1 - alpha)
        colors.append(np.uint8(np.clip(composite * 255 + 0.5, 0, 255)))
        masks.append(inside.astype(np.uint8) * 255)
        depths.append(normalized)
        ranges.append([near, far])
        matrices.append(np.asarray(scene.camera.matrix_world).copy())
    if not any(mask.any() for mask in masks):
        raise ValueError('No visible mesh pixels in the rendered views.')
    with dest.open('wb') as out:
        np.savez_compressed(out, rgb=np.stack(colors), mask=np.stack(masks), depth=np.stack(depths),
                            camera_to_world=np.float32(matrices), depth_near_far=np.float32(ranges),
                            ortho_scale=np.float32(scene.camera.data.ortho_scale),
                            source_center=center, source_radius=np.float64(radius))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input')
    parser.add_argument('output')
    parser.add_argument('--size', type=int, default=96)
    parser.add_argument('--views', type=int, default=6)
    parser.add_argument('--seed', type=int, default=0)
    parser.add_argument('--timeout', type=float, default=240)
    if '--' in sys.argv:
        generate(parser.parse_args(sys.argv[sys.argv.index('--') + 1:]))
    else:
        args = parser.parse_args()
        render_asset(args.input, args.output, size=args.size, views=args.views,
                     seed=args.seed, timeout=args.timeout)

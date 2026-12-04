"""Convert visible static OpenUSD meshes to OBJ for Blender builds without USD."""
import argparse
from pathlib import Path
import shutil


def convert_usd_meshes(source, work):
    try:
        from pxr import Usd, UsdGeom, UsdShade
    except ImportError as exc:
        raise RuntimeError('This Blender build needs pip install usd-core to read OpenUSD.') from exc
    stage = Usd.Stage.Open(str(source))
    if not stage:
        raise ValueError(f'Could not open OpenUSD stage {source.name}')
    cache = UsdGeom.XformCache()
    z_up = UsdGeom.GetStageUpAxis(stage) == UsdGeom.Tokens.z
    obj = work / 'converted.obj'
    mtl = work / 'converted.mtl'
    materials = {}
    textures = {}
    vertices = texcoords = triangles = 0

    def get_material(binding, display, handle):
        material = binding.ComputeBoundMaterial()[0]
        key = (str(material.GetPath()) if material else '', tuple(display))
        if key in materials:
            return materials[key]
        name = f'mat{len(materials)}'
        materials[key] = name
        color, opacity, texture = display, 1, None
        if material:
            shader = material.ComputeSurfaceSource()[0]
            if shader:
                diffuse = shader.GetInput('diffuseColor')
                if diffuse:
                    color = diffuse.Get() or color
                    connection = diffuse.GetConnectedSource()
                    if connection:
                        upstream = UsdShade.Shader(connection[0].GetPrim())
                        file_input = upstream.GetInput('file') if upstream else None
                        asset = file_input.Get() if file_input else None
                        if asset and asset.resolvedPath:
                            texture = Path(asset.resolvedPath)
                alpha = shader.GetInput('opacity')
                if alpha and alpha.Get() is not None:
                    opacity = float(alpha.Get())
        handle.write(f'newmtl {name}\nKd {color[0]:.7g} {color[1]:.7g} {color[2]:.7g}\nd {opacity:.7g}\n')
        if texture and texture.is_file() and texture.suffix.lower() in {'.png', '.jpg', '.jpeg', '.tif', '.webp'}:
            if texture not in textures:
                if texture.stat().st_size > 64 * 1024 * 1024:
                    raise ValueError('USD diffuse texture exceeds the 64 MiB rendering budget.')
                target = f'color{len(textures)}{texture.suffix.lower()}'
                shutil.copyfile(texture, work / target)
                textures[texture] = target
            handle.write(f'map_Kd {textures[texture]}\n')
        return name

    with obj.open('w', encoding='utf-8') as output, mtl.open('w', encoding='utf-8') as library:
        output.write(f'mtllib {mtl.name}\n')
        for prim in Usd.PrimRange.Stage(stage, Usd.TraverseInstanceProxies()):
            if not prim.IsA(UsdGeom.Boundable):
                continue
            imageable = UsdGeom.Imageable(prim)
            if imageable.ComputeVisibility() == 'invisible' or imageable.ComputePurpose() in ('guide', 'proxy'):
                continue
            if not prim.IsA(UsdGeom.Mesh):
                raise ValueError(f'Fallback renderer requires polygon meshes, found visible {prim.GetTypeName()} at {prim.GetPath()}')
            mesh = UsdGeom.Mesh(prim)
            points = mesh.GetPointsAttr().Get()
            counts = mesh.GetFaceVertexCountsAttr().Get()
            indices = mesh.GetFaceVertexIndicesAttr().Get()
            if not points or not counts or not indices:
                continue
            if sum(counts) != len(indices) or min(indices) < 0 or max(indices) >= len(points):
                raise ValueError(f'Invalid USD polygon indices at {prim.GetPath()}')
            triangles += sum(max(count - 2, 0) for count in counts)
            if triangles > 2_000_000 or vertices + len(points) > 4_000_000:
                raise ValueError('USD mesh exceeds the rendering budget.')
            matrix = cache.GetLocalToWorldTransform(prim)
            reverse = (mesh.GetOrientationAttr().Get() == 'leftHanded') != (matrix.GetDeterminant3() < 0)
            output.write(f'o mesh{vertices}\n')
            for point in points:
                x, y, z = matrix.Transform(tuple(point))
                if z_up:
                    y, z = z, -y
                output.write(f'v {x:.9g} {y:.9g} {z:.9g}\n')
            st = UsdGeom.PrimvarsAPI(prim).FindPrimvarWithInheritance('st')
            uv = st.ComputeFlattened() if st else None
            interpolation = st.GetInterpolation() if st else None
            if uv:
                for u, v in uv:
                    output.write(f'vt {u:.8g} {v:.8g}\n')
            display = mesh.GetDisplayColorPrimvar().ComputeFlattened()
            display = display[0] if display else (0.64, 0.64, 0.64)
            binding = UsdShade.MaterialBindingAPI(prim)
            default = get_material(binding, display, library)
            per_face = {}
            for subset in binding.GetMaterialBindSubsets():
                name = get_material(UsdShade.MaterialBindingAPI(subset.GetPrim()), display, library)
                per_face.update(dict.fromkeys(subset.GetIndicesAttr().Get() or [], name))
            holes = set(mesh.GetHoleIndicesAttr().Get() or [])
            previous = None
            cursor = 0
            for face, count in enumerate(counts):
                if face not in holes and count >= 3:
                    name = per_face.get(face, default)
                    if name != previous:
                        output.write(f'usemtl {name}\n')
                        previous = name
                    corners = []
                    for corner in range(cursor, cursor + count):
                        vertex = indices[corner]
                        token = str(1 + vertices + vertex)
                        if uv:
                            uv_index = {'faceVarying': corner, 'uniform': face, 'constant': 0,
                                        'vertex': vertex, 'varying': vertex}.get(interpolation)
                            if uv_index is None or uv_index >= len(uv):
                                raise ValueError(f'Invalid st texture coordinates at {prim.GetPath()}')
                            token += f'/{1 + texcoords + uv_index}'
                        corners.append(token)
                    if reverse:
                        corners.reverse()
                    output.write('f ' + ' '.join(corners) + '\n')
                cursor += count
            vertices += len(points)
            texcoords += len(uv) if uv else 0
    if not triangles:
        raise ValueError('No visible polygon meshes in the OpenUSD stage.')
    return obj


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('work', type=Path)
    args = parser.parse_args()
    convert_usd_meshes(args.source, args.work)

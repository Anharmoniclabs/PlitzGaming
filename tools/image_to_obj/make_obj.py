"""Generate a textured Wavefront object from one image, or finish a cached reconstruction."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import sys


HERE = Path(__file__).resolve().parent


def run(script, *args, env=None):
    subprocess.run([sys.executable, str(HERE / script), *map(str, args)], check=True, env=env)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--image', type=Path, help='one character or prop, preferably a transparent PNG')
    source.add_argument('--from-raw', type=Path, help='existing Y-up NPZ with vertices, faces and colors')
    parser.add_argument('--out', type=Path, required=True, help='folder for the OBJ, material, texture, report and working mesh')
    parser.add_argument('--name', default='asset', help='portable asset filename without extension')
    parser.add_argument('--cache', type=Path, default=Path.home() / '.cache/plitz-triposr')
    parser.add_argument('--device', choices=['auto','cpu','cuda'], default='auto')
    parser.add_argument('--resolution', type=int, default=128, help='marching-cubes grid, 32 through 256')
    parser.add_argument('--texture-size', type=int, default=1024)
    parser.add_argument('--height', type=float, help='requested real-world object height in metres')
    parser.add_argument('--front-detail', action='store_true', help='fit source artwork onto the visible front of the finished UV texture')
    parser.add_argument('--reference', type=Path, help='transparent front reference to use with --from-raw --front-detail')
    parser.add_argument('--remove-background', action='store_true', help='run local foreground segmentation before inference')
    parser.add_argument('--repair-small-holes', action='store_true', help='repair eligible short boundary cycles')
    parser.add_argument('--drop-specks', action='store_true', help='remove eligible tiny detached components')
    parser.add_argument('--require-closed', action='store_true', help='only publish candidates passing the closed manifold checks')
    args = parser.parse_args()
    path = (args.image or args.from_raw).expanduser().resolve()
    if not path.is_file():
        parser.error('input file does not exist')
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}', args.name):
        parser.error('use a portable filename stem for --name')
    if not 32 <= args.resolution <= 256 or not 8 <= args.texture_size <= 8192:
        parser.error('resolution or texture size outside supported range')
    if args.height is not None and not 0 < args.height < float('inf'):
        parser.error('height must be finite and positive')
    if args.from_raw and args.front_detail and not args.reference:
        parser.error('--from-raw --front-detail requires a transparent --reference image')
    if args.reference and (not args.reference.is_file() or not args.front_detail):
        parser.error('--reference needs a readable image and --front-detail')
    if args.from_raw and args.remove_background:
        parser.error('--remove-background applies to image inputs')
    out = args.out.expanduser().resolve()
    cache = args.cache.expanduser().resolve()
    out.mkdir(parents=True,exist_ok=True)
    env = os.environ.copy()
    if args.image:
        work = out / (args.name + '-reconstruction')
        if work.exists():
            parser.error('this image run already has a working directory. Use --from-raw on its surface.npz or choose a fresh output folder.')
        if not (cache / 'setup.json').exists():
            run('setup_triposr.py', '--cache', cache)
        work.mkdir()
        if args.remove_background:
            masked = work / 'foreground.png'
            run('matte.py', path, masked, '--cache', cache)
            path = masked
        raw = work / 'surface.npz'
        run('infer.py', '--image', path, '--out', raw, '--cache', cache,
            '--device', args.device, '--resolution', args.resolution)
    else:
        raw = path
    if (cache / 'python').is_dir():
        env['PYTHONPATH'] = os.pathsep.join(filter(None,[str(cache / 'python'),env.get('PYTHONPATH')]))
    opts = ['--out',out,'--name',args.name,'--texture-size',args.texture_size]
    if args.height is not None:
        opts.extend(['--height',args.height])
    if args.require_closed:
        opts.append('--require-closed')
    if args.drop_specks:
        opts.append('--drop-specks')
    if args.repair_small_holes:
        opts.append('--repair-small-holes')
    if not args.front_detail:
        run('export_obj.py',raw,*opts,env=env)
    else:
        reference = args.reference.resolve() if args.reference else path
        # Publish OBJ, MTL, report and texture as the same revision. Even when
        # multiple exports target a folder, one cannot recolor another's mesh.
        with tempfile.TemporaryDirectory(prefix='.front-bake-',dir=out) as tmp:
            stage = Path(tmp)
            opts[1] = stage
            run('export_obj.py',raw,*opts,env=env)
            obj = stage / (args.name+'.obj')
            albedo = stage / (args.name+'-albedo.png')
            report = stage / (args.name+'-report.json')
            record = json.loads(report.read_text())
            camera = stage / 'source-camera.json'
            candidate = stage / 'projected.png'
            try:
                run('fit_camera.py',obj,reference,'--out',camera,env=env)
                run('project_front.py',obj,albedo,reference,'--calibration',camera,'--out',candidate,env=env)
            except subprocess.CalledProcessError:
                record['front_detail_status']='rejected; reconstructed colors retained'
                print('Front detail could not be applied. The material uses reconstructed colors.',file=sys.stderr)
            else:
                record['front_projection']=json.loads((stage/'projected-projection.json').read_text())
                record['texture']['source']='Inferred base color with visibility-tested artwork on the front'
                candidate.replace(albedo)
            report.write_text(json.dumps(record,indent=2)+'\n')
            if (cache/'python').is_dir():
                sys.path.insert(0,str(cache/'python'))
            from export_obj import _publish
            _publish(stage,out,[obj.name,args.name+'.mtl',albedo.name,report.name])
    print('Open ' + str(out / (args.name + '.obj')) + ' together with its .mtl and albedo PNG.')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(exc.returncode)

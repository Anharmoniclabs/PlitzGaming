"""Build the standalone, source-only desktop kit and an equivalent Colab notebook."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import zipfile


HERE = Path(__file__).resolve().parent
NAME = 'Plitz-Image-to-OBJ'
FILES = ('make_obj.py', 'setup_triposr.py', 'requirements-triposr.txt', 'infer.py', 'matte.py',
         'export_obj.py', 'project_front.py', 'fit_camera.py', 'studio_server.py', 'generator.html', 'README.md')


def archive(source_files):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as z:
        for name in source_files:
            info = zipfile.ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            z.writestr(info, (HERE / name).read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    return buffer.getvalue()


def notebook(kit):
    cells = []

    def md(s):
        cells.append({'cell_type':'markdown','metadata':{},'source':s.splitlines(True)})

    def code(s):
        cells.append({'cell_type':'code','metadata':{},'execution_count':None,'outputs':[], 'source':s.splitlines(True)})

    md('# Plitz · Image to OBJ\nChoose a clear picture of one character or prop. Run the cells in order. The notebook downloads the official TripoSR weights into this runtime and performs inference here. Uploading a picture to Colab sends it to your Google runtime. For private offline inference, use the downloadable local Python kit. An OBJ carries static geometry and UVs. Keep the MTL and PNG beside it.')
    md('## 1. Prepare the model\nA CUDA GPU is optional. Initial setup downloads approximately 1.7 GB of model weights, plus dependencies. Later images reuse the setup while this runtime exists.')
    archive_str = base64.b64encode(kit).decode()
    code('from pathlib import Path\nimport base64, hashlib, io, subprocess, sys, zipfile\n'
         'kit = base64.b64decode(' + repr(archive_str) + ')\n'
         'assert hashlib.sha256(kit).hexdigest() == ' + repr(hashlib.sha256(kit).hexdigest()) + '\n'
         'tools = Path("/content/plitz-image-tools"); tools.mkdir(exist_ok=True, parents=True)\n'
         'with zipfile.ZipFile(io.BytesIO(kit)) as z:\n    z.extractall(tools)\n'
         'cache = Path("/content/plitz-model-cache")\n'
         'subprocess.run([sys.executable,str(tools/"setup_triposr.py"),"--cache",str(cache)],check=True)')
    md('## 2. Choose your picture\nUse a full silhouette with the feet, hair and hands in frame. A transparent PNG works best. Enable background removal in the next cell for a photograph.')
    code('from google.colab import files\n'
         'uploaded = files.upload()\n'
         'if len(uploaded) != 1: raise ValueError("Select exactly one picture.")\n'
         'from uuid import uuid4\n'
         'job = Path("/content/plitz-objects") / uuid4().hex[:10]; job.mkdir(parents=True)\n'
         'name, data = next(iter(uploaded.items())); image = job / ("input"+Path(name).suffix.lower()); image.write_bytes(data)\n'
         'from IPython.display import display\nfrom PIL import Image\n'
         'with Image.open(image) as im:\n    im.thumbnail((420,420)); display(im)')
    md('## 3. Generate the mesh\nSet its height in metres. A strict closed-surface check can reject difficult inputs. The raw surface is retained for inspection or another export without repeating inference.')
    code('height_metres = 1.75 # @param {type:"number"}\n'
         'remove_background = False # @param {type:"boolean"}\n'
         'front_detail = True # @param {type:"boolean"}\n'
         'require_watertight = True # @param {type:"boolean"}\n'
         'out = job / "output"\n'
         'opts = ["--cache",str(cache),"--out",str(out),"--name","asset","--height",str(height_metres),"--repair-small-holes"]\n'
         'raw = out / "asset-reconstruction" / "surface.npz"\n'
         'if raw.is_file(): opts += ["--from-raw",str(raw)]\n'
         'else:\n    opts += ["--image",str(image)]\n    if remove_background: opts.append("--remove-background")\n'
         'if front_detail:\n    opts.append("--front-detail")\n    if raw.is_file():\n        matte = raw.parent/"foreground.png"; opts += ["--reference",str(matte if matte.is_file() else image)]\n'
         'if require_watertight: opts.append("--require-closed")\n'
         'subprocess.run([sys.executable,str(tools/"make_obj.py"),*opts],check=True)')
    md('## 4. Download and play\nUnzip the result and select the OBJ, MTL and albedo PNG together in Plitz Asset Studio. Rotate the model to inspect the back and profile. **Use in game** places a static display model in a game with the studio integration.')
    code('bundle = job / "Plitz-OBJ-asset.zip"\n'
         'with zipfile.ZipFile(bundle,"w",zipfile.ZIP_DEFLATED) as z:\n'
         '    for name in ("asset.obj","asset.mtl","asset-albedo.png","asset-report.json"):\n        z.write(out/name,name)\n'
         'files.download(str(bundle))')
    for i,c in enumerate(cells):
        c['id']='plitz-'+str(i)
    return {'nbformat':4,'nbformat_minor':5,'metadata':{'kernelspec':{'display_name':'Python 3','name':'python3'},'language_info':{'name':'python'}},'cells':cells}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('destination',type=Path)
    args=p.parse_args()
    args.destination.mkdir(parents=True,exist_ok=True)
    kit=archive(FILES)
    (args.destination/(NAME+'.zip')).write_bytes(kit)
    (args.destination/(NAME+'.ipynb')).write_text(json.dumps(notebook(kit),indent=1)+'\n')


if __name__ == '__main__':
    main()

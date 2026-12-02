"""Project an approved RGBA front view into a separate Plitz-cooked albedo candidate.

The mesh is Y-up. At zero rotation, +X is image-right, +Y is image-up and the
camera looks from +Z. Positive yaw moves the camera toward +X; positive pitch
raises it. The fit never mirrors the source or independently stretches its axes.
"""
import argparse
import hashlib
import json
import math
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, PngImagePlugin

from export_obj import _publish


def _read_cooked(obj, size):
    verts, uv, faces, textures = [], [], [], []
    for line in obj.read_text(encoding='utf8').splitlines():
        tokens = line.split('#', 1)[0].split()
        if not tokens:
            continue
        if tokens[0] == 'v':
            verts.append([float(v) for v in tokens[1:4]])
        elif tokens[0] == 'vt':
            uv.append([float(v) for v in tokens[1:3]])
        elif tokens[0] == 'f':
            if len(tokens) != 4:
                raise ValueError('Front projection requires the cooker’s triangulated OBJ.')
            corners = [t.split('/') for t in tokens[1:]]
            if any(len(c) < 2 or not c[1] for c in corners):
                raise ValueError('Every triangle needs texture coordinates.')
            faces.append([int(c[0])-1 for c in corners]); textures.append([int(c[1])-1 for c in corners])
    v, f, tex, tuv = np.asarray(verts), np.asarray(faces), np.asarray(textures), np.asarray(uv)
    if not len(f) or min(f.min(), tex.min()) < 0 or f.max() >= len(v) or tex.max() >= len(tuv):
        raise ValueError('Invalid cooked mesh indices.')
    if not np.isfinite(v).all() or not np.isfinite(tuv).all():
        raise ValueError('Nonfinite vertex or UV.')
    grid = math.isqrt(len(f)-1)+1
    tile, pad = size//grid, 2
    span = tile-2*pad-1
    ids = np.arange(len(f))
    expected = np.stack(((ids%grid)*tile+pad+.5, (ids//grid)*tile+pad+.5), axis=1)[:, None, :]
    coordinates = tuv[tex].copy(); coordinates[:, :, 1] = 1-coordinates[:, :, 1]
    if span < 1 or not np.allclose(coordinates*size, expected+[[0,0],[span,0],[0,span]], rtol=0, atol=.001):
        raise ValueError('UVs do not match this albedo’s padded Plitz face-island layout.')
    return v, f, grid, tile


def _axes(yaw, pitch):
    y, p = np.radians([yaw, pitch]); sy,cy=np.sin(y),np.cos(y); sp,cp=np.sin(p),np.cos(p)
    return np.array([[cy,0,-sy],[sy*sp,-cp,cy*sp],[sy*cp,sp,cy*cp]])


def _fit(v, faces, source):
    # Work in a small pixel grid for IoU search, then transfer pixel centers
    # back into full-resolution source coordinates for sampling and visibility.
    w,h=source.size
    factor=164/max(w,h); dims=(max(1,round(w*factor)),max(1,round(h*factor)))
    matte=source.resize(dims,Image.Resampling.BILINEAR)
    target=np.asarray(matte)>=128
    rows,cols=np.nonzero(target)
    if len(rows)<40: raise ValueError('Source silhouette is too small.')
    pivot=np.array([(cols.min()+cols.max())/2,(rows.min()+rows.max())/2]); target_h=rows.max()-rows.min()+1
    result=None
    for yaw,pitch in [(y,p) for y in (0,-8,8) for p in (0,-7,7)]:
        q=v@_axes(yaw,pitch)[:2].T
        lo,hi=q.min(0),q.max(0)
        if hi[1]<=lo[1]: continue
        scale=target_h/(hi[1]-lo[1]); offset=pivot-scale*(hi+lo)/2
        points=np.rint(q*scale+offset).astype('int32')
        frame=Image.new('L',dims); draw=ImageDraw.Draw(frame)
        for poly in points[faces].reshape(-1,6).tolist(): draw.polygon(poly,fill=255)
        for mag in (1.,.97,1.03):
            for dx in (0,-2,2):
                for dy in (0,-2,2):
                    shift=pivot*(1-mag)+[dx,dy]
                    im=frame.transform(dims,Image.Transform.AFFINE,(1/mag,0,-shift[0]/mag,0,1/mag,-shift[1]/mag),Image.Resampling.NEAREST)
                    projected=np.asarray(im)>0
                    score=np.count_nonzero(projected&target)/np.count_nonzero(projected|target)
                    if result is None or score>result[0]: result=(score,yaw,pitch,scale*mag,offset*mag+shift)
    if result is None: raise ValueError('No nondegenerate front silhouette.')
    score,yaw,pitch,scale,offset=result
    # The two thumbnail axes can differ slightly after integer rounding.
    ratio=np.array([w,h])/dims
    return {'silhouette_iou':float(score),'yaw_degrees':yaw,'pitch_degrees':pitch,
            'pixels_per_unit':(scale*ratio).tolist(),'offset_px':((offset+.5)*ratio-.5).tolist()}


def _depth_buffer(q, faces, size):
    w,h=size; depth=np.full((h,w),-np.inf); owner=np.full((h,w),-1,dtype=np.int32)
    for i,(a,b,c) in enumerate(q[faces]):
        l,t=np.maximum(np.ceil(np.minimum.reduce((a,b,c))[:2]).astype(int),0)
        r,bt=np.minimum(np.floor(np.maximum.reduce((a,b,c))[:2]).astype(int),[w-1,h-1])
        if l>r or t>bt: continue
        ux,uy=b[:2]-a[:2]; vx,vy=c[:2]-a[:2]; det=ux*vy-uy*vx
        if abs(det)<1e-10: continue
        yy,xx=np.ogrid[t:bt+1,l:r+1]; xx=xx-a[0]; yy=yy-a[1]
        b1=(xx*vy-yy*vx)/det; b2=(ux*yy-uy*xx)/det
        z=a[2]+b1*(b[2]-a[2])+b2*(c[2]-a[2]); old=depth[t:bt+1,l:r+1]
        mask=(b1>=0)&(b2>=0)&(b1+b2<=1)&(z>old)
        old[mask]=z[mask]; owner[t:bt+1,l:r+1][mask]=i
    return depth,owner


def _weights(tile):
    y,x=np.mgrid[:tile,:tile]; u=np.maximum((x-2)/(tile-5),0); v=np.maximum((y-2)/(tile-5),0)
    outside=u+v>1; edge=np.clip((u-v+1)*.5,0,1)
    u[outside]=edge[outside]; v[outside]=1-edge[outside]
    return np.stack((1-u-v,u,v),axis=-1).reshape(-1,3)


def _linear(rgb):
    return np.where(rgb<=.04045,rgb/12.92,((rgb+.055)/1.055)**2.4)


def _bake(v,f,grid,tile,base,source,fit):
    w,h=source.size
    if 'projection' in fit:
        matrix=np.asarray(fit['projection']); eye=np.asarray(fit['eye'])
        clip=v@matrix[:,:3].T+matrix[:,3]
        if np.any(clip[:,2]<=0): raise ValueError('Camera contains vertices behind its projection plane.')
        def projected(samples):
            q=samples.copy(); q[:,:2]/=samples[:,2:3]; q[:,2]=1/samples[:,2]; return q
        sight=eye-v[f].mean(axis=1); sight/=np.linalg.norm(sight,axis=1)[:,None]
    else:
        axis=_axes(fit['yaw_degrees'],fit['pitch_degrees']); clip=v@axis.T
        clip[:,:2]=clip[:,:2]*fit['pixels_per_unit']+fit['offset_px']; sight=axis[2]
        def projected(samples): return samples
    q=projected(clip)
    depth_error=max(1e-10,2*np.ptp(q[:,2])/max(w,h))
    depth,owner=_depth_buffer(q,f,source.size)
    silhouette=np.asarray(source.getchannel('A'))>=128
    rendered=np.isfinite(depth)
    full_iou=float(np.count_nonzero(rendered&silhouette)/np.count_nonzero(rendered|silhouette))
    # Erode the foreground slightly to prevent transparent-background colors from
    # bleeding into hair or clothing outlines under bilinear texture filtering.
    safe_alpha=np.asarray(source.getchannel('A').filter(ImageFilter.MinFilter(3)),dtype=float)/255
    rgba=np.asarray(source,dtype=np.float32)/255
    rgb=_linear(rgba[:,:,:3]); rgb*=rgba[:,:,3:4]
    face=np.cross(v[f[:,1]]-v[f[:,0]],v[f[:,2]]-v[f[:,0]])
    length=np.linalg.norm(face,axis=1)
    if (length<=0).any(): raise ValueError('Cooked OBJ has a degenerate triangle.')
    facing=np.sum(face*sight,axis=1)/length
    slope=np.clip((facing-.13)/.50,0,1); angular=slope*slope*(3-2*slope)
    weight=_weights(tile); dest=np.asarray(base,dtype=np.uint8).copy(); touched=0; affected=0
    for i in np.flatnonzero(angular>0):
        uvz=projected(weight@clip[f[i]]); screen=uvz[:,:2]; nearest=np.rint(screen).astype(int)
        nx=np.clip(nearest[:,0],0,w-1); ny=np.clip(nearest[:,1],0,h-1)
        inside=(screen[:,0]>=0)&(screen[:,0]<=w-1)&(screen[:,1]>=0)&(screen[:,1]<=h-1)
        # At a shared edge the neighboring face can own the nearest pixel. Allow
        # a subpixel world-depth tolerance, still rejecting separated layers.
        front=owner[ny,nx]; adjacent=np.any(f[np.maximum(front,0),:,None]==f[i],axis=(1,2))
        visible=(front==i)|((front>=0)&adjacent&(np.abs(depth[ny,nx]-uvz[:,2])<depth_error))
        mix=inside*visible*safe_alpha[ny,nx]*angular[i]
        if not np.any(mix>0): continue
        xy=np.floor(screen).astype(int); frac=screen-xy; sampled=np.zeros((len(weight),3)); alpha=np.zeros(len(weight))
        for dx,dy in ((0,0),(1,0),(0,1),(1,1)):
            ix=np.clip(xy[:,0]+dx,0,w-1); iy=np.clip(xy[:,1]+dy,0,h-1)
            k=(frac[:,0] if dx else 1-frac[:,0])*(frac[:,1] if dy else 1-frac[:,1]); sampled+=k[:,None]*rgb[iy,ix]; alpha+=k*rgba[iy,ix,3]
        sampled/=np.maximum(alpha[:,None],1e-8); mix*=alpha
        row,col=divmod(i,grid); patch=dest[row*tile:(row+1)*tile,col*tile:(col+1)*tile]
        prior=_linear(patch.reshape(-1,3)/255)
        linear=np.clip(prior+(sampled-prior)*mix[:,None],0,1)
        encoded=np.where(linear<=.0031308,12.92*linear,1.055*linear**(1/2.4)-.055)
        patch[:]=np.rint(255*encoded).astype('uint8').reshape(tile,tile,3)
        touched+=np.count_nonzero(mix>.01); affected+=1
    return Image.fromarray(dest),full_iou,int(touched),int(affected)


def _hash(path):
    with path.open('rb') as handle: return hashlib.sha256(handle.read()).hexdigest()


def project(obj,albedo,art,out,*,minimum_iou=.78,calibration=None):
    obj,albedo,art,out=[Path(p).resolve() for p in (obj,albedo,art,out)]
    report_name=out.stem+'-projection.json'
    if out in (obj,albedo,art) or out.suffix.lower()!='.png': raise ValueError('Choose a separate candidate .png path.')
    if not .5<=minimum_iou<=1: raise ValueError('Minimum IoU must be between .5 and 1.')
    with Image.open(albedo) as img:
        if img.size[0]!=img.size[1] or img.width>8192: raise ValueError('Expected square cooked atlas, up to 8192 pixels.')
        base=img.convert('RGB')
    v,f,grid,tile=_read_cooked(obj,base.width)
    with Image.open(art) as image:
        if 'A' not in image.getbands() and 'transparency' not in image.info: raise ValueError('Source needs a transparent foreground cutout.')
        image=image.convert('RGBA'); alpha=image.getchannel('A'); bbox=alpha.point(lambda a:255 if a>=128 else 0).getbbox()
        if not bbox or alpha.getextrema()[0]>32: raise ValueError('Source needs foreground and transparent background.')
        # Padding gives the fit room to penalize excessive width or shifted silhouettes.
        left,top,right,bottom=bbox; pad=max(8,int(.1*max(right-left,bottom-top)))
        crop=(left-pad,top-pad,right+pad,bottom+pad); source=image.crop(crop)
        source.thumbnail((1800,1800),Image.Resampling.LANCZOS)
    if calibration is None:
        fit=_fit(v,f,source.getchannel('A'))
        if fit['silhouette_iou']<minimum_iou-.035: raise ValueError(f"Poor silhouette fit (coarse IoU {fit['silhouette_iou']:.3f}). Candidate was not written.")
    else:
        data=json.loads(Path(calibration).read_text(encoding='utf8'))
        if data.get('obj_sha256')!=_hash(obj) or data.get('source_rgba_sha256')!=_hash(art):
            raise ValueError('Calibration does not match the OBJ and RGBA file hashes.')
        matrix=np.array(data.get('projection'),dtype=float); eye=np.array(data.get('eye'),dtype=float)
        if matrix.shape!=(3,4) or eye.shape!=(3,) or not np.isfinite(matrix).all() or not np.isfinite(eye).all():
            raise ValueError('Expected a 3x4 calibrated projection and a 3D eye.')
        if np.linalg.norm(matrix[2,:3])==0: raise ValueError('Perspective calibration needs a variable depth denominator.')
        delta=eye-(v.min(0)+v.max(0))*.5
        if delta[2]<=np.linalg.norm(delta)*.85: raise ValueError('Calibration must view the source-facing +Z side.')
        # Given homogeneous cooked-world to original-image pixel coordinates,
        # let projection account for the isolated working crop and its scaling.
        sx,sy=np.array(source.size)/[crop[2]-crop[0],crop[3]-crop[1]]
        matrix[0]=matrix[0]*sx+((.5-crop[0])*sx-.5)*matrix[2]
        matrix[1]=matrix[1]*sy+((.5-crop[1])*sy-.5)*matrix[2]
        fit={'type':'calibrated perspective','projection':matrix.tolist(),'eye':eye.tolist(),
             'calibration_sha256':_hash(Path(calibration))}
    result,score,pixels,affected=_bake(v,f,grid,tile,base,source,fit)
    if score<minimum_iou or not pixels: raise ValueError(f'Projection rejected: silhouette IoU {score:.3f}, {pixels} visible texels.')
    report={'schema':1,'method':'front-art reprojection; other surfaces preserve cooked albedo',
            'camera':fit,'full_resolution_silhouette_iou':score,'required_iou':minimum_iou,
            'source_crop_xyxy':list(crop),'working_source_size':list(source.size),'front_axis':'+Z','up_axis':'+Y',
            'front_contributing_faces':affected,'faces':len(f),'contributing_texels_including_padding':pixels,
            'sha256':{label:_hash(p) for label,p in [('obj',obj),('original_albedo',albedo),('source_rgba',art)]}}
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        stage=Path(temp); info=PngImagePlugin.PngInfo(); info.add(b'sRGB',b'\x00'); result.save(stage/out.name,pnginfo=info)
        report['sha256']['candidate_albedo']=_hash(stage/out.name)
        (stage/report_name).write_text(json.dumps(report,indent=2,allow_nan=False)+'\n',encoding='utf8')
        _publish(stage,out.parent,[out.name,report_name])
    return report


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for argument in ('obj','albedo','source_rgba'): parser.add_argument(argument,type=Path)
    parser.add_argument('--out',type=Path,required=True); parser.add_argument('--minimum-iou',type=float,default=.78)
    parser.add_argument('--calibration',type=Path,help='optional hash-bound perspective camera JSON, containing projection[3][4] into original PNG pixel centers and an eye[3] in cooked OBJ coordinates')
    args=parser.parse_args()
    try: print(json.dumps(project(args.obj,args.albedo,args.source_rgba,args.out,minimum_iou=args.minimum_iou,calibration=args.calibration),indent=2))
    except (ValueError,OSError) as error: parser.exit(1,str(error)+'\n')

"""Fit a bounded perspective camera from a cooked Y-up OBJ to a matching RGBA cutout.

The source must show the +Z side of the supplied mesh, with +X to image-right
and +Y up. Only the camera changes. No mirroring, image warp, mesh edits or
subject-specific annotations are used. The JSON feeds project_front.py
--calibration and binds both original files by SHA-256.
"""
import argparse
import json
import math
import os
from pathlib import Path
import tempfile

import numpy as np
from PIL import Image
from scipy.optimize import minimize

from project_front import _axes, _hash


def _read_triangles(path):
    vertices, indices = [], []
    with path.open(encoding='utf8') as f:
        for line in f:
            fields = line.partition('#')[0].split()
            if not fields:
                continue
            if fields[0] == 'v':
                if len(fields) < 4:
                    raise ValueError('Incomplete OBJ vertex.')
                vertices.append(tuple(map(float, fields[1:4])))
            elif fields[0] == 'f':
                if len(fields) != 4:
                    raise ValueError('A cooked triangulated OBJ is required.')
                indices.append(tuple(int(field.partition('/')[0])-1 for field in fields[1:]))
    v, tri = np.asarray(vertices, dtype=np.float64), np.asarray(indices, dtype=np.int32)
    if not len(v) or not len(tri) or not np.isfinite(v).all() or tri.min() < 0 or tri.max() >= len(v):
        raise ValueError('Invalid cooked OBJ positions or face indices.')
    return v, tri


def _union_mask(points, faces, dims):
    """Exact pixel-center triangle union using horizontal intervals, without a GPU."""
    width, height = dims
    stride = width+1
    histogram = np.zeros(stride*height, dtype=np.int32)
    # Limit working memory even when a few triangles span the whole picture.
    for at in range(0, len(faces), 3072):
        xy = points[faces[at:at+3072]]
        ys = xy[:,:,1]
        first = np.maximum(0,np.ceil(ys.min(axis=1))).astype(np.int32)
        stop = np.minimum(height,np.ceil(ys.max(axis=1))).astype(np.int32)
        counts = np.maximum(0, stop-first)
        poly = np.repeat(np.arange(len(xy)), counts)
        if not len(poly):
            continue
        row = (np.arange(len(poly)) + np.repeat(first-(np.cumsum(counts)-counts),counts))
        low = np.full(len(poly), np.inf)
        high = np.full(len(poly), -np.inf)
        for a,b in ((0,1),(1,2),(2,0)):
            lo, hi = ys[:,a], ys[:,b]
            dy = hi-lo
            slope = np.divide(xy[:,b,0]-xy[:,a,0],dy,out=np.zeros_like(dy),where=dy!=0)
            valid = (row>=np.minimum(lo,hi)[poly]) & (row<np.maximum(lo,hi)[poly])
            x = xy[:,a,0][poly]+slope[poly]*(row-lo[poly])
            np.minimum(low,x,out=low,where=valid)
            np.maximum(high,x,out=high,where=valid)
        present = (high>=0)&(low<=width-1)&(low<=high)
        left = np.ceil(np.clip(low[present],0,width)).astype(int)
        right = np.floor(np.clip(high[present],-1,width-1)).astype(int)
        valid = right>=left
        offset = row[present][valid]*stride
        bins = np.concatenate((offset+left[valid],offset+right[valid]+1))
        split = len(offset)
        values = np.ones(2*split,dtype=np.int8);values[split:] = -1
        histogram += np.bincount(bins,weights=values,minlength=histogram.size).astype(np.int32)
    return np.cumsum(histogram.reshape(height,stride)[:,:width],axis=1)>0


def _components(params, geometry, target):
    yaw,pitch,roll,inverse,mag,dx,dy = params
    right,down,front = _axes(yaw,pitch)
    c,s = math.cos(math.radians(roll)),math.sin(math.radians(roll))
    image_axes = np.stack((c*right-s*down,s*right+c*down))
    denominator = 1-inverse*(geometry@front)
    if np.min(denominator) <= .1:
        raise ValueError('Camera intersects the mesh.')
    projected = (geometry@image_axes.T)/denominator[:,None]
    lo,hi = projected.min(axis=0),projected.max(axis=0)
    span = hi-lo
    size = (span@target['span']) / max(span@span,1e-15)
    size *= math.exp(mag)
    shift = target['center'] + np.array([dx,dy])*max(target['span']) - size*(lo+hi)*.5
    return projected*size+shift, image_axes, front, size, shift


def _target(mask):
    ys,xs = np.nonzero(mask)
    if len(xs) < 12:
        raise ValueError('Source cutout has too little visible foreground.')
    lo,hi=np.array([xs.min(),ys.min()]),np.array([xs.max(),ys.max()])
    return {'span':hi-lo+1,'center':(hi+lo)*.5}


def _perspective_matrix(geometry_center, geometry_scale, axes, front, inverse, size, shift):
    denominator=np.r_[-inverse*front/geometry_scale,
                      1+inverse*(front@geometry_center)/geometry_scale]
    matrix=np.vstack([size*np.r_[axis/geometry_scale,-axis@geometry_center/geometry_scale]+pixel*denominator
                      for axis,pixel in zip(axes,shift)]+[denominator])
    eye=geometry_center+front*geometry_scale/inverse
    return matrix,eye


def fit_camera(obj, art, out, *, minimum_iou=.78):
    obj,art,out = (Path(p).resolve() for p in (obj,art,out))
    if out in (obj,art) or out.suffix.lower()!='.json':
        raise ValueError('Choose a separate .json camera output.')
    if not .5<=minimum_iou<=1:
        raise ValueError('Minimum IoU must be between .5 and 1.')
    vertices,faces=_read_triangles(obj)
    extent=np.ptp(vertices,axis=0); unit=float(np.max(extent))
    if unit<1e-9 or min(extent[:2])<unit*1e-6:
        raise ValueError('The front view has no usable area.')
    midpoint=(vertices.min(axis=0)+vertices.max(axis=0))*.5
    geometry=(vertices-midpoint)/unit
    with Image.open(art) as image:
        if 'A' not in image.getbands() and 'transparency' not in image.info:
            raise ValueError('Source needs a transparent RGBA cutout.')
        alpha=image.convert('RGBA').getchannel('A')
    if alpha.getextrema()[0]>32:
        raise ValueError('Cutout has no transparent background.')
    bbox=alpha.point(lambda x:255 if x>=128 else 0).getbbox()
    if not bbox:
        raise ValueError('Cutout has no foreground.')
    x0,y0,x1,y1=bbox
    pad=max(6,round(.10*max(x1-x0,y1-y0)))
    crop=(x0-pad,y0-pad,x1+pad,y1+pad)
    alpha=alpha.crop(crop)

    bounds=[(-21.,21.),(-18.,18.),(-6.,6.),(.025,1.05),(-.085,.085),(-.038,.038),(-.038,.038)]
    params=np.array([0.,0.,0.,.53,0.,0.,0.])
    evaluations=0

    def resolution(long_axis):
        scale=min(long_axis/max(alpha.size),1.)
        dims=tuple(max(2,round(sz*scale)) for sz in alpha.size)
        mask=np.asarray(alpha.resize(dims,Image.Resampling.BILINEAR))>=128
        return dims,mask,_target(mask)

    # Start with a bounded multi-angle perspective search. On every iteration
    # the image scale and center are initialized from the projected silhouette.
    # Their small residual parameters can absorb inaccurate reconstructed limbs.
    for level,limit in [(132,185),(226,195)]:
        dims,mask,target=resolution(level)
        def loss(par):
            nonlocal evaluations
            evaluations+=1
            xy,*_=_components(par,geometry,target)
            guess=_union_mask(xy,faces,dims)
            return 1-np.count_nonzero(guess&mask)/max(1,np.count_nonzero(guess|mask))
        if level==132:
            seeds=[np.array([yaw,pitch,0.,distance,0.,0.,0.]) for yaw in (-10.,0.,10.)
                   for pitch in (-7.,0.,7.) for distance in (.18,.55,.9)]
            params=min(seeds,key=loss)
        start_loss=loss(params)
        res=minimize(loss,params,method='Powell',bounds=bounds,
                     options={'maxfev':limit,'maxiter':8,'xtol':.0008,'ftol':.0002})
        if res.fun<start_loss:
            params=res.x

    # Validate at a separate higher resolution. A poor fit produces no file,
    # allowing the caller to keep the unchanged neural-color albedo.
    dims,mask,_=resolution(768)
    orig_target={'span':np.array([x1-x0,y1-y0]),'center':np.array([(x0+x1-1)/2,(y0+y1-1)/2])}
    xy,axes,front,size,shift=_components(params,geometry,orig_target)
    ratio=np.asarray(dims)/alpha.size
    test_xy=(xy-[crop[0],crop[1]]+.5)*ratio-.5
    projected=_union_mask(test_xy,faces,dims)
    score=np.count_nonzero(projected&mask)/max(1,np.count_nonzero(projected|mask))
    if score<minimum_iou:
        raise ValueError(f'Camera fit rejected: silhouette IoU {score:.3f} < {minimum_iou:.3f}.')
    matrix,eye=_perspective_matrix(midpoint,unit,axes,front,params[3],size,shift)
    result={'projection':matrix.tolist(),'eye':eye.tolist(),'obj_sha256':_hash(obj),
            'source_rgba_sha256':_hash(art),'silhouette_iou':float(score),'validation_size':list(dims),
            'evaluations':evaluations,'angles_degrees':params[:3].tolist(),'camera_side':'+Z','up_axis':'+Y'}
    out.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w',encoding='utf8',dir=out.parent,prefix='camera-',suffix='.tmp',delete=False) as f:
        temp=Path(f.name)
        try:
            json.dump(result,f,indent=2,allow_nan=False);f.write('\n')
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp,out)
    finally:
        temp.unlink(missing_ok=True)
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('obj',type=Path);parser.add_argument('rgba',type=Path)
    parser.add_argument('--out',required=True,type=Path)
    parser.add_argument('--minimum-iou',type=float,default=.78)
    args=parser.parse_args()
    try:
        print(json.dumps(fit_camera(args.obj,args.rgba,args.out,minimum_iou=args.minimum_iou),indent=2))
    except (OSError,ValueError) as error:
        parser.exit(1,str(error)+'\n')

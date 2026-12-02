"""Generic cooked-world camera to original pixel-center regression."""
import hashlib
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from export_obj import export_mesh
from fit_camera import _read_triangles, fit_camera
from project_front import project


class CameraFitTests(unittest.TestCase):
    def test_offset_asymmetry_depth_and_baker_contract(self):
        with tempfile.TemporaryDirectory() as work:
            root=Path(work)
            # Asymmetric six-corner silhouette, plus a recessed rear panel.
            outline=np.array([[-.80,-.61],[.75,-.61],[.75,-.19],[.01,.12],[-.24,.82],[-.80,.51]])
            thick=np.array([np.column_stack((outline,np.full(6,z))) for z in (.16,-.28)]).reshape(-1,3)
            front=[[0,1,2],[0,2,3],[0,3,4],[0,4,5]]
            faces=front+[[k+6 for k in t[::-1]] for t in front]
            for j in range(6):
                m=(j+1)%6
                faces.extend([[j,m+6,m],[j,j+6,m+6]])
            export_mesh(thick,faces,np.tile([.21,.42,.51],(12,1)),root,'asymmetric',texture_size=128)
            obj=root/'asymmetric.obj';rgba=root/'cutout.png';camera=root/'camera.json'
            vertices,tri=_read_triangles(obj)
            # Derive the image without calling the fitter's projection function.
            # The art is deliberately offset well away from its canvas center.
            denom=1-.19*vertices[:,2]
            xy=np.stack((147+76*vertices[:,0]/denom,173-76*(vertices[:,1]-.15)/denom),axis=1)
            art=Image.new('RGBA',(329,277));draw=ImageDraw.Draw(art)
            for face in tri:
                draw.polygon([tuple(pt) for pt in xy[face]],fill=(201,128,40,255))
            art.save(rgba)
            fitted=fit_camera(obj,rgba,camera,minimum_iou=.90)
            self.assertGreater(fitted['silhouette_iou'],.95)
            self.assertEqual(fitted['obj_sha256'],hashlib.sha256(obj.read_bytes()).hexdigest())
            self.assertEqual(fitted['source_rgba_sha256'],hashlib.sha256(rgba.read_bytes()).hexdigest())
            M=np.array(fitted['projection']);eye=np.array(fitted['eye'])
            self.assertTrue(np.allclose(M@np.r_[eye,1],0,atol=1e-8))
            projected=vertices@M[:,:3].T+M[:,3]
            self.assertTrue((projected[:,2]>0).all())
            recovered=projected[:,:2]/projected[:,2,None]
            # Silhouettes constrain an outer contour tightly, while pitch and
            # depth can trade off by several pixels at a recessed corner.
            front_ids=np.flatnonzero(np.isclose(vertices[:,2],vertices[:,2].max()))
            self.assertLess(float(np.linalg.norm(recovered[front_ids].mean(0)-xy[front_ids].mean(0))),3.)
            self.assertLess(float(np.max(np.linalg.norm(recovered[front_ids]-xy[front_ids],axis=1))),6.)
            bottom=front_ids[np.isclose(vertices[front_ids,1],vertices[front_ids,1].min())]
            left,right=bottom[np.argsort(vertices[bottom,0])]
            top=front_ids[np.argmax(vertices[front_ids,1])]
            self.assertLess(recovered[left,0],recovered[right,0])
            self.assertGreater(recovered[left,1],recovered[top,1])
            report=project(obj,root/'asymmetric-albedo.png',rgba,root/'fixed.png',
                           calibration=camera,minimum_iou=.90)
            self.assertGreater(report['full_resolution_silhouette_iou'],.95)
            self.assertGreater(report['contributing_texels_including_padding'],0)


if __name__=='__main__':
    unittest.main()

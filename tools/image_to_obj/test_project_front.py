"""Pixel-level regression for calibrated axes, visibility and original preservation."""
import json
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from export_obj import export_mesh
from project_front import project


class FrontDetailTests(unittest.TestCase):
    def test_asymmetric_art_hidden_and_back_retain_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            # A right triangle rising on the LEFT, duplicated behind the first
            # surface. Layer 2 also faces +Z; layer 3 faces -Z.
            tris=np.array([[[0,0,z],[2,0,z],[0,1.9,z]] for z in (.4,.25,-.3)])
            # Inset the occluded layer so it remains wholly behind the front
            # across the entire bounded yaw/pitch search, including its edges.
            center=tris[1].mean(axis=0); tris[1]=center+.72*(tris[1]-center)
            faces=np.array([[0,1,2],[3,4,5],[6,8,7]])
            rep=export_mesh(tris.reshape(-1,3),faces,np.tile([0,.6,0],(9,1)),root,'triangle',texture_size=128)
            obj=root/'triangle.obj'; orig=root/'triangle-albedo.png'; art=root/'art.png'; out=root/'candidate.png'
            raw=orig.read_bytes(); image=Image.new('RGBA',(128,116)); draw=ImageDraw.Draw(image)
            draw.polygon([(15,101),(110,101),(15,10)],fill=(18,28,221,255))
            draw.polygon([(62,101),(110,101),(62,56)],fill=(239,28,13,255)); image.save(art)
            report=project(obj,orig,art,out,minimum_iou=.88)
            self.assertGreater(report['full_resolution_silhouette_iou'],.90)
            self.assertEqual(report['front_contributing_faces'],1)
            self.assertEqual(report['sha256']['candidate_albedo'],sha256(out.read_bytes()).hexdigest())
            pix=np.asarray(Image.open(out)); base=np.asarray(Image.open(orig)); tile=64
            self.assertGreater(pix[16,12,2],180)  # source left: blue
            self.assertGreater(pix[6,46,0],180)   # source right: red
            self.assertTrue(np.array_equal(pix[:tile,tile:2*tile],base[:tile,tile:2*tile]))
            self.assertTrue(np.array_equal(pix[tile:,:tile],base[tile:,:tile]))
            self.assertEqual(orig.read_bytes(),raw)
            # Explicit homogeneous calibration maps pixel centers in the original
            # source. The exporter centers X and Z when producing the OBJ.
            pivot=rep['transform']['source_pivot']; scale=rep['transform']['scale']
            inverse_distance=.1; front_depth=.4
            den=np.array([0,0,-inverse_distance/scale,1-inverse_distance*pivot[2]])
            front_w=1-inverse_distance*front_depth
            M=np.array([np.array([47.5/scale,0,0,47.5*pivot[0]])*front_w+15*den,
                        np.array([0,-48/scale,0,-48*pivot[1]])*front_w+101*den,den])
            params={'obj_sha256':sha256(obj.read_bytes()).hexdigest(),'source_rgba_sha256':sha256(art.read_bytes()).hexdigest(),
                    'projection':M.tolist(),'eye':((np.array([0.,0.,10.])-pivot)*scale).tolist()}
            cal=root/'camera.json'; cal.write_text(json.dumps(params))
            self.assertGreater(project(obj,orig,art,out,calibration=cal)['full_resolution_silhouette_iou'],.93)
            cal_pixels=np.asarray(Image.open(out))
            self.assertTrue(np.array_equal(cal_pixels[:tile,tile:2*tile],base[:tile,tile:2*tile]))
            self.assertTrue(np.array_equal(cal_pixels[tile:,:tile],base[tile:,:tile]))
            old=out.read_bytes(); summary=(root/'candidate-projection.json').read_bytes()
            image=Image.new('RGBA',(128,116)); draw=ImageDraw.Draw(image)
            draw.ellipse((10,10,110,110),outline='white',width=5); image.save(art)
            with self.assertRaisesRegex(ValueError,'fit|rejected'): project(obj,orig,art,out)
            with self.assertRaisesRegex(ValueError,'hashes'): project(obj,orig,art,out,calibration=cal)
            with self.assertRaisesRegex(ValueError,'separate'): project(obj,orig,art,orig)
            self.assertEqual(old,out.read_bytes()); self.assertEqual(summary,(root/'candidate-projection.json').read_bytes())
            self.assertEqual(orig.read_bytes(),raw)


if __name__=='__main__': unittest.main()

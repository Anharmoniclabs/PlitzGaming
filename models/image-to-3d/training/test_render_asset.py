"""Geometry supervision must distinguish two equally shaped surfaces at different depths."""
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np

from render_asset import render_asset


class GeometryLabelsTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which('blender'), 'requires Blender with Cycles')
    def test_front_and_back_distances_match_orthographic_camera(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'panels.obj'
            # OBJ is Y-up. Viewed from +Z the left panel is nearer than the right.
            source.write_text('''v -1 -1 0.4
v 0 -1 0.4
v 0 1 0.4
v -1 1 0.4
v 0 -1 -0.4
v 1 -1 -0.4
v 1 1 -0.4
v 0 1 -0.4
f 1 2 3 4
f 5 6 7 8
''')
            dest = render_asset(source, Path(tmp) / 'panels.npz', size=48, views=4, seed=3)
            with np.load(dest, allow_pickle=False) as views:
                self.assertEqual(views['rgb'].shape, (4, 48, 48, 3))
                self.assertEqual(views['rgb'].dtype, np.uint8)
                self.assertEqual(views['mask'].dtype, np.uint8)
                self.assertEqual(views['depth'].dtype, np.float32)
                # The left panel occupies the image's right side in the back camera.
                self.assertEqual(views['mask'][[0, 0, 2], 24, [12, 36, 36]].tolist(), [255] * 3)
                np.testing.assert_allclose(views['depth'][[0, 0, 2], 24, [12, 36, 36]],
                                           [1, 0, 0], atol=1e-3)
                self.assertTrue(np.all(views['depth'][views['mask'] == 0] == 0))


if __name__ == '__main__':
    unittest.main()

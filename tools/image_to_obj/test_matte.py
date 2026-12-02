import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image

import matte


class MatteTests(unittest.TestCase):
    def test_palette_transparency_skips_inference_and_fetch(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            photo = Image.new("P", (2, 1))
            photo.putpalette([0, 40, 240, 247, 0, 119] + [0] * 762)
            photo.putdata([1, 0])
            photo.save(root / "source.png", transparency=0)
            with patch.object(matte, "runtime_packages", side_effect=AssertionError("download")):
                self.assertFalse(matte.convert(root / "source.png", root / "out.png", root / "cache"))
            with Image.open(root / "out.png") as out:
                self.assertEqual(out.getpixel((0, 0)), (247, 0, 119, 255))
                self.assertEqual(out.getpixel((1, 0)), (0, 40, 240, 0))
            self.assertFalse((root / "cache").exists())

    def test_exif_orientation_and_original_colors_survive_prediction(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            photo = Image.new("RGB", (2, 1))
            photo.putdata([(18, 35, 82), (196, 42, 227)])
            exif = Image.Exif()
            exif[0x0112] = 6
            photo.save(root / "source.png", exif=exif)
            mask = Image.new("L", (1, 2))
            mask.putdata([20, 230])
            with patch.object(matte, "runtime_packages", return_value=root), \
                 patch.object(matte, "model_path", return_value=root / "model"), \
                 patch.object(matte, "predict_alpha", return_value=mask):
                self.assertTrue(matte.convert(root / "source.png", root / "out.png", root / "cache"))
            with Image.open(root / "out.png") as out:
                self.assertEqual(out.size, (1, 2))
                self.assertEqual(out.getpixel((0, 0)), (18, 35, 82, 20))
                self.assertEqual(out.getpixel((0, 1)), (196, 42, 227, 230))
                self.assertNotEqual(out.getexif().get(0x0112), 6)

    def test_retry_corrupt_download_and_verify_cache(self):
        data = b"expected weights"
        with tempfile.TemporaryDirectory() as temp, \
             patch.object(matte, "MODEL_SHA256", hashlib.sha256(data).hexdigest()), \
             patch.object(matte, "MODEL_BYTES", len(data)), patch.object(matte.time, "sleep"):
            cache = Path(temp)
            weights = cache / "weights" / "u2netp.onnx"
            weights.parent.mkdir()
            weights.write_bytes(b"x" * len(data))
            with patch.object(matte.urllib.request, "urlopen", side_effect=[io.BytesIO(b"x" * len(data)), io.BytesIO(data)]) as fetch:
                self.assertEqual(matte.model_path(cache).read_bytes(), data)
                self.assertEqual(fetch.call_count, 2)
                self.assertEqual(matte.model_path(cache), weights)
                self.assertEqual(fetch.call_count, 2)


if __name__ == "__main__":
    unittest.main()

"""Offline preparation regressions. Run python -m unittest discover -s training."""
import io
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest

from scene_sources import front, materialize_front


class SceneSourceTests(unittest.TestCase):
    def test_front_uses_complete_listed_furniture_outside_test_rooms(self):
        json_chunk = b'{"asset":{"version":"2.0"}} '
        glb = struct.pack("<4sIII4s", b"glTF", 2, 20 + len(json_chunk), len(json_chunk), b"JSON") + json_chunk
        member = "3D-FRONT-SCENE/house/room/lamp.glb"
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
            for name in (member, "3D-FRONT-SCENE/house/test/lamp.glb", "3D-FRONT-SCENE/house/room/other.glb"):
                info = tarfile.TarInfo(name)
                info.size = len(glb)
                archive.addfile(info, io.BytesIO(glb))

        class FixtureHub:
            max_file_bytes = len(buffer.getvalue())
            ranges = 0

            def revision(self, repo):
                return "1" * 40

            def range(self, repo, revision, path, offset, length):
                self.ranges += 1
                return buffer.getvalue()[offset:offset + length]

            def json(self, repo, revision, path, max_bytes):
                return {
                    "valid_room_ids.json": ["house/room", "house/test"],
                    "valid_furniture_ids.json": [["lamp"], ["lamp"]],
                    "midi_test_room_ids.json": ["house/test"],
                }[path]

        hub = FixtureHub()
        records = list(front(hub, 10))
        self.assertEqual([r["archive_member"] for r in records], [member])
        self.assertEqual(records[0]["group_id"], "house/room")
        with tempfile.TemporaryDirectory() as destination:
            saved = materialize_front(hub, records[0], destination)
            self.assertEqual(saved.read_bytes(), glb)
            self.assertEqual(saved.parent, Path(destination))
            with self.assertRaises(ValueError):
                materialize_front(hub, {**records[0], "archive_member": "../missing.glb"}, destination)
        self.assertEqual(hub.ranges, 1)


@unittest.skipUnless(shutil.which(os.environ.get("BLENDER_BIN", "blender")), "requires Blender with Cycles")
class PrepareCliTests(unittest.TestCase):
    def test_local_objects_resume_and_preserve_splits(self):
        import numpy as np

        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            work = directory / "prepared"
            manifest = directory / "input.jsonl"
            rows = []

            def add_tetrahedron(index, group):
                path = directory / f"tetrahedron-{index}.obj"
                path.write_text(
                    f"v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0.2 0.2 {index + 1}\n"
                    "f 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n"
                )
                rows.append({"mesh": path.name, "object_id": path.stem, "group_id": group,
                             "license": "cc0-1.0"})
                manifest.write_text("".join(json.dumps(row) + "\n" for row in rows))

            def prepare(quota):
                process = subprocess.run(
                    [sys.executable, str(Path(__file__).with_name("prepare.py")), "--sources", "local",
                     "--work-dir", str(work), "--local-manifest", str(manifest), "--size", "24",
                     "--views", "4", "--objects-per-source", str(quota)],
                    capture_output=True, text=True, timeout=180,
                )
                self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
                report = json.loads((work / "sources.json").read_text())["local"]
                self.assertEqual(report["failed"], 0, report)
                self.assertEqual(report["ready"], quota, report)
                return [json.loads(line) for line in (work / "manifest.jsonl").read_text().splitlines()]

            for index in range(3):
                add_tetrahedron(index, f"assembly-{index}")
            first = prepare(3)
            self.assertEqual({row["split"] for row in first}, {"train", "validation", "test"})
            self.assertEqual(len(first), 3)
            mtimes = {}
            for row in first:
                path = work / row["npz"]
                mtimes[path] = path.stat().st_mtime_ns
                with np.load(path, allow_pickle=False) as views:
                    self.assertEqual(views["rgb"].shape, (4, 24, 24, 3))
                    mask = views["mask"] == 255
                    depth = views["depth"]
                    self.assertEqual(depth.shape, mask.shape)
                    self.assertTrue(mask.any(axis=(1, 2)).all())
                    self.assertTrue((~mask).any(axis=(1, 2)).all())
                    self.assertTrue(np.isfinite(depth).all())
                    self.assertGreater(depth[mask].max(), depth[mask].min())
                    self.assertTrue(((depth >= 0) & (depth <= 1)).all())
            self.assertEqual(prepare(3), first)
            add_tetrahedron(3, "assembly-0")
            expanded = prepare(4)
            original_ids = {row["object_id"] for row in first}
            self.assertEqual([row for row in expanded if row["object_id"] in original_ids], first)
            assembly_splits = [row["split"] for row in expanded if row["group_id"] == "assembly-0"]
            self.assertEqual(len(assembly_splits), 2)
            self.assertEqual(len(set(assembly_splits)), 1)
            self.assertEqual({path: path.stat().st_mtime_ns for path in mtimes}, mtimes)
            attribution = (work / "attribution.jsonl").read_text().splitlines()
            self.assertEqual({json.loads(line)["object_id"] for line in attribution},
                             {row["object_id"] for row in expanded})


if __name__ == "__main__":
    unittest.main()

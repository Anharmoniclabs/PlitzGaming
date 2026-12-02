"""CPU round-trip tests for Wavefront geometry, topology reports and baked color."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import numpy as np
from PIL import Image

from export_obj import export_mesh, export_npz


V = np.array([[0., 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]])
F = np.array([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]])
C = np.array([[1., 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]])


def read_obj(path):
    vertices, uvs, normals, faces = [], [], [], []
    attributes = {"v": vertices, "vt": uvs, "vn": normals}
    for line in path.read_text().splitlines():
        tag, *values = line.split()
        if tag in attributes:
            attributes[tag].append([float(q) for q in values])
        if tag == "f":
            faces.append([[int(q)-1 for q in v.split("/")] for v in values])
    return tuple(map(np.array, (vertices, uvs, normals, faces)))


class ExportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = Path(self.tmp.name)

    def export(self, v=V, f=F, c=C, **opts):
        return export_mesh(v, f, c, self.out, "sample", texture_size=32, **opts)

    def test_uv_seam_weld_closed_geometry_preserves_corner_colors(self):
        v = V[F].reshape(-1, 3)
        c = np.linspace(.05, .95, v.size).reshape(-1, 3)
        f = np.arange(len(v)).reshape(-1, 3)
        f[0] = f[0, ::-1]
        raw_f = f.copy()
        report = self.export(v+2, f, c, height=2., require_closed=True)
        self.assertTrue(report["topology"]["watertight"])
        self.assertEqual(report["topology"]["vertices"], 4)
        self.assertEqual(report["topology"]["flipped_faces"], 1)
        self.assertEqual(report["topology"]["remaining_winding_conflicts"], 0)
        self.assertEqual(report["conditioning"]["coincident_source_vertices"], 8)
        np.testing.assert_array_equal(f, raw_f)
        p, uv, vn, faces = read_obj(self.out/"sample.obj")
        np.testing.assert_allclose(p.min(axis=0), [-1, 0, -1])
        np.testing.assert_allclose(p.max(axis=0), [1, 2, 1])
        self.assertEqual(len(uv), len(faces)*3)
        np.testing.assert_allclose(np.linalg.norm(vn, axis=1), 1., atol=1e-9)
        png = Image.open(self.out/"sample-albedo.png")
        self.assertIn("srgb", png.info)
        pixels = np.asarray(png)
        for i, tri in enumerate(faces):
            world = p[tri[:, 0]]
            cross = np.cross(world[1]-world[0], world[2]-world[0])
            self.assertTrue(np.all(vn[tri[:, 2]]@cross > 0))
            for world_pt, corner in zip(world, tri):
                source = (world_pt/2) + np.array([.5, 0., .5])
                j = np.flatnonzero(np.all(v[f[i]] == source, axis=1))[0]
                x, y = uv[corner[1]]*png.width
                np.testing.assert_allclose(pixels[int(png.height-y), int(x)]/255, c[f[i,j]], atol=1/255)
        self.assertIn("mtllib sample.mtl", (self.out/"sample.obj").read_text())
        self.assertIn("map_Kd sample-albedo.png", (self.out/"sample.mtl").read_text())
        self.assertEqual(json.loads((self.out/"sample-report.json").read_text()), report)

    def test_baker_interpolates_and_pads_island(self):
        self.export(V[:3], [[0, 1, 2]], np.eye(3))
        _, uv, _, _ = read_obj(self.out/"sample.obj")
        self.assertTrue(np.all((uv > 0) & (uv < 1)))
        pixels = np.array(Image.open(self.out/"sample-albedo.png"))
        np.testing.assert_array_equal(pixels[0,0], [255,0,0])
        np.testing.assert_array_equal(pixels[0,-1], [0,255,0])
        np.testing.assert_array_equal(pixels[-1,0], [0,0,255])
        # Interior center (11,11) lies one third of the 27-pixel span along
        # each colored axis. Gamma encoding puts equal linear light near 156.
        np.testing.assert_allclose(pixels[11,11], [156,156,156], atol=1)
        self.assertGreater(np.unique(pixels.reshape(-1,3), axis=0).shape[0], 100)

    def test_open_boundary_degeneracies_and_unreferenced_geometry(self):
        v = np.vstack([V, [99,99,99], [.5,0,0]])
        f = [[0,1,2], [0,2,0], [0,5,1]]
        report = self.export(v, f, np.ones_like(v))
        self.assertEqual(report["conditioning"]["removed_degenerate_faces"], 2)
        self.assertEqual(report["conditioning"]["unused_source_vertices"], 3)
        top = report["topology"]
        self.assertFalse(top["watertight"])
        self.assertTrue(top["manifold"])
        self.assertEqual(top["boundary_edges"], 3)
        self.assertEqual(top["faces"], 1)
        self.assertEqual(report["transform"]["bounds_max"][0], .5)
        snapshot = {p.name:p.read_bytes() for p in self.out.iterdir()}
        with self.assertRaisesRegex(ValueError, "closed manifold required"):
            self.export(v, f, np.ones_like(v), require_closed=True)
        self.assertEqual(snapshot, {p.name:p.read_bytes() for p in self.out.iterdir()})

    def test_pinched_vertex_and_distinct_shells(self):
        v = np.vstack([V, -V])
        f = np.vstack([F, F+4])
        top = self.export(v, f, np.ones_like(v))["topology"]
        self.assertEqual(top["components"], 2)
        self.assertEqual(top["nonmanifold_vertices"], 1)
        self.assertEqual(top["boundary_edges"], 0)
        self.assertFalse(top["watertight"])
        v[4:] += 3
        top = self.export(v, f, np.ones_like(v), require_closed=True)["topology"]
        self.assertEqual(top["components"], 2)
        self.assertTrue(top["watertight"])

    def test_nonmanifold_edges_duplicates_and_nearby_distinct_boundaries(self):
        top = self.export(V, np.vstack([F, F[0]]), C)["topology"]
        self.assertEqual(top["duplicate_faces"], 1)
        self.assertEqual(top["nonmanifold_edges"], 3)
        self.assertGreater(top["nonmanifold_vertices"], 0)
        self.assertFalse(top["manifold"])
        # Two opposite faces on top of each other do not become a closed solid.
        top = self.export(V, [F[0],F[0,::-1]], C)["topology"]
        self.assertEqual(top["duplicate_faces"], 1)
        self.assertFalse(top["watertight"])
        v = np.vstack([V[:3], V[:3]+[0,0,1e-12]])
        top = self.export(v, [[0,1,2], [3,5,4]], np.ones_like(v))["topology"]
        self.assertEqual(top["boundary_edges"], 6)
        self.assertEqual(top["vertices"], 6)
        self.assertEqual(top["components"], 2)

    def test_source_orientation_is_preserved_for_consistent_shell(self):
        self.export(V, F[:,::-1], C, require_closed=True)
        v, _, _, f = read_obj(self.out/"sample.obj")
        p = v[f[:,:,0]]
        volume = np.einsum("ij,ij->i", p[:,0], np.cross(p[:,1],p[:,2])).sum()/6
        self.assertLess(volume, 0)

    def test_input_validation_and_zero_height(self):
        cases = [
            (V, [[0,-1,2]], C), (V, [[0,1,4]], C),
            (V, [[0.,1.,2.]], C), (V, [[0,0,1]], C),
            (V*np.nan, F, C), (V, F, C*5), (V, F, C[:2]),
            (V, F, np.column_stack([C, np.zeros(4)])),
        ]
        for v,f,c in cases:
            with self.subTest(f=f), self.assertRaises(ValueError):
                self.export(v,f,c)
        with self.assertRaisesRegex(ValueError, "zero-height"):
            self.export([[0,0,0],[1,0,0],[0,0,2]],[[0,1,2]],C[:3],height=1.)
        with self.assertRaisesRegex(ValueError, "filename"):
            export_mesh(V,F,C,self.out,"../bad")
        self.assertEqual(list(self.out.iterdir()), [])

    def test_npz_cli_raw_hash_and_atlas_growth(self):
        raw = self.out/"source.npz"
        np.savez(raw, vertices=V, faces=F, colors=C)
        before = hashlib.sha256(raw.read_bytes()).hexdigest()
        cli = [sys.executable, str(Path(__file__).with_name("export_obj.py")), str(raw),
               "--out", str(self.out), "--name", "cli", "--texture-size", "8", "--require-closed"]
        result = subprocess.run(cli, capture_output=True, text=True, check=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["texture"]["width"], 16)
        self.assertEqual(hashlib.sha256(raw.read_bytes()).hexdigest(), before)
        for value in report["files"].values():
            self.assertTrue((self.out/value).is_file())
        invalid = self.out/"bad.npz"
        np.savez(invalid, vertices=V, faces=F)
        with self.assertRaisesRegex(ValueError, "must contain"):
            export_npz(invalid, self.out, "bad")


def cube_grid(n=16, cut=()):
    vertices, faces, ids = [], [], {}
    def vertex(point):
        key = tuple(point)
        if key not in ids:
            ids[key] = len(vertices)
            vertices.append(key)
        return ids[key]
    for axis in range(3):
        for cap in (0,n):
            for i in range(n):
                for j in range(n):
                    if axis == 1 and cap == n and (i,j) in cut:
                        continue
                    quad = []
                    for a,b in ((i,j),(i+1,j),(i+1,j+1),(i,j+1)):
                        p = [0,0,0]
                        p[axis],p[(axis+1)%3],p[(axis+2)%3] = cap,a,b
                        quad.append(vertex(p))
                    if cap == 0:
                        quad.reverse()
                    faces.extend([quad[:3],[quad[0],quad[2],quad[3]]])
    return np.asarray(vertices,dtype=float), np.asarray(faces), ids


class RepairTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = Path(self.tmp.name)

    def export(self, v, f, *, strict=True, **options):
        return export_mesh(v, f, np.clip(v/(np.max(v) or 1),0,1), self.out, "patch",
                           texture_size=32, require_closed=strict, repair_small_holes=True, **options)

    def test_concave_aperture_closes_without_changing_surface_outside_hole(self):
        missing = {(7,7),(7,8),(8,7)}
        v,f,_ = cube_grid(cut=missing)
        report = self.export(v,f)
        self.assertEqual(report["source_topology"]["boundary_edges"],8)
        self.assertEqual(report["repairs"]["added_faces"],6)
        self.assertEqual(report["repairs"]["capped_loops"],1)
        self.assertTrue(report["topology"]["watertight"])
        p, _, _, faces = read_obj(self.out/"patch.obj")
        pivot = np.array(report["transform"]["source_pivot"])
        added = p[faces[len(f):,:,0]]+pivot
        area = np.linalg.norm(np.cross(added[:,1]-added[:,0],added[:,2]-added[:,0]),axis=1).sum()/2
        self.assertAlmostEqual(area,3.)
        self.assertEqual(set(np.round(added[:,:,1].ravel(),5)),{16})
        for x,_,z in added.mean(axis=1):
            self.assertIn((int(z),int(x)),missing)

    def test_refuses_nonplanar_large_and_intersecting_repairs(self):
        cut={(7,7),(7,8),(8,7)}
        v,f,ids = cube_grid(cut=cut)
        v[ids[(7,16,7)],1] += .65
        result = self.export(v,f,strict=False)
        self.assertTrue(any("nonplanar" in s["reason"] for s in result["repairs"]["skipped"]))
        with self.assertRaisesRegex(ValueError,"closed manifold required"):
            self.export(V,F[:-1])  # A full side of a tetrahedron is a large opening.
        v,f,_ = cube_grid(cut=cut)
        offset = len(v)
        # A separate vertical triangle pierces the proposed surface patch.
        v = np.vstack([v,[7.3,15.7,7.3],[7.7,16.4,7.3],[7.3,16.4,7.7]])
        result = self.export(v,np.vstack([f, [offset,offset+1,offset+2]]),strict=False)
        self.assertFalse(result["topology"]["watertight"])
        self.assertTrue(any("intersects" in s["reason"] for s in result["repairs"]["skipped"]))

    def test_microscopic_crack_is_welded_without_inventing_faces(self):
        v,f,ids = cube_grid()
        center = ids[(8,16,8)]
        cuts = (np.any(f==center, axis=1)) & (v[f].mean(axis=1)[:,0] < 8)
        f[cuts] = np.where(f[cuts] == center, len(v), f[cuts])
        v = np.vstack([v, [8 + 1e-7,16,8]])
        before_v, before_f = v.copy(), f.copy()
        result = self.export(v,f)
        self.assertEqual(result["source_topology"]["boundary_edges"],4)
        self.assertEqual(result["repairs"]["welded_seams"],1)
        self.assertEqual(result["repairs"]["added_faces"],0)
        self.assertEqual(result["topology"]["faces"],len(f))
        self.assertTrue(result["topology"]["watertight"])
        self.assertLess(result["repairs"]["max_weld_displacement"],1e-7)
        np.testing.assert_array_equal(before_v,v)
        np.testing.assert_array_equal(before_f,f)

    def test_drop_specks_is_opt_in_and_only_removes_detached_geometry(self):
        v,f,_ = cube_grid(n=7)
        i = len(v)
        triangles = np.vstack([f,F+i])
        other = np.vstack([v,V*.001+10.])
        self.assertEqual(self.export(other,triangles)["topology"]["components"],2)
        result = self.export(other,triangles,drop_specks=True)
        self.assertEqual(result["repairs"]["removed_speck_components"],1)
        self.assertEqual(result["repairs"]["removed_speck_faces"],4)
        self.assertEqual(result["topology"]["components"],1)
        # This tiny shell meets the box at one vertex and must remain observable.
        joined = np.vstack([v,-V*.001])
        result = self.export(joined,triangles,drop_specks=True,strict=False)
        self.assertEqual(result["repairs"]["removed_speck_components"],0)
        self.assertFalse(result["topology"]["manifold"])


if __name__ == "__main__":
    unittest.main()

"""Source adapters for Scenario pairs, Google scans, Smithsonian scans and NASA models."""

import io
import json
import tarfile
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit

SCENARIO = "scenario-labs/3d-collection"
GSO = "hugging-3d/google-scanned-objects"
SMITHSONIAN = "hugging-3d/smithsonian-open-access-3d"
NASA = "hugging-3d/nasa-3d-resources"


class _RemoteFile(io.RawIOBase):
    """Read small metadata columns or TAR headers without downloading their asset shard."""

    def __init__(self, hub, repo, revision, entry, window):
        self.hub, self.repo, self.revision = hub, repo, revision
        self.path, self.size = entry["path"], entry["size"]
        self.window = min(window, hub.max_file_bytes)
        self.pos = 0
        self.cached_offset, self.cached_bytes = 0, b""

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=io.SEEK_SET):
        self.pos = (0, self.pos, self.size)[whence] + offset
        if self.pos < 0:
            raise ValueError("Invalid negative shard offset")
        return self.pos

    def read(self, size=-1):
        remaining = max(0, self.size - self.pos)
        size = remaining if size < 0 else min(remaining, size)
        if not size:
            return b""
        if size > min(self.hub.max_file_bytes, 8 << 20):
            raise ValueError(f"Metadata request too large in {self.path}: {size:,} bytes")
        start = self.pos - self.cached_offset
        if start < 0 or start + size > len(self.cached_bytes):
            length = min(remaining, max(size, self.window))
            self.cached_bytes = self.hub.range(self.repo, self.revision, self.path, self.pos, length)
            self.cached_offset = self.pos
            start = 0
        self.pos += size
        return self.cached_bytes[start:start + size]


def _shards(hub, repo, revision, folder, suffix):
    for entry in hub.tree(repo, revision, path=folder, max_entries=1000):
        if entry["type"] == "file" and entry["path"].endswith(suffix):
            yield entry


def _rows(hub, repo, revision, folder, columns):
    import pyarrow.parquet as pq

    for entry in _shards(hub, repo, revision, folder, ".parquet"):
        with _RemoteFile(hub, repo, revision, entry, 128 << 10) as source:
            parquet = pq.ParquetFile(source, pre_buffer=False)
            for batch in parquet.iter_batches(batch_size=32, columns=columns, use_threads=False):
                for row in batch.to_pylist():
                    yield entry["path"], row


def scenario(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(SCENARIO)
    cols = ["id", "inputs", "outputs", "license", "prompt"]
    pairs = {}
    for _, row in _rows(hub, SCENARIO, revision, "data", cols):
        if row["license"] != "cc-by-4.0":
            continue
        mesh = next((item for item in row["outputs"] if item["format"] == "glb"), None)
        inputs = (row["inputs"] or {}).get("assets") or []
        reference = next((item for item in inputs if (item.get("path") or "").lower().endswith(
            (".png", ".jpg", ".jpeg", ".webp"))), None)
        if mesh and reference:
            pairs[mesh["path"]] = dict(repo=SCENARIO, revision=revision, object_id=row["id"], license=row["license"],
                       mesh=mesh["path"], sha256=mesh["sha256"], image=reference["path"],
                       image_sha256=reference["sha256"], prompt=row["prompt"], attribution="Scenario",
                       source_url=f"https://huggingface.co/datasets/{SCENARIO}/blob/{revision}/{mesh['path']}")
    # Index sizes from the Hub before selecting an asset. Some individual GLBs
    # exceed a Colab run's entire per-file budget.
    found = 0
    for entry in hub.tree(SCENARIO, revision, path="assets", recursive=True, max_entries=20000):
        pair = pairs.get(entry["path"])
        if pair and entry["type"] == "file" and entry["size"] <= hub.max_file_bytes:
            yield pair
            found += 1
            if found >= limit:
                return


def gso(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(GSO)
    found = 0
    for entry in _shards(hub, GSO, revision, "data", ".tar"):
        # WebDataset places each object's members together. tarfile handles long names
        # and computes payload offsets for the original uncompressed TAR.
        with _RemoteFile(hub, GSO, revision, entry, 4096) as source, tarfile.open(fileobj=source, mode="r:") as tar:
            assets = {}
            for member in tar:
                if not member.isfile():
                    continue
                key, extension = member.name.rsplit(".", 1)
                if extension == "glb" and member.size <= hub.max_file_bytes:
                    assets.setdefault(key, {})["mesh_range"] = [member.offset_data, member.size]
                elif member.name.endswith(".thumbnail_0.jpg"):
                    key = member.name.removesuffix(".thumbnail_0.jpg")
                    item = assets.setdefault(key, {})
                    item["thumbnail"] = member.name
                    item["image_range"] = [member.offset_data, member.size]
                elif extension == "json" and member.size <= min(hub.max_file_bytes, 65536):
                    metadata = json.loads(tar.extractfile(member).read())
                    assets.setdefault(key, {})["metadata"] = metadata
                else:
                    continue
                item = assets[key]
                if "mesh_range" in item and "metadata" in item and "thumbnail" in item:
                    meta = item["metadata"]
                    yield dict(repo=GSO, revision=revision, object_id=meta["object_id"],
                               license="cc-by-4.0", mesh=entry["path"], filename="model.glb",
                               mesh_range=item["mesh_range"], image_member=item["thumbnail"],
                               image_range=item["image_range"],
                               attribution=meta.get("copyright") or "Google Scanned Objects, Copyright 2020 Google LLC",
                               source_url=f"https://huggingface.co/datasets/{GSO}/blob/{revision}/{entry['path']}")
                    found += 1
                    del assets[key]
                    if found >= limit:
                        return


def smithsonian(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(SMITHSONIAN)
    cols = ["package_id", "title", "data_source", "record_link", "mesh_url", "license",
            "media_usage_access", "sha256", "size_bytes", "preview_url"]
    found = 0
    for shard, row in _rows(hub, SMITHSONIAN, revision, "metadata", cols):
        if row["media_usage_access"] != "CC0" or row["license"].lower() != "cc0-1.0":
            continue
        if row["size_bytes"] > hub.max_file_bytes:
            continue
        url = row["mesh_url"]
        filename = unquote(PurePosixPath(urlsplit(url).path).name)
        if not filename.lower().endswith(".glb"):
            continue
        yield dict(repo=SMITHSONIAN, revision=revision, object_id=row["package_id"], license="cc0-1.0",
                   mesh=shard, filename=filename, external_url=url, sha256=row["sha256"],
                   attribution=f"{row['title']}, {row['data_source']}, Smithsonian Institution",
                   source_url=row["record_link"], preview_url=row["preview_url"])
        found += 1
        if found >= limit:
            return


def nasa(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(NASA)
    cols = ["model_id", "slug", "file_name", "contributors", "third_party_contributor", "page_url",
            "source_url", "sha256", "size_bytes", "file_name_matches_title"]
    seen = set()
    for shard, row in _rows(hub, NASA, revision, "models", cols):
        # The mirror's models subset was screened for insignia. Other contributors
        # can retain separate rights. A catalog subject may have several mesh variants.
        if row["third_party_contributor"] is not False or not row["file_name_matches_title"]:
            continue
        if row["size_bytes"] > hub.max_file_bytes or row["slug"] in seen:
            continue
        yield dict(repo=NASA, revision=revision, object_id=row["model_id"], license="nasa-media-usage-guidelines",
                   mesh=shard, filename=row["file_name"], external_url=row["source_url"], sha256=row["sha256"],
                   attribution=", ".join(row["contributors"] or ["NASA"]), source_url=row["page_url"])
        seen.add(row["slug"])
        if len(seen) >= limit:
            return


SOURCES = {"scenario": scenario, "gso": gso, "smithsonian": smithsonian, "nasa": nasa}

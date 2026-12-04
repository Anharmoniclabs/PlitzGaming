"""Bounded catalog adapters for published meshes and Objaverse-derived datasets.

The Objaverse variants share original GLBs. Their catalog revisions, creators
and per-object rights travel with each record. The common renderer produces
registered RGB, foreground and depth for the same view.
"""

import csv
import gzip
import io
import json
import re
from functools import lru_cache
from pathlib import PurePosixPath

OBJAVERSE = "allenai/objaverse"
XL = "allenai/objaverse-xl"
PLUS = "cindyxl/ObjaversePlusPlus"
RAND = "huanngzh/Objaverse-Rand6View"
TRELLIS = "gqk/TRELLIS-500K-fork"
SHAPENET = "ShapeNet/shapenetcore-glb"
MIB = 1024 * 1024
UID = re.compile(r"[0-9a-f]{32}")
LICENSES = {"cc0": "CC0-1.0", "by": "CC-BY"}
XL_LICENSES = {"Creative Commons Zero v1.0 Universal": "CC0-1.0",
               "Creative Commons - Attribution": "CC-BY"}


def _source_url(repo, revision, path):
    return f"https://huggingface.co/datasets/{repo}/blob/{revision}/{path}"


@lru_cache(maxsize=6)
def _metadata(hub, revision, shard):
    # The official Objaverse loader places the annotations for glbs/<shard>
    # together in metadata/<shard>.json.gz. Retain only fields needed here.
    path = f"metadata/{shard}.json.gz"
    compressed = hub.bytes(OBJAVERSE, revision, path, max_bytes=12 * MIB)
    with gzip.open(io.BytesIO(compressed)) as stream:
        raw = stream.read(48 * MIB + 1)
    if len(raw) > 48 * MIB:
        raise ValueError(f"Objaverse metadata shard exceeds the expansion limit: {path}")
    rows = []
    for uid, row in json.loads(raw).items():
        license_name = LICENSES.get(row.get("license"))
        if not (license_name and UID.fullmatch(uid)):
            continue
        author = row.get("user") or {}
        name = author.get("displayName") or author.get("username")
        if not name and license_name == "CC-BY":
            continue
        archive = (row.get("archives") or {}).get("glb") or {}
        size = archive.get("size")
        if not isinstance(size, int) or size <= 0:
            continue
        rows.append((uid, license_name, name or "", row.get("name") or uid, size))
    # Prioritize meshes that fit easily in a small session. Break ties using
    # the original catalog order to retain a mix of object sizes.
    return sorted(rows, key=lambda row: row[-1] > 4 * MIB)


def _original_meshes(hub, limit, catalog, revision, path, candidates=None):
    """Join a bounded source selection against original per-asset licenses."""
    original_rev = revision if catalog == OBJAVERSE else hub.revision(OBJAVERSE)
    provenance = _source_url(catalog, revision, path)
    if candidates is not None and not candidates:
        raise ValueError(f"No compatible object identifiers in the sampled catalog: {provenance}")
    count = 0
    # Up to eight individual metadata shards, never a recursive Hub listing.
    for index in range(8):
        shard = f"000-{index:03d}"
        for uid, license_name, author, title, size in _metadata(hub, original_rev, shard):
            if count >= limit:
                return
            if size > hub.max_file_bytes or (candidates is not None and uid not in candidates):
                continue
            extra = candidates[uid] if candidates is not None else {}
            if extra.get("catalog_license", license_name) != license_name:
                continue
            asset_url = f"https://sketchfab.com/3d-models/{uid}"
            yield {"repo": OBJAVERSE, "revision": original_rev,
                   "object_id": uid, "group_id": f"objaverse:{uid}", "license": license_name,
                   "attribution": f"{title} — {author or 'creator unspecified'} ({asset_url})",
                   "source_url": provenance, "asset_url": asset_url,
                   "mesh": f"glbs/{shard}/{uid}.glb", "estimated_mesh_bytes": size, **extra}
            count += 1
            if count >= limit:
                return
    if count == 0:
        raise ValueError(f"No eligible Objaverse mesh found in the bounded selection for {catalog}.")


def objaverse(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(OBJAVERSE)
    yield from _original_meshes(hub, limit, OBJAVERSE, revision, "README.md")


def _prefix_size(limit):
    return min(4 * MIB, max(512 * 1024, limit * 32 * 1024))


def _json_prefix_rows(raw):
    # Parse whole records only. The last UTF-8 character/record can be cut.
    prefix = raw.decode("utf-8", errors="surrogateescape").lstrip()
    if not prefix.startswith("["):
        raise ValueError("Expected an array of Objaverse++ annotations.")
    decoder = json.JSONDecoder()
    cursor = 1
    while cursor < len(prefix):
        if prefix[cursor].isspace() or prefix[cursor] == ",":
            cursor += 1
            continue
        try:
            record, cursor = decoder.raw_decode(prefix, cursor)
        except json.JSONDecodeError:
            break
        yield record


def objaverse_plusplus(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(PLUS)
    path = "annotated_800k.json"
    raw = hub.range(PLUS, revision, path, 0, _prefix_size(limit))
    selected = {}
    for record in _json_prefix_rows(raw):
        uid = record.get("UID", "")
        if (UID.fullmatch(uid) and record.get("score", 0) >= 2
                and record.get("is_scene") == "false" and record.get("is_multi_object") == "false"):
            selected[uid] = {"quality_score": record["score"]}
    yield from _original_meshes(hub, limit, PLUS, revision, path, selected)


def objaverse_rand6view(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(RAND)
    path = "objaverse_list_6w.json"
    members = hub.json(RAND, revision, path, max_bytes=4 * MIB)
    selected = {uid: {} for uid in members if UID.fullmatch(uid)}
    yield from _original_meshes(hub, limit, RAND, revision, path, selected)


def _sketchfab_uid(identifier):
    prefix = "https://sketchfab.com/3d-models/"
    if not isinstance(identifier, str) or not identifier.startswith(prefix):
        return None
    uid = identifier[len(prefix):]
    return uid if UID.fullmatch(uid) else None


def trellis(hub, limit):
    if limit <= 0:
        return
    revision = hub.revision(TRELLIS)
    path = "ObjaverseXL_sketchfab.csv"
    prefix = hub.range(TRELLIS, revision, path, 0, _prefix_size(limit))
    complete_lines = prefix.rsplit(b"\n", 1)[0].decode("utf-8")
    rows = csv.DictReader(io.StringIO(complete_lines, newline=""), strict=True)
    selected = {}
    try:
        for row in rows:
            uid = _sketchfab_uid(row["file_identifier"])
            if uid and re.fullmatch(r"[0-9a-f]{64}", row["sha256"]):
                selected[uid] = {"catalog_sha256": row["sha256"]}
    except csv.Error:
        # The byte cap may land inside a multiline quoted field.
        if rows.line_num < len(complete_lines.splitlines()):
            raise
    yield from _original_meshes(hub, limit, TRELLIS, revision, path, selected)


class _CatalogReader(io.RawIOBase):
    """Seekable, bounded HTTP ranges for selected Parquet columns."""

    def __init__(self, hub, repo, revision, path, size):
        self.hub = hub
        self.location = (repo, revision, path)
        self.size = size
        self.pos = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        position = (0, self.pos, self.size)[whence] + offset
        if position < 0:
            raise ValueError("Cannot seek before the beginning of the catalog.")
        self.pos = position
        return position

    def read(self, size=-1):
        remaining = max(0, self.size - self.pos)
        length = remaining if size < 0 else min(size, remaining)
        if length > 32 * MIB:
            raise ValueError("Selected Parquet column exceeds the 32 MiB read limit.")
        parts = []
        while length:
            chunk_size = min(4 * MIB, self.hub.max_file_bytes, length)
            chunk = self.hub.range(*self.location, self.pos, chunk_size)
            if len(chunk) != chunk_size:
                raise ValueError("Incomplete Objaverse-XL Parquet range.")
            parts.append(chunk)
            self.pos += chunk_size
            length -= chunk_size
        return b"".join(parts)


def objaverse_xl(hub, limit):
    if limit <= 0:
        return
    import pyarrow.parquet as pq

    revision = hub.revision(XL)
    path = "sketchfab/sketchfab.parquet"
    entries = hub.tree(XL, revision, path="sketchfab", max_entries=10)
    size = next((entry["size"] for entry in entries if entry["path"] == path), None)
    if not size:
        raise ValueError(f"Missing Objaverse-XL Sketchfab catalog at {revision}/{path}")
    selected = {}
    with _CatalogReader(hub, XL, revision, path, size) as reader:
        parquet = pq.ParquetFile(reader)
        columns = ["fileIdentifier", "license"]
        for batch in parquet.iter_batches(columns=columns, batch_size=8192, use_threads=False):
            for row in batch.to_pylist():
                uid = _sketchfab_uid(row["fileIdentifier"])
                license_name = XL_LICENSES.get(row["license"])
                if uid and license_name:
                    selected[uid] = {"catalog_license": license_name}
            if len(selected) >= max(4096, min(65536, 128 * limit)):
                break
    yield from _original_meshes(hub, limit, XL, revision, path, selected)


def shapenet(hub, limit):
    if limit <= 0:
        return
    if not hub.token:
        raise ValueError("ShapeNet GLBs require an HF_TOKEN approved for ShapeNet/shapenetcore-glb.")
    revision = hub.revision(SHAPENET)
    groups = [row["path"] for row in hub.tree(SHAPENET, revision, max_entries=100)
              if row["type"] == "directory"]
    if not groups:
        raise ValueError("No ShapeNet category directories are available with this token.")
    # Interleave selected models across categories without listing the full repository.
    yielded = 0
    per_group = max(1, (limit + len(groups) - 1) // len(groups))
    for category in groups:
        entries = hub.tree(SHAPENET, revision, path=category, max_entries=max(16, per_group * 2))
        taken = 0
        for entry in entries:
            path = entry["path"]
            if not path.endswith(".glb") or entry["size"] > hub.max_file_bytes:
                continue
            if yielded == 0:
                # The tree is public even when the actual geometry is gated.
                try:
                    header = hub.range(SHAPENET, revision, path, 0, 4)
                except RuntimeError as exc:
                    if any(code in str(exc) for code in ("HTTP 401", "HTTP 403")):
                        raise ValueError(f"The supplied HF_TOKEN needs approved access to {SHAPENET}.") from exc
                    raise
                if header != b"glTF":
                    raise ValueError("ShapeNet file did not contain a GLB header.")
            uid = PurePosixPath(path).stem
            yield {"repo": SHAPENET, "revision": revision, "mesh": path,
                   "object_id": uid, "group_id": f"shapenet:{uid}", "size": entry["size"],
                   "source_url": _source_url(SHAPENET, revision, path),
                   "license": "ShapeNet Terms of Use", "attribution": f"ShapeNetCore / {category} / {uid}"}
            yielded += 1
            taken += 1
            if yielded >= limit:
                return
            if taken == per_group:
                break


SOURCES = {"objaverse": objaverse, "objaverse-xl": objaverse_xl,
           "objaverse-plusplus": objaverse_plusplus, "objaverse-rand6view": objaverse_rand6view,
           "trellis-500k": trellis, "shapenet": shapenet}

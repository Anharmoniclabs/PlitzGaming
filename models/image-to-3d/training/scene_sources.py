"""Bounded, revision-pinned geometry sources for USDCraft and the MIDI 3D-FRONT repack."""

import csv
import hashlib
import io
import struct
import tarfile
import zlib
from functools import lru_cache
from pathlib import Path, PurePosixPath
from urllib.parse import quote


MIB = 1024 * 1024
USDCRAFT = "nvidia/USDCraft-10K"
FRONT = "huanngzh/3D-Front"
FRONT_SHARD = "3D-FRONT-SCENE.partaa"


def _relative(value):
    if not isinstance(value, str) or not value or "\\" in value or ":" in value:
        raise ValueError(f"Invalid relative dataset path: {value!r}")
    path = PurePosixPath(value)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise ValueError(f"Unsafe relative dataset path: {value!r}")
    return path


def usdcraft(hub, limit):
    """Read each selected object's PhysX package and stage its texture dependencies."""
    if limit < 1:
        return
    rev = hub.revision(USDCRAFT)
    manifest = hub.bytes(USDCRAFT, rev, "manifest.csv", max_bytes=16 * MIB)
    reader = csv.DictReader(io.StringIO(manifest.decode("utf-8-sig")))
    if not {"object_id", "path"}.issubset(reader.fieldnames or ()):
        raise ValueError(f"{USDCRAFT}: manifest.csv lacks object_id or path")
    # The manifest is category-sorted. Use repeatable ordering across categories.
    rows = sorted(reader, key=lambda row: hashlib.sha256(row["object_id"].encode()).digest())
    for row in rows[:limit]:
        folder = _relative(row["path"])
        meta = hub.json(USDCRAFT, rev, str(folder / "meta.json"), max_bytes=MIB)
        stage = meta.get("assets", {}).get("physx", {})
        if meta.get("object_id") != row["object_id"] or not isinstance(stage.get("files"), list):
            raise ValueError(f"{USDCRAFT}: incomplete PhysX package for {folder}")
        entry = _relative(stage.get("entry"))
        files = [_relative(path) for path in stage["files"]]
        if (entry not in files or entry.suffix.lower() != ".usdc"
                or any(path.parts[0] != "physx" for path in files)):
            raise ValueError(f"{USDCRAFT}: invalid stage or dependencies for {folder}")
        yield {
            "repo": USDCRAFT, "revision": rev, "object_id": row["object_id"],
            "license": "apache-2.0", "mesh": str(folder / entry),
            "files": [str(folder / path) for path in files if path != entry],
            "source_url": f"https://huggingface.co/datasets/{USDCRAFT}/tree/{rev}/{quote(str(folder))}",
        }


@lru_cache(maxsize=1)
def _front_prefix(hub, revision):
    """Cache only the first bounded prefix, including complete per-object GLBs."""
    length = min(hub.max_file_bytes, 64 * MIB)
    if length <= 0:
        raise ValueError("3D-FRONT requires a positive download budget")
    compressed = hub.range(FRONT, revision, FRONT_SHARD, 0, length)
    # A truncated DEFLATE stream is expected here. Bound its expanded size too.
    try:
        decoded = zlib.decompressobj(zlib.MAX_WBITS | 16).decompress(compressed, 128 * MIB)
    except zlib.error as exc:
        raise ValueError(f"{FRONT}: expected a gzip prefix in {FRONT_SHARD}") from exc
    members = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(decoded), mode="r:") as archive:
            for index, item in enumerate(archive):
                if index >= 10000:
                    break
                start, end = item.offset_data, item.offset_data + item.size
                if end > len(decoded):
                    break
                parts = PurePosixPath(item.name).parts
                if (not item.isfile() or len(parts) != 4 or parts[0] != "3D-FRONT-SCENE"
                        or parts[-1][-4:].lower() != ".glb" or ".." in parts
                        or item.size < 20 or item.size > hub.max_file_bytes):
                    continue
                magic, version, size = struct.unpack_from("<4sII", decoded, start)
                if magic == b"glTF" and version == 2 and size == item.size:
                    members[item.name] = (start, end)
    except tarfile.ReadError:
        # The byte cap can stop in the next header or member.
        pass
    return decoded, members


def front(hub, limit):
    """Sample valid furniture from the full repack, excluding MIDI's published test rooms."""
    if limit < 1:
        return
    rev = hub.revision(FRONT)
    _, members = _front_prefix(hub, rev)
    rooms = hub.json(FRONT, rev, "valid_room_ids.json", max_bytes=2 * MIB)
    furniture = hub.json(FRONT, rev, "valid_furniture_ids.json", max_bytes=8 * MIB)
    test = set(hub.json(FRONT, rev, "midi_test_room_ids.json", max_bytes=MIB))
    if not isinstance(rooms, list) or not isinstance(furniture, list) or len(rooms) != len(furniture):
        raise ValueError(f"{FRONT}: valid room and furniture indices do not align")
    objects = dict(zip(rooms, furniture))
    emitted = 0
    for member in members:
        _, house, room, filename = PurePosixPath(member).parts
        room_id = f"{house}/{room}"
        if room_id in test or filename[:-4] not in objects.get(room_id, ()):
            continue
        yield {
            "repo": FRONT, "revision": rev, "object_id": f"{room_id}/{filename[:-4]}",
            "group_id": room_id, "license": "cc-by-nc-4.0",
            "mesh": FRONT_SHARD, "archive_member": member, "materializer": "3d-front",
            "source_url": f"https://huggingface.co/datasets/{FRONT}/blob/{rev}/{FRONT_SHARD}",
        }
        emitted += 1
        if emitted >= limit:
            return
    if not emitted:
        raise ValueError(f"{FRONT}: the bounded archive prefix contained no complete eligible GLBs. "
                         "Increase the file budget (prefix cap 64 MiB) or supply extracted GLBs via --local-manifest.")


def materialize_front(hub, record, destination):
    """Stage the exact, complete embedded GLB. Never extract tar paths onto disk."""
    if record["repo"] != FRONT or record["mesh"] != FRONT_SHARD:
        raise ValueError("Invalid 3D-FRONT archive record")
    decoded, members = _front_prefix(hub, record["revision"])
    member = record["archive_member"]
    if member not in members:
        raise ValueError(f"{FRONT}: {member} is unavailable within the current archive prefix budget")
    start, end = members[member]
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    path = destination / (hashlib.sha256(member.encode()).hexdigest() + ".glb")
    path.write_bytes(memoryview(decoded)[start:end])
    return path


SOURCES = {"3d-front": front, "usdcraft": usdcraft}

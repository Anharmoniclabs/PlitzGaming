"""Build bounded, revision-pinned, object-disjoint Plitz training views from real meshes."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit

import large_sources
import scan_sources
import scene_sources
from hub import Hub, MIB, atomic_text, relative, sha256
from render_asset import FORMATS, render_asset

SOURCES = {**large_sources.SOURCES, **scan_sources.SOURCES, **scene_sources.SOURCES}
OPEN = {"cc0", "cc0-1.0", "cc-by", "cc-by-3.0", "cc-by-4.0", "apache-2.0", "mit", "public-domain"}
CUSTOM = {"nasa-media-usage-guidelines", "shapenet terms of use"}
TERMS = {"3d-front": "cc-by-nc-4.0", "shapenet": "shapenet terms of use", "nasa": "nasa-media-usage-guidelines"}


def approved(license_name, args):
    label = license_name.lower().strip()
    return (label in OPEN or (label == "cc-by-nc-4.0" and args.include_noncommercial)
            or (label in CUSTOM and args.include_custom_terms))


def lines(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def json_lines(rows):
    return "".join(json.dumps(row, sort_keys=True, ensure_ascii=False) + "\n" for row in rows)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def local_objects(path):
    for row in lines(path):
        model = (path.parent / row["mesh"]).resolve(strict=True)
        # A local manifest is an explicit instruction to read trusted local files.
        if model.suffix.lower() not in FORMATS or not row.get("object_id") or not row.get("license"):
            raise ValueError("A local row needs a supported mesh, object_id and license")
        yield {**row, "repo": row.get("repo", "local"), "revision": row.get("revision", "local"),
               "_local": model, "sha256": sha256(model)}


def external(url, source):
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    if parsed.scheme == "https" and not parsed.username and not parsed.password and parsed.port in (None, 443):
        if source == "smithsonian" and host in ("3d-api.si.edu", "smithsonian-open-access.s3-us-west-2.amazonaws.com"):
            return url
        if source == "nasa" and (host.endswith(".nasa.gov") or (host == "raw.githubusercontent.com"
                                  and parsed.path.startswith("/nasa/NASA-3D-Resources/"))):
            return url
    raise ValueError("Unsupported upstream geometry URL")


def get_mesh(hub, row, source, stage, budget):
    if source == "local":
        mesh = row["_local"]
        if mesh.stat().st_size > budget:
            raise ValueError("Local mesh exceeds the asset budget")
        return mesh
    if row.get("materializer") == "3d-front" and source == "3d-front":
        return scene_sources.materialize_front(hub, row, stage)
    repo, rev, mesh = (row[key] for key in ("repo", "revision", "mesh"))
    target = stage / relative(row.get("filename", mesh))
    if target.suffix.lower() not in FORMATS:
        raise ValueError(f"Unsupported geometry format: {target.suffix}")
    target.parent.mkdir(parents=True, exist_ok=True)
    if "mesh_range" in row:
        offset, size = row["mesh_range"]
        if size > budget:
            raise ValueError("Mesh exceeds the asset budget")
        target.write_bytes(hub.range(repo, rev, mesh, offset, size))
    else:
        url = external(row["external_url"], source) if "external_url" in row else hub.url(repo, rev, mesh)
        hub.download(url, target, budget)
    remaining = budget - target.stat().st_size
    for file in dict.fromkeys(row.get("files", [])):
        sidecar = stage / relative(file)
        if sidecar == target:
            continue
        hub.download(hub.url(repo, rev, file), sidecar, remaining)
        remaining -= sidecar.stat().st_size
    return target


def assign_splits(rows, previous):
    groups = {row["group_id"] for row in rows}
    splits = {key: value for key, value in previous.items() if key in groups}
    order = sorted(groups - splits.keys(), key=lambda key: digest(["plitz-split-v1", key]))
    # Give tiny pilots a held-out object wherever there are enough independent groups.
    for split in ("train", "validation", "test"):
        if split not in splits.values() and order:
            splits[order.pop(0)] = split
    for key in order:
        number = int(digest(["plitz-split-v1", key])[:8], 16) % 100
        splits[key] = "train" if number < 80 else "validation" if number < 90 else "test"
    for row in rows:
        row["split"] = splits[row["group_id"]]
    return splits


def disk_use(root):
    return sum(path.stat().st_size for path in root.rglob("*") if path.is_file())


def prepare(args):
    work = args.work_dir.resolve()
    work.mkdir(parents=True, exist_ok=True)
    cache = (args.cache_dir or work / "scratch").resolve()
    cache.mkdir(parents=True, exist_ok=True)
    names = list(SOURCES) if args.sources == "all" else list(dict.fromkeys(args.sources.split(",")))
    if args.local_manifest and "local" not in names:
        names.append("local")
    if set(names) - (SOURCES.keys() | {"local"}):
        raise ValueError(f"Unknown sources: {set(names) - (SOURCES.keys() | {'local'})}")
    if "local" in names and not (args.local_manifest and args.local_manifest.is_file()):
        raise ValueError("--sources local requires --local-manifest pointing to a JSONL file")
    if (args.objects_per_source < 1 or args.max_file_mib < 1 or args.max_disk_gib <= 0
            or not 24 <= args.size <= 256 or not 4 <= args.views <= 24):
        raise ValueError("Use positive budgets, 24–256 pixels and 4–24 views")
    recipe = {"renderer": sha256(Path(__file__).with_name("render_asset.py")), "size": args.size,
              "usd_fallback": sha256(Path(__file__).with_name("usd_mesh.py")),
              "views": args.views, "sources": sorted(names), "noncommercial": args.include_noncommercial,
              "custom_terms": args.include_custom_terms}
    config = work / "prepare-config.json"
    if config.exists() and json.loads(config.read_text()) != recipe:
        raise ValueError("Source selection, renderer or view settings changed. Choose a new work directory.")
    atomic_text(config, json.dumps(recipe, indent=2) + "\n")
    (work / "objects").mkdir(exist_ok=True)
    hub = Hub(work, args.max_file_mib * MIB)
    limit = int(args.max_disk_gib * 1024 * MIB)
    used = disk_use(work)
    records = {}
    by_content = {}
    previous = {row["group_id"]: row["split"] for row in lines(work / "manifest.jsonl")}
    # Per-object receipts survive disconnects even before the aggregate manifest is written.
    for receipt in sorted((work / "objects").glob("*.json")):
        row = json.loads(receipt.read_text())
        data = work / row["npz"]
        if data.is_file() and sha256(data) == row["views_sha256"]:
            records[row["object_id"]] = row
            by_content[row["mesh_sha256"]] = row["group_id"]
    if "local" in names:
        # Fail closed if a local ID was edited or removed after rendering.
        current = {f"{row['repo']}:{row['object_id']}": row for row in local_objects(args.local_manifest)}
        for key, old in records.items():
            if old["source"] == "local" and (key not in current or
                    current[key]["sha256"] != old["mesh_sha256"] or
                    current[key]["license"] != old["license"] or
                    current[key].get("group_id", key) != old["group_id"]):
                raise ValueError(f"Previously prepared local object changed: {key}. Use a new work directory.")
    counts = Counter(row["source"] for row in records.values())
    report = {}
    for name in names:
        print(f"Preparing {name} ({counts[name]}/{args.objects_per_source} objects cached)", flush=True)
        stats = report[name] = {"ready": counts[name], "sampled": 0, "failed": 0, "duplicate": 0, "details": []}
        def issue(exc):
            stats["failed"] += 1
            if len(stats["details"]) < 6:
                stats["details"].append(str(exc).strip()[-900:])
        if name in TERMS and not approved(TERMS[name], args):
            stats["status"] = "skipped: enable " + ("--include-noncommercial" if name == "3d-front" else "--include-custom-terms")
            continue
        if counts[name] >= args.objects_per_source and not args.refresh and name != "local":
            stats["status"] = "cached"
            continue
        try:
            iterator = (local_objects(args.local_manifest) if name == "local" else
                        SOURCES[name](hub, max(12, 4 * args.objects_per_source)))
            for row in iterator:
                stats["sampled"] += 1
                key = f"{row['repo']}:{row['object_id']}"
                try:
                    if not approved(row["license"], args):
                        raise ValueError(f"Terms not enabled: {row['license']}")
                    if key in records:
                        stats["duplicate"] += 1
                        continue
                    if counts[name] >= args.objects_per_source:
                        break
                    available = min(hub.max_file_bytes, limit - used, shutil.disk_usage(cache).free)
                    if available <= 0 or row.get("size", 0) > available:
                        raise ValueError("Requested mesh exceeds the remaining download or storage budget")
                    with tempfile.TemporaryDirectory(dir=cache) as temp:
                        mesh = get_mesh(hub, row, name, Path(temp), available)
                        checksum = sha256(mesh)
                        expected = (row.get("sha256"), row.get("catalog_sha256"))
                        if any(value and value.lower() != checksum for value in expected):
                            raise ValueError(f"Geometry checksum mismatch for {key}")
                        if checksum in by_content:
                            stats["duplicate"] += 1
                            continue
                        identity = digest([key, row["revision"], checksum, recipe["renderer"], args.views, args.size])
                        npz = Path("objects") / f"{identity}.npz"
                        rendered = render_asset(mesh, work / npz, size=args.size, views=args.views,
                                                seed=int(identity[:8], 16))
                        size = rendered.stat().st_size
                        if used + size > limit:
                            rendered.unlink()
                            raise ValueError("Rendered views exceed the prepared-data budget")
                        group = row.get("group_id", key)
                        record = {k: v for k, v in row.items() if not k.startswith("_")}
                        record.update(source=name, object_id=key, group_id=group, mesh_sha256=checksum,
                                      npz=str(npz), views_sha256=sha256(rendered), size_px=args.size, views=args.views)
                        if name == "local":
                            record["mesh"] = mesh.name
                        receipt = rendered.with_suffix(".json")
                        atomic_text(receipt, json.dumps(record, sort_keys=True) + "\n")
                        used += size + receipt.stat().st_size
                        records[key] = record
                        by_content[checksum] = group
                        counts[name] += 1
                        stats["ready"] = counts[name]
                        print(f"{name}: {counts[name]} ready ({key})", flush=True)
                except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
                    issue(exc)
                if counts[name] >= args.objects_per_source and not args.refresh and name != "local":
                    break
        except Exception as exc:
            issue(exc)
        stats["status"] = "ready" if counts[name] >= args.objects_per_source else "partial" if counts[name] else "unavailable"
    rows = sorted(records.values(), key=lambda row: row["object_id"])
    assign_splits(rows, previous)
    atomic_text(work / "sources.json", json.dumps(report, indent=2) + "\n")
    if not rows:
        raise ValueError(f"No real assets prepared. See {work / 'sources.json'}")
    atomic_text(work / "manifest.jsonl", json_lines(rows))
    attribution_keys = ("object_id", "source", "repo", "revision", "group_id", "license", "attribution", "source_url", "asset_url", "mesh_sha256")
    atomic_text(work / "attribution.jsonl", json_lines([{k: row[k] for k in attribution_keys if k in row} for row in rows]))
    print(json.dumps({"objects": len(rows), "splits": dict(Counter(row["split"] for row in rows)),
                      "sources": {name: s["ready"] for name, s in report.items()}}), flush=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--work-dir", required=True, type=Path)
    cli.add_argument("--cache-dir", type=Path)
    cli.add_argument("--sources", default="all", help="all, or comma-separated source aliases (local for a JSONL)")
    cli.add_argument("--objects-per-source", default=3, type=int)
    cli.add_argument("--max-file-mib", default=96, type=int)
    cli.add_argument("--max-disk-gib", default=3, type=float)
    cli.add_argument("--views", default=6, type=int)
    cli.add_argument("--size", default=96, type=int)
    cli.add_argument("--local-manifest", type=Path)
    cli.add_argument("--include-custom-terms", action="store_true")
    cli.add_argument("--include-noncommercial", action="store_true")
    cli.add_argument("--refresh", action="store_true", help="Revisit the pinned catalog even when the source quota is met")
    prepare(cli.parse_args())

"""Collect the locked WebAssembly dependency notices and the Rust library's upstream notices."""
import argparse
import json
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
# These crates omit the repository-root license from their crates.io archives.
# Use the license from exactly the repository revision identified in .cargo_vcs_info.json.
FALLBACKS = {
    "profiling": ("8271551172eb6fa4cba47369aedd93790c623df9", "profiling-MIT.txt"),
    "profiling-procmacros": ("8271551172eb6fa4cba47369aedd93790c623df9", "profiling-MIT.txt"),
    "rstar": ("c8c5bf9e41468281d030869d409e3f67f1aaf5b7", "rstar-MIT.txt"),
}


def command(*args):
    return subprocess.check_output(args, cwd=ROOT, text=True).strip()


def web_dependencies():
    metadata = json.loads(command("cargo", "metadata", "--locked", "--format-version", "1",
                                  "--filter-platform", "wasm32-unknown-unknown"))
    packages = {p["id"]: p for p in metadata["packages"]}
    edges = {node["id"]: node["deps"] for node in metadata["resolve"]["nodes"]}
    pending = [next(key for key, p in packages.items() if p["name"] == "engine-web")]
    reached = set()
    while pending:
        key = pending.pop()
        if key in reached:
            continue
        reached.add(key)
        pending.extend(dep["pkg"] for dep in edges[key]
                       if any(kind["kind"] in (None, "build") for kind in dep["dep_kinds"]))
    return sorted((packages[key] for key in reached if packages[key]["source"]),
                  key=lambda p: (p["name"], p["version"]))


def license_files(package):
    crate = Path(package["manifest_path"]).parent
    names = ("LICENSE", "LICENCE", "COPYRIGHT", "NOTICE", "COPYING")
    files = sorted(path for path in crate.iterdir() if path.is_file() and path.name.upper().startswith(names))
    if package.get("license_file"):
        declared = crate / package["license_file"]
        if declared not in files:
            files.append(declared)
    if files:
        return [(p.name, p.read_text(encoding="utf-8")) for p in files]
    commit, filename = FALLBACKS[package["name"]]
    assert json.loads((crate / ".cargo_vcs_info.json").read_text())["git"]["sha1"] == commit
    origin = f'{package["repository"]}/blob/{commit}/LICENSE-MIT'
    return [(origin, (ROOT / "licenses" / filename).read_text(encoding="utf-8"))]


def cargo_notices(packages):
    body = ["PlitzGaming third-party notices",
            "This inventory covers Cargo's normal and build dependencies for the engine-web WASM target.",
            "The Rust standard library's release notices are included beside this file in rust-stdlib-notices.zip.",
            "Identical notice texts share an entry in the text index below.", ""]
    ids = {}
    for p in packages:
        body.extend([f'{p["name"]} {p["version"]}  |  {p["license"]}', p["repository"] or p["source"]])
        for name, content in license_files(p):
            key = content.strip("\n")
            number = ids.setdefault(key, len(ids) + 1)
            body.append(f"  [{number:03}] {name}")
        body.append("")
    body.append("Text index")
    for text, number in ids.items():
        body.extend(["", f"[{number:03}]", text])
    body.extend(["Meshoptimizer 0.23.0 (browser decoder and offline encoder)",
                 "https://github.com/zeux/meshoptimizer/tree/v0.23",
                 (SITE / "graphics/vendor/meshoptimizer-LICENSE.md").read_text().rstrip()])
    return ("\n".join(body) + "\n").encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    packages = web_dependencies()
    text = cargo_notices(packages)
    notice = SITE / "third-party-notices.txt"
    rust_docs = Path(command("rustc", "--print", "sysroot")) / "share" / "doc" / "rust"
    std_name = "COPYRIGHT-library.html"
    std = {std_name: (rust_docs / std_name).read_bytes()}
    for license_file in sorted((rust_docs / "licenses").glob("*.txt")):
        std[f"licenses/{license_file.name}"] = license_file.read_bytes()
    archive = SITE / "rust-stdlib-notices.zip"
    if args.check:
        if notice.read_bytes() != text:
            raise SystemExit(f"Stale {notice.name}")
        with ZipFile(archive) as z:
            if set(z.namelist()) != set(std) or any(z.read(k) != v for k, v in std.items()):
                raise SystemExit(f"Stale {archive.name}")
    else:
        notice.write_bytes(text)
        with ZipFile(archive, "w") as z:
            for name, content in std.items():
                entry = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                z.writestr(entry, content, compress_type=ZIP_DEFLATED, compresslevel=9)
    print(f"Verified notices for {len(packages)} Cargo packages and the Rust standard library.")


if __name__ == "__main__":
    main()

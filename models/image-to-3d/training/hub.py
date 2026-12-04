"""Small, bounded Hugging Face reader. Keep an immutable revision for each source."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import tempfile
from urllib.parse import quote, urlparse

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


MIB = 1024 ** 2
HF = "https://huggingface.co"


def relative(path):
    if not isinstance(path, str) or not path or "\\" in path or ":" in path or any(
            part in ("", ".", "..") for part in path.split("/")):
        raise ValueError(f"Expected a relative dataset filename: {path!r}")
    return PurePosixPath(path)


def atomic_text(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        handle.write(value)
        name = handle.name
    os.replace(name, path)


def sha256(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class Hub:
    def __init__(self, work_dir, max_file_bytes, token=None):
        self.pin_file = Path(work_dir) / "revisions.json"
        self.pins = json.loads(self.pin_file.read_text()) if self.pin_file.exists() else {}
        self.max_file_bytes = max_file_bytes
        self.token = token or os.environ.get("HF_TOKEN")
        self.session = requests.Session()
        retries = Retry(total=3, backoff_factor=.5, status_forcelist=(429, 500, 502, 503, 504))
        self.session.mount("https://", HTTPAdapter(max_retries=retries))

    def request(self, url, headers=None):
        headers = dict(headers or {})
        if self.token and urlparse(url).hostname == "huggingface.co":
            headers["Authorization"] = f"Bearer {self.token}"
        response = self.session.get(url, headers=headers, timeout=(10, 60), stream=True)
        if not response.ok:
            status = response.status_code
            response.close()
            raise RuntimeError(f"HTTP {status} reading {url.split('?')[0]}")
        return response

    @staticmethod
    def repo_path(repo):
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or ".." in repo.split("/"):
            raise ValueError(f"Invalid dataset ID {repo!r}")
        return repo

    def revision(self, repo):
        repo = self.repo_path(repo)
        if repo not in self.pins:
            with self.request(f"{HF}/api/datasets/{repo}/revision/main?expand=sha") as response:
                revision = json.loads(self.read(response, 8*MIB))["sha"]
            if not re.fullmatch(r"[0-9a-f]{40}", revision):
                raise ValueError("Hub returned an invalid revision")
            self.pins[repo] = revision
            atomic_text(self.pin_file, json.dumps(self.pins, indent=2, sort_keys=True) + "\n")
        return self.pins[repo]

    def base_url(self, repo, rev):
        if not re.fullmatch(r"[0-9a-f]{40}", rev):
            raise ValueError("Expected an immutable Hub revision")
        return f"{HF}/datasets/{self.repo_path(repo)}/resolve/{rev}"

    def url(self, repo, rev, path):
        return f"{self.base_url(repo, rev)}/{quote(str(relative(path)))}"

    @staticmethod
    def chunks(response, limit):
        if int(response.headers.get("Content-Length", 0)) > limit:
            raise ValueError(f"Payload exceeds {limit} bytes")
        size = 0
        for chunk in response.iter_content(min(256 * 1024, limit + 1)):
            size += len(chunk)
            if size > limit:
                raise ValueError(f"Payload exceeds {limit} bytes")
            yield chunk

    def read(self, response, limit):
        return b"".join(self.chunks(response, limit))

    def bytes(self, repo, rev, path, max_bytes=None):
        with self.request(self.url(repo, rev, path)) as response:
            return self.read(response, min(max_bytes or self.max_file_bytes, self.max_file_bytes))

    def json(self, repo, rev, path, max_bytes=None):
        return json.loads(self.bytes(repo, rev, path, max_bytes))

    def tree(self, repo, rev, path="", recursive=False, max_entries=1000):
        self.base_url(repo, rev)
        folder = "/" + quote(str(relative(path))) if path else ""
        url = f"{HF}/api/datasets/{repo}/tree/{rev}{folder}?recursive={str(recursive).lower()}&limit=100"
        count = 0
        while url and count < max_entries:
            if urlparse(url).hostname != "huggingface.co":
                raise ValueError("Unexpected pagination host")
            with self.request(url) as response:
                entries = json.loads(self.read(response, 8*MIB))
                url = response.links.get("next", {}).get("url")
            for entry in entries:
                yield entry
                count += 1
                if count >= max_entries:
                    return

    def range(self, repo, rev, path, offset, length):
        if offset < 0 or not 0 < length <= self.max_file_bytes:
            raise ValueError("Range exceeds the configured budget")
        end = offset + length - 1
        url = self.url(repo, rev, path) + f"?download=true&range={offset}-{end}"
        with self.request(url, {"Range": f"bytes={offset}-{end}", "Accept-Encoding": "identity"}) as response:
            if response.status_code != 206 or not re.fullmatch(
                    rf"bytes {offset}-{end}/\d+", response.headers.get("Content-Range", "")):
                raise ValueError("Server did not return the exact requested byte range")
            data = self.read(response, length)
            if len(data) != length:
                raise ValueError("Truncated range")
            return data

    def download(self, url, path, limit):
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.request(url) as response, path.open("wb") as output:
            for chunk in self.chunks(response, min(limit, self.max_file_bytes)):
                output.write(chunk)

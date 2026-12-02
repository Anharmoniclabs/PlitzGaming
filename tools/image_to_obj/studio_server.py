"""Run the private, single-job Plitz image-to-OBJ browser workspace on loopback."""
import argparse
import contextlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit
import zipfile


HERE = Path(__file__).resolve().parent
MAX_UPLOAD = 20*1024*1024
MAX_PIXELS = 20_000_000
FILES = ("asset.obj", "asset.mtl", "asset-albedo.png", "asset-report.json")
STAGES = {
    "loading checkpoint": "Loading model weights",
    "running image encoder": "Encoding your image",
    "latent saved": "Preparing the surface decoder",
    "extracting colored surface": "Extracting geometry and color",
    "complete": "Baking the UV texture and checking topology",
}


class RequestError(Exception):
    def __init__(self, status, message):
        self.status = status
        self.message = message


def jpeg_dimensions(data):
    i = 2
    frame_markers = {0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf}
    while i < len(data) and data[i] == 255:
        while i < len(data) and data[i] == 255:
            i += 1
        if i+3 > len(data):
            break
        marker = data[i]
        i += 1
        size = int.from_bytes(data[i:i+2],"big")
        if size < 2 or i+size > len(data) or marker in {0xda,0xd9}:
            break
        if marker in frame_markers and size >= 8:
            h,w = struct.unpack(">HH",data[i+3:i+7])
            return w,h
        i += size
    raise RequestError(400,"The JPEG size could not be read.")


def check_image(data, mime):
    if mime == "image/png" and data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR" and len(data) >= 33:
        w,h = struct.unpack(">II",data[16:24])
        suffix = ".png"
    elif mime == "image/jpeg" and data[:2] == b"\xff\xd8":
        w,h = jpeg_dimensions(data)
        suffix = ".jpg"
    else:
        raise RequestError(415,"Choose a PNG or JPEG image.")
    if min(w,h)<1 or max(w,h)>8192 or w*h>MAX_PIXELS:
        raise RequestError(413,"Use an image under 20 megapixels and 8,192 pixels per side.")
    return suffix


def stop_process(process):
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill","/PID",str(process.pid),"/T","/F"],capture_output=True,check=False)
    else:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid,signal.SIGTERM)
        try:
            process.wait(timeout=4)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid,signal.SIGKILL)


class Jobs:
    def __init__(self, cache, entry=None):
        self.cache = Path(cache).expanduser().resolve()
        self.entry = HERE/"make_obj.py" if entry is None else Path(entry).resolve()
        self.temp = tempfile.TemporaryDirectory(prefix="plitz-local-")
        self.root = Path(self.temp.name)
        self.lock = threading.RLock()
        self.job = self.finished = self.process = self.worker = None
        self.receiving = self.stopping = False
        self.readers = {}

    def reserve(self):
        with self.lock:
            if self.receiving or self.stopping or self.job and self.job["state"] == "running":
                raise RequestError(409,"A reconstruction is already running.")
            self.receiving = True

    def release(self):
        with self.lock:
            self.receiving = False

    def start(self, data, suffix, height, matte, closed, detail=False):
        with self.lock:
            if self.stopping:
                raise RequestError(503,"The local generator is closing.")
            ident = secrets.token_hex(12)
            job = {"id":ident,"state":"running","stage":"Preparing reconstruction","start":time.monotonic()}
            if not (self.cache/"setup.json").is_file():
                job["stage"] = "Preparing the model cache for first use"
            elif matte:
                job["stage"] = "Preparing the foreground"
            folder = self.root/ident
            folder.mkdir(mode=0o700)
            prior_job = self.job
            try:
                image = folder/("subject"+suffix)
                image.write_bytes(data)
                self.worker = threading.Thread(target=self._run,args=(job,folder,image,height,matte,closed,detail),
                                               name="plitz-reconstruction")
                self.job = job
                self.worker.start()
            except BaseException:
                self.job = prior_job
                shutil.rmtree(folder,ignore_errors=True)
                raise
            return self.snapshot(ident)

    def _run(self, job, folder, image, height, matte, closed, detail):
        result = folder/"result"
        args = [sys.executable,"-u",str(self.entry),"--image",str(image),"--out",str(result),
                "--cache",str(self.cache),"--name","asset","--height",str(height),
                "--repair-small-holes","--drop-specks"]
        if matte:
            args.append("--remove-background")
        if closed:
            args.append("--require-closed")
        if detail:
            args.append("--front-detail")
        message = "Generation failed. Check that the model cache and PyTorch are available, then try a clearer image."
        archive = self.root/(job["id"]+".zip")
        success = False
        try:
            with self.lock:
                if self.stopping:
                    return
                extra = {"creationflags":subprocess.CREATE_NEW_PROCESS_GROUP} if os.name=="nt" else {"start_new_session":True}
                proc = subprocess.Popen(args,cwd=folder,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                                        text=True,encoding="utf-8",errors="replace",**extra)
                self.process = proc
            with proc.stdout:
                for line in proc.stdout:
                    value = line.strip()
                    with self.lock:
                        if value in STAGES:
                            job["stage"] = STAGES[value]
                        if value.startswith("Verified local cache:") or value.startswith("Data and inference dependencies ready:"):
                            job["stage"] = "Preparing the foreground" if matte else "Starting reconstruction"
                    if "closed manifold required" in value:
                        message = "The surface still has open geometry. Clear “Require closed surface” to export it for inspection."
                    elif "out of memory" in value.lower():
                        message = "The reconstruction ran out of memory. Close other applications and try again."
                    elif "transparent" in value.lower() and "valueerror" in value.lower():
                        message = "The foreground could not be read. Use a cropped image with a visible subject."
            code = proc.wait()
            if code:
                if code in {-9,137,247}:
                    message = "The system stopped the reconstruction process. Free memory or use a machine with more available RAM."
                return
            with self.lock:
                job["stage"] = "Packaging the OBJ and texture"
            report = json.loads((result/FILES[3]).read_text(encoding="utf-8"))
            topo = report["topology"]
            summary = {"vertices":int(topo["vertices"]), "faces":int(topo["faces"]),
                       "components":int(topo["components"]),"watertight":bool(topo["watertight"])}
            if detail:
                summary["front_detail"] = "applied" if report.get("front_projection") else "original reconstruction colors"
            with zipfile.ZipFile(archive,"w",compression=zipfile.ZIP_DEFLATED) as bundle:
                for name in FILES:
                    bundle.write(result/name,name)
            with self.lock:
                if self.finished and not self.readers.get(self.finished["id"]):
                    (self.root/(self.finished["id"]+".zip")).unlink(missing_ok=True)
                job["summary"] = summary
                self.finished = job
                success = True
        except (OSError, ValueError, TypeError, KeyError, zipfile.BadZipFile):
            message = "The reconstruction could not be packaged. Check available disk space and the installation."
        finally:
            if not success:
                archive.unlink(missing_ok=True)
            shutil.rmtree(folder,ignore_errors=True)
            with self.lock:
                self.process = None
                job["elapsed"] = round(time.monotonic()-job["start"],1)
                job.update(state="ready" if success else "failed",stage="OBJ bundle ready" if success else message)

    def _find(self, ident):
        if self.job and (not ident or self.job["id"] == ident):
            return self.job
        if self.finished and self.finished["id"] == ident:
            return self.finished
        if ident:
            raise RequestError(404,"This job is no longer available.")
        return None

    def snapshot(self, ident=None):
        with self.lock:
            info = self._find(ident)
            if not info:
                return {"state":"idle"}
            public = {key:info[key] for key in ("id","state","stage","summary") if key in info}
            public["elapsed"] = info.get("elapsed",round(time.monotonic()-info["start"],1))
            return public

    @contextlib.contextmanager
    def download(self, ident):
        with self.lock:
            if not self.finished or ident != self.finished["id"] or self.finished["state"] != "ready":
                raise RequestError(404,"This bundle is no longer available.")
            # Open while the finished job is locked so a new completion cannot
            # unlink its archive between lookup and streaming.
            path = self.root/(ident+".zip")
            handle = path.open("rb")
            self.readers[ident] = self.readers.get(ident,0)+1
        try:
            with handle:
                yield handle
        finally:
            with self.lock:
                self.readers[ident] -= 1
                if not self.readers[ident]:
                    del self.readers[ident]
                    if self.finished and self.finished["id"] != ident:
                        path.unlink(missing_ok=True)

    def close(self):
        with self.lock:
            self.stopping = True
            proc, worker = self.process, self.worker
        if proc:
            stop_process(proc)
        if worker:
            worker.join()
        self.temp.cleanup()


class LocalServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, port, cache, *, entry=None):
        page = (HERE/"generator.html").read_text(encoding="utf-8")
        super().__init__(("127.0.0.1",port),Handler)
        self.page = page
        self.token = secrets.token_urlsafe(32)
        self.jobs = Jobs(cache,entry)

    def server_close(self):
        if getattr(self,"jobs",None):
            self.jobs.close()
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    server_version = "PlitzStudio"
    sys_version = ""
    timeout = 15

    def log_message(self, fmt, *args):
        pass

    def fail(self, exc):
        self.send_json({"error":exc.message},exc.status)

    def send_json(self, value, status=200):
        self.send_bytes(json.dumps(value).encode("utf-8"),"application/json; charset=utf-8",status)

    def respond(self, mime, length, status=200, extra=None):
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(length))
        self.send_header("Cache-Control","no-store")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("X-Frame-Options","DENY")
        for key,value in (extra or {}).items():
            self.send_header(key,value)
        self.end_headers()

    def send_bytes(self, payload, mime, status=200, extra=None):
        self.respond(mime,len(payload),status,extra)
        self.wfile.write(payload)

    def check(self, require_token):
        host_values = self.headers.get_all("Host",[])
        port = self.server.server_port
        hosts = {"127.0.0.1:"+str(port),"localhost:"+str(port)}
        if port == 80:
            hosts.update(("127.0.0.1","localhost"))
        if len(host_values)!=1 or host_values[0].lower() not in hosts:
            raise RequestError(403,"Use the local URL printed by the generator.")
        origin = self.headers.get_all("Origin",[])
        if origin and (len(origin)!=1 or origin[0].lower()!="http://"+host_values[0].lower()):
            raise RequestError(403,"This request must originate in the local workspace.")
        if require_token:
            tokens = self.headers.get_all("X-Studio-Token",[])
            if (self.headers.get("Sec-Fetch-Site","same-origin") not in {"same-origin","none"}
                    or len(tokens)!=1 or not tokens[0].isascii() or not hmac.compare_digest(tokens[0],self.server.token)):
                raise RequestError(403,"Refresh the local workspace and try again.")

    def do_GET(self):
        try:
            url = urlsplit(self.path)
            self.check(url.path not in {"/","/favicon.ico"})
            if url.path == "/favicon.ico" and not url.query:
                self.send_bytes(b"", "image/x-icon", 204)
                return
            if url.path == "/" and not url.query:
                nonce = secrets.token_urlsafe(18)
                page = self.server.page.replace("__STUDIO_TOKEN__",self.server.token).replace("__STUDIO_NONCE__",nonce)
                csp = ("default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+
                       "'; connect-src 'self'; img-src 'self' blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'")
                self.send_bytes(page.encode(),"text/html; charset=utf-8",extra={"Content-Security-Policy":csp})
                return
            if url.path == "/api/status":
                self.send_json(self.server.jobs.snapshot())
                return
            match = re.fullmatch(r"/api/(status|download)/([a-f0-9]{24})",url.path)
            if match and not url.query:
                kind, ident = match.groups()
                if kind=="status":
                    self.send_json(self.server.jobs.snapshot(ident))
                else:
                    with self.server.jobs.download(ident) as archive:
                        size = os.fstat(archive.fileno()).st_size
                        self.respond("application/zip",size,extra={"Content-Disposition":'attachment; filename="Plitz-OBJ.zip"'})
                        shutil.copyfileobj(archive,self.wfile)
                return
            raise RequestError(404,"Page unavailable.")
        except RequestError as exc:
            self.fail(exc)
        except (BrokenPipeError,ConnectionResetError):
            pass

    def do_POST(self):
        try:
            self.check(True)
            url = urlsplit(self.path)
            if url.path != "/api/generate":
                raise RequestError(404,"Page unavailable.")
            try:
                query = parse_qs(url.query,strict_parsing=True,keep_blank_values=True,max_num_fields=4)
                if set(query) not in ({"height","matte","closed"},{"height","matte","closed","detail"}) or any(len(v)!=1 for v in query.values()):
                    raise ValueError
                height = float(query["height"][0])
                if not math.isfinite(height) or not .001<=height<=1000:
                    raise ValueError
                matte,closed = query["matte"][0],query["closed"][0]
                detail = query.get("detail", ["0"])[0]
                if any(value not in ("0","1") for value in (matte,closed,detail)):
                    raise ValueError
            except ValueError:
                raise RequestError(400,"Choose a height between 0.001 and 1,000 metres and valid options.")
            lengths = self.headers.get_all("Content-Length",[])
            if self.headers.get("Transfer-Encoding") or len(lengths)!=1 or not re.fullmatch(r"[0-9]{1,12}",lengths[0]):
                raise RequestError(411,"The upload must specify its length.")
            size = int(lengths[0])
            if not 0 < size <= MAX_UPLOAD:
                raise RequestError(413,"Choose an image under 20 MiB.")
            mime = self.headers.get("Content-Type","").split(";")[0].strip().lower()
            if mime not in ("image/png","image/jpeg"):
                raise RequestError(415,"Choose a PNG or JPEG image.")
            self.server.jobs.reserve()
            try:
                data = self.rfile.read(size)
                if len(data)!=size:
                    raise RequestError(400,"The image transfer was interrupted.")
                suffix = check_image(data,mime)
                info = self.server.jobs.start(data,suffix,height,matte=="1",closed=="1",detail=="1")
            finally:
                self.server.jobs.release()
            self.send_json(info,202)
        except RequestError as exc:
            self.close_connection = True
            self.fail(exc)
        except (BrokenPipeError,ConnectionResetError,TimeoutError):
            pass
        except OSError:
            self.close_connection = True
            self.fail(RequestError(507,"The local generator could not save the image. Check available disk space."))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache",type=Path,default=Path.home()/".cache"/"plitz-triposr")
    parser.add_argument("--port",type=int,default=8765)
    args = parser.parse_args()
    if not 0<=args.port<=65535:
        parser.error("port must be between 0 and 65535")
    def stop_on_termination(signum,frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,stop_on_termination)
    with LocalServer(args.port,args.cache) as server:
        print(f"Open http://127.0.0.1:{server.server_port}/ in your browser. Press Ctrl+C to stop.",flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__=="__main__":
    main()

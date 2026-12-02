"""Test the loopback upload, queue, status, privacy and ZIP delivery as a client."""
from contextlib import closing
import http.client
import io
import json
from pathlib import Path
import re
import tempfile
import threading
import time
import unittest
import zipfile

from PIL import Image

from studio_server import FILES, LocalServer, check_image


def fixture_png():
    stream = io.BytesIO()
    Image.new("RGB",(12,12),(15,45,80)).save(stream,format="PNG")
    return stream.getvalue()


class StudioTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        work = Path(self.tmp.name)
        script = work/"converter.py"
        script.write_text("""from pathlib import Path
import json,sys,time
from PIL import Image
args=sys.argv[1:]
def get(k): return args[args.index(k)+1]
src=Path(get('--image'))
with Image.open(src) as im: im.load()
if '--require-closed' not in args or '--front-detail' not in args:
 print('ValueError: closed manifold required: private-folder-secret',flush=True)
 raise SystemExit(1)
print('running image encoder',flush=True)
time.sleep(.35)
out=Path(get('--out'));out.mkdir()
(out/'asset.obj').write_text('v 0 0 0')
(out/'asset.mtl').write_text('newmtl swatch')
(out/'asset-albedo.png').write_bytes(src.read_bytes())
(out/'asset-report.json').write_text(json.dumps({'topology':{'vertices':3,'faces':1,'components':1,'watertight':False}}))
""")
        self.server = LocalServer(0,work,entry=script)
        self.thread = threading.Thread(target=self.server.serve_forever,kwargs={"poll_interval":.03})
        self.thread.start()
        self.addCleanup(self.stop)
        self.port = self.server.server_port
        status,page,headers=self.request('GET','/')
        self.assertEqual(status,200)
        self.assertIn("frame-ancestors 'none'",headers['Content-Security-Policy'])
        self.assertNotIn(b'__STUDIO_TOKEN__',page)
        self.token = re.search(rb'name="studio-token" content="([^"]+)"',page)[1].decode()
        self.headers = {"X-Studio-Token":self.token,"Origin":f"http://127.0.0.1:{self.port}"}
        self.url = "/api/generate?height=1.75&matte=0&closed=1&detail=1"

    def stop(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def request(self,method,path,body=None,headers=None):
        with closing(http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=3)) as client:
            client.request(method,path,body,headers or {})
            resp=client.getresponse()
            return resp.status,resp.read(),resp.headers

    def send(self,url=None,data=None,**headers):
        return self.request("POST",url or self.url,fixture_png() if data is None else data,
                            {**self.headers,"Content-Type":"image/png",**headers})

    def terminal(self,ident):
        for _ in range(70):
            status,b,_=self.request("GET","/api/status/"+ident,headers=self.headers)
            self.assertEqual(status,200)
            snapshot=json.loads(b)
            if snapshot["state"]!="running":
                return snapshot
            time.sleep(.03)
        self.fail("job did not terminate")

    def test_real_http_job_zip_single_worker_and_cleanup(self):
        status,body,_=self.send()
        self.assertEqual(status,202)
        ident=json.loads(body)["id"]
        self.assertEqual(self.send()[0],409)
        terminal=self.terminal(ident)
        self.assertEqual(terminal["state"],"ready")
        self.assertEqual(terminal["summary"]["faces"],1)
        self.assertEqual([p.name for p in self.server.jobs.root.iterdir()],[ident+".zip"])
        status,data,headers=self.request("GET","/api/download/"+ident,headers=self.headers)
        self.assertEqual(status,200)
        self.assertEqual(headers["Content-Type"],"application/zip")
        with zipfile.ZipFile(io.BytesIO(data)) as bundle:
            self.assertEqual(bundle.namelist(),list(FILES))
            self.assertEqual(bundle.read("asset-albedo.png"),fixture_png())
        self.assertNotIn(self.tmp.name,str(terminal))

    def test_shutdown_releases_active_process_and_temporary_inputs(self):
        self.assertEqual(self.send()[0],202)
        folder = self.server.jobs.root
        self.stop()
        self.assertFalse(folder.exists())
        self.assertFalse(self.server.jobs.worker.is_alive())

    def test_progressive_jpeg_dimensions(self):
        stream = io.BytesIO()
        Image.new("RGB",(37,19)).save(stream,format="JPEG",progressive=True)
        self.assertEqual(check_image(stream.getvalue(),"image/jpeg"),".jpg")

    def test_input_limits_origin_rebinding_and_token(self):
        for headers in ({"Host":"arbitrary.invalid:"+str(self.port)},{"Origin":"http://untrusted.invalid"},
                        {"X-Studio-Token":"incorrect"},{"Sec-Fetch-Site":"cross-site"}):
            self.assertEqual(self.send(**headers)[0],403)
        self.assertEqual(self.request("GET","/",headers={"Host":"x.invalid"})[0],403)
        self.assertEqual(self.request("GET","/api/status")[0],403)
        self.assertEqual(self.send(data=b"invalid png")[0],415)
        self.assertEqual(self.send(data=fixture_png(),**{"Content-Type":"application/json"})[0],415)
        self.assertEqual(self.send(self.url.replace("1.75","nan"))[0],400)
        self.assertEqual(self.send(self.url+"&height=2")[0],400)
        self.assertEqual(self.send(**{"Content-Length":str(21*1024*1024)})[0],413)
        huge=bytearray(fixture_png());huge[16:20]=(9000).to_bytes(4,"big")
        self.assertEqual(self.send(data=huge)[0],413)
        self.assertEqual(json.loads(self.request("GET","/api/status",headers=self.headers)[1])["state"],"idle")

    def test_failure_keeps_previous_archive_and_omits_tracebacks(self):
        ready=json.loads(self.send()[1])["id"]
        self.assertEqual(self.terminal(ready)["state"],"ready")
        failed=json.loads(self.send(self.url.replace("closed=1","closed=0"))[1])["id"]
        state=self.terminal(failed)
        self.assertEqual(state["state"],"failed")
        self.assertNotIn("private-folder-secret",str(state))
        self.assertIn("open geometry",state["stage"])
        self.assertEqual(self.request("GET","/api/download/"+ready,headers=self.headers)[0],200)
        self.assertEqual(self.request("GET","/api/download/"+failed,headers=self.headers)[0],404)
        self.assertEqual([p.name for p in self.server.jobs.root.iterdir()],[ready+".zip"])


if __name__=="__main__":
    unittest.main()

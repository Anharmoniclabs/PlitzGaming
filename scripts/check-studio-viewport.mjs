// Render a textured glTF skin, sample a 3D pose in Rust/WASM, and verify pixels and picking.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const fixture = '/tests/browser/studio-viewport.html';
const allowed = new Set([fixture, '/site/studio/studio-viewport.js', '/site/engine/api/rig-engine.js', '/site/engine.wasm',
  ...['material-renderer', 'gl-program', 'camera', 'prop-mesh', 'mesh', 'gltf', 'image-format']
    .map(name => '/site/graphics/' + name + '.js')]);
const types = {'.html':'text/html', '.js':'text/javascript', '.wasm':'application/wasm', '.webp':'image/webp'};
const root = new URL('../', import.meta.url);
const {promise, resolve, reject} = Promise.withResolvers();
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && path === '/result') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 16384) throw new Error('Oversize test result');
      }
      const result = JSON.parse(body);
      res.writeHead(204).end();
      resolve(result);
    } else if (req.method === 'GET' && allowed.has(path)) {
      const file = await readFile(new URL(path.slice(1), root));
      res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
      res.end(file);
    } else {
      res.writeHead(404).end();
    }
  } catch (error) {
    res.writeHead(500).end();
    reject(error);
  }
});

const profile = await mkdtemp(join(tmpdir(), 'plitz-studio-render-'));
const timeout = new AbortController();
let chrome;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + fixture + '?ci';
  chrome = spawn(process.env.CHROME_BIN || 'google-chrome', [
    '--headless', ...(process.env.CHROME_SINGLE_PROCESS === '1' ? ['--no-sandbox','--single-process','--no-zygote'] : []), '--no-first-run', '--disable-dev-shm-usage', '--use-gl=angle',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--user-data-dir=' + profile, url,
  ], {stdio:['ignore','ignore','inherit']});
  chrome.once('error', reject);
  chrome.once('exit', (code, signal) => reject(new Error('Chrome exited before readback: ' + (signal || code))));
  const deadline = delay(45000, null, {signal:timeout.signal})
    .then(() => { throw new Error('Timed out waiting for Studio textured skinning readback'); });
  const result = await Promise.race([promise, deadline]);
  if (result.status !== 'passed') throw new Error(result.error || 'Studio viewport failed');
  console.log(JSON.stringify(result));
} finally {
  timeout.abort();
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, 'exit');
    chrome.kill();
    await exited;
  }
  server.closeAllConnections();
  server.close();
  await rm(profile, {recursive:true, force:true, maxRetries:3});
}

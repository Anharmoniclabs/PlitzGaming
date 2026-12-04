// Run the standalone pixel fixture on the same software GPU in headless Chrome.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {extname, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const race = process.argv.includes('--slipstream');
const fixture = race ? '/tests/browser/slipstream-materials.html' : '/tests/browser/material-scene.html';
const allowed = new Set([fixture, ...['index', 'resolution', 'material-renderer', 'gl-program', 'camera']
  .map(name => '/site/graphics/' + name + '.js')]);
if (race) {
  for (const name of ['renderer','course-materials','relay-gate','rival-lod','scene','track','vehicle']) {
    allowed.add('/site/games/slipstream/' + name + '.js');
  }
  for (const file of ['engine.js','renderer.js','course-pack.js','engine.wasm','assets/pit-marker.pmsh','assets/meridian-sky.webp']) {
    allowed.add('/site/' + file);
  }
}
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
    } else if (req.method === 'GET' && (allowed.has(path) || (race && /^\/site\/graphics\/[a-z-]+\.js$/.test(path)))) {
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

const profile = await mkdtemp(join(tmpdir(), 'plitz-render-'));
const timeout = new AbortController();
let chrome;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + fixture + '?ci';
  chrome = spawn(process.env.CHROME_BIN || 'google-chrome', [
    '--headless', '--no-first-run', '--disable-dev-shm-usage', '--use-gl=angle',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--user-data-dir=' + profile, url,
  ], {stdio:['ignore','ignore','inherit']});
  chrome.once('error', reject);
  chrome.once('exit', (code, signal) => reject(new Error('Chrome exited before readback: ' + (signal || code))));
  const deadline = delay(45000, null, {signal:timeout.signal})
    .then(() => { throw new Error('Timed out waiting for GPU readback and context restoration'); });
  const result = await Promise.race([promise, deadline]);
  if (result.status !== 'passed') throw new Error(result.error || 'Material scene failed');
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

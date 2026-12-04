// Real browser editor workflow. No npm dependencies; Node 22+ and Chrome required.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../', import.meta.url);
const fixture = '/tests/browser/studio-workflow.html';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp' };
const profile = await mkdtemp(join(tmpdir(), 'plitz-studio-'));
const result = Promise.withResolvers();
const connected = Promise.withResolvers();
const methods = new Set(['Input.dispatchMouseEvent', 'Input.dispatchTouchEvent', 'Input.dispatchKeyEvent', 'Emulation.setTouchEmulationEnabled']);
const pending = new Map();
let chrome, socket, commandId = 0, sessionId;
let browserErrors = '';
const uncaughtExceptions = [];

function command(method, params = {}, session) {
  const id = ++commandId;
  const response = Promise.withResolvers();
  pending.set(id, response);
  socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
  return response.promise;
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && ['/result', '/input'].includes(path)) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 32_768) throw new Error('Oversize fixture message');
      }
      const value = JSON.parse(body);
      if (path === '/result') {
        res.writeHead(204).end();
        result.resolve(value);
      } else {
        await connected.promise;
        if (!Array.isArray(value) || value.length > 30) throw new Error('Invalid browser input sequence');
        for (const action of value) {
          if (!methods.has(action.method)) throw new Error('Unsupported browser input method');
          await command(action.method, action.params, sessionId);
        }
        res.writeHead(204).end();
      }
      return;
    }
    // Only the fixture and its shipped browser dependencies are served.
    if (req.method !== 'GET' || !(path === fixture || /^\/site\/[a-zA-Z0-9_./-]+$/.test(path)) || path.includes('..')) {
      res.writeHead(404).end();
      return;
    }
    const bytes = await readFile(new URL(path.slice(1), root));
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(bytes);
  } catch (error) {
    res.writeHead(500).end(String(error.message));
    result.reject(error);
  }
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}${fixture}?ci`;
  chrome = spawn(process.env.CHROME_BIN || 'google-chrome', [
    '--headless', '--no-sandbox', '--no-first-run', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--window-size=1600,1100', '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    ...(process.env.CHROME_SINGLE_PROCESS === '1' ? ['--no-zygote', '--single-process'] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome.stderr.on('data', bytes => { browserErrors = (browserErrors + bytes).slice(-8000); });
  chrome.once('error', error => result.reject(error));
  chrome.once('exit', (code, signal) => result.reject(new Error(`Chrome exited before completion: ${signal ?? code}\n${browserErrors}`)));

  const run = async () => {
    let address;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
        address = `ws://127.0.0.1:${port}${path}`;
        break;
      } catch { await delay(100); }
    }
    if (!address) throw new Error(`Chrome did not expose DevTools.\n${browserErrors}`);
    socket = new WebSocket(address);
    socket.addEventListener('message', event => {
      const value = JSON.parse(event.data);
      if (value.method === 'Runtime.exceptionThrown') {
        const details = value.params.exceptionDetails;
        uncaughtExceptions.push(details.exception?.description || details.text);
      }
      if (!value.id) return;
      const response = pending.get(value.id);
      if (!response) return;
      pending.delete(value.id);
      if (value.error) response.reject(new Error(value.error.message));
      else response.resolve(value.result);
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const { targetInfos } = await command('Target.getTargets');
    const target = targetInfos.find(item => item.type === 'page');
    if (!target) throw new Error('Chrome has no page target');
    ({ sessionId } = await command('Target.attachToTarget', { targetId: target.targetId, flatten: true }));
    await command('Runtime.enable', {}, sessionId);
    connected.resolve();
    await command('Page.navigate', { url }, sessionId);
    return result.promise;
  };
  const deadline = new AbortController();
  let report;
  try {
    report = await Promise.race([
      run(), result.promise,
      delay(45000, null, { signal: deadline.signal }).then(() => { throw new Error('Studio workflow timed out after 45 seconds'); }),
    ]);
  } finally { deadline.abort(); }
  if (report.status !== 'passed') throw new Error(report.error || 'Studio workflow failed');
  if (uncaughtExceptions.length) throw new Error('Uncaught browser exceptions:\n' + uncaughtExceptions.join('\n'));
  console.log(JSON.stringify(report));
} finally {
  socket?.close();
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, 'exit');
    chrome.kill();
    await exited;
  }
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

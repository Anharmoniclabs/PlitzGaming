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
const fixtureFiles = new Set([fixture, '/models/image-to-3d/examples/01-input.png']);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp' };
const profile = await mkdtemp(join(tmpdir(), 'plitz-studio-'));
const result = Promise.withResolvers();
const connected = Promise.withResolvers();
const methods = new Set(['Input.dispatchMouseEvent', 'Input.dispatchTouchEvent', 'Input.dispatchKeyEvent', 'Emulation.setTouchEmulationEnabled']);
const pending = new Map();
let chrome, commandId = 0, sessionId;
let closing = false;
let browserErrors = '';
const uncaughtExceptions = [];

function browserFailure(error) {
  if (closing) return;
  result.reject(error);
  for (const response of pending.values()) response.reject(error);
  pending.clear();
}

function command(method, params = {}, session) {
  const id = ++commandId;
  const response = Promise.withResolvers();
  pending.set(id, response);
  // Chrome reads NUL-delimited CDP commands from inherited fd 3 and writes
  // replies to fd 4. Readiness is the command reply, not a profile-file poll.
  chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }) + '\0', error => {
    if (error) browserFailure(new Error(`Chrome DevTools pipe write failed: ${error.message}\n${browserErrors}`));
  });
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
    if (req.method !== 'GET' || !(fixtureFiles.has(path) || /^\/site\/[a-zA-Z0-9_./-]+$/.test(path)) || path.includes('..')) {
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
    '--window-size=1600,1100', '--remote-debugging-pipe',
    '--user-data-dir=' + profile,
    ...(process.env.CHROME_SINGLE_PROCESS === '1' ? ['--no-zygote', '--single-process'] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  chrome.stderr.on('data', bytes => { browserErrors = (browserErrors + bytes).slice(-8000); });
  chrome.once('error', browserFailure);
  chrome.once('exit', (code, signal) => browserFailure(new Error(`Chrome exited before completion: ${signal ?? code}\n${browserErrors}`)));
  chrome.stdio[3].on('error', error => browserFailure(new Error(`Chrome DevTools pipe failed: ${error.message}\n${browserErrors}`)));
  chrome.stdio[4].on('error', browserFailure);
  chrome.stdio[4].on('end', () => browserFailure(new Error(`Chrome closed its DevTools pipe before completion.\n${browserErrors}`)));
  let protocolBuffer = '';
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    try {
      protocolBuffer += chunk;
      if (protocolBuffer.length > 8 * 1024 * 1024) throw new Error('Oversize Chrome DevTools message');
      let boundary;
      while ((boundary = protocolBuffer.indexOf('\0')) >= 0) {
        const message = protocolBuffer.slice(0, boundary);
        protocolBuffer = protocolBuffer.slice(boundary + 1);
        if (!message) continue;
        const value = JSON.parse(message);
        if (value.method === 'Runtime.exceptionThrown') {
          const details = value.params.exceptionDetails;
          uncaughtExceptions.push(details.exception?.description || details.text);
        }
        if (!value.id) continue;
        const response = pending.get(value.id);
        if (!response) continue;
        pending.delete(value.id);
        if (value.error) response.reject(new Error(value.error.message));
        else response.resolve(value.result);
      }
    } catch (error) { browserFailure(error); }
  });

  const run = async () => {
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
      delay(45000, null, { signal: deadline.signal }).then(() => { throw new Error(`Studio workflow timed out after 45 seconds.\n${browserErrors}`); }),
    ]);
  } finally { deadline.abort(); }
  if (report.status !== 'passed') throw new Error(report.error || 'Studio workflow failed');
  if (uncaughtExceptions.length) throw new Error('Uncaught browser exceptions:\n' + uncaughtExceptions.join('\n'));
  console.log(JSON.stringify(report));
} finally {
  closing = true;
  chrome?.stdio[3]?.end();
  if (chrome?.pid && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = once(chrome, 'exit');
    chrome.kill();
    await exited;
  }
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}

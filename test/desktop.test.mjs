import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createStudioServer } = require('../electron/proxy.cjs');
const { startEngine, probe } = require('../electron/engine.cjs');
const { loadConfig } = require('../electron/config.cjs');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'plush-desktop-test-'));

function makeStudio() {
  const dir = path.join(sandbox, 'studio');
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>studio</title><div id="root">studio shell</div>');
  fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log("studio")');
  return dir;
}

function makeEngine() {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api/object_info')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ KSampler: { name: 'KSampler', category: 'sampling', input: {}, input_order: [], output: ['LATENT'] } }));
      return;
    }
    if (req.url.startsWith('/api/prompt')) {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: JSON.parse(body || '{}'), proxied: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end('nope');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('the studio server serves the app and proxies /api to the engine', async () => {
  const studioDir = makeStudio();
  const engine = await makeEngine();
  const studio = await createStudioServer({ studioDir, engineUrl: `http://127.0.0.1:${engine.port}` });

  const index = await fetch(studio.url + '/');
  assert.equal(index.status, 200);
  assert.match(await index.text(), /studio shell/);

  const asset = await fetch(studio.url + '/assets/app.js');
  assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');

  // A deep link falls back to index.html so the SPA still boots.
  const deep = await fetch(studio.url + '/workflows/123');
  assert.match(await deep.text(), /studio shell/);

  const registry = await fetch(studio.url + '/api/object_info');
  assert.equal(registry.status, 200);
  assert.ok((await registry.json()).KSampler);

  const posted = await fetch(studio.url + '/api/prompt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: { 1: { class_type: 'KSampler', inputs: {} } }, client_id: 'test' }),
  });
  const echoed = await posted.json();
  assert.equal(echoed.proxied, true);
  assert.equal(echoed.received.client_id, 'test');

  await studio.close();
  engine.server.close();
});

test('the studio server proxies the websocket upgrade', async () => {
  const studioDir = makeStudio();
  // A minimal websocket endpoint: handshake, then one frame.
  const server = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = createRequire(import.meta.url)('node:crypto')
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const payload = Buffer.from(JSON.stringify({ type: 'status', data: { queue_remaining: 0 }, ts: 1 }));
    socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const enginePort = server.address().port;

  const studio = await createStudioServer({ studioDir, engineUrl: `http://127.0.0.1:${enginePort}` });
  const socket = new WebSocket(studio.url.replace('http', 'ws') + '/ws?client_id=test');
  const message = await new Promise((resolve, reject) => {
    socket.onmessage = (event) => resolve(JSON.parse(event.data));
    socket.onerror = () => reject(new Error('websocket failed'));
    setTimeout(() => reject(new Error('timed out')), 4000);
  });
  assert.equal(message.type, 'status');
  socket.close();

  await studio.close();
  server.close();
});

test('startEngine waits for a spawned engine and stops it', async () => {
  const script = path.join(sandbox, 'fake-engine.mjs');
  fs.writeFileSync(
    script,
    [
      "import http from 'node:http';",
      'const port = Number(process.env.FAKE_PORT);',
      "const server = http.createServer((req, res) => { res.writeHead(200, {'Content-Type': 'application/json'}); res.end('{\"ok\":true}'); });",
      "server.listen(port, '127.0.0.1', () => console.log('fake engine on ' + port));",
    ].join('\n'),
  );

  const port = 8000 + Math.floor(Math.random() * 900);
  process.env.FAKE_PORT = String(port);
  const config = {
    engine: {
      url: null,
      command: ['node', script],
      args: [],
      cwd: sandbox,
      readyTimeoutMs: 15000,
      healthPath: '/api/object_info',
      pollIntervalMs: 200,
      port,
    },
  };

  const lines = [];
  const engine = await startEngine(config, { log: (line) => lines.push(line) });
  assert.equal(engine.url, `http://127.0.0.1:${port}`);
  assert.ok(engine.child, 'a child process was spawned');
  assert.equal(await probe(engine.url, '/api/object_info'), true);
  assert.ok(lines.some((line) => line.includes('fake engine')), 'engine output was forwarded');

  const child = engine.child;
  engine.stop();
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(child.killed || child.exitCode !== null, true);
});

test('startEngine fails with the engine output when nothing comes up', async () => {
  const config = {
    engine: {
      url: null,
      command: ['node', '-e', 'console.error("boom: missing model dir"); process.exit(3);'],
      args: [],
      cwd: sandbox,
      readyTimeoutMs: 1500,
      healthPath: '/api/object_info',
      pollIntervalMs: 200,
      port: 8931,
    },
  };
  await assert.rejects(() => startEngine(config, { log: () => {} }), /did not start/);
});

test('config resolution: file, env overrides and studio discovery', () => {
  const configPath = path.join(sandbox, 'plush.config.json');
  fs.writeFileSync(configPath, JSON.stringify({ engine: { port: 9001 }, window: { width: 1000 } }));

  const config = loadConfig({ configPath });
  assert.equal(config.engine.port, 9001);
  assert.equal(config.window.width, 1000);
  assert.equal(config.window.height, 900, 'defaults fill the rest');

  process.env.PLUSH_ENGINE_URL = 'http://127.0.0.1:9999';
  const withEnv = loadConfig({ configPath });
  assert.equal(withEnv.engine.url, 'http://127.0.0.1:9999');
  delete process.env.PLUSH_ENGINE_URL;

  process.env.PLUSH_STUDIO_DIR = makeStudio();
  const withStudio = loadConfig({ configPath });
  assert.ok(withStudio.studio.dir.endsWith('studio'));
  delete process.env.PLUSH_STUDIO_DIR;
});

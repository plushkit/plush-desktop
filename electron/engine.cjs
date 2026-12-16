const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

/**
 * Starts the Plush engine as a child process and waits until it answers on
 * /api/object_info. If a url is configured instead, nothing is spawned.
 */

const recentLines = [];

function record(line) {
  recentLines.push(line);
  if (recentLines.length > 200) recentLines.shift();
}

function recentOutput() {
  return recentLines.slice(-40).join('\n');
}

function probe(url, healthPath, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const target = new URL(healthPath, url.endsWith('/') ? url : url + '/');
    const request = http.get(
      { hostname: target.hostname, port: target.port, path: target.pathname, timeout: timeoutMs },
      (response) => {
        response.resume();
        resolve(response.statusCode !== undefined && response.statusCode < 500);
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
  });
}

async function waitForEngine(url, options) {
  const deadline = Date.now() + options.readyTimeoutMs;
  while (Date.now() < deadline) {
    if (await probe(url, options.healthPath, Math.min(2000, options.readyTimeoutMs))) return true;
    await new Promise((resolve) => setTimeout(resolve, options.pollIntervalMs));
  }
  return false;
}

/**
 * Returns { url, child, stop() }. `child` is null when the engine was already
 * running somewhere else.
 */
async function startEngine(config, options = {}) {
  const log = options.log ?? ((line) => record(line));

  if (config.engine.url) {
    log(`using the engine at ${config.engine.url}`);
    const ready = await waitForEngine(config.engine.url, config.engine);
    if (!ready) throw new Error(`No Plush engine answered at ${config.engine.url}.`);
    return { url: config.engine.url, child: null, stop: () => {} };
  }

  const [command, ...rest] = config.engine.command;
  if (!command) throw new Error('No engine command configured. Set engine.command or PLUSH_ENGINE_CMD.');

  const args = [...rest, ...(config.engine.args ?? [])];
  log(`starting engine: ${command} ${args.join(' ')}`);
  const child = spawn(command, args, {
    cwd: config.engine.cwd ?? process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const forward = (stream, prefix) => {
    stream.setEncoding('utf8');
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) log(`${prefix} ${line}`);
      }
    });
  };
  forward(child.stdout, '[engine]');
  forward(child.stderr, '[engine!]');

  let exited = null;
  child.on('exit', (code, signal) => {
    exited = { code, signal };
    log(`engine exited (${signal ?? code})`);
  });

  // The engine decides its own port; ask it once it is up by probing the
  // configured url, which defaults to the engine's documented port.
  const url = config.engine.url ?? `http://127.0.0.1:${config.engine.port ?? 8188}`;
  const ready = await waitForEngine(url, config.engine);
  if (!ready) {
    const detail = exited ? `The process exited with ${exited.signal ?? exited.code}.` : 'It did not answer in time.';
    child.kill('SIGTERM');
    throw new Error(`The Plush engine did not start. ${detail}\n\n${recentOutput()}`);
  }

  return {
    url,
    child,
    stop: () => {
      if (exited) return;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!exited) child.kill('SIGKILL');
      }, 4000).unref();
    },
  };
}

/** Finds a free port by binding to 0 and reading it back. */
function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

module.exports = { startEngine, waitForEngine, probe, freePort, recentOutput };

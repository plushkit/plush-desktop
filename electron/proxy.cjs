const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Serves the built studio on localhost and forwards /api and /ws to the engine.
 *
 * Proxying instead of loading the engine's origin keeps the app working with any
 * engine, including one that sends no CORS headers, and it keeps the studio on a
 * single origin so its relative API paths just work.
 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function proxyHttp(req, res, engineUrl, pathname) {
  const target = new URL(engineUrl);
  const upstream = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: pathname + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''),
      method: req.method,
      headers: { ...req.headers, host: target.host },
    },
    (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    },
  );
  upstream.on('error', (error) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `engine unreachable: ${error.message}` } }));
    } else {
      res.end();
    }
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head, engineUrl) {
  const target = new URL(engineUrl);
  const upstream = net.connect(Number(target.port || 80), target.hostname, () => {
    const headers = { ...req.headers, host: target.host };
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [key, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const item of value) lines.push(`${key}: ${item}`);
      } else {
        lines.push(`${key}: ${value}`);
      }
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
  socket.on('close', () => upstream.destroy());
}

function serveStatic(res, studioDir, pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const candidate = path.join(studioDir, path.normalize(relative).replace(/^(\.\.[/\\])+/, ''));
  const file = fs.existsSync(candidate) && fs.statSync(candidate).isFile() ? candidate : path.join(studioDir, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`The studio build is missing. Expected ${path.join(studioDir, 'index.html')}.\nRun "npm run build" in plush-studio, or point studio.dir at its dist folder.`);
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

/**
 * Returns { server, port, url, close() }.
 */
function createStudioServer({ studioDir, engineUrl, port = 0, host = '127.0.0.1' }) {
  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname.startsWith('/api/')) {
      proxyHttp(req, res, engineUrl, pathname);
      return;
    }
    serveStatic(res, studioDir, pathname);
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    proxyUpgrade(req, socket, head, engineUrl);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolve({
        server,
        port: address.port,
        url: `http://${host}:${address.port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

module.exports = { createStudioServer };

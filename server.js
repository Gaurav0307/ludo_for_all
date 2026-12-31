'use strict';

// Pure Node.js HTTP + WebSocket static & API server for Ludo Royale.
// Zero external runtime dependencies.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WSServer } = require('./server/ws');
const { StatsStore } = require('./server/statsStore');
const { GameServer } = require('./server/gameServer');

const PUBLIC_DIR = path.join(__dirname, 'public');
const SHARED_DIR = path.join(__dirname, 'shared');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg'
};

function sendJSON(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function resolveSafePath(baseDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath.split('?')[0]);
  } catch {
    return null;
  }
  const normalized = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(baseDir, normalized);
  if (fullPath !== baseDir && !fullPath.startsWith(baseDir + path.sep)) return null;
  return fullPath;
}

function readJSONBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createAppServer({ statsFilePath, roomsFilePath = null } = {}) {
  const statsStore = new StatsStore(statsFilePath);
  const wsServer = new WSServer({ path: '/ws', heartbeatInterval: 25000 });
  const gameServer = new GameServer(wsServer, statsStore, { roomsFilePath });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJSON(res, 200, {
        ok: true,
        service: 'ludo-royale',
        uptimeSec: Math.round(process.uptime()),
        onlinePlayers: gameServer.sessions.size,
        activeRooms: gameServer.rooms.size,
        queuedPlayers: gameServer.queue.length
      });
    }

    if (req.method === 'GET' && pathname === '/api/rooms') {
      return sendJSON(res, 200, {
        ok: true,
        rooms: gameServer.getPublicRooms()
      });
    }

    if (req.method === 'GET' && pathname === '/api/leaderboard') {
      const limit = Number(reqUrl.searchParams.get('limit')) || 50;
      return sendJSON(res, 200, {
        ok: true,
        ...statsStore.getLeaderboard(limit)
      });
    }

    if (req.method === 'POST' && (pathname === '/api/account/register' || pathname === '/api/account/login')) {
      readJSONBody(req).then((body) => {
        const result = pathname.endsWith('/register')
          ? statsStore.registerAccount(body)
          : statsStore.loginAccount(body);
        sendJSON(res, result.ok ? 200 : 400, result);
      }).catch((err) => {
        sendJSON(res, 400, { ok: false, error: err.message || 'Bad request' });
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }

    let filePath = null;
    if (pathname.startsWith('/shared/')) {
      filePath = resolveSafePath(SHARED_DIR, pathname.slice('/shared/'.length));
    } else if (pathname === '/') {
      filePath = path.join(PUBLIC_DIR, 'index.html');
    } else {
      filePath = resolveSafePath(PUBLIC_DIR, pathname);
    }

    if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      // SPA fallback for ?room=CODE or unknown HTML navigations
      if (!pathname.startsWith('/api/') && !pathname.startsWith('/shared/') && !path.extname(pathname)) {
        filePath = path.join(PUBLIC_DIR, 'index.html');
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const baseName = path.basename(filePath);
    let contentType = MIME_TYPES[ext] || 'application/octet-stream';
    if (baseName === 'manifest.json') {
      contentType = 'application/manifest+json; charset=utf-8';
    }

    const headers = {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff'
    };

    if (baseName === 'sw.js') {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      headers['Service-Worker-Allowed'] = '/';
    } else if (baseName === 'index.html' || baseName === 'manifest.json' || ext === '.js' || ext === '.css') {
      headers['Cache-Control'] = 'no-cache';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }

    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
        return;
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(content);
    });
  });

  server.on('upgrade', (req, socket, head) => {
    wsServer.handleUpgrade(req, socket, head);
  });

  const closeAll = () => {
    gameServer.shutdown();
    wsServer.close();
    server.close();
  };

  return { server, wsServer, gameServer, statsStore, closeAll };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '0.0.0.0';
  const app = createAppServer({
    roomsFilePath: path.join(__dirname, 'data', 'rooms.json')
  });
  app.server.listen(PORT, HOST, () => {
    console.log(`Ludo Royale server running at http://localhost:${PORT}`);
  });
  process.on('SIGTERM', () => {
    app.closeAll();
    process.exit(0);
  });
  process.on('SIGINT', () => {
    app.closeAll();
    process.exit(0);
  });
}

module.exports = { createAppServer };

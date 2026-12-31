'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { createAppServer } = require('../server');
const { StatsStore } = require('../server/statsStore');

// Minimal zero-dependency RFC 6455 test client supporting masking & fragmentation
function createTestWSClient(port) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/ws',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13'
      }
    });

    req.on('upgrade', (res, socket, head) => {
      assert.equal(res.statusCode, 101);
      const msgs = [];
      const waiters = [];
      let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);

      function parse() {
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            len = Number(buf.readBigUInt64BE(2));
            off = 10;
          }
          if (buf.length < off + len) return;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (opcode === 0x1) {
            const parsed = JSON.parse(payload.toString('utf8'));
            const wIdx = waiters.findIndex((w) => w.pred(parsed));
            if (wIdx >= 0) {
              const [w] = waiters.splice(wIdx, 1);
              w.resolve(parsed);
            } else {
              msgs.push(parsed);
            }
          }
        }
      }

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        parse();
      });
      parse();

      function sendMaskedFrame(opcode, fin, payloadBuf) {
        const mask = crypto.randomBytes(4);
        const len = payloadBuf.length;
        let hdr;
        if (len < 126) {
          hdr = Buffer.alloc(2);
          hdr[0] = (fin ? 0x80 : 0x00) | opcode;
          hdr[1] = 0x80 | len;
        } else {
          hdr = Buffer.alloc(4);
          hdr[0] = (fin ? 0x80 : 0x00) | opcode;
          hdr[1] = 0x80 | 126;
          hdr.writeUInt16BE(len, 2);
        }
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
        socket.write(Buffer.concat([hdr, mask, masked]));
      }

      resolve({
        sendJSON(obj) {
          sendMaskedFrame(0x1, true, Buffer.from(JSON.stringify(obj), 'utf8'));
        },
        sendFragmentedJSON(obj) {
          const b = Buffer.from(JSON.stringify(obj), 'utf8');
          const mid = Math.floor(b.length / 2);
          sendMaskedFrame(0x1, false, b.subarray(0, mid));
          sendMaskedFrame(0x0, true, b.subarray(mid));
        },
        waitFor(type, timeoutMs = 4000) {
          const pred = typeof type === 'function' ? type : (m) => m.type === type;
          const idx = msgs.findIndex(pred);
          if (idx >= 0) return Promise.resolve(msgs.splice(idx, 1)[0]);
          return new Promise((res2, rej2) => {
            const entry = { pred, resolve: (v) => { clearTimeout(t); res2(v); } };
            const t = setTimeout(() => {
              const i = waiters.indexOf(entry);
              if (i >= 0) waiters.splice(i, 1);
              rej2(new Error(`Timeout waiting for WS message ${type}`));
            }, timeoutMs);
            waiters.push(entry);
          });
        },
        close() {
          socket.end();
          socket.destroy();
        }
      });
    });

    req.on('error', reject);
    req.end();
  });
}

function httpGet(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    }).on('error', reject);
  });
}

test('StatsStore persists human-only ELO atomically and rejects bot farming', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-stats-'));
  const file = path.join(tmpDir, 'stats.json');
  const store = new StatsStore(file);

  // Bot game must be ignored!
  const botRes = store.recordMatch({
    players: [
      { profileId: 'h1', name: 'Alice', seat: 0, isBot: false },
      { profileId: null, name: 'Bot', seat: 2, isBot: true }
    ],
    winnerSeats: [0]
  });
  assert.equal(botRes.ranked, false);
  assert.equal(store.getLeaderboard().entries.length, 0);

  // Genuine human-vs-human game updates ELO & persists across reload
  const humanRes = store.recordMatch({
    players: [
      { profileId: 'h1', name: 'Alice', seat: 0, isBot: false, captures: 2 },
      { profileId: 'h2', name: 'Bob', seat: 2, isBot: false, captures: 1 }
    ],
    winnerSeats: [0]
  });
  assert.equal(humanRes.ranked, true);
  assert.ok(humanRes.deltas.h1.delta > 0);
  assert.ok(humanRes.deltas.h2.delta < 0);

  const reloaded = new StatsStore(file);
  const lb = reloaded.getLeaderboard();
  assert.equal(lb.entries.length, 2);
  assert.equal(lb.entries[0].name, 'Alice');
  assert.equal(lb.totalMatches, 1);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('REST, PWA manifest, SW headers, PNG icon signatures, and cached assets return 200', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-srv-'));
  const app = createAppServer({ statsFilePath: path.join(tmpDir, 'stats.json') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  try {
    const health = await httpGet(port, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body.toString()).ok, true);

    const rooms = await httpGet(port, '/api/rooms');
    assert.equal(rooms.status, 200);
    assert.ok(Array.isArray(JSON.parse(rooms.body.toString()).rooms));

    const lb = await httpGet(port, '/api/leaderboard');
    assert.equal(lb.status, 200);

    const manifest = await httpGet(port, '/manifest.json');
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers['content-type'], /application\/manifest\+json/);

    const sw = await httpGet(port, '/sw.js');
    assert.equal(sw.status, 200);
    assert.equal(sw.headers['service-worker-allowed'], '/');
    assert.match(sw.headers['cache-control'], /no-cache/);

    // Verify every asset in APP_SHELL returns HTTP 200 and PNGs have valid signature
    const swSrc = sw.body.toString('utf8');
    const match = swSrc.match(/const APP_SHELL = \[([\s\S]*?)\];/);
    assert.ok(match, 'APP_SHELL list missing in sw.js');
    const assets = Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
    assert.ok(assets.length >= 10);

    const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    for (const asset of assets) {
      const res = await httpGet(port, asset);
      assert.equal(res.status, 200, `Cached asset failed: ${asset}`);
      if (asset.endsWith('.png')) {
        assert.deepEqual(res.body.subarray(0, 8), pngSig, `Invalid PNG signature for ${asset}`);
      }
    }
  } finally {
    app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WS integration: fragmentation, ping/pong, Quick Match, skin preservation, spectator, host transfer, instant undo vs bot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-ws-'));
  const app = createAppServer({ statsFilePath: path.join(tmpDir, 'stats.json') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  const c1 = await createTestWSClient(port);
  const c2 = await createTestWSClient(port);
  const spec = await createTestWSClient(port);

  try {
    await c1.waitFor('welcome');
    await c2.waitFor('welcome');
    await spec.waitFor('welcome');

    // Fragmented ping test!
    c1.sendFragmentedJSON({ type: 'ping', ts: 1234 });
    const pong = await c1.waitFor('pong');
    assert.equal(pong.ts, 1234);

    // Quick Match pairing with custom skin preservation!
    c1.sendJSON({ type: 'quick_match', profile: { id: 'u1', name: 'Asha', avatar: 'crown', skin: 'crown' } });
    await c1.waitFor('quick_match_searching');

    c2.sendJSON({ type: 'quick_match', profile: { id: 'u2', name: 'Vikram', avatar: 'shield', skin: 'obsidian' } });
    const j1 = await c1.waitFor('room_joined');
    const j2 = await c2.waitFor('room_joined');
    assert.equal(j1.room.code, j2.room.code);
    assert.equal(j1.room.players.find((p) => p.name === 'Asha').skin, 'crown');
    assert.equal(j1.room.players.find((p) => p.name === 'Vikram').skin, 'obsidian');

    // Spectator joins active room and receives roll broadcast
    spec.sendJSON({ type: 'join_room', code: j1.room.code, spectate: true, profile: { name: 'Watcher' } });
    const sj = await spec.waitFor('room_joined');
    assert.equal(sj.isSpectator, true);

    c1.sendJSON({ type: 'roll_dice', aimX: 0.1, aimY: -0.9, power: 0.8 });
    const rolledForSpec = await spec.waitFor('turn_rolled');
    assert.ok(rolledForSpec.dieValue >= 1 && rolledForSpec.dieValue <= 6);

    // Host transfer in waiting room
    c1.sendJSON({ type: 'create_room', settings: { visibility: 'public', maxPlayers: 2 }, profile: { name: 'HostA', skin: 'marble' } });
    const cr = await c1.waitFor('room_joined');
    assert.equal(cr.room.players[0].skin, 'marble');

    c2.sendJSON({ type: 'join_room', code: cr.room.code, profile: { name: 'GuestB', skin: 'ivory' } });
    const jr = await c2.waitFor('room_joined');
    assert.equal(jr.room.players.find((p) => p.name === 'GuestB').skin, 'ivory');

    c1.sendJSON({ type: 'leave_room' });
    const afterHostLeft = await c2.waitFor((m) => m.type === 'room_update' && m.room.hostId === jr.selfPlayerId);
    assert.equal(afterHostLeft.room.hostId, jr.selfPlayerId, 'hostId must transfer when host leaves!');

    // Instant Undo in online room vs Bot
    c1.sendJSON({ type: 'quick_match_bot', difficulty: 'rookie', profile: { name: 'SoloHero', skin: 'crown' } });
    await c1.waitFor('game_started');
    c1.sendJSON({ type: 'roll_dice', aimX: 0.2, aimY: -0.9, power: 0.7 });
    await c1.waitFor('turn_rolled');
    c1.sendJSON({ type: 'request_undo' });
    const undoRes = await c1.waitFor('undo_applied');
    assert.equal(undoRes.room.gameState.phase, 'waiting_roll');
  } finally {
    c1.close();
    c2.close();
    spec.close();
    app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('accounts register/login, room persistence across restart, and partial settings keep Best-of-3', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-persist-'));
  const statsFile = path.join(tmpDir, 'stats.json');
  const roomsFile = path.join(tmpDir, 'rooms.json');

  const httpPost = (port, urlPath, body) => new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

  const app1 = createAppServer({ statsFilePath: statsFile, roomsFilePath: roomsFile });
  await new Promise((r) => app1.server.listen(0, '127.0.0.1', r));
  const port1 = app1.server.address().port;

  let roomCode;
  try {
    // Register & login account
    const reg = await httpPost(port1, '/api/account/register', { handle: 'royal_ace', passcode: '1234', profile: { name: 'Royal Ace', avatar: 'knight', skin: 'crown' } });
    assert.equal(reg.status, 200);
    assert.equal(reg.json.ok, true);
    assert.equal(reg.json.handle, 'royal_ace');

    const bad = await httpPost(port1, '/api/account/login', { handle: 'royal_ace', passcode: 'wrong' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.ok, false);

    const good = await httpPost(port1, '/api/account/login', { handle: 'royal_ace', passcode: '1234' });
    assert.equal(good.status, 200);
    assert.equal(good.json.profile.name, 'Royal Ace');

    // Attempt to hijack royal_ace's profileId by registering a second handle with it -> must mint fresh profileId!
    const hijack = await httpPost(port1, '/api/account/register', { handle: 'impostor', passcode: '5678', profile: { id: reg.json.profile.id, name: 'Impostor' } });
    assert.equal(hijack.status, 200);
    assert.notEqual(hijack.json.profile.id, reg.json.profile.id, 'Must never attach a new handle to another account profileId!');

    // Create Best-of-3 public room & update unrelated setting (verify matchLength preserved!)
    const ws1 = await createTestWSClient(port1);
    await ws1.waitFor('welcome');
    ws1.sendJSON({ type: 'create_room', settings: { visibility: 'public', maxPlayers: 4, matchLength: 3, doubleDice: true }, profile: { name: 'HostPersist' } });
    const joined = await ws1.waitFor('room_joined');
    roomCode = joined.room.code;
    assert.equal(joined.room.settings.matchLength, 3);
    assert.equal(joined.room.settings.doubleDice, true);

    ws1.sendJSON({ type: 'update_settings', settings: { turnTimer: 45 } });
    const upd = await ws1.waitFor('room_update');
    assert.equal(upd.room.settings.turnTimer, 45);
    assert.equal(upd.room.settings.matchLength, 3);
    assert.equal(upd.room.settings.doubleDice, true);
    // Simulate real server restart: shut down server BEFORE client socket closes
    app1.closeAll();
    ws1.close();
  } finally {
    app1.closeAll();
  }

  // Reload fresh server instance pointing at same files!
  const app2 = createAppServer({ statsFilePath: statsFile, roomsFilePath: roomsFile });
  await new Promise((r) => app2.server.listen(0, '127.0.0.1', r));
  const port2 = app2.server.address().port;
  try {
    const loginAfterRestart = await httpPost(port2, '/api/account/login', { handle: 'royal_ace', passcode: '1234' });
    assert.equal(loginAfterRestart.status, 200);
    assert.equal(loginAfterRestart.json.profile.skin, 'crown');

    const roomsAfterRestart = await httpGet(port2, '/api/rooms');
    const list = JSON.parse(roomsAfterRestart.body.toString()).rooms;
    const restored = list.find((r) => r.code === roomCode);
    assert.ok(restored, 'Public room must survive server restart!');
    assert.equal(restored.doubleDice, true);
    assert.equal(restored.matchLength, 3);
  } finally {
    app2.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('online room prevents duplicate join and hands voluntary leaver seat to AI mid-match', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-leave-'));
  const app = createAppServer({ statsFilePath: path.join(tmpDir, 'stats.json') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const p1 = await createTestWSClient(port);
  const p2 = await createTestWSClient(port);
  try {
    await p1.waitFor('welcome');
    await p2.waitFor('welcome');

    p1.sendJSON({ type: 'create_room', settings: { visibility: 'public', maxPlayers: 2, doubleDice: true }, profile: { name: 'Alpha' } });
    const cr = await p1.waitFor('room_joined');
    const code = cr.room.code;

    // Duplicate join by same player must NOT create a second seat or spectator
    p1.sendJSON({ type: 'join_room', code, profile: { name: 'Alpha' } });
    const dup = await p1.waitFor('room_joined');
    assert.equal(dup.isSpectator, false);
    assert.equal(dup.room.players.length, 1);

    p2.sendJSON({ type: 'join_room', code, profile: { name: 'Beta' } });
    await p2.waitFor('room_joined');

    p1.sendJSON({ type: 'start_game' });
    await p1.waitFor('game_started');
    await p2.waitFor('game_started');

    // Alpha leaves voluntarily mid-match -> Alpha's seat becomes AI so Beta isn't stuck!
    p1.sendJSON({ type: 'leave_room' });
    const upd = await p2.waitFor((m) => m.type === 'room_update' && m.room.players.some((p) => p.name === 'Alpha (AI)' && p.isBot));
    assert.ok(upd.room.players.some((p) => p.name === 'Alpha (AI)' && p.isBot));
  } finally {
    p1.close();
    p2.close();
    app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

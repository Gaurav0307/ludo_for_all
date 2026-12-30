'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const C = require('../shared/constants');
const R = require('../shared/rules');
const B = require('../shared/bot');
const { createAppServer } = require('../server');

test('6-player hex outer track has 78 unique non-overlapping cells (6 rows per arm) inside unit circle', () => {
  assert.equal(C.HEX_OUTER_TRACK.length, 78);
  assert.equal(C.HEX_SAFE_INDICES.length, 12);
  assert.equal(C.HEX_HOME_STRETCH_LENGTH, 5);
  assert.equal(C.HEX_FINISH_POS, 82);

  for (let i = 0; i < C.HEX_OUTER_TRACK.length; i++) {
    const [x, y] = C.HEX_OUTER_TRACK[i];
    assert.ok(Math.hypot(x, y) < 0.96, `Track cell ${i} exceeds board rim: (${x},${y})`);
    for (let j = i + 1; j < C.HEX_OUTER_TRACK.length; j++) {
      const [x2, y2] = C.HEX_OUTER_TRACK[j];
      const d = Math.hypot(x - x2, y - y2);
      assert.ok(d > 0.075, `Track cells ${i} and ${j} too close: ${d}`);
    }
  }
});

test('6-player hex base docks do not overlap each other or track cells', () => {
  const allBases = [];
  for (let s = 0; s < 6; s++) {
    for (const [bx, by] of C.SEATS[s].hexBaseCoords) {
      assert.ok(Math.hypot(bx, by) < 0.92, `Base dock out of rim for seat ${s}`);
      for (const [ox, oy] of allBases) {
        assert.ok(Math.hypot(bx - ox, by - oy) > 0.09, `Base dock overlap for seat ${s}`);
      }
      for (const [tx, ty] of C.HEX_OUTER_TRACK) {
        assert.ok(Math.hypot(bx - tx, by - ty) > 0.08, `Base dock overlaps track cell for seat ${s}`);
      }
      allBases.push([bx, by]);
    }
  }
  assert.equal(allBases.length, 24);
});

test('6-player hex rules: captures, safe stars, exact finish, 3v3 team victory, and 4 AI tiers', () => {
  const players = [0, 1, 2, 3, 4, 5].map((s) => ({
    id: `p${s}`,
    name: `P${s + 1}`,
    seat: s,
    team: s % 2, // 3v3: seats 0,2,4 vs 1,3,5
    tokens: [-1, -1, -1, -1],
    isBot: s !== 0
  }));
  const state = R.createGameState({ players, mode: 'teams', ruleset: 'classic' });
  assert.equal(state.boardType, 'hex');
  assert.equal(state.mode, 'teams');
  assert.equal(state.players.length, 6);

  // Capture test: seat 0 at rel 14 (global 14) captures seat 1 at rel 1 (global 13+1=14) — NOT safe!
  state.players[0].tokens[0] = 11;
  state.players[1].tokens[0] = 1;
  R.applyRoll(state, 3);
  const capRes = R.applyMove(state, 0);
  assert.equal(capRes.action.captured.length, 1);
  assert.equal(state.players[1].tokens[0], -1);
  assert.equal(capRes.bonusRoll, true);

  // Friendly fire check: seat 0 (team 0) lands on seat 2 (team 0, global 26+2=28, NOT safe)
  state.players[0].tokens[0] = 23;
  state.players[2].tokens[0] = 2; // global 28
  state.currentDie = 5;
  state.phase = 'waiting_move';
  const ffMoves = R.getLegalMoves(state, 5);
  assert.equal(ffMoves.find((m) => m.tokenIdx === 0).captures.length, 0, 'Must NOT capture teammate in 3v3!');

  // AI tiers pick valid legal moves on hex board
  for (const tier of ['rookie', 'club', 'pro', 'grandmaster']) {
    const pick = B.chooseMove(state, tier, () => 0.5);
    assert.ok(ffMoves.some((m) => m.tokenIdx === pick), `${tier} returned invalid hex move`);
  }

  // Exact finish & 3v3 team win (all 12 tokens home for team 0, finishPos = 82!)
  state.players[0].tokens = [82, 82, 82, 80];
  state.players[0].finishedCount = 3;
  state.players[2].tokens = [82, 82, 82, 82];
  state.players[2].finishedCount = 4;
  state.players[4].tokens = [82, 82, 82, 82];
  state.players[4].finishedCount = 4;
  state.turnIndex = 0;
  state.phase = 'waiting_roll';
  assert.equal(R.getLegalMoves(state, 4).length, 0, '80 + 4 > 82 must overshoot');
  R.applyRoll(state, 2);
  const winRes = R.applyMove(state, 3);
  assert.equal(winRes.won, true);
  assert.equal(state.winnerTeam, 0);
  assert.deepEqual(state.winnerSeats.sort(), [0, 2, 4]);
});

test('server supports 6-player room creation, bot filling to 6, and hex game start', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ludo-hex-'));
  const app = createAppServer({ statsFilePath: path.join(tmpDir, 'stats.json') });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;

  function connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: '127.0.0.1', port, path: '/ws',
        headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' }
      });
      req.on('upgrade', (res, socket, head) => {
        let buf = head ? Buffer.from(head) : Buffer.alloc(0);
        const msgs = [];
        const waiters = [];
        const parse = () => {
          while (buf.length >= 2) {
            let len = buf[1] & 0x7f; let off = 2;
            if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
            if (buf.length < off + len) return;
            const parsed = JSON.parse(buf.subarray(off, off + len).toString('utf8'));
            buf = buf.subarray(off + len);
            const idx = waiters.findIndex((w) => w.type === parsed.type);
            if (idx >= 0) waiters.splice(idx, 1)[0].resolve(parsed);
            else msgs.push(parsed);
          }
        };
        socket.on('data', (c) => {
          buf = Buffer.concat([buf, c]);
          parse();
        });
        parse();
        resolve({
          send(obj) {
            const p = Buffer.from(JSON.stringify(obj), 'utf8');
            const m = crypto.randomBytes(4);
            const h = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : (() => { const b = Buffer.alloc(4); b[0] = 0x81; b[1] = 0x80 | 126; b.writeUInt16BE(p.length, 2); return b; })();
            const mp = Buffer.alloc(p.length);
            for (let i = 0; i < p.length; i++) mp[i] = p[i] ^ m[i & 3];
            socket.write(Buffer.concat([h, m, mp]));
          },
          waitFor(type, timeoutMs = 4000) {
            const i = msgs.findIndex((m) => m.type === type);
            if (i >= 0) return Promise.resolve(msgs.splice(i, 1)[0]);
            return new Promise((res2, rej2) => {
              const entry = { type, resolve: (v) => { clearTimeout(t); res2(v); } };
              const t = setTimeout(() => rej2(new Error(`Timeout waiting for ${type}; saw: ${msgs.map(m=>m.type).join(',')}`)), timeoutMs);
              waiters.push(entry);
            });
          },
          close() { socket.end(); socket.destroy(); }
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  const client = await connect();
  try {
    await client.waitFor('welcome');
    client.send({ type: 'create_room', settings: { maxPlayers: 6, mode: 'teams', visibility: 'public' }, profile: { name: 'HexHost' } });
    const joined = await client.waitFor('room_joined');
    assert.equal(joined.room.settings.maxPlayers, 6);

    for (let i = 0; i < 5; i++) {
      client.send({ type: 'add_bot', difficulty: 'club' });
      await client.waitFor('room_update');
    }

    client.send({ type: 'start_game' });
    const started = await client.waitFor('game_started');
    assert.equal(started.room.players.length, 6);
    assert.equal(started.room.gameState.boardType, 'hex');
    assert.equal(started.room.gameState.mode, 'teams');
  } finally {
    client.close();
    app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

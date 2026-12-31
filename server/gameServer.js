'use strict';

// Authoritative Ludo multiplayer server:
// - Quick Match queue with 12s bot-fallback offer
// - Public & Private rooms (6-char code) + Spectator mode
// - Host controls (fill bots, swap seats/teams, kick, live settings, start, rematch)
// - Authoritative dice rolls & move validation
// - Smooth remote aim broadcasts (throttled)
// - Reconnect grace period (25s countdown)
// - Undo requests (instant vs bot, accept/decline vs human)
// - Turn timers, rate limiting, per-IP room caps, skin preservation, host transfer

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../shared/constants');
const R = require('../shared/rules');
const B = require('../shared/bot');

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECONNECT_GRACE_MS = 25000;
const BOT_FALLBACK_OFFER_MS = 12000;
const MAX_ROOMS_PER_IP = 6;
const RATE_LIMIT_WINDOW_MS = 1000;
const RATE_LIMIT_MAX_EVENTS = 30;
const AIM_THROTTLE_MS = 45;

const BOT_NAMES = [
  'Atlas Bot', 'Sable AI', 'Vega Bot', 'Nova AI',
  'Orion Bot', 'Cora AI', 'Lyra Bot', 'Rex AI'
];

function sanitizeName(name, fallback = 'Player') {
  const clean = String(name || '').replace(/[^\w\s\-'.]/g, '').trim().slice(0, 20);
  return clean || fallback;
}

function sanitizeAvatar(avatar) {
  return C.AVATARS.some((a) => a.id === avatar) ? avatar : 'crown';
}

function sanitizeSkin(skin) {
  return C.SKINS[skin] ? skin : 'classic';
}

function sanitizeBotTier(tier) {
  return C.BOT_TIERS[tier] ? tier : 'club';
}

function generateRoomCode(existing) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_CODE_CHARS[crypto.randomInt(0, ROOM_CODE_CHARS.length)];
    }
    if (!existing.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function generateToken() {
  return crypto.randomBytes(12).toString('hex');
}

class GameServer {
  constructor(wsServer, statsStore, { roomsFilePath = null } = {}) {
    this.ws = wsServer;
    this.stats = statsStore;
    this.roomsFilePath = roomsFilePath;
    this.rooms = new Map();       // code -> Room
    this.sessions = new Map();    // sessionId -> Session
    this.reconnectMap = new Map(); // reconnectToken -> { code, playerId, timer, deadline }
    this.queue = [];              // [{ session, joinedAt, fallbackSent, timer }]
    this._botSeq = 0;

    this._loadRooms();
    this.ws.on('connection', (client) => this._onConnection(client));
    this._cleanupTimer = setInterval(() => this._tick(), 1000);
    if (typeof this._cleanupTimer.unref === 'function') this._cleanupTimer.unref();
  }

  _saveRooms() {
    if (!this.roomsFilePath) return;
    try {
      const dir = path.dirname(this.roomsFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const list = [];
      for (const r of this.rooms.values()) {
        if (r.status === 'ended') continue;
        list.push({
          code: r.code,
          creatorIp: r.creatorIp,
          status: r.status,
          hostId: r.hostId,
          settings: r.settings,
          players: r.players,
          chat: r.chat.slice(-25),
          roundNumber: r.roundNumber,
          seriesWins: r.seriesWins || {},
          gameState: r.gameState ? R.serializeState(r.gameState) : null,
          savedAt: Date.now()
        });
      }
      const tmp = `${this.roomsFilePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, rooms: list }, null, 2), 'utf8');
      fs.renameSync(tmp, this.roomsFilePath);
    } catch { /* ignore persistence errors */ }
  }

  _loadRooms() {
    if (!this.roomsFilePath || !fs.existsSync(this.roomsFilePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.roomsFilePath, 'utf8'));
      const now = Date.now();
      for (const r of (raw.rooms || [])) {
        if (!r || !r.code || !Array.isArray(r.players) || r.players.length === 0) continue;
        if (now - (r.savedAt || 0) > 1000 * 60 * 60 * 12) continue; // expire rooms older than 12h
        const room = {
          code: r.code,
          creatorIp: r.creatorIp || 'restored',
          status: r.status || 'waiting',
          hostId: r.hostId,
          settings: this._sanitizeSettings(r.settings || {}),
          players: r.players.map((p) => ({ ...p, connected: p.isBot ? true : false })),
          sockets: new Set(),
          spectators: new Set(),
          chat: Array.isArray(r.chat) ? r.chat.slice(-25) : [],
          gameState: r.gameState || null,
          undoSnapshots: [],
          undoPending: null,
          rematchReady: new Set(),
          rematchTimer: null,
          rematchDeadline: null,
          turnTimerHandle: null,
          turnDeadline: null,
          botTimerHandle: null,
          reconnectNotice: null,
          roundNumber: r.roundNumber || 1,
          seriesWins: r.seriesWins || {},
          lastEloDeltas: null
        };
        this.rooms.set(room.code, room);
        for (const p of room.players) {
          if (!p.isBot && p.reconnectToken) {
            this.reconnectMap.set(p.reconnectToken, {
              code: room.code,
              playerId: p.id,
              timer: null,
              deadline: now + 1000 * 60 * 60
            });
          }
        }
      }
    } catch { /* ignore corrupted room file */ }
  }

  _onConnection(client) {
    const session = {
      id: generateToken(),
      profileId: null,
      client,
      ip: client.ip,
      roomCode: null,
      isSpectator: false,
      profile: {
        name: 'Player',
        avatar: 'crown',
        skin: 'classic',
        elo: 1200
      },
      rateTimestamps: [],
      lastAimSent: 0
    };
    this.sessions.set(session.id, session);

    client.on('message', (raw, isBinary) => {
      if (isBinary) return;
      if (!this._checkRateLimit(session)) {
        this._send(session, { type: 'error', message: 'Too many requests. Slow down.' });
        return;
      }
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        this._send(session, { type: 'error', message: 'Malformed JSON.' });
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      this._handleMessage(session, msg);
    });

    client.on('close', () => this._onDisconnect(session));

    this._send(session, {
      type: 'welcome',
      sessionId: session.id,
      onlineCount: this.sessions.size
    });
    this._broadcastPresence();
  }

  _checkRateLimit(session) {
    const now = Date.now();
    session.rateTimestamps = session.rateTimestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (session.rateTimestamps.length >= RATE_LIMIT_MAX_EVENTS) return false;
    session.rateTimestamps.push(now);
    return true;
  }

  _send(session, payload) {
    if (!session || !session.client) return;
    session.client.sendJSON(payload);
  }

  _broadcastRoom(room, payload, excludeSessionId = null) {
    for (const s of room.sockets) {
      if (excludeSessionId && s.id === excludeSessionId) continue;
      this._send(s, payload);
    }
  }

  _broadcastPresence() {
    const msg = { type: 'presence', onlineCount: this.sessions.size, queueCount: this.queue.length };
    for (const s of this.sessions.values()) {
      this._send(s, msg);
    }
  }

  _broadcastPublicRooms() {
    const list = this.getPublicRooms();
    const msg = { type: 'rooms_list', rooms: list };
    for (const s of this.sessions.values()) {
      if (!s.roomCode) this._send(s, msg);
    }
  }

  _applyProfile(session, incoming) {
    if (!incoming || typeof incoming !== 'object') return;
    if (incoming.id || incoming.profileId) {
      const pid = String(incoming.id || incoming.profileId).replace(/[^\w\-]/g, '').slice(0, 48);
      if (pid) session.profileId = pid;
    }
    if (incoming.name !== undefined) session.profile.name = sanitizeName(incoming.name, session.profile.name);
    if (incoming.avatar !== undefined) session.profile.avatar = sanitizeAvatar(incoming.avatar);
    if (incoming.skin !== undefined) session.profile.skin = sanitizeSkin(incoming.skin);

    if (session.profileId) {
      const stored = this.stats.getPlayer(session.profileId);
      if (stored) session.profile.elo = stored.elo;
    }
  }

  _makeSeatPlayer(session, seat, teamOverride = null) {
    const seatMeta = R.getSeatInfo(seat);
    return {
      id: session.id,
      profileId: session.profileId || session.id,
      reconnectToken: generateToken(),
      name: session.profile.name,
      avatar: session.profile.avatar,
      skin: session.profile.skin, // ALWAYS preserve custom skin!
      elo: session.profile.elo || 1200,
      seat,
      team: typeof teamOverride === 'number' ? teamOverride : seatMeta.team,
      isBot: false,
      botDifficulty: null,
      connected: true
    };
  }

  _makeBotPlayer(seat, tier = 'club', teamOverride = null) {
    const seatMeta = R.getSeatInfo(seat);
    const botTier = sanitizeBotTier(tier);
    const skins = ['ivory', 'marble', 'obsidian', 'crown', 'classic'];
    const avatars = ['knight', 'shield', 'star', 'diamond', 'sun'];
    const idx = this._botSeq++;
    return {
      id: `bot_${idx}_${crypto.randomInt(100, 999)}`,
      profileId: null,
      reconnectToken: null,
      name: `${BOT_NAMES[idx % BOT_NAMES.length]}`,
      avatar: avatars[idx % avatars.length],
      skin: skins[idx % skins.length],
      elo: C.BOT_TIERS[botTier].elo,
      seat,
      team: typeof teamOverride === 'number' ? teamOverride : seatMeta.team,
      isBot: true,
      botDifficulty: botTier,
      connected: true
    };
  }

  _allowedSeats(room) {
    const mp = room.settings.maxPlayers;
    if (mp === 2) return [0, 2];
    if (mp === 4) return [0, 1, 2, 3];
    return [0, 1, 2, 3, 4, 5];
  }

  _availableSeats(room) {
    const order = this._allowedSeats(room);
    const taken = new Set(room.players.map((p) => p.seat));
    return order.filter((s) => !taken.has(s));
  }

  _countRoomsForIp(ip) {
    let count = 0;
    for (const r of this.rooms.values()) {
      if (r.creatorIp === ip && r.status !== 'ended') count++;
    }
    return count;
  }

  _serializeRoom(room) {
    return {
      code: room.code,
      status: room.status, // 'waiting' | 'playing' | 'finished'
      hostId: room.hostId,
      settings: { ...room.settings },
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        skin: p.skin,
        elo: p.elo,
        seat: p.seat,
        team: p.team,
        isBot: p.isBot,
        botDifficulty: p.botDifficulty,
        connected: p.connected
      })),
      spectatorCount: room.spectators.size,
      chat: room.chat.slice(-25),
      turnDeadline: room.turnDeadline || null,
      turnDurationMs: room.settings.turnTimer > 0 ? room.settings.turnTimer * 1000 : 0,
      seriesWins: room.seriesWins || {},
      undoPending: room.undoPending ? {
        requesterId: room.undoPending.requesterId,
        requesterName: room.undoPending.requesterName,
        expiresAt: room.undoPending.expiresAt
      } : null,
      reconnectNotice: room.reconnectNotice || null,
      rematchStatus: room.rematchDeadline ? {
        readyCount: room.rematchReady ? room.rematchReady.size : 0,
        totalCount: room.players.filter((p) => !p.isBot && p.connected).length,
        readyIds: room.rematchReady ? Array.from(room.rematchReady) : [],
        deadline: room.rematchDeadline
      } : null,
      roundNumber: room.roundNumber,
      gameState: room.gameState ? R.serializeState(room.gameState) : null,
      lastEloDeltas: room.lastEloDeltas || null
    };
  }

  getPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      if (room.settings.visibility !== 'public') continue;
      if (room.status === 'ended') continue;
      list.push({
        code: room.code,
        status: room.status,
        ruleset: room.settings.ruleset,
        strict: room.settings.strict,
        doubleDice: Boolean(room.settings.doubleDice),
        matchLength: room.settings.matchLength || 1,
        mode: room.settings.mode,
        maxPlayers: room.settings.maxPlayers,
        turnTimer: room.settings.turnTimer,
        playerCount: room.players.length,
        humanCount: room.players.filter((p) => !p.isBot).length,
        spectatorCount: room.spectators.size,
        hostName: (room.players.find((p) => p.id === room.hostId) || {}).name || 'Host',
        seats: room.players.map((p) => ({ name: p.name, seat: p.seat, isBot: p.isBot }))
      });
    }
    return list;
  }

  _handleMessage(session, msg) {
    switch (msg.type) {
      case 'ping':
        this._send(session, { type: 'pong', ts: msg.ts || Date.now(), serverTs: Date.now() });
        break;
      case 'set_profile':
        this._applyProfile(session, msg.profile || msg);
        if (session.profileId) {
          this.stats.updatePlayerProfile(session.profileId, session.profile);
        }
        if (session.roomCode) {
          const room = this.rooms.get(session.roomCode);
          if (room && room.status === 'waiting') {
            const rp = room.players.find((p) => p.id === session.id);
            if (rp) {
              rp.name = session.profile.name;
              rp.avatar = session.profile.avatar;
              rp.skin = session.profile.skin;
              this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
              this._broadcastPublicRooms();
              this._saveRooms();
            }
          }
        }
        this._send(session, { type: 'profile_ack', profile: session.profile });
        break;
      case 'list_rooms':
        this._send(session, { type: 'rooms_list', rooms: this.getPublicRooms() });
        break;
      case 'quick_match':
        this._applyProfile(session, msg.profile);
        this._enqueueQuickMatch(session);
        break;
      case 'cancel_quick_match':
        this._dequeueQuickMatch(session);
        break;
      case 'quick_match_bot':
        this._applyProfile(session, msg.profile);
        this._startQuickMatchVsBot(session, msg.difficulty || 'club');
        break;
      case 'create_room':
        this._applyProfile(session, msg.profile);
        this._createRoom(session, msg.settings || {});
        break;
      case 'join_room':
        this._applyProfile(session, msg.profile);
        this._joinRoom(session, msg.code, Boolean(msg.spectate));
        break;
      case 'reconnect':
        this._handleReconnect(session, msg.reconnectToken, msg.code);
        break;
      case 'leave_room':
        this._leaveRoom(session);
        break;
      case 'update_settings':
        this._updateSettings(session, msg.settings || {});
        break;
      case 'add_bot':
        this._addBot(session, msg.difficulty || 'club');
        break;
      case 'remove_player':
        this._removePlayer(session, msg.playerId);
        break;
      case 'swap_seats':
        this._swapSeats(session, msg.seatA, msg.seatB);
        break;
      case 'start_game':
        this._startGame(session);
        break;
      case 'aim_update':
        this._handleAimUpdate(session, msg);
        break;
      case 'roll_dice':
        this._handleRollDice(session, msg);
        break;
      case 'move_token':
        this._handleMoveToken(session, msg.tokenIdx, msg.dieIndex);
        break;
      case 'request_undo':
        this._handleRequestUndo(session);
        break;
      case 'respond_undo':
        this._handleRespondUndo(session, Boolean(msg.accept));
        break;
      case 'rematch':
        this._handleRematch(session);
        break;
      case 'chat':
        this._handleChat(session, msg.text);
        break;
      case 'callout':
        this._handleCallout(session, msg.text);
        break;
      case 'reaction':
        this._handleReaction(session, msg.emoji);
        break;
      default:
        break;
    }
  }

  _sanitizeSettings(raw, current = C.DEFAULT_ROOM_SETTINGS) {
    const mpRaw = Number(raw.maxPlayers);
    const maxPlayers = [2, 4, 6].includes(mpRaw) ? mpRaw : current.maxPlayers;
    const mode = raw.mode === 'teams' && (maxPlayers === 4 || maxPlayers === 6)
      ? 'teams'
      : (raw.mode === 'ffa' ? 'ffa' : (maxPlayers === 2 ? 'ffa' : current.mode));
    const ruleset = raw.ruleset === 'fast' ? 'fast' : (raw.ruleset === 'classic' ? 'classic' : current.ruleset);
    const visibility = raw.visibility === 'private' ? 'private' : (raw.visibility === 'public' ? 'public' : current.visibility);
    const turnTimerRaw = raw.turnTimer !== undefined ? Number(raw.turnTimer) : current.turnTimer;
    const turnTimer = [0, 15, 25, 30, 45].includes(turnTimerRaw) ? turnTimerRaw : 30;
    const matchLength = raw.matchLength !== undefined
      ? (Number(raw.matchLength) === 3 ? 3 : 1)
      : (current.matchLength || 1);
    const strict = raw.strict !== undefined ? Boolean(raw.strict) : current.strict;
    const doubleDice = raw.doubleDice !== undefined ? Boolean(raw.doubleDice) : Boolean(current.doubleDice);
    const playForPodium = raw.playForPodium !== undefined ? Boolean(raw.playForPodium) : (current.playForPodium !== false);
    const maxBonusSixes = raw.maxBonusSixes !== undefined ? (Number(raw.maxBonusSixes) || 0) : (current.maxBonusSixes || 0);
    return { ruleset, strict, doubleDice, playForPodium, maxBonusSixes, mode, maxPlayers, turnTimer, visibility, matchLength };
  }

  _createRoom(session, rawSettings) {
    if (session.roomCode) this._leaveRoom(session);
    this._dequeueQuickMatch(session);

    if (this._countRoomsForIp(session.ip) >= MAX_ROOMS_PER_IP) {
      this._send(session, { type: 'error', message: 'Active room limit reached for your IP.' });
      return;
    }

    const code = generateRoomCode(this.rooms);
    const settings = this._sanitizeSettings(rawSettings);
    const hostPlayer = this._makeSeatPlayer(session, 0);

    const room = {
      code,
      creatorIp: session.ip,
      status: 'waiting',
      hostId: session.id,
      settings,
      players: [hostPlayer],
      sockets: new Set([session]),
      spectators: new Set(),
      chat: [],
      gameState: null,
      undoSnapshots: [],
      undoPending: null,
      turnTimerHandle: null,
      turnDeadline: null,
      botTimerHandle: null,
      reconnectNotice: null,
      roundNumber: 1,
      lastEloDeltas: null
    };

    this.rooms.set(code, room);
    session.roomCode = code;
    session.isSpectator = false;
    this._saveRooms();

    this._send(session, {
      type: 'room_joined',
      room: this._serializeRoom(room),
      selfPlayerId: session.id,
      reconnectToken: hostPlayer.reconnectToken,
      isSpectator: false
    });
    this._broadcastPublicRooms();
    return room;
  }

  _joinRoom(session, rawCode, wantSpectate = false) {
    const code = String(rawCode || '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      this._send(session, { type: 'error', message: `Room "${code}" not found.` });
      return;
    }

    if (session.roomCode === code) {
      const existingPlayer = room.players.find((p) => p.id === session.id);
      this._send(session, {
        type: 'room_joined',
        room: this._serializeRoom(room),
        selfPlayerId: session.id,
        reconnectToken: existingPlayer ? existingPlayer.reconnectToken : null,
        isSpectator: Boolean(session.isSpectator)
      });
      return;
    }

    if (session.roomCode && session.roomCode !== code) this._leaveRoom(session);
    this._dequeueQuickMatch(session);

    const avail = this._availableSeats(room);
    const mustSpectate = wantSpectate || room.status !== 'waiting' || avail.length === 0;

    if (mustSpectate) {
      room.sockets.add(session);
      room.spectators.add(session.id);
      session.roomCode = code;
      session.isSpectator = true;
      this._send(session, {
        type: 'room_joined',
        room: this._serializeRoom(room),
        selfPlayerId: session.id,
        reconnectToken: null,
        isSpectator: true
      });
      this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
      this._broadcastPublicRooms();
      return;
    }

    const seat = avail[0];
    const player = this._makeSeatPlayer(session, seat);
    room.players.push(player);
    room.players.sort((a, b) => a.seat - b.seat);
    room.sockets.add(session);
    session.roomCode = code;
    session.isSpectator = false;

    this._send(session, {
      type: 'room_joined',
      room: this._serializeRoom(room),
      selfPlayerId: session.id,
      reconnectToken: player.reconnectToken,
      isSpectator: false
    });
    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
    this._broadcastPublicRooms();
    this._saveRooms();
  }

  _enqueueQuickMatch(session) {
    if (session.roomCode) this._leaveRoom(session);
    this._dequeueQuickMatch(session);

    // Pair immediately if someone else is waiting
    if (this.queue.length > 0) {
      const opponentEntry = this.queue.shift();
      clearTimeout(opponentEntry.timer);
      const opponent = opponentEntry.session;
      if (opponent.client.readyState !== 1) {
        return this._enqueueQuickMatch(session);
      }

      const code = generateRoomCode(this.rooms);
      const p1 = this._makeSeatPlayer(opponent, 0);
      const p2 = this._makeSeatPlayer(session, 2);

      const room = {
        code,
        creatorIp: opponent.ip,
        status: 'waiting',
        hostId: opponent.id,
        settings: { ...C.DEFAULT_ROOM_SETTINGS, visibility: 'private', maxPlayers: 2, ruleset: 'classic' },
        players: [p1, p2],
        sockets: new Set([opponent, session]),
        spectators: new Set(),
        chat: [],
        gameState: null,
        undoSnapshots: [],
        undoPending: null,
        turnTimerHandle: null,
        turnDeadline: null,
        botTimerHandle: null,
        reconnectNotice: null,
        roundNumber: 1,
        lastEloDeltas: null
      };

      this.rooms.set(code, room);
      opponent.roomCode = code;
      opponent.isSpectator = false;
      session.roomCode = code;
      session.isSpectator = false;

      this._send(opponent, {
        type: 'room_joined',
        room: this._serializeRoom(room),
        selfPlayerId: opponent.id,
        reconnectToken: p1.reconnectToken,
        isSpectator: false,
        quickMatch: true
      });
      this._send(session, {
        type: 'room_joined',
        room: this._serializeRoom(room),
        selfPlayerId: session.id,
        reconnectToken: p2.reconnectToken,
        isSpectator: false,
        quickMatch: true
      });

      this._beginMatch(room);
      this._broadcastPresence();
      return;
    }

    const entry = {
      session,
      joinedAt: Date.now(),
      fallbackSent: false,
      timer: setTimeout(() => {
        if (!entry.fallbackSent && this.queue.includes(entry)) {
          entry.fallbackSent = true;
          this._send(session, { type: 'quick_match_bot_offer', elapsed: Math.round((Date.now() - entry.joinedAt) / 1000) });
        }
      }, BOT_FALLBACK_OFFER_MS)
    };
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
    this.queue.push(entry);

    this._send(session, { type: 'quick_match_searching', position: this.queue.length });
    this._broadcastPresence();
  }

  _dequeueQuickMatch(session) {
    const idx = this.queue.findIndex((e) => e.session.id === session.id);
    if (idx >= 0) {
      const [entry] = this.queue.splice(idx, 1);
      clearTimeout(entry.timer);
      this._send(session, { type: 'quick_match_cancelled' });
      this._broadcastPresence();
    }
  }

  _startQuickMatchVsBot(session, difficulty) {
    this._dequeueQuickMatch(session);
    const room = this._createRoom(session, { visibility: 'private', maxPlayers: 2, ruleset: 'classic' });
    if (!room) return;
    room.players.push(this._makeBotPlayer(2, difficulty));
    room.players.sort((a, b) => a.seat - b.seat);
    this._beginMatch(room);
  }

  _updateSettings(session, rawSettings) {
    const room = this.rooms.get(session.roomCode);
    if (!room || room.hostId !== session.id || room.status !== 'waiting') return;
    const next = this._sanitizeSettings(rawSettings, room.settings);
    // Shrink players cleanly if lowering seat cap (6 -> 4 or 4/6 -> 2)
    if (next.maxPlayers < room.settings.maxPlayers) {
      const displaced = room.players.slice(next.maxPlayers);
      room.players = room.players.slice(0, next.maxPlayers);
      for (const removed of displaced) {
        if (!removed.isBot) {
          for (const s of room.sockets) {
            if (s.id === removed.id) {
              room.sockets.delete(s);
              s.roomCode = null;
              this._send(s, { type: 'kicked', message: 'Room capacity was reduced by the host.' });
              break;
            }
          }
        }
      }
      const allowed = next.maxPlayers === 2 ? [0, 2] : [0, 1, 2, 3];
      room.players.forEach((p, idx) => {
        p.seat = allowed[idx];
        p.team = R.getSeatInfo(p.seat).team;
      });
    }
    room.settings = next;
    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
    this._broadcastPublicRooms();
    this._saveRooms();
  }

  _addBot(session, difficulty) {
    const room = this.rooms.get(session.roomCode);
    if (!room || room.hostId !== session.id || room.status !== 'waiting') return;
    const avail = this._availableSeats(room);
    if (avail.length === 0) return;
    room.players.push(this._makeBotPlayer(avail[0], difficulty));
    room.players.sort((a, b) => a.seat - b.seat);
    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
    this._broadcastPublicRooms();
    this._saveRooms();
  }

  _removePlayer(session, targetId) {
    const room = this.rooms.get(session.roomCode);
    if (!room || room.hostId !== session.id || room.status !== 'waiting') return;
    if (targetId === session.id) return;
    const idx = room.players.findIndex((p) => p.id === targetId);
    if (idx < 0) return;
    const [removed] = room.players.splice(idx, 1);

    if (!removed.isBot) {
      for (const s of room.sockets) {
        if (s.id === removed.id) {
          room.sockets.delete(s);
          s.roomCode = null;
          this._send(s, { type: 'kicked', message: 'You were removed by the host.' });
          break;
        }
      }
    }
    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
    this._broadcastPublicRooms();
  }

  _swapSeats(session, seatA, seatB) {
    const room = this.rooms.get(session.roomCode);
    if (!room || room.hostId !== session.id || room.status !== 'waiting') return;
    const pA = room.players.find((p) => p.seat === seatA);
    const pB = room.players.find((p) => p.seat === seatB);
    if (pA && pB) {
      const tmpSeat = pA.seat;
      const tmpTeam = pA.team;
      pA.seat = pB.seat;
      pA.team = pB.team;
      pB.seat = tmpSeat;
      pB.team = tmpTeam;
    } else if (pA && !pB) {
      const allowed = this._allowedSeats(room);
      if (!allowed.includes(seatB)) return;
      pA.seat = seatB;
      pA.team = R.getSeatInfo(seatB).team;
    }
    room.players.sort((a, b) => a.seat - b.seat);
    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
    this._saveRooms();
  }

  _startGame(session) {
    const room = this.rooms.get(session.roomCode);
    if (!room || room.hostId !== session.id || room.status !== 'waiting') return;
    if (room.players.length < 2) {
      this._send(session, { type: 'error', message: 'Need at least 2 players to start (add a bot!).' });
      return;
    }
    if (room.settings.mode === 'teams' && (room.settings.maxPlayers === 4 || room.settings.maxPlayers === 6) && room.players.length !== room.settings.maxPlayers) {
      this._send(session, { type: 'error', message: `Teams mode requires all ${room.settings.maxPlayers} seats filled (add bots to fill!).` });
      return;
    }
    this._beginMatch(room);
  }

  _beginMatch(room) {
    this._clearRoomTimers(room);
    const seed = crypto.randomInt(1, 0x7fffffff);
    room.status = 'playing';
    room.undoSnapshots = [];
    room.undoPending = null;
    room.lastEloDeltas = null;
    if (room.rematchTimer) { clearTimeout(room.rematchTimer); room.rematchTimer = null; }
    room.rematchReady = new Set();
    room.rematchDeadline = null;
    room.gameState = R.createGameState({
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        seat: p.seat,
        team: p.team,
        avatar: p.avatar,
        skin: p.skin,
        elo: p.elo,
        isBot: p.isBot,
        botDifficulty: p.botDifficulty,
        connected: p.connected
      })),
      ruleset: room.settings.ruleset,
      strict: room.settings.strict,
      doubleDice: room.settings.doubleDice,
      playForPodium: room.settings.playForPodium,
      maxBonusSixes: room.settings.maxBonusSixes,
      mode: room.settings.mode,
      turnTimer: room.settings.turnTimer,
      matchLength: room.settings.matchLength,
      seed,
      roundNumber: room.roundNumber
    });

    this._broadcastRoom(room, {
      type: 'game_started',
      room: this._serializeRoom(room)
    });
    this._broadcastPublicRooms();
    this._saveRooms();
    this._scheduleTurnOrBot(room);
  }

  _clearRoomTimers(room) {
    if (room.turnTimerHandle) {
      clearTimeout(room.turnTimerHandle);
      room.turnTimerHandle = null;
    }
    if (room.botTimerHandle) {
      clearTimeout(room.botTimerHandle);
      room.botTimerHandle = null;
    }
    if (room.rematchTimer) {
      clearTimeout(room.rematchTimer);
      room.rematchTimer = null;
    }
    room.turnDeadline = null;
  }

  _scheduleTurnOrBot(room) {
    this._clearRoomTimers(room);
    if (!room.gameState || room.status !== 'playing' || room.gameState.phase === 'finished') return;

    const active = R.getActivePlayer(room.gameState);
    if (!active) return;

    if (active.isBot) {
      const delay = B.getThinkDelay(active.botDifficulty || 'club');
      room.botTimerHandle = setTimeout(() => {
        if (room.status !== 'playing' || !room.gameState || room.gameState.phase === 'finished') return;
        const curr = R.getActivePlayer(room.gameState);
        if (!curr || !curr.isBot) return;
        if (room.gameState.phase === 'waiting_roll') {
          const aim = B.generateBotAim(curr.botDifficulty || 'club');
          this._executeRoll(room, curr.seat, aim);
        } else if (room.gameState.phase === 'waiting_move') {
          const chosen = B.chooseMove(room.gameState, curr.botDifficulty || 'club');
          if (chosen !== null) {
            this._broadcastRoom(room, {
              type: 'aim_update',
              seat: curr.seat,
              aiming: false,
              hoverToken: chosen
            });
            room.botTimerHandle = setTimeout(() => {
              if (room.status === 'playing' && room.gameState && room.gameState.phase === 'waiting_move') {
                this._executeMove(room, curr.seat, chosen);
              }
            }, 280);
            if (typeof room.botTimerHandle.unref === 'function') room.botTimerHandle.unref();
          }
        }
      }, delay);
      if (typeof room.botTimerHandle.unref === 'function') room.botTimerHandle.unref();
      return;
    }

    // Human turn timer
    const timerSec = room.settings.turnTimer;
    if (timerSec > 0) {
      room.turnDeadline = Date.now() + timerSec * 1000;
      room.turnTimerHandle = setTimeout(() => {
        if (room.status !== 'playing' || !room.gameState || room.gameState.phase === 'finished') return;
        const curr = R.getActivePlayer(room.gameState);
        if (!curr || curr.isBot) return;
        if (room.gameState.phase === 'waiting_roll') {
          this._executeRoll(room, curr.seat, { aimX: 0.1, aimY: -0.95, power: 0.65 });
        } else if (room.gameState.phase === 'waiting_move') {
          const chosen = B.chooseMove(room.gameState, 'club');
          if (chosen !== null) this._executeMove(room, curr.seat, chosen);
        }
      }, timerSec * 1000);
      if (typeof room.turnTimerHandle.unref === 'function') room.turnTimerHandle.unref();
    }
  }

  _handleAimUpdate(session, msg) {
    if (session.isSpectator) return;
    const room = this.rooms.get(session.roomCode);
    if (!room || room.status !== 'playing' || !room.gameState) return;
    const now = Date.now();
    if (now - session.lastAimSent < AIM_THROTTLE_MS && msg.aiming !== false) return;
    session.lastAimSent = now;

    const active = R.getActivePlayer(room.gameState);
    if (!active || active.id !== session.id) return;

    this._broadcastRoom(room, {
      type: 'aim_update',
      seat: active.seat,
      aiming: Boolean(msg.aiming),
      aimX: Math.max(-1, Math.min(1, Number(msg.aimX) || 0)),
      aimY: Math.max(-1, Math.min(1, Number(msg.aimY) || -1)),
      power: Math.max(0, Math.min(1, Number(msg.power) || 0)),
      hoverToken: typeof msg.hoverToken === 'number' ? msg.hoverToken : null
    }, session.id);
  }

  _handleRollDice(session, msg) {
    if (session.isSpectator) return;
    const room = this.rooms.get(session.roomCode);
    if (!room || room.status !== 'playing' || !room.gameState) return;
    const active = R.getActivePlayer(room.gameState);
    if (!active || active.id !== session.id) {
      this._send(session, { type: 'error', message: 'Not your turn.' });
      return;
    }
    this._executeRoll(room, active.seat, {
      aimX: Number(msg.aimX) || 0.2,
      aimY: Number(msg.aimY) || -0.95,
      power: Number(msg.power) || 0.72
    });
  }

  _executeRoll(room, seat, aim) {
    const state = room.gameState;
    if (!state || state.phase !== 'waiting_roll') return;
    const active = R.getActivePlayer(state);
    if (!active || active.seat !== seat) return;

    // Save undo snapshot ONLY on human turn before rolling
    if (!active.isBot) {
      room.undoSnapshots.push(R.cloneState(state));
      if (room.undoSnapshots.length > 10) room.undoSnapshots.shift();
    }

    const dieValue = crypto.randomInt(1, 7);
    const rolledDice = state.doubleDice ? [dieValue, crypto.randomInt(1, 7)] : [dieValue];
    const animSeed = crypto.randomInt(1, 0x7fffffff);
    const result = R.applyRoll(state, rolledDice);
    if (!result.ok) return;

    this._broadcastRoom(room, {
      type: 'turn_rolled',
      seat,
      dieValue: rolledDice[0],
      dice: rolledDice,
      animSeed,
      aim: {
        aimX: Math.max(-1, Math.min(1, Number(aim.aimX) || 0.2)),
        aimY: Math.max(-1, Math.min(1, Number(aim.aimY) || -0.95)),
        power: Math.max(0.25, Math.min(1, Number(aim.power) || 0.72))
      },
      foul: Boolean(result.foul),
      autoPass: Boolean(result.autoPass),
      bonusRoll: Boolean(result.bonusRoll),
      legalMoves: result.legalMoves || [],
      room: this._serializeRoom(room)
    });

    if (state.phase === 'finished') {
      this._finishMatch(room);
    } else {
      this._scheduleTurnOrBot(room);
    }
  }

  _handleMoveToken(session, tokenIdx, dieIndex = 0) {
    if (session.isSpectator) return;
    const room = this.rooms.get(session.roomCode);
    if (!room || room.status !== 'playing' || !room.gameState) return;
    const active = R.getActivePlayer(room.gameState);
    if (!active || active.id !== session.id) {
      this._send(session, { type: 'error', message: 'Not your turn.' });
      return;
    }
    this._executeMove(room, active.seat, Number(tokenIdx), Number(dieIndex) || 0);
  }

  _executeMove(room, seat, tokenIdx, dieIndex = 0) {
    const state = room.gameState;
    if (!state || state.phase !== 'waiting_move') return;
    const active = R.getActivePlayer(state);
    if (!active || active.seat !== seat) return;

    const result = R.applyMove(state, tokenIdx, dieIndex);
    if (!result.ok) return;

    this._broadcastRoom(room, {
      type: 'token_moved',
      seat,
      tokenIdx,
      action: result.action,
      bonusRoll: Boolean(result.bonusRoll),
      won: Boolean(result.won),
      room: this._serializeRoom(room)
    });

    if (state.phase === 'finished') {
      this._finishMatch(room);
    } else {
      this._scheduleTurnOrBot(room);
    }
  }

  _finishMatch(room) {
    this._clearRoomTimers(room);
    room.status = 'finished';
    room.undoPending = null;
    room.reconnectNotice = null;

    const state = room.gameState;
    const matchPlayers = room.players.map((rp) => {
      const gp = state.players.find((p) => p.seat === rp.seat);
      return {
        profileId: rp.profileId,
        name: rp.name,
        avatar: rp.avatar,
        skin: rp.skin,
        seat: rp.seat,
        team: rp.team,
        isBot: rp.isBot,
        captures: gp ? gp.captures : 0
      };
    });

    // Human-only ELO persistence
    const eloResult = this.stats.recordMatch({
      players: matchPlayers,
      winnerSeats: state.winnerSeats,
      mode: state.mode
    });
    room.lastEloDeltas = eloResult.ranked ? eloResult.deltas : null;

    // Refresh player ELOs in room object
    if (eloResult.ranked) {
      for (const rp of room.players) {
        if (rp.profileId && eloResult.deltas[rp.profileId]) {
          rp.elo = eloResult.deltas[rp.profileId].newElo;
        }
      }
    }

    // Track Best-of-3 series wins across rematches
    room.seriesWins = room.seriesWins || {};
    for (const ws of state.winnerSeats) {
      const rp = room.players.find((p) => p.seat === ws);
      if (rp) room.seriesWins[rp.name] = (room.seriesWins[rp.name] || 0) + 1;
    }

    this._broadcastRoom(room, {
      type: 'game_over',
      winnerName: R.getWinnerDisplayName(state),
      winnerSeats: state.winnerSeats,
      finishOrder: state.finishOrder || [],
      seriesWins: room.seriesWins,
      winReason: state.winReason,
      ranked: eloResult.ranked,
      eloDeltas: room.lastEloDeltas,
      room: this._serializeRoom(room)
    });
    this._broadcastPublicRooms();
    this._saveRooms();
  }

  _handleRequestUndo(session) {
    if (session.isSpectator) return;
    const room = this.rooms.get(session.roomCode);
    if (!room || room.status !== 'playing' || !room.gameState) return;
    if (room.undoSnapshots.length === 0) {
      this._send(session, { type: 'error', message: 'Nothing to undo yet.' });
      return;
    }

    const otherHumans = room.players.filter((p) => !p.isBot && p.id !== session.id && p.connected);
    // In online rooms against bots (no other connected human), apply Undo IMMEDIATELY!
    if (otherHumans.length === 0) {
      this._applyUndo(room);
      return;
    }

    if (room.undoPending) return;
    room.undoPending = {
      requesterId: session.id,
      requesterName: session.profile.name,
      expiresAt: Date.now() + 15000
    };
    this._broadcastRoom(room, {
      type: 'undo_requested',
      requesterId: session.id,
      requesterName: session.profile.name,
      room: this._serializeRoom(room)
    });
  }

  _handleRespondUndo(session, accept) {
    const room = this.rooms.get(session.roomCode);
    if (!room || !room.undoPending) return;
    if (session.isSpectator || session.id === room.undoPending.requesterId) return;

    const reqName = room.undoPending.requesterName;
    room.undoPending = null;
    if (accept) {
      this._applyUndo(room);
    } else {
      this._broadcastRoom(room, {
        type: 'undo_declined',
        message: `${session.profile.name} declined ${reqName}'s undo request.`,
        room: this._serializeRoom(room)
      });
    }
  }

  _applyUndo(room) {
    if (room.undoSnapshots.length === 0) return;
    const snap = room.undoSnapshots.pop();
    room.gameState = snap;
    room.undoPending = null;
    this._broadcastRoom(room, {
      type: 'undo_applied',
      room: this._serializeRoom(room)
    });
    this._scheduleTurnOrBot(room);
  }

  _executeRematch(room) {
    if (!room || room.status !== 'finished') return;
    if (room.rematchTimer) { clearTimeout(room.rematchTimer); room.rematchTimer = null; }
    room.rematchReady = new Set();
    room.rematchDeadline = null;

    // Swap/rotate colors/seats cleanly for rematch!
    if (room.players.length === 2) {
      const s0 = room.players[0].seat;
      room.players[0].seat = room.players[1].seat;
      room.players[1].seat = s0;
      room.players[0].team = R.getSeatInfo(room.players[0].seat).team;
      room.players[1].team = R.getSeatInfo(room.players[1].seat).team;
    } else {
      const seats = room.players.map((p) => p.seat);
      const rotated = [seats[seats.length - 1], ...seats.slice(0, -1)];
      room.players.forEach((p, idx) => {
        p.seat = rotated[idx];
        p.team = R.getSeatInfo(rotated[idx]).team;
      });
    }
    room.players.sort((a, b) => a.seat - b.seat);
    room.roundNumber += 1;
    this._beginMatch(room);
  }

  _handleRematch(session) {
    const room = this.rooms.get(session.roomCode);
    if (!room || room.status !== 'finished') return;
    if (session.isSpectator) return;

    const connectedHumans = room.players.filter((p) => !p.isBot && p.connected);
    if (connectedHumans.length <= 1) {
      this._executeRematch(room);
      return;
    }

    room.rematchReady = room.rematchReady || new Set();
    room.rematchReady.add(session.id);

    if (room.rematchReady.size >= connectedHumans.length) {
      this._executeRematch(room);
      return;
    }

    if (!room.rematchTimer) {
      room.rematchDeadline = Date.now() + 6000;
      room.rematchTimer = setTimeout(() => {
        room.rematchTimer = null;
        if (room.status === 'finished') this._executeRematch(room);
      }, 6000);
      if (typeof room.rematchTimer.unref === 'function') room.rematchTimer.unref();
    }

    this._broadcastRoom(room, {
      type: 'rematch_status',
      readyCount: room.rematchReady.size,
      totalCount: connectedHumans.length,
      readyIds: Array.from(room.rematchReady),
      deadline: room.rematchDeadline,
      room: this._serializeRoom(room)
    });
  }

  _handleChat(session, rawText) {
    const room = this.rooms.get(session.roomCode);
    if (!room) return;
    const text = String(rawText || '').trim().slice(0, 200);
    if (!text) return;
    const entry = {
      id: generateToken().slice(0, 8),
      senderId: session.id,
      senderName: session.profile.name,
      isSpectator: session.isSpectator,
      text,
      ts: Date.now()
    };
    room.chat.push(entry);
    if (room.chat.length > 50) room.chat.shift();
    this._broadcastRoom(room, { type: 'chat_message', entry });
  }

  _handleCallout(session, rawText) {
    const room = this.rooms.get(session.roomCode);
    if (!room) return;
    const text = C.QUICK_CALLOUTS.includes(rawText) ? rawText : null;
    if (!text) return;
    this._broadcastRoom(room, {
      type: 'callout',
      senderId: session.id,
      senderName: session.profile.name,
      text,
      ts: Date.now()
    });
  }

  _handleReaction(session, rawEmoji) {
    const room = this.rooms.get(session.roomCode);
    if (!room) return;
    const emoji = C.QUICK_REACTIONS.includes(rawEmoji) ? rawEmoji : null;
    if (!emoji) return;
    this._broadcastRoom(room, {
      type: 'reaction',
      senderId: session.id,
      senderName: session.profile.name,
      emoji,
      ts: Date.now()
    });
  }

  _transferHostIfNeeded(room, departingId) {
    if (room.hostId !== departingId) return;
    const nextHuman = room.players.find((p) => !p.isBot && p.id !== departingId && p.connected);
    if (nextHuman) {
      room.hostId = nextHuman.id;
    } else {
      const anyHuman = room.players.find((p) => !p.isBot && p.id !== departingId);
      if (anyHuman) room.hostId = anyHuman.id;
    }
  }

  _leaveRoom(session) {
    const code = session.roomCode;
    if (!code) return;
    const room = this.rooms.get(code);
    session.roomCode = null;
    session.isSpectator = false;
    if (!room) return;

    room.sockets.delete(session);
    room.spectators.delete(session.id);
    if (room.rematchReady) room.rematchReady.delete(session.id);
    if (room.undoPending && room.undoPending.requesterId === session.id) {
      room.undoPending = null;
    }

    let handedToBot = false;
    const pIdx = room.players.findIndex((p) => p.id === session.id);
    if (pIdx >= 0) {
      if (room.status === 'waiting') {
        room.players.splice(pIdx, 1);
        this._transferHostIfNeeded(room, session.id);
      } else if (room.status === 'playing') {
        // Voluntary leave during an active match: hand seat over to Club AI so remaining humans can finish cleanly!
        const leaving = room.players[pIdx];
        if (leaving.reconnectToken) this.reconnectMap.delete(leaving.reconnectToken);
        if (room.reconnectNotice && room.reconnectNotice.playerId === leaving.id) {
          room.reconnectNotice = null;
        }
        leaving.isBot = true;
        leaving.botDifficulty = 'club';
        leaving.connected = true;
        if (!leaving.name.endsWith(' (AI)')) leaving.name = `${leaving.name} (AI)`;
        if (room.gameState) {
          const gp = room.gameState.players.find((p) => p.seat === leaving.seat);
          if (gp) {
            gp.isBot = true;
            gp.botDifficulty = 'club';
            gp.name = leaving.name;
          }
        }
        handedToBot = true;
        this._transferHostIfNeeded(room, session.id);
      } else {
        // Finished: mark disconnected & transfer host
        room.players[pIdx].connected = false;
        this._transferHostIfNeeded(room, session.id);
      }
    }

    const connectedHumans = room.players.filter((p) => !p.isBot && p.connected);
    if (connectedHumans.length === 0 && room.spectators.size === 0) {
      this._clearRoomTimers(room);
      this.rooms.delete(code);
    } else {
      if (room.status === 'finished' && room.rematchReady && room.rematchTimer) {
        if (connectedHumans.length <= 1 || room.rematchReady.size >= connectedHumans.length) {
          if (room.rematchReady.size > 0) this._executeRematch(room);
          else {
            clearTimeout(room.rematchTimer);
            room.rematchTimer = null;
            room.rematchDeadline = null;
          }
        }
      }
      this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
      if (handedToBot && room.status === 'playing') {
        this._scheduleTurnOrBot(room);
      }
    }
    this._broadcastPublicRooms();
    this._saveRooms();
  }

  _onDisconnect(session) {
    if (this._shuttingDown) return;
    this._dequeueQuickMatch(session);
    this.sessions.delete(session.id);

    const code = session.roomCode;
    if (!code) {
      this._broadcastPresence();
      return;
    }
    const room = this.rooms.get(code);
    if (!room) {
      this._broadcastPresence();
      return;
    }

    room.sockets.delete(session);
    room.spectators.delete(session.id);
    if (room.rematchReady) room.rematchReady.delete(session.id);

    const player = room.players.find((p) => p.id === session.id);
    if (!player) {
      this._broadcastPresence();
      return;
    }

    if (room.status === 'waiting') {
      session.roomCode = code;
      this._leaveRoom(session);
      this._broadcastPresence();
      return;
    }

    // Active match: 25-second reconnect grace period!
    player.connected = false;
    this._transferHostIfNeeded(room, player.id);

    if (player.reconnectToken && room.status === 'playing') {
      const deadline = Date.now() + RECONNECT_GRACE_MS;
      room.reconnectNotice = {
        playerId: player.id,
        playerName: player.name,
        deadline
      };
      const timer = setTimeout(() => {
        this.reconnectMap.delete(player.reconnectToken);
        if (room.reconnectNotice && room.reconnectNotice.playerId === player.id) {
          room.reconnectNotice = null;
        }
        const stillGone = room.players.find((p) => p.id === player.id && !p.connected);
        if (stillGone && room.status === 'playing') {
          // Convert seat to AI bot so remaining players can smoothly finish
          stillGone.isBot = true;
          stillGone.botDifficulty = 'club';
          stillGone.connected = true;
          stillGone.name = `${stillGone.name} (AI)`;
          if (room.gameState) {
            const gp = room.gameState.players.find((p) => p.seat === stillGone.seat);
            if (gp) {
              gp.isBot = true;
              gp.botDifficulty = 'club';
              gp.name = stillGone.name;
            }
          }
          this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
          this._scheduleTurnOrBot(room);
        }
      }, RECONNECT_GRACE_MS);
      if (typeof timer.unref === 'function') timer.unref();
      this.reconnectMap.set(player.reconnectToken, { code, playerId: player.id, timer, deadline });
    }

    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
    this._broadcastPublicRooms();
    this._broadcastPresence();
  }

  _handleReconnect(session, token, codeHint) {
    const rec = this.reconnectMap.get(String(token || ''));
    if (!rec) {
      this._send(session, { type: 'reconnect_failed', message: 'Reconnect window expired.' });
      return;
    }
    const room = this.rooms.get(rec.code || String(codeHint || '').toUpperCase());
    if (!room) {
      this.reconnectMap.delete(token);
      this._send(session, { type: 'reconnect_failed', message: 'Room no longer exists.' });
      return;
    }
    const player = room.players.find((p) => p.id === rec.playerId);
    if (!player) {
      this.reconnectMap.delete(token);
      this._send(session, { type: 'reconnect_failed', message: 'Seat unavailable.' });
      return;
    }

    clearTimeout(rec.timer);
    this.reconnectMap.delete(token);

    // Rebind player identity to new session cleanly (remove temp session to keep onlineCount accurate)
    const tempId = session.id;
    const oldId = player.id;
    player.connected = true;
    this.sessions.delete(tempId);
    session.id = oldId;
    this.sessions.set(oldId, session);
    session.roomCode = room.code;
    session.isSpectator = false;
    session.profile.name = player.name;
    session.profile.avatar = player.avatar;
    session.profile.skin = player.skin;
    session.profileId = player.profileId;

    room.sockets.add(session);
    if (room.reconnectNotice && room.reconnectNotice.playerId === oldId) {
      room.reconnectNotice = null;
    }

    this._send(session, {
      type: 'room_joined',
      room: this._serializeRoom(room),
      selfPlayerId: oldId,
      reconnectToken: player.reconnectToken,
      isSpectator: false,
      reconnected: true
    });
    this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
  }

  _tick() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (room.undoPending && now > room.undoPending.expiresAt) {
        room.undoPending = null;
        this._broadcastRoom(room, { type: 'room_update', room: this._serializeRoom(room) });
      }
    }
  }

  shutdown() {
    this._shuttingDown = true;
    this._saveRooms();
    clearInterval(this._cleanupTimer);
    for (const room of this.rooms.values()) {
      this._clearRoomTimers(room);
    }
    for (const rec of this.reconnectMap.values()) {
      clearTimeout(rec.timer);
    }
    for (const e of this.queue) {
      clearTimeout(e.timer);
    }
  }
}

module.exports = { GameServer };

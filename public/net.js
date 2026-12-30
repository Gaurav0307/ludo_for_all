(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LudoNet = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  class LudoNet {
    constructor() {
      this.ws = null;
      this.connected = false;
      this.pingMs = null;
      this.listeners = new Map();
      this.sendQueue = [];
      this.reconnectTimer = null;
      this.pingTimer = null;
      this.reconnectToken = null;
      this.lastRoomCode = null;
      this._closing = false;
    }

    on(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event).add(fn);
      return () => this.listeners.get(event).delete(fn);
    }

    _emit(event, data) {
      const set = this.listeners.get(event);
      if (!set) return;
      for (const fn of set) fn(data);
    }

    getWSUrl() {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${location.host}/ws`;
    }

    connect() {
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this._emit('status', { connected: false, offline: true });
        return;
      }

      this._closing = false;
      let ws;
      try {
        ws = new WebSocket(this.getWSUrl());
      } catch {
        this._scheduleReconnect();
        return;
      }
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.connected = true;
        this._emit('status', { connected: true, offline: false });

        // Flush queued outbound messages
        while (this.sendQueue.length > 0 && ws.readyState === 1) {
          ws.send(JSON.stringify(this.sendQueue.shift()));
        }

        // Start RTT ping polling every 4s
        clearInterval(this.pingTimer);
        this.send({ type: 'ping', ts: Date.now() });
        this.pingTimer = setInterval(() => {
          if (this.connected) this.send({ type: 'ping', ts: Date.now() });
        }, 4000);

        // Attempt graceful reconnect if we dropped from an active room
        if (this.reconnectToken && this.lastRoomCode) {
          this.send({ type: 'reconnect', reconnectToken: this.reconnectToken, code: this.lastRoomCode });
        }
      });

      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === 'pong' && msg.ts) {
          this.pingMs = Math.max(1, Math.round(Date.now() - msg.ts));
          this._emit('ping', this.pingMs);
          return;
        }
        if (msg.type === 'room_joined') {
          if (msg.reconnectToken) this.reconnectToken = msg.reconnectToken;
          if (msg.room && msg.room.code) this.lastRoomCode = msg.room.code;
        }
        if (msg.type === 'reconnect_failed') {
          this.reconnectToken = null;
          this.lastRoomCode = null;
        }
        this._emit(msg.type, msg);
        this._emit('any', msg);
      });

      ws.addEventListener('close', () => {
        const wasConnected = this.connected;
        this.connected = false;
        clearInterval(this.pingTimer);
        this._emit('status', { connected: false, offline: navigator.onLine === false });
        if (wasConnected) this._emit('disconnected', {});
        if (!this._closing) this._scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        // close listener handles reconnect
      });
    }

    _scheduleReconnect() {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.connect(), 2200);
    }

    clearSessionRoom() {
      this.reconnectToken = null;
      this.lastRoomCode = null;
    }

    send(payload) {
      if (this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify(payload));
        return true;
      }
      if (payload.type !== 'aim_update' && payload.type !== 'ping') {
        this.sendQueue.push(payload);
        if (this.sendQueue.length > 10) this.sendQueue.shift();
      }
      this.connect();
      return false;
    }

    async fetchRooms() {
      const res = await fetch('/api/rooms', { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to load rooms');
      return res.json();
    }

    async fetchLeaderboard() {
      const res = await fetch('/api/leaderboard', { cache: 'no-store' });
      if (!res.ok) throw new Error('Failed to load leaderboard');
      return res.json();
    }
  }

  return LudoNet;
}));

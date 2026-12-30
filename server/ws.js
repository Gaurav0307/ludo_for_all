'use strict';

// Clean RFC 6455 WebSocket server with zero external dependencies.
// Supports fragmentation (continuation frames), ping/pong heartbeat,
// 7/16/64-bit payload lengths, graceful close, and max payload protection.

const crypto = require('node:crypto');
const EventEmitter = require('node:events');

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 256 * 1024; // 256 KB
const OPCODE_CONT = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BIN = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

function buildFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

class WSClient extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || socket.remoteAddress || 'unknown';
    this.readyState = 1; // OPEN
    this.isAlive = true;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragChunks = [];
    this.fragSize = 0;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', () => this._finalizeClose(1006, 'Socket error'));
    socket.on('close', () => this._finalizeClose(1000, 'Closed'));
    socket.on('end', () => this._finalizeClose(1000, 'Ended'));
  }

  _onData(chunk) {
    if (this.readyState !== 1) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_PAYLOAD_BYTES * 2) {
      this.close(1009, 'Buffer overflow');
      return;
    }

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        this.close(1002, 'RSV bits not supported');
        return;
      }

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          this.close(1009, 'Message too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }

      // Per RFC 6455, client-to-server frames MUST be masked
      if (!masked) {
        this.close(1002, 'Unmasked client frame');
        return;
      }

      const maskOffset = offset;
      offset += 4;
      const totalLen = offset + payloadLen;
      if (this.buffer.length < totalLen) return;

      const mask = this.buffer.subarray(maskOffset, maskOffset + 4);
      const raw = this.buffer.subarray(offset, totalLen);
      const payload = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = raw[i] ^ mask[i & 3];
      }

      this.buffer = this.buffer.subarray(totalLen);
      this._handleFrame(fin, opcode, payload);
      if (this.readyState !== 1) return;
    }
  }

  _handleFrame(fin, opcode, payload) {
    // Control frames (ping, pong, close) must not be fragmented
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) {
        this.close(1002, 'Invalid control frame');
        return;
      }
      if (opcode === OPCODE_PING) {
        this._writeRaw(buildFrame(OPCODE_PONG, payload));
        return;
      }
      if (opcode === OPCODE_PONG) {
        this.isAlive = true;
        this.emit('pong', payload);
        return;
      }
      if (opcode === OPCODE_CLOSE) {
        let code = 1000;
        let reason = '';
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        if (this.readyState === 1) {
          this.readyState = 2;
          const closePayload = Buffer.alloc(2);
          closePayload.writeUInt16BE(code >= 1000 ? code : 1000, 0);
          this._writeRaw(buildFrame(OPCODE_CLOSE, closePayload));
        }
        this._finalizeClose(code, reason);
        return;
      }
      this.close(1003, 'Unsupported control opcode');
      return;
    }

    // Data frames with fragmentation support
    if (opcode === OPCODE_CONT) {
      if (this.fragOpcode === null) {
        this.close(1002, 'Unexpected continuation frame');
        return;
      }
      this.fragChunks.push(payload);
      this.fragSize += payload.length;
      if (this.fragSize > MAX_PAYLOAD_BYTES) {
        this.close(1009, 'Fragmented message too large');
        return;
      }
      if (fin) {
        const complete = Buffer.concat(this.fragChunks);
        const origOpcode = this.fragOpcode;
        this.fragOpcode = null;
        this.fragChunks = [];
        this.fragSize = 0;
        this._deliverData(origOpcode, complete);
      }
      return;
    }

    if (opcode !== OPCODE_TEXT && opcode !== OPCODE_BIN) {
      this.close(1003, 'Unsupported data opcode');
      return;
    }

    if (this.fragOpcode !== null) {
      this.close(1002, 'Interrupted fragmented message');
      return;
    }

    if (!fin) {
      this.fragOpcode = opcode;
      this.fragChunks = [payload];
      this.fragSize = payload.length;
      return;
    }

    this._deliverData(opcode, payload);
  }

  _deliverData(opcode, payload) {
    this.isAlive = true;
    if (opcode === OPCODE_TEXT) {
      this.emit('message', payload.toString('utf8'), false);
    } else {
      this.emit('message', payload, true);
    }
  }

  _writeRaw(frame) {
    if (!this.socket || this.socket.destroyed || !this.socket.writable) return false;
    try {
      this.socket.write(frame);
      return true;
    } catch {
      return false;
    }
  }

  send(data) {
    if (this.readyState !== 1) return false;
    if (Buffer.isBuffer(data)) {
      return this._writeRaw(buildFrame(OPCODE_BIN, data));
    }
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    return this._writeRaw(buildFrame(OPCODE_TEXT, Buffer.from(text, 'utf8')));
  }

  sendJSON(obj) {
    return this.send(JSON.stringify(obj));
  }

  ping(data = Buffer.alloc(0)) {
    if (this.readyState !== 1) return false;
    return this._writeRaw(buildFrame(OPCODE_PING, data));
  }

  close(code = 1000, reason = '') {
    if (this.readyState === 3) return;
    if (this.readyState === 1) {
      this.readyState = 2;
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 120);
      const buf = Buffer.alloc(2 + reasonBuf.length);
      buf.writeUInt16BE(code, 0);
      reasonBuf.copy(buf, 2);
      this._writeRaw(buildFrame(OPCODE_CLOSE, buf));
    }
    this._finalizeClose(code, reason);
  }

  _finalizeClose(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    try {
      if (this.socket && !this.socket.destroyed) this.socket.end();
      if (this.socket && !this.socket.destroyed) this.socket.destroy();
    } catch {
      // ignore
    }
    this.emit('close', code, reason);
  }
}

class WSServer extends EventEmitter {
  constructor({ path = '/ws', heartbeatInterval = 25000 } = {}) {
    super();
    this.path = path;
    this.clients = new Set();
    this._heartbeatTimer = setInterval(() => this._heartbeat(), heartbeatInterval);
    if (typeof this._heartbeatTimer.unref === 'function') this._heartbeatTimer.unref();
  }

  handleUpgrade(req, socket, head) {
    const urlPath = (req.url || '').split('?')[0];
    if (this.path && urlPath !== this.path) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
    }

    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    const version = String(req.headers['sec-websocket-version'] || '');

    if (upgrade !== 'websocket' || !key || version !== '13') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC_GUID)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n'
    ];
    socket.write(headers.join('\r\n'));
    socket.setNoDelay(true);

    const client = new WSClient(socket, req);
    this.clients.add(client);
    client.on('close', () => {
      this.clients.delete(client);
    });

    this.emit('connection', client, req);

    if (head && head.length > 0) {
      client._onData(head);
    }
    return true;
  }

  _heartbeat() {
    for (const client of this.clients) {
      if (!client.isAlive) {
        client.close(1001, 'Heartbeat timeout');
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }

  close() {
    clearInterval(this._heartbeatTimer);
    for (const client of this.clients) {
      client.close(1001, 'Server shutting down');
    }
    this.clients.clear();
  }
}

module.exports = { WSServer, WSClient, buildFrame };

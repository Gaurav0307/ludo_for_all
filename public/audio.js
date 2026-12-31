(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LudoAudio = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  class LudoAudio {
    constructor() {
      this.ctx = null;
      this.muted = false;
      try {
        this.muted = localStorage.getItem('ludo_muted') === '1';
      } catch {
        this.muted = false;
      }
    }

    unlock() {
      if (this.muted) return;
      try {
        if (!this.ctx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return;
          this.ctx = new AudioCtx();
        }
        if (this.ctx.state === 'suspended') this.ctx.resume();
      } catch {
        // ignore
      }
    }

    setMuted(flag) {
      this.muted = Boolean(flag);
      try {
        localStorage.setItem('ludo_muted', this.muted ? '1' : '0');
      } catch {
        // ignore
      }
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    _ready() {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return false;
      return true;
    }

    _tone(freq, endFreq, duration, type = 'triangle', gainPeak = 0.14, delay = 0) {
      if (!this._ready()) return;
      const now = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    _noiseBurst(duration = 0.05, gainPeak = 0.12, filterFreq = 900) {
      if (!this._ready()) return;
      const sampleRate = this.ctx.sampleRate;
      const len = Math.max(1, Math.floor(sampleRate * duration));
      const buf = this.ctx.createBuffer(1, len, sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.8);
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = filterFreq;
      filter.Q.value = 1.6;
      const gain = this.ctx.createGain();
      gain.gain.value = gainPeak;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();
    }

    playClick() {
      this.unlock();
      this._tone(580, 420, 0.045, 'triangle', 0.07);
    }

    playDiceThrow(power = 0.7) {
      this.unlock();
      const v = Math.min(1, Math.max(0.25, power));
      this._noiseBurst(0.07, 0.11 * v, 1100);
      this._tone(210 + v * 90, 90, 0.09, 'sine', 0.08 * v);
    }

    playDieBounce(speed = 0.6, kind = 'floor') {
      if (!this._ready()) return;
      const v = Math.min(1, Math.max(0.15, speed));
      const isRim = kind === 'rim';
      const f1 = isRim ? (420 + Math.random() * 140) : (230 + Math.random() * 90);
      const f2 = isRim ? (980 + Math.random() * 220) : (520 + Math.random() * 140);
      // Layered woody clack: hollow body + resonant knock + subtle felt brush
      this._noiseBurst(isRim ? 0.028 : 0.042, 0.14 * v, isRim ? 1850 : 920);
      this._tone(f1, f1 * 0.48, 0.06, 'triangle', 0.13 * v);
      this._tone(f2, f2 * 0.62, 0.032, 'sine', 0.075 * v, 0.004);
    }

    playTokenHop(step = 0) {
      if (!this._ready()) return;
      const base = 290 + Math.min(step, 8) * 20 + (Math.random() - 0.5) * 18;
      this._tone(base, base * 0.58, 0.068, 'sine', 0.115);
      this._tone(base * 2.1, base * 1.4, 0.025, 'triangle', 0.04);
      this._noiseBurst(0.022, 0.05, 860);
    }

    playCapture() {
      if (!this._ready()) return;
      this._noiseBurst(0.11, 0.22, 620);
      this._tone(180, 62, 0.18, 'sawtooth', 0.12);
      this._tone(523, 784, 0.18, 'triangle', 0.13, 0.06);
      this._tone(784, 1046, 0.22, 'triangle', 0.11, 0.13);
    }

    playSafe() {
      if (!this._ready()) return;
      this._tone(660, 880, 0.12, 'sine', 0.09);
      this._tone(990, 1175, 0.18, 'sine', 0.08, 0.07);
    }

    playHome() {
      if (!this._ready()) return;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => {
        this._tone(n, n, 0.24, 'triangle', 0.12, i * 0.075);
      });
    }

    playFoul() {
      if (!this._ready()) return;
      this._tone(210, 130, 0.25, 'sawtooth', 0.11);
      this._tone(155, 95, 0.28, 'sawtooth', 0.1, 0.14);
    }

    playTurnBell() {
      if (!this._ready()) return;
      this._tone(880, 876, 0.26, 'sine', 0.08);
      this._tone(1320, 1316, 0.2, 'sine', 0.04, 0.02);
    }

    playAchievement() {
      if (!this._ready()) return;
      [587.33, 739.99, 880, 1174.66].forEach((n, i) => {
        this._tone(n, n, 0.26, 'triangle', 0.11, i * 0.085);
      });
    }

    playVictory() {
      if (!this._ready()) return;
      const fanfare = [
        [523.25, 0.00, 0.16],
        [659.25, 0.13, 0.16],
        [783.99, 0.26, 0.18],
        [1046.5, 0.42, 0.45],
        [783.99, 0.56, 0.16],
        [1046.5, 0.72, 0.65]
      ];
      for (const [f, d, dur] of fanfare) {
        this._tone(f, f, dur, 'triangle', 0.14, d);
      }
    }

    playSeriesWin() {
      if (!this._ready()) return;
      const fanfare = [
        [523.25, 0.00, 0.18],
        [659.25, 0.11, 0.18],
        [783.99, 0.22, 0.18],
        [1046.5, 0.34, 0.24],
        [987.77, 0.50, 0.15],
        [1046.5, 0.62, 0.20],
        [1318.5, 0.76, 0.70]
      ];
      for (const [f, d, dur] of fanfare) {
        this._tone(f, f, dur, 'triangle', 0.15, d);
        this._tone(f * 0.5, f * 0.5, dur, 'sine', 0.06, d);
      }
    }

    playHeartbeat() {
      if (!this._ready()) return;
      this._tone(78, 46, 0.12, 'sine', 0.14, 0.00);
      this._tone(68, 42, 0.14, 'sine', 0.11, 0.17);
    }

    playCallout() {
      if (!this._ready()) return;
      this._tone(620, 740, 0.08, 'sine', 0.08);
    }
  }

  return LudoAudio;
}));

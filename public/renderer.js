(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('../shared/constants'),
      require('../shared/physics'),
      require('../shared/rules'),
      require('./textures')
    );
  } else {
    root.LudoRenderer = factory(root.LudoConstants, root.LudoPhysics, root.LudoRules, root.LudoTextures);
  }
}(typeof self !== 'undefined' ? self : this, function (C, P, R, T) {
  'use strict';

  const PIP_LAYOUTS = {
    1: [[0, 0]],
    2: [[-0.5, -0.5], [0.5, 0.5]],
    3: [[-0.5, -0.5], [0, 0], [0.5, 0.5]],
    4: [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]],
    5: [[-0.5, -0.5], [0.5, -0.5], [0, 0], [-0.5, 0.5], [0.5, 0.5]],
    6: [[-0.5, -0.56], [0.5, -0.56], [-0.5, 0], [0.5, 0], [-0.5, 0.56], [0.5, 0.56]]
  };

  class LudoRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.themeId = 'heirloom';
      this.diceSkinId = 'ivory';
      this.colorBlind = false;
      this.showDanger = true;
      this.reducedMotion = false;
      this.turnProgress = null; // 0..1 remaining time ratio for live nameplate timer bar
      this.boardType = 'square'; // 'square' (2P-4P) | 'hex' (5P-6P)
      this.rotationSteps = 0; // target 0..3 (sq) or 0..5 (hex)
      this.visualRotAngle = 0; // smoothly animated current angle (rad)
      this.targetRotAngle = 0;
      this.cssSize = 520;
      this.dpr = 2;

      // Dynamic layout metrics in CSS px
      this.frame = 18;
      this.innerSize = 484;
      this.cell = 484 / 15;
      this.ox = 18;
      this.oy = 18;

      // Animations & VFX
      this.dieAnim = null;      // { sim, elapsed, speed, isReplay }
      this.tokenAnims = [];     // [{ seat, tokenIdx, pathCoords, elapsed, duration, isReplay, onLand }]
      this.captureAnims = [];   // [{ seat, fromCoord, toCoord, elapsed, duration }]
      this.particles = [];      // sparks & shatter dots
      this.ripples = [];        // safe / landing / capture ripples
      this.confetti = [];       // victory confetti
      this.callouts = [];       // floating "+25", "CAPTURE!", "HOME!"
      this.trails = [];         // subtle persistent play trails (reset each round)
      this.shakeMag = 0;

      // Aiming state (local & smoothly interpolated remote)
      this.localAim = { active: false, cancel: false, aimX: 0, aimY: -1, power: 0 };
      this.remoteAim = {
        active: false, seat: 0,
        aimX: 0, aimY: -1, power: 0,
        targetAimX: 0, targetAimY: -1, targetPower: 0,
        hoverToken: null
      };
      this.hoverToken = null;   // { seat, tokenIdx }

      this.resize();
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const size = Math.max(240, Math.floor(Math.min(rect.width || 360, rect.height || rect.width || 360)));
      this.dpr = Math.min(2.5, Math.max(1.5, window.devicePixelRatio || 1.5));
      this.cssSize = size;
      this.canvas.width = Math.round(size * this.dpr);
      this.canvas.height = Math.round(size * this.dpr);

      // Match getBoardTexture()'s slim outer margin so 4P player nameplates fit cleanly & board is larger on mobile
      const padY = Math.round(size * 0.046);
      this.boardSize = size - padY * 2;
      this.ox0 = Math.round((size - this.boardSize) / 2);
      this.oy0 = Math.round((size - this.boardSize) / 2);
      this.frame = Math.max(3, Math.round(this.boardSize * 0.008));
      this.innerSize = this.boardSize - this.frame * 2;
      this.cell = this.innerSize / C.BOARD_CELLS;
      this.ox = this.ox0 + this.frame;
      this.oy = this.oy0 + this.frame;
    }

    setTheme(themeId) {
      if (C.THEMES[themeId]) this.themeId = themeId;
    }

    setDiceSkin(diceSkinId) {
      if (C.DICE_SKINS[diceSkinId]) this.diceSkinId = diceSkinId;
    }

    setOptions({ colorBlind, showDanger, reducedMotion } = {}) {
      if (colorBlind !== undefined) this.colorBlind = Boolean(colorBlind);
      if (showDanger !== undefined) this.showDanger = Boolean(showDanger);
      if (reducedMotion !== undefined) this.reducedMotion = Boolean(reducedMotion);
    }

    setBoardType(boardType) {
      this.boardType = boardType === 'hex' ? 'hex' : 'square';
    }

    setRotationForSeat(seatId, instant = false) {
      if (this.boardType === 'hex') {
        this.rotationSteps = (6 - ((seatId | 0) % 6)) % 6;
        this.targetRotAngle = this.rotationSteps * (Math.PI / 3);
      } else {
        this.rotationSteps = C.getRotationStepsForSeat(seatId);
        this.targetRotAngle = this.rotationSteps * (Math.PI / 2);
      }
      if (instant || this.reducedMotion) {
        this.visualRotAngle = this.targetRotAngle;
      }
    }

    getHexRadius() {
      return this.cssSize * 0.486;
    }

    getTokenBaseRadius() {
      return this.boardType === 'hex' ? this.getHexRadius() * 0.044 : this.cell * 0.42;
    }

    getUnitScale() {
      return this.boardType === 'hex' ? this.getHexRadius() * 0.096 : this.cell;
    }

    clearTrails() {
      this.trails = [];
      this.confetti = [];
      this.particles = [];
      this.ripples = [];
      this.callouts = [];
      this.shakeMag = 0;
    }

    gridToCanvas(a, b) {
      if (this.boardType === 'hex') {
        const [rx, ry] = C.rotateNormPoint(a, b, this.visualRotAngle);
        const Rpx = this.getHexRadius();
        return [this.cssSize / 2 + rx * Rpx, this.cssSize / 2 + ry * Rpx];
      }
      const lx = this.ox + (b + 0.5) * this.cell - this.cssSize / 2;
      const ly = this.oy + (a + 0.5) * this.cell - this.cssSize / 2;
      const c = Math.cos(this.visualRotAngle);
      const s = Math.sin(this.visualRotAngle);
      return [this.cssSize / 2 + lx * c - ly * s, this.cssSize / 2 + lx * s + ly * c];
    }

    canvasToBoardCenterOffset(x, y) {
      const mid = this.cssSize / 2;
      return [x - mid, y - mid];
    }

    /**
     * Hit-test a canvas CSS coordinate against legal tokens for the active player.
     * Uses generous mobile-friendly touch radius so small phones feel crisp & effortless.
     */
    hitTestToken(state, legalMoves, cssX, cssY) {
      if (!state || !legalMoves || legalMoves.length === 0) return null;
      const active = R.getActivePlayer(state);
      if (!active) return null;

      let best = null;
      let bestDist = Infinity;
      const hitRadius = this.getUnitScale() * 0.85;
      const bt = state.boardType || this.boardType;

      for (const m of legalMoves) {
        const rel = active.tokens[m.tokenIdx];
        const [r, c] = R.getTokenGridCoords(active.seat, m.tokenIdx, rel, bt);
        const [tx, ty] = this.gridToCanvas(r, c);
        const d = Math.hypot(cssX - tx, cssY - ty);
        if (d < hitRadius && d < bestDist) {
          bestDist = d;
          best = m.tokenIdx;
        }
      }
      return best;
    }

    isPointInDieZone(cssX, cssY) {
      const mid = this.cssSize / 2;
      return Math.hypot(cssX - mid, cssY - mid) < this.cell * 1.45;
    }

    startDieRoll(sim, { speed = 1, isReplay = false, secondSim = null } = {}) {
      this.dieAnim = {
        sim,
        secondSim: secondSim || null,
        elapsed: 0,
        speed,
        isReplay,
        impactCursor: 0
      };
    }

    startTokenMove(action, { speed = 1, isReplay = false } = {}) {
      if (!action || !action.pathCoords || action.pathCoords.length < 2) return;
      const steps = action.pathCoords.length - 1;
      const duration = Math.max(0.24, Math.min(0.95, steps * C.PHYSICS.HOP_DURATION * 0.85));

      // Add subtle persistent play trail (only during live play, never bloat replay)
      if (!isReplay && action.pathCoords.length >= 2) {
        const seatMeta = R.getSeatInfo(action.seat);
        this.trails.push({
          coords: action.pathCoords.slice(),
          color: seatMeta.primary,
          alpha: 0.42
        });
        if (this.trails.length > 8) this.trails.shift();
      }

      this.tokenAnims.push({
        seat: action.seat,
        tokenIdx: action.tokenIdx,
        pathCoords: action.pathCoords,
        elapsed: 0,
        duration,
        speed,
        isReplay,
        action
      });

      // Spawn capture knockback scatter!
      if (action.captured && action.captured.length > 0) {
        for (const cap of action.captured) {
          const seatMeta = R.getSeatInfo(cap.seat);
          const fromCoord = action.pathCoords[action.pathCoords.length - 1];
          const toCoord = this.boardType === 'hex'
            ? seatMeta.hexBaseCoords[cap.tokenIdx % 4]
            : seatMeta.baseCoords[cap.tokenIdx % 4];
          this.captureAnims.push({
            seat: cap.seat,
            tokenIdx: cap.tokenIdx,
            fromCoord,
            toCoord,
            elapsed: 0,
            duration: C.PHYSICS.CAPTURE_DURATION + 0.14,
            speed,
            isReplay
          });
        }
      }
    }

    triggerShake() {
      // Board shake disabled
      this.shakeMag = 0;
    }

    spawnRipple(row, col, color, maxRadiusCells = 1.15) {
      const [x, y] = this.gridToCanvas(row, col);
      this.ripples.push({
        x, y, color,
        r: this.cell * 0.25,
        maxR: this.cell * maxRadiusCells,
        life: 0,
        duration: 0.55
      });
    }

    spawnParticles(row, col, color, count = 14) {
      const [x, y] = this.gridToCanvas(row, col);
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
        const spd = this.cell * (1.2 + Math.random() * 2.6);
        this.particles.push({
          x, y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - this.cell * 0.5,
          size: 2.5 + Math.random() * 3.5,
          color: i % 3 === 0 ? '#fff6c2' : color,
          life: 0,
          duration: 0.45 + Math.random() * 0.35
        });
      }
    }

    spawnCallout(row, col, text, color = '#fff6c2') {
      const [x, y] = this.gridToCanvas(row, col);
      this.callouts.push({
        x, y: y - this.cell * 0.45,
        text, color,
        life: 0,
        duration: 1.05
      });
    }

    spawnConfetti(count = 95) {
      const colors = ['#ef6358', '#f7c948', '#44b874', '#5298f0', '#fff7d6', '#d8aa54'];
      for (let i = 0; i < count; i++) {
        this.confetti.push({
          x: Math.random() * this.cssSize,
          y: -Math.random() * this.cssSize * 0.35,
          vx: (Math.random() - 0.5) * 90,
          vy: 75 + Math.random() * 145,
          size: 5 + Math.random() * 7,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 9,
          color: colors[i % colors.length],
          life: 0,
          duration: 2.8 + Math.random() * 2.0
        });
      }
    }

    updateRemoteAim(payload) {
      if (!payload) {
        this.remoteAim.active = false;
        this.remoteAim.hoverToken = null;
        return;
      }
      this.remoteAim.active = Boolean(payload.aiming);
      this.remoteAim.seat = payload.seat || 0;
      this.remoteAim.targetAimX = payload.aimX || 0;
      this.remoteAim.targetAimY = payload.aimY || -1;
      this.remoteAim.targetPower = payload.power || 0;
      this.remoteAim.hoverToken = typeof payload.hoverToken === 'number' ? payload.hoverToken : null;
    }

    step(dt, callbacks = {}) {
      const clampedDt = Math.min(0.05, Math.max(0, dt));

      // Smooth board rotation lerp (shortest arc!) for Pass & Play
      let rotDiff = this.targetRotAngle - this.visualRotAngle;
      while (rotDiff > Math.PI) rotDiff -= Math.PI * 2;
      while (rotDiff < -Math.PI) rotDiff += Math.PI * 2;
      if (this.reducedMotion || Math.abs(rotDiff) < 0.002) {
        this.visualRotAngle = this.targetRotAngle;
      } else {
        this.visualRotAngle += rotDiff * Math.min(1, clampedDt * 9.5);
      }

      // Smooth remote aim lerp (zero jitter on choppy mobile networks!)
      const lerpFactor = Math.min(1, clampedDt * 14);
      this.remoteAim.aimX += (this.remoteAim.targetAimX - this.remoteAim.aimX) * lerpFactor;
      this.remoteAim.aimY += (this.remoteAim.targetAimY - this.remoteAim.aimY) * lerpFactor;
      this.remoteAim.power += (this.remoteAim.targetPower - this.remoteAim.power) * lerpFactor;

      // Die roll animation
      if (this.dieAnim) {
        this.dieAnim.elapsed += clampedDt * this.dieAnim.speed;
        const sim = this.dieAnim.sim;
        while (
          this.dieAnim.impactCursor < sim.impacts.length &&
          sim.impacts[this.dieAnim.impactCursor].t <= this.dieAnim.elapsed
        ) {
          const imp = sim.impacts[this.dieAnim.impactCursor++];
          if (!this.dieAnim.isReplay && callbacks.onDieImpact) {
            callbacks.onDieImpact(imp.speed, imp.kind);
          }
          if (!this.dieAnim.isReplay) {
            this.triggerShake(imp.speed * 2.6, false);
          }
        }
        if (this.dieAnim.elapsed >= sim.duration) {
          const done = this.dieAnim;
          this.dieAnim = null;
          if (callbacks.onDieFinish) callbacks.onDieFinish(done.isReplay);
        }
      }

      // Token hop animations
      for (let i = this.tokenAnims.length - 1; i >= 0; i--) {
        const anim = this.tokenAnims[i];
        const prevStep = Math.floor((anim.elapsed / anim.duration) * (anim.pathCoords.length - 1));
        anim.elapsed += clampedDt * anim.speed;
        const nextStep = Math.floor((Math.min(anim.elapsed, anim.duration) / anim.duration) * (anim.pathCoords.length - 1));
        if (nextStep > prevStep && !anim.isReplay && callbacks.onTokenHop) {
          callbacks.onTokenHop(nextStep);
        }
        if (anim.elapsed >= anim.duration) {
          this.tokenAnims.splice(i, 1);
          const endCoord = anim.pathCoords[anim.pathCoords.length - 1];
          const seatMeta = R.getSeatInfo(anim.seat);
          if (anim.action.captured && anim.action.captured.length > 0) {
            this.spawnRipple(endCoord[0], endCoord[1], '#ff6b57', 1.45);
            this.spawnParticles(endCoord[0], endCoord[1], seatMeta.primary, 18);
            this.spawnCallout(endCoord[0], endCoord[1], anim.action.pointsDelta >= 25 ? `CAPTURE! +${anim.action.pointsDelta}` : 'CAPTURE!', '#ffd659');
            this.triggerShake(5.5, anim.isReplay);
          } else if (anim.action.finishesHome) {
            this.spawnRipple(endCoord[0], endCoord[1], '#f6df98', 1.6);
            this.spawnParticles(endCoord[0], endCoord[1], '#f7c948', 22);
            this.spawnCallout(endCoord[0], endCoord[1], 'HOME! 👑', '#fff29c');
            this.triggerShake(4.0, anim.isReplay);
          } else if (anim.action.isSafe && anim.action.to <= R.getBoardSpec(this.boardType).homeEntryRel && !anim.action.exitsBase) {
            this.spawnRipple(endCoord[0], endCoord[1], '#6de2a4', 1.1);
            this.spawnCallout(endCoord[0], endCoord[1], 'SAFE', '#aaf2cb');
          }
          if (callbacks.onTokenFinish) callbacks.onTokenFinish(anim.action, anim.isReplay);
        }
      }

      // Capture scatter animations
      for (let i = this.captureAnims.length - 1; i >= 0; i--) {
        const ca = this.captureAnims[i];
        ca.elapsed += clampedDt * ca.speed;
        if (ca.elapsed >= ca.duration) {
          this.captureAnims.splice(i, 1);
        }
      }

      // Ripples
      for (let i = this.ripples.length - 1; i >= 0; i--) {
        const rp = this.ripples[i];
        rp.life += clampedDt;
        if (rp.life >= rp.duration) this.ripples.splice(i, 1);
      }

      // Particles
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const pt = this.particles[i];
        pt.life += clampedDt;
        pt.x += pt.vx * clampedDt;
        pt.y += pt.vy * clampedDt;
        pt.vy += this.cell * 5.2 * clampedDt;
        if (pt.life >= pt.duration) this.particles.splice(i, 1);
      }

      // Callouts
      for (let i = this.callouts.length - 1; i >= 0; i--) {
        const co = this.callouts[i];
        co.life += clampedDt;
        co.y -= this.cell * 0.65 * clampedDt;
        if (co.life >= co.duration) this.callouts.splice(i, 1);
      }

      // Confetti
      for (let i = this.confetti.length - 1; i >= 0; i--) {
        const cf = this.confetti[i];
        cf.life += clampedDt;
        cf.x += cf.vx * clampedDt + Math.sin(cf.life * 6 + i) * 18 * clampedDt;
        cf.y += cf.vy * clampedDt;
        cf.rot += cf.vrot * clampedDt;
        if (cf.life >= cf.duration || cf.y > this.cssSize + 40) {
          this.confetti.splice(i, 1);
        }
      }

      // Decay camera shake smoothly
      this.shakeMag *= Math.pow(0.015, clampedDt);
      if (this.shakeMag < 0.15) this.shakeMag = 0;
    }

    render(state, {
      legalMoves = [],
      canRoll = false,
      isLocalTurn = false,
      timeSec = 0,
      replayState = null,
      selectedDieIndex = 0
    } = {}) {
      const ctx = this.ctx;
      const size = this.cssSize;
      const renderState = replayState || state;
      this._selectedDieIndex = selectedDieIndex;

      ctx.save();
      ctx.scale(this.dpr, this.dpr);
      ctx.clearRect(0, 0, size, size);

      // 1. Pre-rendered high-DPI board texture rotated to active/local player's perspective
      const bt = (renderState && renderState.boardType) || this.boardType || 'square';
      this.boardType = bt;
      const tex = bt === 'hex'
        ? T.getHexBoardTexture(this.themeId, size, this.dpr)
        : T.getBoardTexture(this.themeId, size, this.dpr);
      ctx.save();
      ctx.translate(size / 2, size / 2);
      ctx.rotate(this.visualRotAngle);
      ctx.drawImage(tex.canvas, -size / 2, -size / 2, size, size);
      ctx.restore();

      // 2. Player nameplates & active turn highlight + Finish-Rank Medals on BOTH 4P and 6P!
      if (renderState) {
        if (bt === 'hex') this._drawHexNameplates(ctx, renderState);
        else this._drawSquareNameplates(ctx, renderState);
        this._drawFinishRankMedals(ctx, renderState, bt);
      }
      if (renderState && renderState.phase !== 'finished') {
        const active = R.getActivePlayer(renderState);
        if (active) {
          const seatMeta = R.getSeatInfo(active.seat);
          const pulse = 0.5 + 0.5 * Math.sin(timeSec * 4.0);
          ctx.save();
          if (bt === 'hex') {
            const [ax, ay] = this.gridToCanvas(...C.hexWedgeToNorm(active.seat, 0.50, 0));
            const ang = ((C.HEX_BASE_ANGLE_DEG + active.seat * 60 + 30) * Math.PI) / 180 + this.visualRotAngle;
            ctx.translate(ax, ay);
            ctx.rotate(ang + Math.PI);
            ctx.globalAlpha = 0.65 + pulse * 0.35;
            ctx.beginPath();
            ctx.moveTo(7, 0);
            ctx.lineTo(-4.5, -5.5);
            ctx.lineTo(-2, 0);
            ctx.lineTo(-4.5, 5.5);
            ctx.closePath();
            ctx.fillStyle = seatMeta.primary;
            ctx.fill();
            ctx.strokeStyle = 'rgba(255,255,255,0.85)';
            ctx.lineWidth = 1.1;
            ctx.stroke();
          } else {
            const [yr, yc] = seatMeta.yardCenter;
            const [yx, yy] = this.gridToCanvas(yr, yc);
            const halfY = this.cell * 2.95;
            T.roundedRectPath(ctx, yx - halfY, yy - halfY, halfY * 2, halfY * 2, this.cell * 0.25);
            ctx.strokeStyle = `rgba(255, 245, 200, ${0.30 + pulse * 0.38})`;
            ctx.lineWidth = Math.max(2, this.cell * 0.085);
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      // 3. Persistent subtle play trails
      for (const tr of this.trails) {
        if (tr.coords.length < 2) continue;
        ctx.save();
        ctx.beginPath();
        tr.coords.forEach(([r, c], idx) => {
          const [x, y] = this.gridToCanvas(r, c);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = tr.color;
        ctx.globalAlpha = tr.alpha * 0.45;
        ctx.lineWidth = Math.max(3, this.cell * 0.14);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([this.cell * 0.18, this.cell * 0.18]);
        ctx.stroke();
        ctx.restore();
      }

      // 4. Safe/capture ripples beneath tokens
      for (const rp of this.ripples) {
        const u = rp.life / rp.duration;
        ctx.save();
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r + (rp.maxR - rp.r) * (1 - Math.pow(1 - u, 3)), 0, Math.PI * 2);
        ctx.strokeStyle = rp.color;
        ctx.globalAlpha = (1 - u) * 0.85;
        ctx.lineWidth = Math.max(2, this.cell * 0.1 * (1 - u));
        ctx.stroke();
        ctx.restore();
      }

      // 5. Move Preview Arc when hovering/focusing a legal token
      if (renderState && renderState.phase === 'waiting_move' && legalMoves.length > 0 && !replayState) {
        const previewIdx = (this.hoverToken && this.hoverToken.tokenIdx !== undefined)
          ? this.hoverToken.tokenIdx
          : (this.remoteAim.hoverToken !== null ? this.remoteAim.hoverToken : null);
        const move = legalMoves.find((m) => m.tokenIdx === previewIdx);
        if (move) {
          this._drawMovePreview(ctx, renderState, move, timeSec);
        }
      }

      // 6. All Tokens (grouped neatly when stacked on the same cell!)
      if (renderState) {
        this._drawTokens(ctx, renderState, legalMoves, timeSec, Boolean(replayState));
      }

      // 7. Capture knockback scattered tokens
      for (const ca of this.captureAnims) {
        const u = Math.min(1, ca.elapsed / ca.duration);
        const r = ca.fromCoord[0] + (ca.toCoord[0] - ca.fromCoord[0]) * u;
        const c = ca.fromCoord[1] + (ca.toCoord[1] - ca.fromCoord[1]) * u;
        const [x, y] = this.gridToCanvas(r, c);
        const lift = P.getTokenHopArc(u) * this.getUnitScale() * 1.4;
        const seatMeta = R.getSeatInfo(ca.seat);
        T.drawToken(ctx, x, y, this.getTokenBaseRadius() * 0.9, seatMeta, 'classic', {
          lift,
          scaleX: 1 - u * 0.12,
          scaleY: 1 - u * 0.12
        });
      }

      // 8. Center 3D Tactile Die
      this._drawDie(ctx, renderState, canRoll, isLocalTurn, timeSec);

      // 9. High-Contrast Drag-to-Throw Aim Guide (local player only)
      if (!replayState && this.localAim.active) {
        this._drawAimGuide(ctx, this.localAim.aimX, this.localAim.aimY, this.localAim.power, this.localAim.cancel, false);
      }

      // 10. Particles
      for (const pt of this.particles) {
        const u = pt.life / pt.duration;
        ctx.save();
        ctx.globalAlpha = 1 - u;
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size * (1 - u * 0.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 11. Floating Callouts
      for (const co of this.callouts) {
        const u = co.life / co.duration;
        const alpha = u < 0.7 ? 1 : (1 - (u - 0.7) / 0.3);
        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.font = `800 ${Math.round(this.cell * 0.44)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(18, 12, 8, 0.88)';
        ctx.strokeText(co.text, co.x, co.y);
        ctx.fillStyle = co.color;
        ctx.fillText(co.text, co.x, co.y);
        ctx.restore();
      }

      // 12. Victory Confetti
      for (const cf of this.confetti) {
        ctx.save();
        ctx.translate(cf.x, cf.y);
        ctx.rotate(cf.rot);
        ctx.fillStyle = cf.color;
        ctx.fillRect(-cf.size / 2, -cf.size * 0.28, cf.size, cf.size * 0.56);
        ctx.restore();
      }

      ctx.restore();
    }

    _drawSquareNameplates(ctx, state) {
      const active = R.getActivePlayer(state);
      const tabW = this.cell * 5.75;
      const tabH = Math.max(15, Math.round(this.cssSize * 0.039));

      for (const p of state.players) {
        const seatMeta = R.getSeatInfo(p.seat);
        const [yr, yc] = C.rotateGridCoord(seatMeta.yardCenter[0], seatMeta.yardCenter[1], this.rotationSteps);
        const isBottom = yr > 7;
        const cx = this.ox + (yc + 0.5) * this.cell;
        const tabY = isBottom
          ? Math.min(this.cssSize - tabH - 1, this.oy0 + this.boardSize + 2)
          : Math.max(1, this.oy0 - tabH - 2);
        const isActive = active && active.seat === p.seat && state.phase !== 'finished';

        ctx.save();
        T.roundedRectPath(ctx, cx - tabW / 2, tabY, tabW, tabH, tabH * 0.34);
        ctx.fillStyle = seatMeta.primary;
        ctx.fill();
        ctx.strokeStyle = isActive ? '#ffe88a' : '#221c18';
        ctx.lineWidth = isActive ? 2.2 : 1.4;
        ctx.stroke();

        const fontPx = Math.max(9, Math.round(tabH * 0.52));
        ctx.font = `${isActive ? '800' : '700'} ${fontPx}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = p.name.length > 15 ? p.name.slice(0, 14) + '…' : p.name;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, cx, tabY + tabH / 2 + 0.5);

        // Live Turn-Timer progress bar right along active nameplate bottom edge
        if (isActive && this.turnProgress !== null && this.turnProgress >= 0) {
          const barW = Math.max(0, (tabW - 6) * this.turnProgress);
          ctx.fillStyle = this.turnProgress < 0.28 ? '#ff6b57' : '#ffe88a';
          ctx.fillRect(cx - tabW / 2 + 3, tabY + tabH - 3, barW, 2.5);
        }
        ctx.restore();
      }
    }

    _drawFinishRankMedals(ctx, state, bt) {
      const rankLabels = { 1: '🥇 1st', 2: '🥈 2nd', 3: '🥉 3rd', 4: '4th', 5: '5th', 6: '6th' };
      for (const p of state.players) {
        if (!p.finishRank) continue;
        const seatMeta = R.getSeatInfo(p.seat);
        const [rx, ry] = bt === 'hex'
          ? this.gridToCanvas(seatMeta.hexYardCenter[0], seatMeta.hexYardCenter[1])
          : this.gridToCanvas(seatMeta.yardCenter[0], seatMeta.yardCenter[1]);
        const txt = rankLabels[p.finishRank] || `${p.finishRank}th`;
        const pw = Math.max(52, Math.round(this.cell * 1.85));
        const ph = Math.max(21, Math.round(this.cell * 0.72));
        ctx.save();
        T.roundedRectPath(ctx, rx - pw / 2, ry - ph / 2, pw, ph, ph / 2);
        ctx.fillStyle = 'rgba(18, 14, 10, 0.90)';
        ctx.fill();
        ctx.strokeStyle = p.finishRank === 1 ? '#ffd85c' : (p.finishRank === 2 ? '#d6dce6' : '#d28b52');
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#fff9e6';
        ctx.font = `800 ${Math.max(10, Math.round(ph * 0.46))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, rx, ry + 0.5);
        ctx.restore();
      }
    }

    _drawHexNameplates(ctx, state) {
      const active = R.getActivePlayer(state);
      const Rpx = this.getHexRadius();
      const rotRad = this.visualRotAngle;
      const rOut = C.HEX_ARM_OUTER_R;
      const halfArmW = C.HEX_LATERAL_STEP * 1.5;

      for (const p of state.players) {
        const i = p.seat;
        const p0 = C.hexArmToNorm(i, rOut, halfArmW);
        const p1 = C.hexArmToNorm((i + 1) % 6, rOut, -halfArmW);
        const mx = (p0[0] + p1[0]) / 2;
        const my = (p0[1] + p1[1]) / 2;
        const [tx, ty] = this.gridToCanvas(mx, my);
        let tabAng = ((C.HEX_BASE_ANGLE_DEG + i * 60 + 30) * Math.PI) / 180 + rotRad - Math.PI / 2;
        const outX = Math.cos(tabAng + Math.PI / 2);
        const outY = Math.sin(tabAng + Math.PI / 2);
        const labelX = tx + outX * (Rpx * 0.044);
        const labelY = ty + outY * (Rpx * 0.044);

        const normAng = ((tabAng % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        if (normAng > Math.PI * 0.55 && normAng < Math.PI * 1.45) {
          tabAng += Math.PI;
        }

        const isActive = active && active.seat === p.seat && state.phase !== 'finished';
        ctx.save();
        ctx.translate(labelX, labelY);
        ctx.rotate(tabAng);
        const fontPx = Math.max(9, Math.round(Rpx * 0.050));
        ctx.font = `${isActive ? '800' : '700'} ${fontPx}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = p.name.length > 11 ? p.name.slice(0, 10) + '…' : p.name;
        if (isActive) {
          const pillW = Math.max(ctx.measureText(label).width + 14, Rpx * 0.42);
          const pillH = Math.max(fontPx + 6, Rpx * 0.072);
          T.roundedRectPath(ctx, -pillW / 2, -pillH / 2, pillW, pillH, pillH * 0.42);
          ctx.fillStyle = 'rgba(18, 12, 8, 0.32)';
          ctx.fill();
          ctx.strokeStyle = '#ffe88a';
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        ctx.fillStyle = isActive ? '#fffde0' : '#ffffff';
        ctx.fillText(label, 0, 0);
        if (isActive && this.turnProgress !== null && this.turnProgress >= 0) {
          const bw = Rpx * 0.38 * this.turnProgress;
          ctx.fillStyle = this.turnProgress < 0.28 ? '#ff6b57' : '#ffe88a';
          ctx.fillRect(-Rpx * 0.19, Rpx * 0.03, bw, 2.5);
        }
        ctx.restore();
      }
    }

    _drawTokens(ctx, state, legalMoves, timeSec, isReplay) {
      const pulse = 0.5 + 0.5 * Math.sin(timeSec * 6.0);
      const active = R.getActivePlayer(state);
      const legalSet = new Set(isReplay ? [] : legalMoves.map((m) => m.tokenIdx));
      const bt = state.boardType || this.boardType || 'square';
      const spec = R.getBoardSpec(bt);
      const unit = this.getUnitScale();
      const baseRadius = this.getTokenBaseRadius();

      // Collect non-animating tokens and group by cell for clean stacking
      const groups = new Map();
      const animMap = new Map();
      for (const a of this.tokenAnims) {
        animMap.set(`${a.seat}_${a.tokenIdx}`, a);
      }

      for (const p of state.players) {
        for (let ti = 0; ti < p.tokens.length; ti++) {
          const key = `${p.seat}_${ti}`;
          if (animMap.has(key)) continue;
          const rel = p.tokens[ti];
          const [r, c] = R.getTokenGridCoords(p.seat, ti, rel, bt);
          const groupKey = rel >= 0 && rel < spec.finishPos
            ? (bt === 'hex' ? `${Math.round(r * 25)}_${Math.round(c * 25)}` : `${Math.round(r)}_${Math.round(c)}`)
            : `solo_${key}`;
          if (!groups.has(groupKey)) groups.set(groupKey, []);
          groups.get(groupKey).push({ player: p, tokenIdx: ti, rel, r, c });
        }
      }

      // Draw static/grouped tokens
      for (const list of groups.values()) {
        const count = list.length;
        const microOffsets = count === 1
          ? [[0, 0]]
          : count === 2
            ? [[-0.19, 0], [0.19, 0]]
            : count === 3
              ? [[-0.2, 0.14], [0.2, 0.14], [0, -0.18]]
              : [[-0.19, -0.19], [0.19, -0.19], [-0.19, 0.19], [0.19, 0.19]];
        const rad = count === 1 ? baseRadius : baseRadius * (count === 2 ? 0.80 : 0.72);

        list.forEach((item, idx) => {
          const [x, y] = this.gridToCanvas(item.r, item.c);
          const off = microOffsets[idx % microOffsets.length];
          const seatMeta = R.getSeatInfo(item.player.seat);
          const isLegal = Boolean(active && item.player.seat === active.seat && legalSet.has(item.tokenIdx));
          const isHover = Boolean(
            (this.hoverToken && this.hoverToken.tokenIdx === item.tokenIdx && isLegal) ||
            (this.remoteAim.hoverToken === item.tokenIdx && isLegal)
          );
          const bob = (isLegal && !this.reducedMotion) ? Math.abs(Math.sin(timeSec * 5.2 + item.tokenIdx)) * (unit * 0.08) : 0;
          const isThreatened = this.showDanger && item.rel >= 0 && item.rel <= spec.homeEntryRel && R.countIncomingThreats(state, item.player.seat, item.rel) > 0;

          if (isThreatened) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(x + off[0] * unit, y + off[1] * unit, rad * (1.22 + pulse * 0.14), 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(255, 76, 62, ${0.42 + pulse * 0.36})`;
            ctx.lineWidth = Math.max(1.8, rad * 0.14);
            ctx.stroke();
            ctx.restore();
          }

          T.drawToken(ctx, x + off[0] * unit, y + off[1] * unit, rad, seatMeta, item.player.skin, {
            legal: isLegal,
            hovered: isHover,
            pulse,
            lift: bob,
            colorBlind: this.colorBlind,
            stackCount: (count >= 3 && idx === count - 1) ? count : 0
          });
        });
      }

      // Draw actively hopping tokens on top!
      for (const anim of this.tokenAnims) {
        const u = Math.min(1, anim.elapsed / anim.duration);
        const totalSegs = anim.pathCoords.length - 1;
        const scaled = u * totalSegs;
        const segIdx = Math.min(totalSegs - 1, Math.floor(scaled));
        const segU = scaled - segIdx;
        const p0 = anim.pathCoords[segIdx];
        const p1 = anim.pathCoords[segIdx + 1];
        const r = p0[0] + (p1[0] - p0[0]) * segU;
        const c = p0[1] + (p1[1] - p0[1]) * segU;
        const [x, y] = this.gridToCanvas(r, c);
        const lift = P.getTokenHopArc(segU) * unit * 0.56;
        const sq = P.getLandingSquash(segU);
        const player = state.players.find((pl) => pl.seat === anim.seat);
        const seatMeta = R.getSeatInfo(anim.seat);
        T.drawToken(ctx, x, y, baseRadius * 1.04, seatMeta, player ? player.skin : 'classic', {
          lift,
          scaleX: sq.sx,
          scaleY: sq.sy,
          colorBlind: this.colorBlind
        });
      }
    }

    _drawMovePreview(ctx, state, move, timeSec) {
      const active = R.getActivePlayer(state);
      if (!active) return;
      const bt = state.boardType || this.boardType || 'square';
      const coords = R.getMovePathCoords(active.seat, move.tokenIdx, move.from, move.to, bt);
      if (coords.length < 2) return;

      const pts = coords.map(([r, c]) => this.gridToCanvas(r, c));
      ctx.save();

      // Dark under-stroke for high contrast on both ivory & emerald themes
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.strokeStyle = 'rgba(12, 8, 4, 0.72)';
      ctx.lineWidth = Math.max(5, this.cell * 0.22);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Bright dashed stepping-stone arc
      ctx.strokeStyle = move.captures.length > 0 ? '#ff7b54' : (move.finishesHome ? '#ffe36e' : '#ffffff');
      ctx.lineWidth = Math.max(2.5, this.cell * 0.11);
      ctx.setLineDash([this.cell * 0.22, this.cell * 0.18]);
      ctx.lineDashOffset = -timeSec * this.cell * 1.8;
      ctx.stroke();
      ctx.setLineDash([]);

      // Destination target reticle
      const [dx, dy] = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(dx, dy, this.cell * 0.44, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(12,8,4,0.75)';
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.strokeStyle = move.captures.length > 0 ? '#ff5940' : (move.finishesHome ? '#ffd43b' : '#5ef29e');
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Label badge on destination
      const badgeText = move.captures.length > 0 ? 'CAPTURE!' : (move.finishesHome ? 'HOME!' : (move.isSafe ? 'SAFE' : `+${move.dieValue}`));
      ctx.font = `800 ${Math.round(this.cell * 0.28)}px system-ui, sans-serif`;
      const tw = ctx.measureText(badgeText).width + 10;
      const by = dy - this.cell * 0.68;
      T.roundedRectPath(ctx, dx - tw / 2, by - 9, tw, 18, 9);
      ctx.fillStyle = 'rgba(16,12,8,0.88)';
      ctx.fill();
      ctx.strokeStyle = move.captures.length > 0 ? '#ff6b54' : '#f6df98';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = '#fff9e6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeText, dx, by + 0.5);

      ctx.restore();
    }

    _drawDie(ctx, state, canRoll, isLocalTurn, timeSec) {
      const pending = state && Array.isArray(state.pendingDice) && state.pendingDice.length > 0
        ? state.pendingDice
        : (state && state.lastDice && state.lastDice.length === 2 ? state.lastDice : null);
      const isDouble = Boolean(state && state.doubleDice && (
        (this.dieAnim && this.dieAnim.secondSim) ||
        (!this.dieAnim && pending && pending.length >= 2)
      ));

      if (isDouble) {
        const off = this.cell * 0.43;
        const size = this.cell * 0.72;
        const selIdx = this._selectedDieIndex === 1 ? 1 : 0;
        const showSel = !this.dieAnim && isLocalTurn && state.phase === 'waiting_move';
        const d0 = this.dieAnim ? this.dieAnim.sim.targetFace : pending[0];
        const d1 = this.dieAnim ? this.dieAnim.secondSim.targetFace : pending[1];
        this._drawSingleDie(ctx, d0, -off, 0, size, canRoll, isLocalTurn, timeSec, true, showSel && selIdx === 0, this.dieAnim ? this.dieAnim.sim : null);
        this._drawSingleDie(ctx, d1, off, 0, size, canRoll, isLocalTurn, timeSec, false, showSel && selIdx === 1, this.dieAnim ? this.dieAnim.secondSim : null);
        return;
      }

      const face = (state && (state.currentDie || state.lastDie)) || 6;
      this._drawSingleDie(ctx, face, 0, 0, this.cell * 1.18, canRoll, isLocalTurn, timeSec, true, false, this.dieAnim ? this.dieAnim.sim : null);
    }

    _drawSingleDie(ctx, faceInput, ox, oy, baseSize, canRoll, isLocalTurn, timeSec, animateActive, isSelectedDie = false, simOverride = null) {
      const midX = this.cssSize / 2 + ox;
      const midY = this.cssSize / 2 + oy;
      const dSkin = C.DICE_SKINS[this.diceSkinId] || C.DICE_SKINS.ivory;
      let dx = 0;
      let dy = 0;
      let z = 0;
      let rz = 0;
      let scaleX = 1;
      let scaleY = 1;
      let face = faceInput || 6;

      if (simOverride && this.dieAnim) {
        const frames = simOverride.frames;
        const prog = Math.min(1, this.dieAnim.elapsed / simOverride.duration);
        const idx = Math.min(frames.length - 1, Math.floor(prog * (frames.length - 1)));
        const fr = frames[idx];
        const trayRadius = this.dieAnim.secondSim ? this.cell * 0.92 : this.cell * 1.5;
        dx = fr.x * trayRadius;
        dy = fr.y * trayRadius;
        z = fr.z * this.cell * 1.1;
        rz = fr.rz;
        face = fr.face;
        scaleX = fr.scale * (1 + fr.squish);
        scaleY = fr.scale * (1 - fr.squish * 0.7);

        // True 3D perspective-projected cube tumble while in the air!
        if (!this.reducedMotion && prog < 0.84) {
          this._draw3DTumblingDie(ctx, midX + dx, midY + dy, z, baseSize * fr.scale, fr.rx, fr.ry, fr.rz, simOverride.targetFace, dSkin);
          return;
        }
      }

      const cx = midX + dx;
      const cy = midY + dy;

      // Subtle glowing halo when it's player's turn to roll!
      if (animateActive && canRoll && isLocalTurn && !this.dieAnim) {
        const pulse = this.reducedMotion ? 0.5 : (0.5 + 0.5 * Math.sin(timeSec * 5.0));
        ctx.save();
        ctx.beginPath();
        ctx.arc(midX, midY, baseSize * (0.76 + pulse * 0.14), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 224, 102, ${0.42 + pulse * 0.45})`;
        ctx.lineWidth = Math.max(2.5, this.cell * 0.1);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();

      // Grounded multi-layer contact shadow
      const shOffX = 4 + z * 0.34;
      const shOffY = 8 + z * 0.56;
      ctx.save();
      ctx.translate(cx + shOffX, cy + shOffY);
      ctx.rotate(rz);
      T.roundedRectPath(ctx, -baseSize * 0.54, -baseSize * 0.54, baseSize * 1.08, baseSize * 1.08, baseSize * 0.24);
      ctx.fillStyle = `rgba(6, 3, 1, ${Math.max(0.14, 0.32 - z * 0.005)})`;
      ctx.fill();
      ctx.restore();

      ctx.translate(cx, cy - z);
      ctx.rotate(rz);
      const tiltX = (animateActive && this.dieAnim) ? Math.cos(this.dieAnim.elapsed * 11) * 0.12 : 0;
      ctx.scale(scaleX * (1 - Math.abs(tiltX) * 0.35), scaleY);

      const hs = baseSize / 2;
      const skirtDepth = Math.max(3, baseSize * 0.11);

      T.roundedRectPath(ctx, -hs, -hs + skirtDepth, baseSize, baseSize, baseSize * 0.22);
      ctx.fillStyle = dSkin.skirt;
      ctx.fill();

      const dg = ctx.createRadialGradient(-hs * 0.38, -hs * 0.42, baseSize * 0.06, 0, 0, baseSize * 0.95);
      dg.addColorStop(0, dSkin.topA);
      dg.addColorStop(1, dSkin.topB);
      T.roundedRectPath(ctx, -hs, -hs, baseSize, baseSize, baseSize * 0.22);
      ctx.fillStyle = dg;
      ctx.fill();

      ctx.strokeStyle = (isSelectedDie || (animateActive && canRoll && isLocalTurn && !this.dieAnim)) ? '#f4c94e' : dSkin.rim;
      ctx.lineWidth = Math.max(isSelectedDie ? 2.2 : 1.6, baseSize * (isSelectedDie ? 0.068 : 0.048));
      ctx.stroke();

      T.roundedRectPath(ctx, -hs + 2.5, -hs + 2.5, baseSize - 5, baseSize - 5, baseSize * 0.18);
      ctx.strokeStyle = 'rgba(255,255,255,0.48)';
      ctx.lineWidth = Math.max(1, baseSize * 0.028);
      ctx.stroke();

      const pips = PIP_LAYOUTS[face] || PIP_LAYOUTS[6];
      const pipR = baseSize * 0.106;
      const isAccent = face === 1 || face === 6;
      for (const [px, py] of pips) {
        const x = px * baseSize * 0.48;
        const y = py * baseSize * 0.48;
        ctx.beginPath();
        ctx.arc(x, y, pipR, 0, Math.PI * 2);
        ctx.fillStyle = isAccent ? dSkin.pipAccent : dSkin.pipDark;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x - pipR * 0.24, y - pipR * 0.24, pipR * 0.22, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        ctx.fill();
      }
      ctx.restore();
    }

    _draw3DTumblingDie(ctx, cx, cy, z, size, rx, ry, rz, targetFace, dSkin) {
      const hs = size * 0.5;
      const cxr = Math.cos(rx), sxr = Math.sin(rx);
      const cyr = Math.cos(ry), syr = Math.sin(ry);
      const czr = Math.cos(rz), szr = Math.sin(rz);

      const rot = (x, y, zp) => {
        // Rotate X
        const y1 = y * cxr - zp * sxr;
        const z1 = y * sxr + zp * cxr;
        // Rotate Y
        const x2 = x * cyr + z1 * syr;
        const z2 = -x * syr + z1 * cyr;
        // Rotate Z
        return [x2 * czr - y1 * szr, x2 * szr + y1 * czr, z2];
      };

      const project = (p) => {
        const fov = 3.4;
        const s = fov / (fov - p[2] * 0.65);
        return [cx + p[0] * hs * s, (cy - z) + p[1] * hs * s, p[2]];
      };

      // Assign standard opposite die faces summing to 7, with targetFace on +Z
      const top = targetFace || 6;
      const bot = 7 - top;
      const sidePool = [1, 2, 3, 4, 5, 6].filter((v) => v !== top && v !== bot);
      const faceDefs = [
        { val: top, n: [0, 0, 1],  v: [[-1,-1, 1], [ 1,-1, 1], [ 1, 1, 1], [-1, 1, 1]] },
        { val: bot, n: [0, 0,-1],  v: [[ 1,-1,-1], [-1,-1,-1], [-1, 1,-1], [ 1, 1,-1]] },
        { val: sidePool[0], n: [ 1, 0, 0], v: [[ 1,-1, 1], [ 1,-1,-1], [ 1, 1,-1], [ 1, 1, 1]] },
        { val: sidePool[3], n: [-1, 0, 0], v: [[-1,-1,-1], [-1,-1, 1], [-1, 1, 1], [-1, 1,-1]] },
        { val: sidePool[1], n: [ 0,-1, 0], v: [[-1,-1,-1], [ 1,-1,-1], [ 1,-1, 1], [-1,-1, 1]] },
        { val: sidePool[2], n: [ 0, 1, 0], v: [[-1, 1, 1], [ 1, 1, 1], [ 1, 1,-1], [-1, 1,-1]] }
      ];

      // Contact shadow beneath tumbling cube
      ctx.save();
      const shOffX = 4 + z * 0.36;
      const shOffY = 8 + z * 0.58;
      ctx.translate(cx + shOffX, cy + shOffY);
      ctx.rotate(rz);
      ctx.fillStyle = `rgba(6, 3, 1, ${Math.max(0.12, 0.30 - z * 0.004)})`;
      ctx.beginPath();
      ctx.ellipse(0, 0, hs * 1.12, hs * 0.96, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      const visible = [];
      for (const f of faceDefs) {
        const rn = rot(f.n[0], f.n[1], f.n[2]);
        if (rn[2] <= 0.02) continue;
        const pts3 = f.v.map((p) => rot(p[0], p[1], p[2]));
        const avgZ = (pts3[0][2] + pts3[1][2] + pts3[2][2] + pts3[3][2]) / 4;
        const light = Math.max(0.32, Math.min(1.08, 0.58 + rn[2] * 0.44 - rn[0] * 0.16 - rn[1] * 0.22));
        visible.push({ val: f.val, pts: pts3.map(project), avgZ, light });
      }
      visible.sort((a, b) => a.avgZ - b.avgZ);

      for (const f of visible) {
        const [p0, p1, p2, p3] = f.pts;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(p0[0], p0[1]);
        ctx.lineTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        ctx.lineTo(p3[0], p3[1]);
        ctx.closePath();

        // Fill base skin gradient modulated by 3D face lighting
        ctx.fillStyle = f.light > 0.78 ? dSkin.topA : dSkin.topB;
        ctx.fill();
        if (f.light < 0.95) {
          ctx.fillStyle = `rgba(12, 8, 4, ${((1 - f.light) * 0.45).toFixed(3)})`;
          ctx.fill();
        } else {
          ctx.fillStyle = `rgba(255, 255, 245, ${((f.light - 0.92) * 0.85).toFixed(3)})`;
          ctx.fill();
        }
        ctx.strokeStyle = dSkin.rim;
        ctx.lineWidth = Math.max(1.2, size * 0.036);
        ctx.lineJoin = 'round';
        ctx.stroke();

        // Affine transform local [-1, 1] face coordinates onto projected quad to draw perspective-locked pips
        const mx = (p0[0] + p1[0] + p2[0] + p3[0]) / 4;
        const my = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
        const ux = ((p1[0] + p2[0]) - (p0[0] + p3[0])) / 4;
        const uy = ((p1[1] + p2[1]) - (p0[1] + p3[1])) / 4;
        const vx = ((p3[0] + p2[0]) - (p0[0] + p1[0])) / 4;
        const vy = ((p3[1] + p2[1]) - (p0[1] + p1[1])) / 4;

        ctx.transform(ux, uy, vx, vy, mx, my);
        const pips = PIP_LAYOUTS[f.val] || PIP_LAYOUTS[6];
        const isAccent = f.val === 1 || f.val === 6;
        ctx.fillStyle = isAccent ? dSkin.pipAccent : dSkin.pipDark;
        for (const [px, py] of pips) {
          ctx.beginPath();
          ctx.arc(px * 0.92, py * 0.92, 0.21, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    _drawAimGuide(ctx, aimX, aimY, power, isCancel, isRemote) {
      const mid = this.cssSize / 2;
      const traj = P.computeAimTrajectory({
        aimX, aimY, power,
        halfSize: 0.42,
        bounces: 1
      });
      const scale = this.innerSize;

      ctx.save();

      // Dead-zone "Release to cancel" dashed ring when pulling inside cancel threshold
      const cancelR = this.cell * 1.4;
      if (isCancel && !isRemote) {
        ctx.beginPath();
        ctx.arc(mid, mid, cancelR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(220, 60, 50, 0.18)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 130, 118, 0.9)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 5]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '700 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#fff5f2';
        ctx.fillText('Release to cancel', mid, mid + cancelR + 14);
        ctx.restore();
        return;
      }

      // Power arc gauge around center pedestal
      const arcR = this.cell * 1.05;
      const baseAngle = Math.atan2(aimY, aimX);
      const span = Math.PI * 0.9 * power;
      ctx.beginPath();
      ctx.arc(mid, mid, arcR, baseAngle - span / 2, baseAngle + span / 2);
      ctx.strokeStyle = 'rgba(10, 6, 4, 0.65)';
      ctx.lineWidth = 9;
      ctx.lineCap = 'round';
      ctx.stroke();

      const powerColor = power > 0.78 ? '#ff6b4a' : (power > 0.45 ? '#ffd43b' : '#58e296');
      ctx.strokeStyle = isRemote ? 'rgba(120, 210, 255, 0.85)' : powerColor;
      ctx.lineWidth = 5;
      ctx.stroke();

      // Sightlines with dark under-stroke behind bright dashed line
      for (const seg of traj.segments) {
        const x1 = mid + seg.x1 * scale;
        const y1 = mid + seg.y1 * scale;
        const x2 = mid + seg.x2 * scale;
        const y2 = mid + seg.y2 * scale;

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = 'rgba(12, 8, 4, 0.72)';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.strokeStyle = seg.bounce
          ? 'rgba(255, 224, 130, 0.88)'
          : (isRemote ? 'rgba(140, 220, 255, 0.92)' : '#fff8e0');
        ctx.lineWidth = 2.6;
        ctx.setLineDash([8, 7]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Ghost target circle at trajectory endpoint
      const ex = mid + traj.endX * scale;
      const ey = mid + traj.endY * scale;
      ctx.beginPath();
      ctx.arc(ex, ey, this.cell * 0.34, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(12, 8, 4, 0.72)';
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.strokeStyle = isRemote ? '#8cdcff' : powerColor;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      // Upright % power readout pill
      const pctText = `${Math.round(power * 100)}%`;
      const pillX = mid;
      const pillY = mid + this.cell * 1.18;
      T.roundedRectPath(ctx, pillX - 24, pillY - 11, 48, 22, 11);
      ctx.fillStyle = 'rgba(18, 12, 8, 0.9)';
      ctx.fill();
      ctx.strokeStyle = isRemote ? '#8cdcff' : powerColor;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.font = '800 11px system-ui, sans-serif';
      ctx.fillStyle = '#fff9e6';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pctText, pillX, pillY + 0.5);

      ctx.restore();
    }
  }

  return LudoRenderer;
}));

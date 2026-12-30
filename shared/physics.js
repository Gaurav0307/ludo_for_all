(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants'));
  } else {
    root.LudoPhysics = factory(root.LudoConstants);
  }
}(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  const { PHYSICS } = C;

  // Mulberry32 deterministic PRNG
  function createRng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
  }

  /**
   * Simulate an 8x sub-stepped physical die throw inside a normalized tray box [-1..1, -1..1].
   * Always deterministic for the given (seed, targetFace, aimVector, power).
   * Returns a compact keyframe track for smooth rendering & velocity-scaled audio clatters.
   */
  function simulateDieThrow({ seed = 1, targetFace = 6, aimX = 0.25, aimY = -0.95, power = 0.72 } = {}) {
    const rng = createRng((seed ^ (targetFace * 2654435761)) >>> 0);
    const p = clamp(power, 0.25, 1.0);
    const mag = Math.hypot(aimX, aimY) || 1;
    const dx = aimX / mag;
    const dy = aimY / mag;

    // Normalized tray coordinates: x,y in [-0.82, 0.82], z >= 0 (height above board felt)
    const bound = 0.78;
    const dieRadius = 0.14;
    let x = -dx * 0.42 + (rng() - 0.5) * 0.08;
    let y = -dy * 0.42 + (rng() - 0.5) * 0.08;
    let z = 0.12;

    const launchSpeed = 2.0 + p * 3.1;
    let vx = dx * launchSpeed + (rng() - 0.5) * 0.65;
    let vy = dy * launchSpeed + (rng() - 0.5) * 0.65;
    let vz = 1.6 + p * 1.45 + rng() * 0.35;

    let rx = rng() * Math.PI * 2;
    let ry = rng() * Math.PI * 2;
    let rz = rng() * Math.PI * 2;
    let wx = (rng() * 14 + 9) * (rng() > 0.5 ? 1 : -1) * (0.7 + p * 0.6);
    let wy = (rng() * 14 + 9) * (rng() > 0.5 ? 1 : -1) * (0.7 + p * 0.6);
    let wz = (rng() * 8 + 4) * (rng() > 0.5 ? 1 : -1) * (0.6 + p * 0.6);

    const gravity = 11.5;
    const dt = PHYSICS.FIXED_DT;
    const subDt = dt / PHYSICS.SUBSTEPS;
    const maxFrames = Math.ceil(PHYSICS.ROLL_DURATION / dt); // ~53 frames

    const frames = [];
    const impacts = [];
    const minPos = -bound + dieRadius;
    const maxPos = bound - dieRadius;

    for (let f = 0; f < maxFrames; f++) {
      for (let s = 0; s < PHYSICS.SUBSTEPS; s++) {
        vz -= gravity * subDt;
        x += vx * subDt;
        y += vy * subDt;
        z += vz * subDt;

        // Spin coupling
        rx += wx * subDt;
        ry += wy * subDt;
        rz += wz * subDt;

        // Floor bounce with spin coupling & friction
        if (z < 0) {
          z = 0;
          const impactSpeed = Math.abs(vz);
          if (impactSpeed > 0.42) {
            impacts.push({ t: f * dt, speed: clamp(impactSpeed / 3.2, 0.15, 1), kind: 'floor' });
            vz = impactSpeed * PHYSICS.DIE_RESTITUTION;
            // Tangential spin coupling
            const tx = (rng() - 0.5) * impactSpeed * 0.22;
            const ty = (rng() - 0.5) * impactSpeed * 0.22;
            vx = vx * 0.78 + tx;
            vy = vy * 0.78 + ty;
            wx *= 0.76;
            wy *= 0.76;
            wz *= 0.80;
          } else {
            vz = 0;
            vx *= Math.pow(PHYSICS.DIE_FRICTION, 1 / PHYSICS.SUBSTEPS * 4);
            vy *= Math.pow(PHYSICS.DIE_FRICTION, 1 / PHYSICS.SUBSTEPS * 4);
            wx *= 0.86;
            wy *= 0.86;
            wz *= 0.86;
          }
        } else {
          vx *= Math.pow(PHYSICS.DIE_AIR_DAMPING, 1 / PHYSICS.SUBSTEPS);
          vy *= Math.pow(PHYSICS.DIE_AIR_DAMPING, 1 / PHYSICS.SUBSTEPS);
        }

        // Cushion rim bounces
        if (x < minPos) {
          x = minPos;
          const spd = Math.abs(vx);
          if (spd > 0.3) impacts.push({ t: f * dt, speed: clamp(spd / 3.0, 0.15, 1), kind: 'rim' });
          vx = Math.abs(vx) * 0.68;
          wz += vy * 0.8;
        } else if (x > maxPos) {
          x = maxPos;
          const spd = Math.abs(vx);
          if (spd > 0.3) impacts.push({ t: f * dt, speed: clamp(spd / 3.0, 0.15, 1), kind: 'rim' });
          vx = -Math.abs(vx) * 0.68;
          wz -= vy * 0.8;
        }
        if (y < minPos) {
          y = minPos;
          const spd = Math.abs(vy);
          if (spd > 0.3) impacts.push({ t: f * dt, speed: clamp(spd / 3.0, 0.15, 1), kind: 'rim' });
          vy = Math.abs(vy) * 0.68;
          wz -= vx * 0.8;
        } else if (y > maxPos) {
          y = maxPos;
          const spd = Math.abs(vy);
          if (spd > 0.3) impacts.push({ t: f * dt, speed: clamp(spd / 3.0, 0.15, 1), kind: 'rim' });
          vy = -Math.abs(vy) * 0.68;
          wz += vx * 0.8;
        }
      }

      // Compute visible face cycling during tumble, settling cleanly to targetFace on last 28%
      const progress = f / (maxFrames - 1);
      let shownFace = targetFace;
      if (progress < 0.72) {
        const spinBucket = Math.floor(Math.abs(rx + ry * 1.3 + rz * 0.7) * 1.45);
        shownFace = ((spinBucket + targetFace) % 6) + 1;
      }

      // Ease back smoothly toward center-settled tray presentation on final frames
      const settleT = progress > 0.68 ? (progress - 0.68) / 0.32 : 0;
      const easeSettle = 1 - Math.pow(1 - settleT, 3);
      const outX = x * (1 - easeSettle * 0.85);
      const outY = y * (1 - easeSettle * 0.85);
      const outZ = z * (1 - easeSettle);
      const outRz = rz * (1 - easeSettle);

      frames.push({
        t: f * dt,
        x: outX,
        y: outY,
        z: outZ,
        rx: rx * (1 - easeSettle),
        ry: ry * (1 - easeSettle),
        rz: outRz,
        face: shownFace,
        scale: 1 + outZ * 0.55,
        squish: (z === 0 && f > 2 && progress < 0.7) ? 0.08 * (1 - progress) : 0
      });
    }

    // Ensure final frame is strictly flat and exact authoritative face
    frames[frames.length - 1] = {
      t: (maxFrames - 1) * dt,
      x: 0,
      y: 0,
      z: 0,
      rx: 0,
      ry: 0,
      rz: 0,
      face: targetFace,
      scale: 1,
      squish: 0
    };

    // Deduplicate rapid micro-impacts for crisp audio foley
    const filteredImpacts = [];
    for (const imp of impacts) {
      const prev = filteredImpacts[filteredImpacts.length - 1];
      if (!prev || imp.t - prev.t > 0.055) {
        filteredImpacts.push(imp);
      }
    }

    return {
      frames,
      impacts: filteredImpacts.slice(0, 7),
      duration: PHYSICS.ROLL_DURATION,
      targetFace,
      seed,
      aimX: dx,
      aimY: dy,
      power: p
    };
  }

  /**
   * Compute high-contrast aim trajectory preview points for Drag-to-Throw (including bank bounce!).
   * Operates in normalized tray/board coordinates around origin (0,0) with boundary box [-half, half].
   */
  function computeAimTrajectory({ aimX = 0, aimY = -1, power = 0.6, halfSize = 0.44, bounces = 1 } = {}) {
    const mag = Math.hypot(aimX, aimY) || 1;
    let dx = aimX / mag;
    let dy = aimY / mag;
    const totalDist = 0.18 + clamp(power, 0, 1) * 0.78;
    let px = 0;
    let py = 0;
    let remaining = totalDist;
    const segments = [];

    for (let b = 0; b <= bounces && remaining > 0.01; b++) {
      let tHit = remaining;
      let hitAxis = null;
      if (dx > 1e-6) {
        const tx = (halfSize - px) / dx;
        if (tx < tHit) { tHit = tx; hitAxis = 'x'; }
      } else if (dx < -1e-6) {
        const tx = (-halfSize - px) / dx;
        if (tx < tHit) { tHit = tx; hitAxis = 'x'; }
      }
      if (dy > 1e-6) {
        const ty = (halfSize - py) / dy;
        if (ty < tHit) { tHit = ty; hitAxis = 'y'; }
      } else if (dy < -1e-6) {
        const ty = (-halfSize - py) / dy;
        if (ty < tHit) { tHit = ty; hitAxis = 'y'; }
      }

      const nx = px + dx * tHit;
      const ny = py + dy * tHit;
      segments.push({ x1: px, y1: py, x2: nx, y2: ny, bounce: b > 0 });
      px = nx;
      py = ny;
      remaining -= tHit;

      if (hitAxis === 'x') dx = -dx;
      else if (hitAxis === 'y') dy = -dy;
      else break;
    }

    return {
      segments,
      endX: px,
      endY: py,
      dirX: dx,
      dirY: dy,
      power: clamp(power, 0, 1)
    };
  }

  /**
   * Parabolic hop height for a moving token step at progress u in [0,1].
   */
  function getTokenHopArc(u) {
    const t = clamp(u, 0, 1);
    return Math.sin(t * Math.PI);
  }

  /**
   * Squash-and-stretch factor on hop landing.
   */
  function getLandingSquash(u) {
    if (u < 0.78) return { sx: 1, sy: 1 };
    const k = (u - 0.78) / 0.22;
    const wave = Math.sin(k * Math.PI) * 0.14;
    return { sx: 1 + wave, sy: 1 - wave };
  }

  return {
    createRng,
    clamp,
    simulateDieThrow,
    computeAimTrajectory,
    getTokenHopArc,
    getLandingSquash
  };
}));

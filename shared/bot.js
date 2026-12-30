(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants'), require('./rules'));
  } else {
    root.LudoBot = factory(root.LudoConstants, root.LudoRules);
  }
}(typeof self !== 'undefined' ? self : this, function (C, R) {
  'use strict';

  const { TRACK_LENGTH, FINISH_POS, BASE_POS, BOT_TIERS } = C;

  /**
   * Evaluate positional strength of a state from `seatId`'s perspective.
   * Higher = better for `seatId`.
   */
  function evaluateState(state, seatId) {
    const me = state.players.find((p) => p.seat === seatId);
    if (!me) return 0;

    if (state.phase === 'finished') {
      return state.winnerSeats.includes(seatId) ? 10000 : -10000;
    }

    const spec = R.getBoardSpec(state);
    let score = 0;

    for (const p of state.players) {
      const sign = R.isTeammate(state, me, p) ? 1 : -1;
      let pVal = 0;

      // In Fast/Points mode score matters heavily
      if (state.ruleset === 'fast') {
        pVal += p.score * 4.2;
      }

      const occMap = Object.create(null);
      for (let ti = 0; ti < p.tokens.length; ti++) {
        const rel = p.tokens[ti];
        if (rel === spec.finishPos) {
          pVal += 240;
        } else if (rel > spec.homeEntryRel) {
          // Home stretch is 100% safe and very close to winning
          pVal += 120 + (rel - spec.homeEntryRel) * 18;
        } else if (rel === BASE_POS) {
          pVal -= 42;
        } else {
          // Outer track progress
          pVal += 24 + rel * 2.15;
          const g = R.getGlobalTrackIndex(p.seat, rel, spec.boardType);
          if (R.isSafeGlobalIndex(g, spec.boardType)) {
            pVal += 22;
          } else {
            const threats = R.countIncomingThreats(state, p.seat, rel);
            if (threats > 0) {
              // Risk proportional to progress invested in this pawn!
              const riskWeight = 16 + rel * 0.62;
              pVal -= threats * riskWeight;
            }
          }
          occMap[rel] = (occMap[rel] || 0) + 1;
        }
      }

      // Bonus for forming a blockade in strict classic mode
      if (state.strict && state.ruleset === 'classic') {
        for (const k in occMap) {
          if (occMap[k] >= 2) pVal += 32;
        }
      }

      score += sign * pVal;
    }

    return score;
  }

  /**
   * Choose the best token index for a bot given difficulty tier:
   * - rookie: forgiving random/simple choices
   * - club: solid greedy heuristics (captures, home, base exit, safe stars)
   * - pro: threat-aware tactical scoring + bonus roll chaining
   * - grandmaster: 1-ply Expectimax lookahead over all 6 next dice rolls!
   */
  function chooseMove(state, tier = 'club', rng = Math.random) {
    const player = R.getActivePlayer(state);
    if (!player || state.phase !== 'waiting_move' || state.currentDie === null) {
      return null;
    }

    const legal = R.getLegalMoves(state, state.currentDie, player);
    if (legal.length === 0) return null;
    if (legal.length === 1) return legal[0].tokenIdx;

    const normalizedTier = BOT_TIERS[tier] ? tier : 'club';

    if (normalizedTier === 'rookie') {
      // Rookie misses obvious captures ~55% of the time and plays casually
      const scored = legal.map((m) => {
        let s = rng() * 45;
        if (m.finishesHome) s += 38;
        else if (m.captures.length > 0 && rng() > 0.55) s += 32;
        else if (m.exitsBase && rng() > 0.25) s += 26;
        else s += Math.max(0, m.to) * 0.25;
        return { tokenIdx: m.tokenIdx, score: s };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored[0].tokenIdx;
    }

    const spec = R.getBoardSpec(state);
    if (normalizedTier === 'club') {
      let best = legal[0];
      let bestScore = -Infinity;
      for (const m of legal) {
        let s = rng() * 4;
        if (m.finishesHome) s += 220;
        if (m.captures.length > 0) s += 165 * m.captures.length;
        if (m.entersHomeStretch) s += 95;
        if (m.exitsBase) s += 80;
        if (m.isSafe && m.to <= spec.homeEntryRel) s += 48;
        if (m.to > m.from && m.from >= 0) s += (m.to - m.from) * 2.5 + m.from * 0.5;
        // Mild danger avoidance
        const clone = R.cloneState(state);
        R.applyMove(clone, m.tokenIdx);
        const threatsAfter = R.countIncomingThreats(clone, player.seat, m.to);
        const threatsBefore = R.countIncomingThreats(state, player.seat, m.from);
        s += (threatsBefore - threatsAfter) * 22;
        if (s > bestScore) {
          bestScore = s;
          best = m;
        }
      }
      return best.tokenIdx;
    }

    if (normalizedTier === 'pro') {
      let best = legal[0];
      let bestScore = -Infinity;
      for (const m of legal) {
        const clone = R.cloneState(state);
        const res = R.applyMove(clone, m.tokenIdx);
        let s = evaluateState(clone, player.seat);
        if (res.won) s += 50000;
        if (m.captures.length > 0) s += 68;
        if (m.finishesHome) s += 90;
        if (m.grantsBonus) s += 38;
        if (m.isSafe && m.to <= spec.homeEntryRel) s += 18;
        if (m.formsStack && state.strict) s += 26;
        s += rng() * 0.8;
        if (s > bestScore) {
          bestScore = s;
          best = m;
        }
      }
      return best.tokenIdx;
    }

    // Grandmaster: Expectimax lookahead across all 6 possible next dice rolls!
    let best = legal[0];
    let bestScore = -Infinity;
    for (const m of legal) {
      const afterMove = R.cloneState(state);
      const res = R.applyMove(afterMove, m.tokenIdx);
      if (res.won) return m.tokenIdx;

      let value = evaluateState(afterMove, player.seat);
      if (res.continueDice && afterMove.phase === 'waiting_move' && afterMove.currentDie !== null) {
        // Double-dice mode: evaluate our remaining unspent die directly!
        const nextLegal = R.getLegalMoves(afterMove, afterMove.currentDie, R.getActivePlayer(afterMove));
        let maxFollow = value;
        for (const nm of nextLegal) {
          if (nm.redundantBase) continue;
          const nb = R.cloneState(afterMove);
          R.applyMove(nb, nm.tokenIdx);
          const ev = evaluateState(nb, player.seat);
          if (ev > maxFollow) maxFollow = ev;
        }
        value = maxFollow;
      } else if (res.bonusRoll && afterMove.phase === 'waiting_roll') {
        // Expectimax over our OWN next bonus roll (1..6)
        let expBonus = 0;
        for (let d = 1; d <= 6; d++) {
          const branch = R.cloneState(afterMove);
          const rr = R.applyRoll(branch, d);
          if (!rr.ok || rr.autoPass || branch.phase !== 'waiting_move') {
            expBonus += evaluateState(branch, player.seat);
          } else {
            let maxNext = -Infinity;
            for (const nm of rr.legalMoves) {
              if (nm.redundantBase) continue;
              const nb = R.cloneState(branch);
              R.applyMove(nb, nm.tokenIdx);
              const ev = evaluateState(nb, player.seat);
              if (ev > maxNext) maxNext = ev;
            }
            expBonus += (maxNext === -Infinity ? value : maxNext);
          }
        }
        value = value * 0.35 + (expBonus / 6) * 0.65 + 22;
      } else if (afterMove.phase === 'waiting_roll') {
        // Expectimax over the immediate opponent's reply roll (1..6)
        const nextOpp = R.getActivePlayer(afterMove);
        if (nextOpp && !R.isTeammate(afterMove, player, nextOpp)) {
          let expOpp = 0;
          for (let d = 1; d <= 6; d++) {
            const branch = R.cloneState(afterMove);
            const rr = R.applyRoll(branch, d);
            if (!rr.ok || rr.autoPass || branch.phase !== 'waiting_move') {
              expOpp += evaluateState(branch, player.seat);
            } else {
              // Assume opponent picks the move that minimizes our score!
              let minAfterOpp = Infinity;
              for (const om of rr.legalMoves) {
                if (om.redundantBase) continue;
                const ob = R.cloneState(branch);
                R.applyMove(ob, om.tokenIdx);
                const ev = evaluateState(ob, player.seat);
                if (ev < minAfterOpp) minAfterOpp = ev;
              }
              expOpp += (minAfterOpp === Infinity ? value : minAfterOpp);
            }
          }
          value = value * 0.42 + (expOpp / 6) * 0.58;
        }
      }

      if (m.captures.length > 0) value += 16;
      if (m.finishesHome) value += 35;

      if (value > bestScore) {
        bestScore = value;
        best = m;
      }
    }

    return best.tokenIdx;
  }

  /**
   * Generate a smooth human-like aim vector & power for a bot rolling the die.
   */
  function generateBotAim(tier = 'club', rng = Math.random) {
    const angle = -Math.PI * 0.5 + (rng() - 0.5) * 1.15;
    const basePower = tier === 'rookie' ? 0.52 : tier === 'club' ? 0.66 : tier === 'pro' ? 0.78 : 0.86;
    const power = Math.min(0.98, Math.max(0.38, basePower + (rng() - 0.5) * 0.22));
    return {
      aimX: Math.cos(angle),
      aimY: Math.sin(angle),
      power
    };
  }

  function getThinkDelay(tier = 'club', rng = Math.random) {
    const t = BOT_TIERS[tier] || BOT_TIERS.club;
    return Math.round(t.thinkMin + rng() * (t.thinkMax - t.thinkMin));
  }

  return {
    evaluateState,
    chooseMove,
    generateBotAim,
    getThinkDelay
  };
}));

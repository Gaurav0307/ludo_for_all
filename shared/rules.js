(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./constants'));
  } else {
    root.LudoRules = factory(root.LudoConstants);
  }
}(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  const {
    SEATS,
    OUTER_TRACK,
    SAFE_SET,
    TRACK_LENGTH,
    FINISH_POS,
    HEX_OUTER_TRACK,
    HEX_SAFE_SET,
    HEX_TRACK_LENGTH,
    HEX_HOME_ENTRY_REL,
    HEX_FINISH_POS,
    BASE_POS,
    TOKENS_PER_PLAYER,
    POINTS
  } = C;

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getSeatInfo(seatId) {
    return SEATS[((seatId | 0) + SEATS.length) % SEATS.length];
  }

  function getBoardSpec(stateOrType) {
    const isHex = typeof stateOrType === 'string'
      ? stateOrType === 'hex'
      : Boolean(stateOrType && stateOrType.boardType === 'hex');
    if (isHex) {
      return {
        boardType: 'hex',
        trackLength: HEX_TRACK_LENGTH,
        homeEntryRel: HEX_HOME_ENTRY_REL,
        finishPos: HEX_FINISH_POS,
        safeSet: HEX_SAFE_SET
      };
    }
    return {
      boardType: 'square',
      trackLength: TRACK_LENGTH,
      homeEntryRel: 50,
      finishPos: FINISH_POS,
      safeSet: SAFE_SET
    };
  }

  /**
   * Convert a player's relative token position (0..homeEntryRel) to global outer track index.
   * Returns null for base (-1), home stretch, or finished.
   */
  function getGlobalTrackIndex(seatId, relPos, boardType = 'square') {
    const spec = getBoardSpec(boardType);
    if (relPos < 0 || relPos > spec.homeEntryRel) return null;
    const seat = getSeatInfo(seatId);
    const startOffset = spec.boardType === 'hex' ? seat.hexStartOffset : seat.startOffset;
    return (startOffset + relPos) % spec.trackLength;
  }

  function isSafeGlobalIndex(globalIdx, boardType = 'square') {
    const spec = getBoardSpec(boardType);
    return globalIdx !== null && spec.safeSet.has(globalIdx);
  }

  /**
   * Returns grid coordinate [row, col] (for 'square') or normalized [nx, ny] in [-1,1] (for 'hex').
   */
  function getTokenGridCoords(seatId, tokenIdx, relPos, boardType = 'square') {
    const seat = getSeatInfo(seatId);
    const spec = getBoardSpec(boardType);

    if (spec.boardType === 'hex') {
      if (relPos === BASE_POS) {
        const bc = seat.hexBaseCoords[tokenIdx % TOKENS_PER_PLAYER];
        return [bc[0], bc[1]];
      }
      if (relPos >= 0 && relPos <= spec.homeEntryRel) {
        const g = getGlobalTrackIndex(seatId, relPos, 'hex');
        const pt = HEX_OUTER_TRACK[g];
        return [pt[0], pt[1]];
      }
      if (relPos > spec.homeEntryRel && relPos < spec.finishPos) {
        const pt = seat.hexHomeStretch[relPos - spec.homeEntryRel - 1];
        return [pt[0], pt[1]];
      }
      const offsets = [
        [-0.032, -0.028], [0.032, -0.028], [-0.032, 0.028], [0.032, 0.028]
      ];
      const off = offsets[tokenIdx % 4];
      return [seat.hexHomeGoal[0] + off[0], seat.hexHomeGoal[1] + off[1]];
    }

    if (relPos === BASE_POS) {
      const bc = seat.baseCoords[tokenIdx % TOKENS_PER_PLAYER];
      return [bc[0], bc[1]];
    }
    if (relPos >= 0 && relPos <= 50) {
      const g = getGlobalTrackIndex(seatId, relPos, 'square');
      const cell = OUTER_TRACK[g];
      return [cell[0], cell[1]];
    }
    if (relPos >= 51 && relPos <= 55) {
      const cell = seat.homeStretch[relPos - 51];
      return [cell[0], cell[1]];
    }
    // Finished at home triangle center with subtle fan offset
    const offsets = [
      [-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]
    ];
    const off = offsets[tokenIdx % 4];
    return [seat.homeGoal[0] + off[0], seat.homeGoal[1] + off[1]];
  }

  /**
   * Build the ordered step-by-step coordinates from `fromRel` to `toRel` for hop animation.
   */
  function getMovePathCoords(seatId, tokenIdx, fromRel, toRel, boardType = 'square') {
    const path = [];
    if (fromRel === BASE_POS && toRel === 0) {
      path.push(getTokenGridCoords(seatId, tokenIdx, BASE_POS, boardType));
      path.push(getTokenGridCoords(seatId, tokenIdx, 0, boardType));
      return path;
    }
    for (let p = fromRel; p <= toRel; p++) {
      path.push(getTokenGridCoords(seatId, tokenIdx, p, boardType));
    }
    return path;
  }

  /**
   * Create a fresh deterministic game state.
   */
  function createGameState({
    players = [],
    ruleset = 'classic',
    strict = false,
    doubleDice = false,
    playForPodium = false,
    maxBonusSixes = 0,
    mode = 'ffa',
    turnTimer = 30,
    matchLength = 1,
    seed = 1,
    diceQueue = null,
    puzzleId = null,
    moveLimit = 0,
    roundNumber = 1
  } = {}) {
    const seatOrder = players.length === 2
      ? [0, 2]
      : players.length > 0
        ? players.map((p) => p.seat)
        : [0, 2];

    const sourcePlayers = (players.length > 0 ? players : [
      { id: 'p0', name: 'Player 1', seat: 0, avatar: 'crown', skin: 'classic', isBot: false },
      { id: 'p2', name: 'Player 2', seat: 2, avatar: 'shield', skin: 'ivory', isBot: true, botDifficulty: 'club' }
    ]);
    const boardType = (sourcePlayers.length > 4 || sourcePlayers.some((p) => p.seat >= 4)) ? 'hex' : 'square';
    const spec = getBoardSpec(boardType);

    const normalizedPlayers = sourcePlayers.map((p, idx) => {
      const seatId = (typeof p.seat === 'number') ? p.seat : seatOrder[idx % seatOrder.length];
      const seatMeta = getSeatInfo(seatId);
      const initialTokens = Array.isArray(p.tokens) && p.tokens.length === TOKENS_PER_PLAYER
        ? p.tokens.slice()
        : (ruleset === 'fast' ? [0, BASE_POS, BASE_POS, BASE_POS] : [BASE_POS, BASE_POS, BASE_POS, BASE_POS]);

      return {
        id: p.id || `seat_${seatId}`,
        name: p.name || seatMeta.label,
        seat: seatId,
        team: (typeof p.team === 'number') ? p.team : seatMeta.team,
        avatar: p.avatar || 'crown',
        skin: p.skin || 'classic',
        isBot: Boolean(p.isBot),
        botDifficulty: p.botDifficulty || 'club',
        connected: p.connected !== false,
        elo: typeof p.elo === 'number' ? p.elo : 1200,
        tokens: initialTokens,
        score: typeof p.score === 'number' ? p.score : (ruleset === 'fast' ? POINTS.EXIT_BASE : 0),
        turnsTaken: 0,
        captures: 0,
        timesCaptured: 0,
        sixesRolled: 0,
        homeRunHit: false,
        finishedCount: initialTokens.filter((t) => t === spec.finishPos).length,
        finishRank: 0,
        recentRolls: []
      };
    });

    // Sort players cleanly clockwise by seat
    normalizedPlayers.sort((a, b) => a.seat - b.seat);

    const allowTeams = (mode === 'teams' && (normalizedPlayers.length === 4 || normalizedPlayers.length === 6));
    const usePodium = Boolean(playForPodium) && !allowTeams && normalizedPlayers.length > 2 && !puzzleId;

    return {
      version: 3,
      boardType,
      ruleset: ruleset === 'fast' ? 'fast' : 'classic',
      strict: Boolean(strict),
      doubleDice: Boolean(doubleDice) && !puzzleId,
      playForPodium: usePodium,
      maxBonusSixes: Number(maxBonusSixes) || 0,
      finishOrder: [],
      mode: allowTeams ? 'teams' : 'ffa',
      turnTimer: Number(turnTimer) || 0,
      matchLength: Number(matchLength) || 1,
      roundNumber,
      seed: seed >>> 0,
      phase: 'waiting_roll', // 'waiting_roll' | 'waiting_move' | 'finished'
      turnIndex: 0,          // index into state.players
      turnCount: 0,
      currentDie: null,
      pendingDice: [],       // active unspent dice (length 2 in doubleDice mode)
      pendingBonus: false,   // accumulated bonus roll when splitting doubleDice
      lastDie: null,
      lastDice: null,
      consecutiveSixes: 0,
      diceQueue: Array.isArray(diceQueue) ? diceQueue.slice() : null,
      puzzleId: puzzleId || null,
      moveLimit: Number(moveLimit) || 0,
      movesUsed: 0,
      players: normalizedPlayers,
      winnerSeats: [],
      winnerTeam: null,
      winReason: null,       // 'all_home' | 'points_limit' | 'puzzle_complete' | 'puzzle_failed' | 'forfeit'
      lastAction: null,
      history: [],           // compact telemetry of recent actions
      telemetry: {
        totalCaptures: 0,
        totalMoves: 0,
        foulCount: 0,
        bonusRolls: 0,
        doublesRolled: 0,
        bySeat: {}
      }
    };
  }

  function getActivePlayer(state) {
    return state.players[state.turnIndex] || state.players[0];
  }

  function isTeammate(state, pA, pB) {
    if (!pA || !pB) return false;
    if (pA.seat === pB.seat) return true;
    return state.mode === 'teams' && pA.team === pB.team;
  }

  /**
   * Returns a map of globalIndex -> array of { seat, tokenIdx, team } for all tokens on outer track.
   */
  function getTrackOccupancy(state) {
    const map = Object.create(null);
    const bt = state.boardType || 'square';
    for (const p of state.players) {
      for (let ti = 0; ti < p.tokens.length; ti++) {
        const rel = p.tokens[ti];
        const g = getGlobalTrackIndex(p.seat, rel, bt);
        if (g === null) continue;
        if (!map[g]) map[g] = [];
        map[g].push({ seat: p.seat, tokenIdx: ti, team: p.team, player: p });
      }
    }
    return map;
  }

  /**
   * Determine whether an opponent owns a blockade (>= 2 own tokens on same outer square).
   * In strict Classic mode, blockades cannot be passed or captured.
   */
  function isBlockadedFor(state, movingPlayer, globalIdx, occ) {
    if (!state.strict || state.ruleset !== 'classic') return false;
    if (globalIdx === null) return false;
    const stack = occ[globalIdx];
    if (!stack || stack.length < 2) return false;
    // Count by non-teammate seat
    const counts = Object.create(null);
    for (const item of stack) {
      if (isTeammate(state, movingPlayer, item.player)) continue;
      counts[item.seat] = (counts[item.seat] || 0) + 1;
      if (counts[item.seat] >= 2) return true;
    }
    return false;
  }

  /**
   * Can a token exit the home base on this die roll?
   */
  function canExitBase(state, dieValue) {
    if (state.ruleset === 'fast') return dieValue === 6 || dieValue === 1;
    return dieValue === 6;
  }

  /**
   * Compute all legal moves for the active player given a die roll.
   * Each move descriptor includes capture preview, safety, home entry, blockade check, and bonus flag.
   */
  function getLegalMoves(state, dieValue, playerOverride = null) {
    const player = playerOverride || getActivePlayer(state);
    if (!player || dieValue < 1 || dieValue > 6) return [];

    const spec = getBoardSpec(state);
    const occ = getTrackOccupancy(state);
    const moves = [];
    let baseExitAdded = false;

    for (let ti = 0; ti < player.tokens.length; ti++) {
      const from = player.tokens[ti];
      if (from === spec.finishPos) continue;

      let to;
      let exitsBase = false;
      if (from === BASE_POS) {
        if (!canExitBase(state, dieValue)) continue;
        to = 0;
        exitsBase = true;
      } else {
        to = from + dieValue;
        if (to > spec.finishPos) continue; // exact roll required!
      }

      // Check strict blockade along path (outer track only)
      let blocked = false;
      if (exitsBase) {
        const destG = getGlobalTrackIndex(player.seat, 0, spec.boardType);
        if (isBlockadedFor(state, player, destG, occ)) blocked = true;
      } else {
        for (let step = from + 1; step <= Math.min(to, spec.homeEntryRel); step++) {
          const g = getGlobalTrackIndex(player.seat, step, spec.boardType);
          if (isBlockadedFor(state, player, g, occ)) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) continue;

      const destGlobal = getGlobalTrackIndex(player.seat, to, spec.boardType);
      const isSafe = to > spec.homeEntryRel || isSafeGlobalIndex(destGlobal, spec.boardType);
      const captures = [];

      if (destGlobal !== null && !isSafeGlobalIndex(destGlobal, spec.boardType)) {
        const stack = occ[destGlobal] || [];
        for (const item of stack) {
          if (!isTeammate(state, player, item.player)) {
            captures.push({ seat: item.seat, tokenIdx: item.tokenIdx });
          }
        }
      }

      const entersHomeStretch = from <= spec.homeEntryRel && to > spec.homeEntryRel && to < spec.finishPos;
      const finishesHome = to === spec.finishPos;
      const grantsBonus = dieValue === 6 || captures.length > 0 || finishesHome;

      moves.push({
        tokenIdx: ti,
        from,
        to,
        dieValue,
        exitsBase,
        destGlobal,
        isSafe,
        captures,
        entersHomeStretch,
        finishesHome,
        grantsBonus,
        formsStack: destGlobal !== null && (occ[destGlobal] || []).some((it) => it.seat === player.seat && it.tokenIdx !== ti),
        redundantBase: exitsBase && baseExitAdded
      });
      if (exitsBase) baseExitAdded = true;
    }

    return moves;
  }

  function advanceTurnIndex(state) {
    if (state.players.length <= 1) return 0;
    let next = (state.turnIndex + 1) % state.players.length;
    // In FFA skip already-finished seats (safety). In 2v2 teams, finished player can keep rolling or skip if teammate also finished.
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[next];
      if (p.finishedCount < TOKENS_PER_PLAYER) return next;
      next = (next + 1) % state.players.length;
    }
    return next;
  }

  function checkVictory(state) {
    if (state.mode === 'teams' && (state.players.length === 4 || state.players.length === 6)) {
      const teamTotals = Object.create(null);
      const teamNeeded = Object.create(null);
      for (const p of state.players) {
        teamTotals[p.team] = (teamTotals[p.team] || 0) + p.finishedCount;
        teamNeeded[p.team] = (teamNeeded[p.team] || 0) + TOKENS_PER_PLAYER;
      }
      for (const tKey of Object.keys(teamTotals)) {
        if (teamTotals[tKey] >= teamNeeded[tKey]) {
          const wt = Number(tKey);
          state.phase = 'finished';
          state.winnerTeam = wt;
          state.winnerSeats = state.players.filter((p) => p.team === wt).map((p) => p.seat);
          state.winReason = 'all_home';
          return true;
        }
      }
    } else if (state.playForPodium && state.players.length > 2) {
      // Record newly finished players into finishOrder (1st, 2nd, 3rd...)
      state.finishOrder = Array.isArray(state.finishOrder) ? state.finishOrder : [];
      for (const p of state.players) {
        if (p.finishedCount >= TOKENS_PER_PLAYER && !state.finishOrder.includes(p.seat)) {
          state.finishOrder.push(p.seat);
          p.finishRank = state.finishOrder.length;
        }
      }
      const unfinished = state.players.filter((p) => p.finishedCount < TOKENS_PER_PLAYER);
      if (unfinished.length <= 1) {
        if (unfinished.length === 1 && !state.finishOrder.includes(unfinished[0].seat)) {
          state.finishOrder.push(unfinished[0].seat);
          unfinished[0].finishRank = state.finishOrder.length;
        }
        state.phase = 'finished';
        state.winnerSeats = [state.finishOrder[0]];
        const w = state.players.find((p) => p.seat === state.finishOrder[0]);
        state.winnerTeam = w ? w.team : 0;
        state.winReason = 'all_home';
        return true;
      }
    } else {
      const finisher = state.players.find((p) => p.finishedCount >= TOKENS_PER_PLAYER);
      if (finisher) {
        state.phase = 'finished';
        finisher.finishRank = 1;
        state.finishOrder = [finisher.seat];
        state.winnerSeats = [finisher.seat];
        state.winnerTeam = finisher.team;
        state.winReason = 'all_home';
        return true;
      }
    }

    // Fast/Points turn limit victory
    if (state.ruleset === 'fast' && !state.puzzleId) {
      const allReachedLimit = state.players.every((p) => p.turnsTaken >= POINTS.FAST_MAX_ROUNDS);
      if (allReachedLimit) {
        if (state.mode === 'teams') {
          const teamScores = Object.create(null);
          for (const p of state.players) teamScores[p.team] = (teamScores[p.team] || 0) + p.score;
          let bestTeam = 0;
          let bestScore = -Infinity;
          for (const tKey of Object.keys(teamScores)) {
            if (teamScores[tKey] > bestScore) { bestScore = teamScores[tKey]; bestTeam = Number(tKey); }
          }
          state.winnerTeam = bestTeam;
          state.winnerSeats = state.players.filter((p) => p.team === bestTeam).map((p) => p.seat);
        } else {
          const ranked = state.players.slice().sort((a, b) => b.score - a.score || b.finishedCount - a.finishedCount);
          ranked.forEach((p, idx) => { p.finishRank = idx + 1; });
          state.finishOrder = ranked.map((p) => p.seat);
          const best = ranked[0];
          state.winnerSeats = [best.seat];
          state.winnerTeam = best.team;
        }
        state.phase = 'finished';
        state.winReason = 'points_limit';
        return true;
      }
    }

    return false;
  }

  function recordSeatTelemetry(state, seatId, field, amount = 1) {
    if (!state.telemetry.bySeat[seatId]) {
      state.telemetry.bySeat[seatId] = { captures: 0, sixes: 0, fouls: 0, bonusRolls: 0, homeRuns: 0, doubles: 0 };
    }
    state.telemetry.bySeat[seatId][field] = (state.telemetry.bySeat[seatId][field] || 0) + amount;
  }

  /**
   * Apply a single or double dice roll to the state.
   * Accepts a number (1..6) OR an array [d1, d2] in doubleDice mode.
   */
  function applyRoll(state, dieValue, secondDie = null) {
    if (state.phase !== 'waiting_roll') {
      return { ok: false, error: 'Not waiting for a dice roll.' };
    }
    const vals = Array.isArray(dieValue)
      ? dieValue.map(Number)
      : (secondDie !== null ? [Number(dieValue), Number(secondDie)] : [Number(dieValue)]);
    if (vals.length === 0 || vals.some((v) => !Number.isInteger(v) || v < 1 || v > 6)) {
      return { ok: false, error: 'Invalid die value.' };
    }

    const player = getActivePlayer(state);
    state.pendingDice = vals.slice();
    state.pendingBonus = false;
    state.currentDie = vals[0];
    state.lastDie = vals[0];
    state.lastDice = vals.slice();
    player.recentRolls = Array.isArray(player.recentRolls) ? player.recentRolls : [];
    for (const v of vals) {
      player.recentRolls.push(v);
      if (player.recentRolls.length > 5) player.recentRolls.shift();
    }
    if (state.diceQueue && state.diceQueue.length > 0 && state.diceQueue[0] === vals[0]) {
      state.diceQueue.shift();
    }

    let isTripleSixFoul = false;
    const hasSix = vals.includes(6);
    const isDoubleSix = vals.length === 2 && vals[0] === 6 && vals[1] === 6;
    if (hasSix) {
      state.consecutiveSixes += (isDoubleSix ? 2 : 1);
      player.sixesRolled += vals.filter((v) => v === 6).length;
      recordSeatTelemetry(state, player.seat, 'sixes', vals.filter((v) => v === 6).length);
      if (state.consecutiveSixes >= 2) {
        state.telemetry.doublesRolled += 1;
        recordSeatTelemetry(state, player.seat, 'doubles', 1);
      }
      if (state.strict && state.consecutiveSixes >= 3) {
        isTripleSixFoul = true;
      }
    } else {
      state.consecutiveSixes = 0;
    }

    // Strict triple-6 foul forfeits the turn immediately
    if (isTripleSixFoul) {
      state.telemetry.foulCount += 1;
      recordSeatTelemetry(state, player.seat, 'fouls', 1);
      player.turnsTaken += 1;
      state.turnCount += 1;
      state.consecutiveSixes = 0;
      state.currentDie = null;
      state.pendingDice = [];
      const action = {
        type: 'foul_triple_six',
        seat: player.seat,
        dieValue: vals[0],
        dice: vals,
        turnCount: state.turnCount
      };
      state.lastAction = action;
      state.history.push(action);
      if (state.history.length > 40) state.history.shift();
      if (!checkVictory(state)) {
        state.turnIndex = advanceTurnIndex(state);
        state.phase = 'waiting_roll';
      }
      return { ok: true, foul: true, autoPass: true, legalMoves: [], action, state };
    }

    // If first die has no legal moves in doubleDice mode, automatically focus the second die if legal
    let legalMoves = getLegalMoves(state, state.pendingDice[0], player);
    if (legalMoves.length === 0 && state.pendingDice.length > 1) {
      const altMoves = getLegalMoves(state, state.pendingDice[1], player);
      if (altMoves.length > 0) {
        state.pendingDice = [state.pendingDice[1], state.pendingDice[0]];
        state.currentDie = state.pendingDice[0];
        legalMoves = altMoves;
      }
    }

    if (legalMoves.length === 0) {
      const bonusCapHit = state.maxBonusSixes > 0 && state.consecutiveSixes >= state.maxBonusSixes;
      const wasSix = (vals.length === 1 ? vals[0] === 6 : isDoubleSix) && !state.strict && !bonusCapHit;
      player.turnsTaken += 1;
      state.turnCount += 1;
      const action = {
        type: 'no_moves',
        seat: player.seat,
        dieValue: vals[0],
        dice: vals,
        turnCount: state.turnCount
      };
      state.lastAction = action;
      state.history.push(action);
      if (state.history.length > 40) state.history.shift();
      state.currentDie = null;
      state.pendingDice = [];
      if (!wasSix) {
        state.consecutiveSixes = 0;
        if (!checkVictory(state)) {
          state.turnIndex = advanceTurnIndex(state);
        }
      }
      if (state.phase !== 'finished') {
        state.phase = 'waiting_roll';
      }
      return { ok: true, foul: false, autoPass: true, bonusRoll: wasSix, legalMoves: [], action, state };
    }

    state.phase = 'waiting_move';
    const action = {
      type: 'roll',
      seat: player.seat,
      dieValue: state.currentDie,
      dice: vals,
      legalCount: legalMoves.length
    };
    state.lastAction = action;
    return { ok: true, foul: false, autoPass: false, legalMoves, action, state };
  }

  /**
   * Apply a token move for the active player.
   * Immediately transitions state.phase to 'finished' on win so end-of-game SFX/confetti fire exactly once!
   */
  function applyMove(state, tokenIdx, dieIndex = 0) {
    if (state.phase !== 'waiting_move' || state.currentDie === null) {
      return { ok: false, error: 'Not waiting for a token move.' };
    }

    const player = getActivePlayer(state);
    const pending = Array.isArray(state.pendingDice) && state.pendingDice.length > 0
      ? state.pendingDice
      : [state.currentDie];
    const pickedIdx = (dieIndex >= 0 && dieIndex < pending.length) ? dieIndex : 0;
    const dieValue = pending[pickedIdx];
    const legalMoves = getLegalMoves(state, dieValue, player);
    const move = legalMoves.find((m) => m.tokenIdx === tokenIdx);
    if (!move) {
      return { ok: false, error: 'Illegal token move.' };
    }

    const spec = getBoardSpec(state);
    const pathCoords = getMovePathCoords(player.seat, tokenIdx, move.from, move.to, spec.boardType);
    player.tokens[tokenIdx] = move.to;
    state.movesUsed += 1;
    state.telemetry.totalMoves += 1;

    // Resolve captures
    const captured = [];
    for (const cap of move.captures) {
      const victim = state.players.find((p) => p.seat === cap.seat);
      if (!victim) continue;
      victim.tokens[cap.tokenIdx] = BASE_POS;
      victim.timesCaptured += 1;
      player.captures += 1;
      state.telemetry.totalCaptures += 1;
      recordSeatTelemetry(state, player.seat, 'captures', 1);
      captured.push({ seat: cap.seat, tokenIdx: cap.tokenIdx, fromPos: move.destGlobal });
    }

    // Score points (tracked in both modes for breakdown, decisive in Fast/Points)
    let pointsDelta = 0;
    if (move.exitsBase) pointsDelta += POINTS.EXIT_BASE;
    else pointsDelta += (move.to - move.from) * POINTS.STEP;
    if (move.isSafe && move.to <= spec.homeEntryRel && !move.exitsBase) pointsDelta += POINTS.SAFE_LAND;
    if (captured.length > 0) pointsDelta += captured.length * POINTS.CAPTURE;
    if (move.entersHomeStretch) pointsDelta += POINTS.ENTER_HOME_STRETCH;
    if (move.finishesHome) {
      pointsDelta += POINTS.FINISH_TOKEN;
      player.finishedCount = player.tokens.filter((t) => t === spec.finishPos).length;
      if (dieValue === 6 && move.from === spec.finishPos - 6) {
        player.homeRunHit = true;
        recordSeatTelemetry(state, player.seat, 'homeRuns', 1);
      }
    }
    player.score += pointsDelta;

    const action = {
      type: 'move',
      seat: player.seat,
      tokenIdx,
      from: move.from,
      to: move.to,
      dieValue,
      exitsBase: move.exitsBase,
      isSafe: move.isSafe,
      entersHomeStretch: move.entersHomeStretch,
      finishesHome: move.finishesHome,
      captured,
      pointsDelta,
      pathCoords,
      grantsBonus: move.grantsBonus,
      turnCount: state.turnCount + 1
    };

    state.lastAction = action;
    state.history.push(action);
    if (state.history.length > 40) state.history.shift();

    // Check victory/podium IMMEDIATELY
    const won = checkVictory(state);
    if (won) {
      player.turnsTaken += 1;
      state.turnCount += 1;
      state.consecutiveSixes = 0;
      state.currentDie = null;
      state.pendingDice = [];
      state.pendingBonus = false;
      return { ok: true, won: true, bonusRoll: false, action, state };
    }

    // Consume spent die from pendingDice
    const remainingDice = pending.slice();
    remainingDice.splice(pickedIdx, 1);
    const bonusCapHit = state.maxBonusSixes > 0 && state.consecutiveSixes >= state.maxBonusSixes;
    const stepGrantsBonus = move.grantsBonus && !(state.strict && state.consecutiveSixes >= 3) && !(dieValue === 6 && bonusCapHit && captured.length === 0 && !move.finishesHome);
    if (stepGrantsBonus) state.pendingBonus = true;

    // If unspent second die still has legal moves (and active player still hasn't finished!), keep moving!
    if (remainingDice.length > 0 && player.finishedCount < TOKENS_PER_PLAYER) {
      const nextLegal = getLegalMoves(state, remainingDice[0], player);
      if (nextLegal.length > 0) {
        state.pendingDice = remainingDice;
        state.currentDie = remainingDice[0];
        state.phase = 'waiting_move';
        return { ok: true, won: false, bonusRoll: false, continueDice: true, action, state };
      }
    }

    state.pendingDice = [];
    state.currentDie = null;
    const grantsBonus = Boolean(state.pendingBonus) && player.finishedCount < TOKENS_PER_PLAYER;
    state.pendingBonus = false;

    if (grantsBonus) {
      state.telemetry.bonusRolls += 1;
      recordSeatTelemetry(state, player.seat, 'bonusRolls', 1);
      state.phase = 'waiting_roll';
    } else {
      player.turnsTaken += 1;
      state.turnCount += 1;
      state.consecutiveSixes = 0;
      if (checkVictory(state)) {
        return { ok: true, won: true, bonusRoll: false, action, state };
      }
      state.turnIndex = advanceTurnIndex(state);
      state.phase = 'waiting_roll';
    }

    return { ok: true, won: false, bonusRoll: grantsBonus, action, state };
  }

  /**
   * Evaluate whether a handcrafted puzzle goal has been satisfied.
   */
  function evaluatePuzzleOutcome(puzzle, state) {
    const gc = puzzle.goalCheck;
    const p = state.players.find((pl) => pl.seat === (gc.seat || 0));
    if (!p) return 'pending';

    let satisfied = false;
    const spec = getBoardSpec(state);
    if (gc.type === 'safe_or_capture') {
      const safeCount = p.tokens.filter((rel) => rel >= 0 && rel <= spec.homeEntryRel && isSafeGlobalIndex(getGlobalTrackIndex(p.seat, rel, spec.boardType), spec.boardType)).length;
      satisfied = safeCount >= (gc.targetMinSafe || 1) || p.captures >= 1;
    } else if (gc.type === 'captures') {
      satisfied = p.captures >= gc.count;
    } else if (gc.type === 'win') {
      satisfied = state.phase === 'finished' && state.winnerSeats.includes(p.seat);
    } else if (gc.type === 'capture_and_home') {
      const startFinished = puzzle.setup.players.find((sp) => sp.seat === p.seat).tokens.filter((t) => t === spec.finishPos).length;
      satisfied = p.captures >= 1 && p.finishedCount > startFinished;
    } else if (gc.type === 'capture_and_two_home') {
      const startFinished = puzzle.setup.players.find((sp) => sp.seat === p.seat).tokens.filter((t) => t === spec.finishPos).length;
      satisfied = p.captures >= 1 && p.finishedCount >= startFinished + 2;
    } else if (gc.type === 'capture_and_win') {
      satisfied = p.captures >= 1 && state.phase === 'finished' && state.winnerSeats.includes(p.seat);
    }

    if (satisfied) return 'won';
    if (state.movesUsed >= puzzle.moveLimit) return 'failed';
    return 'pending';
  }

  /**
   * Compute display winner string (actual player names, never generic color labels!).
   */
  function getWinnerDisplayName(state) {
    if (!state.winnerSeats || state.winnerSeats.length === 0) return 'No Winner';
    const winners = state.players.filter((p) => state.winnerSeats.includes(p.seat));
    if (winners.length === 0) return 'Winner';
    if (winners.length === 1) return winners[0].name;
    return winners.map((w) => w.name).join(' & ');
  }

  function cloneState(state) {
    return deepClone(state);
  }

  function serializeState(state) {
    return deepClone(state);
  }

  /**
   * Check which seat(s) are in immediate capture danger (an opponent 1..6 behind on outer track).
   */
  function countIncomingThreats(state, seatId, relPos) {
    const spec = getBoardSpec(state);
    if (relPos < 0 || relPos > spec.homeEntryRel) return 0;
    const g = getGlobalTrackIndex(seatId, relPos, spec.boardType);
    if (isSafeGlobalIndex(g, spec.boardType)) return 0;
    const movingPlayer = state.players.find((p) => p.seat === seatId);
    let threats = 0;
    for (const opp of state.players) {
      if (isTeammate(state, movingPlayer, opp)) continue;
      for (const oRel of opp.tokens) {
        if (oRel < 0 || oRel > spec.homeEntryRel) continue;
        const oG = getGlobalTrackIndex(opp.seat, oRel, spec.boardType);
        const dist = (g - oG + spec.trackLength) % spec.trackLength;
        if (dist >= 1 && dist <= 6) {
          if (oRel + dist <= spec.homeEntryRel) threats += 1;
        }
      }
    }
    return threats;
  }

  return {
    getSeatInfo,
    getBoardSpec,
    getGlobalTrackIndex,
    isSafeGlobalIndex,
    getTokenGridCoords,
    getMovePathCoords,
    createGameState,
    getActivePlayer,
    isTeammate,
    getTrackOccupancy,
    isBlockadedFor,
    canExitBase,
    getLegalMoves,
    applyRoll,
    applyMove,
    evaluatePuzzleOutcome,
    getWinnerDisplayName,
    cloneState,
    serializeState,
    countIncomingThreats
  };
}));

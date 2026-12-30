'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/constants');
const R = require('../shared/rules');
const B = require('../shared/bot');

test('classic rules require a 6 to exit base and grant bonus roll', () => {
  const state = R.createGameState({ ruleset: 'classic', strict: false });
  const r3 = R.applyRoll(state, 3);
  assert.equal(r3.ok, true);
  assert.equal(r3.autoPass, true);
  assert.equal(R.getActivePlayer(state).seat, 2); // passed to opponent

  const r6 = R.applyRoll(state, 6);
  assert.equal(r6.autoPass, false);
  assert.ok(r6.legalMoves.length === 4);
  const m = R.applyMove(state, 0);
  assert.equal(m.ok, true);
  assert.equal(m.bonusRoll, true);
  assert.equal(R.getActivePlayer(state).seat, 2); // keeps turn
  assert.equal(R.getActivePlayer(state).tokens[0], 0);
});

test('captures send opponent back to base and grant bonus roll, while safe stars protect', () => {
  // Capture case: Red at 16 (+3 -> global 19). Amber at rel 45 => global (45+26)%52 = 19 (not safe).
  const capState = R.createGameState({
    players: [
      { id: 'p0', seat: 0, tokens: [16, -1, -1, -1] },
      { id: 'p2', seat: 2, tokens: [45, -1, -1, -1] }
    ]
  });
  R.applyRoll(capState, 3);
  const res = R.applyMove(capState, 0);
  assert.equal(res.action.captured.length, 1);
  assert.equal(res.bonusRoll, true);
  assert.equal(capState.players[1].tokens[0], -1);

  // Safe star case: Red at 4 (+4 -> global 8, Star safe!). Amber at rel 34 => global (34+26)%52 = 8.
  const safeState = R.createGameState({
    players: [
      { id: 'p0', seat: 0, tokens: [4, -1, -1, -1] },
      { id: 'p2', seat: 2, tokens: [34, -1, -1, -1] }
    ]
  });
  R.applyRoll(safeState, 4);
  const safeRes = R.applyMove(safeState, 0);
  assert.equal(safeRes.action.captured.length, 0);
  assert.equal(safeState.players[1].tokens[0], 34); // untouched!
});

test('strict classic enforces triple-6 foul and 2-token blockade', () => {
  const foulState = R.createGameState({
    ruleset: 'classic',
    strict: true,
    players: [
      { id: 'p0', seat: 0, tokens: [2, -1, -1, -1] },
      { id: 'p2', seat: 2, tokens: [2, -1, -1, -1] }
    ]
  });
  R.applyRoll(foulState, 6);
  R.applyMove(foulState, 0); // 1st six
  R.applyRoll(foulState, 6);
  R.applyMove(foulState, 0); // 2nd six
  const third = R.applyRoll(foulState, 6); // 3rd six -> FOUL!
  assert.equal(third.foul, true);
  assert.equal(third.autoPass, true);
  assert.equal(R.getActivePlayer(foulState).seat, 2);

  // Blockade: Amber puts 2 tokens on global 28 (Amber rel 2). Red at global 25 (+4 -> 29 crosses 28).
  const blockState = R.createGameState({
    ruleset: 'classic',
    strict: true,
    players: [
      { id: 'p0', seat: 0, tokens: [25, -1, -1, -1] },
      { id: 'p2', seat: 2, tokens: [2, 2, -1, -1] }
    ]
  });
  const moves = R.getLegalMoves(blockState, 4);
  assert.equal(moves.length, 0, 'Red must be blocked by Amber strict blockade');
});

test('exact roll required to enter home and victory transitions phase immediately', () => {
  const state = R.createGameState({
    players: [
      { id: 'p0', seat: 0, tokens: [54, 56, 56, 56] },
      { id: 'p2', seat: 2, tokens: [10, 12, -1, -1] }
    ]
  });
  const over = R.getLegalMoves(state, 4);
  assert.equal(over.length, 0, '54 + 4 > 56 should overshoot');

  R.applyRoll(state, 2);
  const winRes = R.applyMove(state, 0);
  assert.equal(winRes.won, true);
  assert.equal(state.phase, 'finished');
  assert.deepEqual(state.winnerSeats, [0]);
});

test('fast/points mode starts with 1 pawn out, allows exit on 1, and awards points', () => {
  const state = R.createGameState({ ruleset: 'fast' });
  assert.equal(state.players[0].tokens[0], 0);
  assert.ok(state.players[0].score > 0);
  const movesOn1 = R.getLegalMoves(state, 1);
  assert.ok(movesOn1.some((m) => m.exitsBase), 'Fast mode should exit base on 1');
});

test('2v2 teams prevent friendly capture and win together', () => {
  // Red (seat 0, team 0) & Yellow (seat 2, team 0)
  const state = R.createGameState({
    mode: 'teams',
    players: [
      { id: 'p0', seat: 0, team: 0, tokens: [10, 56, 56, 56] },
      { id: 'p1', seat: 1, team: 1, tokens: [0, -1, -1, -1] },
      { id: 'p2', seat: 2, team: 0, tokens: [38, 55, 56, 56] }, // Yellow rel 38 => global 12 (2 ahead of Red 10!)
      { id: 'p3', seat: 3, team: 1, tokens: [0, -1, -1, -1] }
    ]
  });
  const moves = R.getLegalMoves(state, 2);
  const redMove = moves.find((m) => m.tokenIdx === 0);
  assert.equal(redMove.captures.length, 0, 'Must NOT capture teammate!');

  // Finish Red's last pawn -> still needs Yellow's pawn at 55 to finish for team win
  R.applyRoll(state, 2);
  state.players[0].tokens[0] = 54;
  state.currentDie = 2;
  const r1 = R.applyMove(state, 0);
  assert.equal(r1.won, false);
  // Now Yellow finishes last pawn (55 + 1 = 56) with pawn 0 already home
  state.players[2].tokens[0] = 56;
  state.players[2].finishedCount = 3;
  state.turnIndex = 2;
  state.phase = 'waiting_roll';
  R.applyRoll(state, 1);
  const r2 = R.applyMove(state, 1);
  assert.equal(r2.won, true);
  assert.equal(state.winnerTeam, 0);
  assert.deepEqual(state.winnerSeats.sort(), [0, 2]);
});

test('all 4 AI tiers return legal moves and Grandmaster finds winning/capturing moves', () => {
  const tiers = ['rookie', 'club', 'pro', 'grandmaster'];
  const state = R.createGameState({
    players: [
      { id: 'p0', seat: 0, tokens: [10, 52, 56, 56] },
      { id: 'p2', seat: 2, tokens: [40, 2, -1, -1] }
    ]
  });
  R.applyRoll(state, 4); // token 0 captures at 14, token 1 finishes home!
  const legalSet = new Set(R.getLegalMoves(state, 4).map((m) => m.tokenIdx));

  for (const tier of tiers) {
    const pick = B.chooseMove(state, tier, () => 0.5);
    assert.ok(legalSet.has(pick), `${tier} picked illegal token ${pick}`);
  }
  assert.equal(B.chooseMove(state, 'pro', () => 0.5), 0, 'Pro must capture Amber from rel 40 -> base for massive swing!');
  assert.equal(B.chooseMove(state, 'grandmaster', () => 0.5), 0, 'GM must capture Amber from rel 40 -> base with bonus roll!');

  // When a move immediately WINS the game, Grandmaster MUST take it immediately!
  const winNow = R.createGameState({
    players: [
      { id: 'p0', seat: 0, tokens: [10, 52, 56, 56] },
      { id: 'p2', seat: 2, tokens: [40, 2, -1, -1] }
    ]
  });
  winNow.players[0].tokens = [56, 52, 56, 56];
  winNow.players[0].finishedCount = 3;
  R.applyRoll(winNow, 4);
  assert.equal(B.chooseMove(winNow, 'grandmaster', () => 0.5), 1, 'GM must take immediate game-winning move!');
});

test('all 12 handcrafted puzzles (incl. 6P Hex) are valid and solvable within moveLimit', () => {
  assert.equal(C.PUZZLES.length, 12);

  function canSolve(puzzle, state) {
    const status = R.evaluatePuzzleOutcome(puzzle, state);
    if (status === 'won') return true;
    if (status === 'failed' || !state.diceQueue || state.diceQueue.length === 0) return false;
    const nextDie = state.diceQueue[0];
    const clonedForRoll = R.cloneState(state);
    const rr = R.applyRoll(clonedForRoll, nextDie);
    if (!rr.ok || rr.autoPass) return false;
    for (const m of rr.legalMoves) {
      const next = R.cloneState(clonedForRoll);
      R.applyMove(next, m.tokenIdx);
      if (canSolve(puzzle, next)) return true;
    }
    return false;
  }

  for (const puz of C.PUZZLES) {
    const state = R.createGameState({
      players: puz.setup.players.map((sp, i) => ({
        id: `p_${i}`, seat: sp.seat, name: sp.name, tokens: sp.tokens.slice(), isBot: i !== 0
      })),
      ruleset: puz.ruleset,
      strict: puz.strict,
      diceQueue: puz.diceQueue.slice(),
      puzzleId: puz.id,
      moveLimit: puz.moveLimit
    });
    assert.equal(canSolve(puz, state), true, `Puzzle ${puz.id} must be solvable!`);
  }
});

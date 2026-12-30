'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/constants');
const R = require('../shared/rules');

test('all 6 seats have unique color-blind friendly symbols and 5 dice skins exist', () => {
  const syms = new Set(C.SEATS.map((s) => s.cbSymbol));
  assert.equal(syms.size, 6);
  assert.equal(C.DICE_SKIN_LIST.length, 5);
  assert.ok(C.QUICK_CALLOUTS.length >= 5);
});

test('getDailyPuzzle returns deterministic puzzle for same UTC date', () => {
  const a = C.getDailyPuzzle('2026-12-30');
  const b = C.getDailyPuzzle('2026-12-30');
  assert.equal(a.id, b.id);
  assert.equal(a.isDaily, true);
  assert.equal(a.dailyDate, '2026-12-30');
});

test('doubleDice mode allows rolling 2 dice and splitting moves across pawns', () => {
  const state = R.createGameState({
    doubleDice: true,
    players: [
      { id: 'p0', seat: 0, tokens: [4, 10, -1, -1] },
      { id: 'p2', seat: 2, tokens: [10, 12, -1, -1] }
    ]
  });
  const roll = R.applyRoll(state, [3, 5]);
  assert.equal(roll.ok, true);
  assert.deepEqual(state.pendingDice, [3, 5]);
  assert.equal(state.players[0].recentRolls.length, 2);

  // Move pawn 0 by first die (3) -> pawn 0 reaches 7, second die (5) stays pending!
  const m1 = R.applyMove(state, 0, 0);
  assert.equal(m1.ok, true);
  assert.equal(m1.continueDice, true);
  assert.equal(state.players[0].tokens[0], 7);
  assert.deepEqual(state.pendingDice, [5]);

  // Move pawn 1 by second die (5) -> pawn 1 reaches 15, turn advances!
  const m2 = R.applyMove(state, 1, 0);
  assert.equal(m2.ok, true);
  assert.equal(state.players[0].tokens[1], 15);
  assert.equal(R.getActivePlayer(state).seat, 2);
});

test('playForPodium records 1st, 2nd, 3rd finish ranks and keeps playing until 1 left', () => {
  const state = R.createGameState({
    playForPodium: true,
    players: [
      { id: 'p0', seat: 0, tokens: [56, 56, 56, 54] },
      { id: 'p1', seat: 1, tokens: [56, 56, 56, 55] },
      { id: 'p2', seat: 2, tokens: [56, 56, 56, 53] },
      { id: 'p3', seat: 3, tokens: [10, 12, -1, -1] }
    ]
  });

  // p0 finishes -> 1st place, game NOT over yet!
  R.applyRoll(state, 2);
  const r0 = R.applyMove(state, 3);
  assert.equal(r0.won, false);
  assert.equal(state.players[0].finishRank, 1);

  // p1 finishes -> 2nd place, game NOT over yet!
  state.turnIndex = 1;
  state.phase = 'waiting_roll';
  R.applyRoll(state, 1);
  const r1 = R.applyMove(state, 3);
  assert.equal(r1.won, false);
  assert.equal(state.players[1].finishRank, 2);

  // p2 finishes -> 3rd place, only p3 remains -> game FINISHED with full podium!
  state.turnIndex = 2;
  state.phase = 'waiting_roll';
  R.applyRoll(state, 3);
  const r2 = R.applyMove(state, 3);
  assert.equal(r2.won, true);
  assert.equal(state.phase, 'finished');
  assert.deepEqual(state.finishOrder, [0, 1, 2, 3]);
  assert.equal(state.players[3].finishRank, 4);
});

test('Grandmaster AI does not crash in doubleDice mode during split moves', () => {
  const B = require('../shared/bot');
  const state = R.createGameState({
    doubleDice: true,
    players: [
      { id: 'p0', seat: 0, tokens: [4, 10, -1, -1], isBot: true, botDifficulty: 'grandmaster' },
      { id: 'p2', seat: 2, tokens: [10, 12, -1, -1], isBot: true, botDifficulty: 'grandmaster' }
    ]
  });
  R.applyRoll(state, [3, 5]);
  const firstMove = B.chooseMove(state, 'grandmaster');
  assert.ok(firstMove === 0 || firstMove === 1);
  const res = R.applyMove(state, firstMove, 0);
  assert.equal(res.ok, true);
  assert.equal(res.continueDice, true);
  const secondMove = B.chooseMove(state, 'grandmaster');
  assert.ok(secondMove === 0 || secondMove === 1);
});

test('fast/points turn limit victory populates finishOrder and finishRank', () => {
  const state = R.createGameState({
    ruleset: 'fast',
    players: [
      { id: 'p0', seat: 0, tokens: [10, -1, -1, -1], score: 40 },
      { id: 'p2', seat: 2, tokens: [20, -1, -1, -1], score: 90 }
    ]
  });
  state.players[0].turnsTaken = C.POINTS.FAST_MAX_ROUNDS - 1;
  state.players[1].turnsTaken = C.POINTS.FAST_MAX_ROUNDS;
  R.applyRoll(state, 2);
  const res = R.applyMove(state, 0);
  assert.equal(res.won, true);
  assert.equal(state.winReason, 'points_limit');
  assert.deepEqual(state.finishOrder, [2, 0]);
  assert.equal(state.players.find((p) => p.seat === 2).finishRank, 1);
  assert.equal(state.players.find((p) => p.seat === 0).finishRank, 2);
});

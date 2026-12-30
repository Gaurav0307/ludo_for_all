'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../shared/constants');
const P = require('../shared/physics');
const R = require('../shared/rules');

test('outer track has 52 unique valid grid cells', () => {
  assert.equal(C.OUTER_TRACK.length, 52);
  const seen = new Set();
  for (const [r, c] of C.OUTER_TRACK) {
    assert.ok(r >= 0 && r < 15 && c >= 0 && c < 15, `Cell [${r},${c}] out of bounds`);
    const key = `${r},${c}`;
    assert.equal(seen.has(key), false, `Duplicate track cell ${key}`);
    seen.add(key);
  }
});

test('board rotation round-trips cleanly for all 4 seats', () => {
  for (let seat = 0; seat < 4; seat++) {
    const steps = C.getRotationStepsForSeat(seat);
    // Every seat's home yard center should map to bottom-left (11.5, 2.5)
    const [yr, yc] = C.SEATS[seat].yardCenter;
    const [rr, cc] = C.rotateGridCoord(yr, yc, steps);
    assert.equal(rr, 11.5, `seat ${seat} yard row`);
    assert.equal(cc, 2.5, `seat ${seat} yard col`);

    // Round-trip test
    const [br, bc] = C.unrotateGridCoord(rr, cc, steps);
    assert.equal(br, yr);
    assert.equal(bc, yc);
  }
});

test('initial setup has non-overlapping base coordinates', () => {
  const seen = new Set();
  for (const seat of C.SEATS.slice(0, 4)) {
    assert.equal(seat.baseCoords.length, 4);
    for (const [r, c] of seat.baseCoords) {
      const key = `${r},${c}`;
      assert.equal(seen.has(key), false, `Overlapping base coord ${key}`);
      seen.add(key);
    }
  }
});

test('8x sub-stepped die throw simulation is deterministic and lands within bounds on exact target face', () => {
  const simA = P.simulateDieThrow({ seed: 123456, targetFace: 5, aimX: 0.35, aimY: -0.9, power: 0.85 });
  const simB = P.simulateDieThrow({ seed: 123456, targetFace: 5, aimX: 0.35, aimY: -0.9, power: 0.85 });
  assert.deepEqual(simA, simB);
  assert.ok(simA.frames.length > 20);

  for (const f of simA.frames) {
    assert.ok(Math.abs(f.x) <= 0.78, `x out of bounds: ${f.x}`);
    assert.ok(Math.abs(f.y) <= 0.78, `y out of bounds: ${f.y}`);
    assert.ok(f.z >= 0, `z below board: ${f.z}`);
    assert.ok(f.face >= 1 && f.face <= 6);
  }

  const last = simA.frames[simA.frames.length - 1];
  assert.equal(last.face, 5);
  assert.equal(last.z, 0);
  assert.equal(last.x, 0);
  assert.equal(last.y, 0);
});

test('aim trajectory preview computes bank bounce segment deterministically', () => {
  const tr = P.computeAimTrajectory({ aimX: 0.9, aimY: -0.35, power: 0.95, halfSize: 0.42, bounces: 1 });
  assert.ok(tr.segments.length >= 1);
  assert.ok(Math.abs(tr.endX) <= 0.4201);
  assert.ok(Math.abs(tr.endY) <= 0.4201);
  assert.equal(tr.segments[0].bounce, false);
  if (tr.segments.length > 1) {
    assert.equal(tr.segments[1].bounce, true);
  }
});

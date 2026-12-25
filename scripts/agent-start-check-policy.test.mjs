import assert from 'node:assert/strict';
import test from 'node:test';
import {AS05_MAX_BEHIND, evaluateAs05Behind} from './agent-start-check-policy.mjs';

test('one ordinary code merge after the recorded refresh cannot block release', () => {
  assert.equal(evaluateAs05Behind(2).ok, true);
  assert.equal(evaluateAs05Behind(3).ok, true);
});

test('bounded staleness is accepted through the documented limit', () => {
  assert.equal(AS05_MAX_BEHIND, 20);
  assert.equal(evaluateAs05Behind(20).ok, true);
});

test('staleness beyond the bound is rejected (fail closed)', () => {
  assert.equal(evaluateAs05Behind(21).ok, false);
});

test('an unknown commit distance is rejected (fail closed)', () => {
  for (const value of [null, undefined, NaN, Infinity, '3', 3.5, -1]) {
    assert.equal(evaluateAs05Behind(value).ok, false, String(value));
  }
});

test('a recorded docs-only baseline refresh resets the distance', () => {
  assert.equal(evaluateAs05Behind(0).ok, true);
});

test('the caller cannot weaken the policy with an invalid bound', () => {
  for (const bound of [null, undefined, NaN, Infinity, -1, 1.5]) {
    assert.equal(evaluateAs05Behind(0, bound).ok, false, String(bound));
  }
});
